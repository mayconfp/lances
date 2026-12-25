import { formatBrlFromCents } from "@lances/shared";
import { pool } from "../db/pool.js";
import { REAL_REVENUE_SQL, TARGET_SQL } from "./auction-meta.js";
import { notifyAdmins } from "./telegram.service.js";

/**
 * Conferência automática do dinheiro. Procura situações que as regras do sistema não deixam
 * acontecer sozinhas, mas que um fato externo pode criar (MED depois do encerramento, gateway
 * atrasada, ação manual do admin). Cada problema avisa o admin UMA vez no Telegram (registro em
 * `integrity_alerts`, que sobrevive a reinícios) e aparece no painel enquanto não for resolvido.
 */
export interface IntegrityFinding {
  key: string;
  kind:
    | "below_meta"
    | "paid_shipment_canceled"
    | "double_paid_win"
    | "late_payment_reopened"
    | "unknown_paid_charge"
    | "stuck_payout";
  title: string;
  text: string;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function collectIntegrityFindings(): Promise<IntegrityFinding[]> {
  const out: IntegrityFinding[] = [];

  // 1) Arremate de cliente que ainda não saiu (produto ou dinheiro) e hoje está abaixo da meta.
  //    No encerramento a meta estava batida (regra absoluta); se caiu depois, algum participante
  //    teve MED/estorno. O produto ainda não foi enviado: dá tempo de conferir.
  const below = await pool.query(
    `SELECT * FROM (
       SELECT a.id, p.name, s.status AS ship_status, u.name AS winner_name,
              ${REAL_REVENUE_SQL} AS real_cents, ${TARGET_SQL} AS target_cents
       FROM auctions a
       JOIN products p ON p.id = a.product_id
       JOIN shipments s ON s.auction_id = a.id AND s.is_manual = FALSE
       JOIN users u ON u.id = a.winner_id
       WHERE a.status = 'finished'
         AND a.finished_at > NOW() - INTERVAL '90 days'
         AND s.status IN ('awaiting_payment', 'awaiting_address', 'preparing', 'cash_pending')
     ) x
     WHERE x.real_cents < x.target_cents`
  );
  for (const r of below.rows) {
    out.push({
      key: `below_meta:${r.id}`,
      kind: "below_meta",
      title: "Arremate abaixo da meta",
      text: `${r.name} — ganhador ${r.winner_name}. Lances pagos válidos agora: ${formatBrlFromCents(
        Number(r.real_cents)
      )} de ${formatBrlFromCents(Number(r.target_cents))} (algum participante teve MED ou estorno depois do encerramento). Confira antes de enviar o produto ou pagar o prêmio.`,
    });
  }

  // 2) PIX do arremate pago, mas a entrega está cancelada (cancelada pelo admin, por exemplo).
  const paidCanceled = await pool.query(
    `SELECT pay.id, pay.amount_cents, p.name, u.name AS user_name
     FROM payments pay
     JOIN shipments s ON s.auction_id = pay.auction_id AND s.user_id = pay.user_id
     JOIN auctions a ON a.id = pay.auction_id
     JOIN products p ON p.id = a.product_id
     JOIN users u ON u.id = pay.user_id
     WHERE pay.kind = 'auction_win' AND pay.status = 'paid' AND s.status = 'canceled'`
  );
  for (const r of paidCanceled.rows) {
    out.push({
      key: `paid_canceled:${r.id}`,
      kind: "paid_shipment_canceled",
      title: "Arremate pago com entrega cancelada",
      text: `${r.user_name} pagou ${formatBrlFromCents(Number(r.amount_cents))} pelo arremate de ${r.name}, mas a entrega está cancelada. Reabra a entrega ou fale com o cliente.`,
    });
  }

  // 3) Mais de um PIX pago para o mesmo arremate (cliente pagou duas vezes).
  const doublePaid = await pool.query(
    `SELECT pay.auction_id, p.name, u.name AS user_name,
            COUNT(*)::int AS n, SUM(pay.amount_cents)::bigint AS total
     FROM payments pay
     JOIN auctions a ON a.id = pay.auction_id
     JOIN products p ON p.id = a.product_id
     JOIN users u ON u.id = pay.user_id
     WHERE pay.kind = 'auction_win' AND pay.status IN ('paid', 'contested')
     GROUP BY pay.auction_id, p.name, u.name
     HAVING COUNT(*) > 1`
  );
  for (const r of doublePaid.rows) {
    out.push({
      key: `double_paid:${r.auction_id}:${r.n}`,
      kind: "double_paid_win",
      title: "Arremate pago mais de uma vez",
      text: `${r.user_name} tem ${r.n} PIX pagos (${formatBrlFromCents(Number(r.total))}) para o arremate de ${r.name}. Fale com o cliente.`,
    });
  }

  // 4) PIX do arremate confirmado depois do prazo: a entrega foi reaberta (aviso, não erro).
  const reopened = await pool.query(
    `SELECT al.target_id, p.name, u.name AS user_name
     FROM audit_logs al
     JOIN shipments s ON s.id::text = al.target_id
     JOIN products p ON p.id = s.product_id
     JOIN users u ON u.id = s.user_id
     WHERE al.action = 'shipment.reopened_late_payment'
       AND al.created_at > NOW() - INTERVAL '7 days'`
  );
  for (const r of reopened.rows) {
    out.push({
      key: `late_paid:${r.target_id}`,
      kind: "late_payment_reopened",
      title: "PIX do arremate chegou depois do prazo",
      text: `${r.user_name} pagou o arremate de ${r.name} depois do prazo. Como o pagamento entrou, a entrega foi reaberta: confira em Entregas.`,
    });
  }

  // 5) PIX pago que o sistema não reconhece (nenhuma cobrança nossa com esse código).
  const unknown = await pool.query(
    `SELECT id, provider, external_id, amount_cents
     FROM gateway_unknown_events
     WHERE status = 'paid' AND created_at > NOW() - INTERVAL '30 days'`
  );
  for (const r of unknown.rows) {
    const amount = r.amount_cents === null ? "valor não informado" : formatBrlFromCents(Number(r.amount_cents));
    out.push({
      key: `unknown_charge:${r.id}`,
      kind: "unknown_paid_charge",
      title: "PIX pago que o sistema não reconhece",
      text: `Código ${r.external_id} (${r.provider}), ${amount}. Confira no painel da gateway de quem é esse pagamento.`,
    });
  }

  // 6) Saque "enviando" há mais de 2 horas sem resposta.
  const stuck = await pool.query(
    `SELECT r.id, r.amount_cents, u.name AS user_name
     FROM referral_redemptions r
     JOIN users u ON u.id = r.user_id
     WHERE r.status = 'processing' AND r.mode = 'pix'
       AND COALESCE(r.processed_at, r.created_at) < NOW() - INTERVAL '2 hours'`
  );
  for (const r of stuck.rows) {
    out.push({
      key: `stuck_payout:${r.id}`,
      kind: "stuck_payout",
      title: "Saque parado em \"enviando\"",
      text: `${r.user_name} — ${formatBrlFromCents(Number(r.amount_cents))} há mais de 2 horas. Confira na gateway se o PIX saiu.`,
    });
  }

  return out;
}

/** Roda a conferência e avisa no Telegram só o que ainda não foi avisado. */
export async function runIntegrityChecks(): Promise<number> {
  const findings = await collectIntegrityFindings();
  let fresh = 0;
  for (const f of findings) {
    const seen = await pool.query(`SELECT 1 FROM integrity_alerts WHERE alert_key = $1`, [f.key]);
    if (seen.rowCount) continue;
    // Avisa primeiro e registra depois: numa queda no meio, o pior caso é avisar duas vezes.
    await notifyAdmins(`⚠️ <b>${esc(f.title)}</b>\n${esc(f.text)}`).catch(() => undefined);
    await pool.query(
      `INSERT INTO integrity_alerts (alert_key, kind, message) VALUES ($1, $2, $3)
       ON CONFLICT (alert_key) DO NOTHING`,
      [f.key, f.kind, `${f.title}: ${f.text}`]
    );
    fresh += 1;
  }
  return fresh;
}
