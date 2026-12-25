import type pg from "pg";
import { config } from "../config.js";
import { writeAuditLog } from "../core/audit.js";
import { pool, withTransaction } from "../db/pool.js";
import { computeRevshareCommission } from "./commission-rules.js";
import { getPlatformSettings } from "./settings.service.js";

/**
 * Revshare de afiliado sobre a PERDA LÍQUIDA do indicado.
 *
 * Quando um usuário indicado por um afiliado com revshare ligado (`revshare_bps > 0`)
 * zera o saldo de lances (pagos + bônus), apuramos as compras dele que ainda não
 * entraram em nenhuma apuração:
 *
 *   perda líquida = compras confirmadas − valor de mercado dos produtos arrematados
 *                   desde a última apuração
 *   comissão      = perda líquida × revshare_bps − comissões por recarga já geradas
 *                   nessas mesmas compras (sem pagar duas vezes pelo mesmo dinheiro)
 *
 * Só contam compras feitas DEPOIS da indicação (`referred_at`, que o admin redefine ao
 * vincular um afiliado) e dentro da janela de indicação.
 *
 * Ex.: gastou R$ 1.000, não arrematou nada, revshare 40% → R$ 400 para o afiliado.
 *
 * Cada compra entra em no máximo uma apuração (`revshare_payments.payment_id` é PK).
 * A comissão nasce retida (`holding`) pelo prazo de MED/estorno e é revogada se
 * qualquer compra da apuração for estornada, contestada ou reembolsada.
 */

const MONTH_MS = 31 * 24 * 60 * 60 * 1000;

/** pg devolve Date; String(Date) perderia os milissegundos e confundiria compras do mesmo segundo. */
function toMs(v: unknown): number {
  return v instanceof Date ? v.getTime() : new Date(String(v)).getTime();
}

export interface RevshareSettlementResult {
  userId: string;
  beneficiaryUserId: string;
  spentCents: number;
  wonValueCents: number;
  netLossCents: number;
  commissionCents: number;
  commissionId: string | null;
  paymentsSettled: number;
}

/** Usuários indicados por afiliado de revshare que zeraram o saldo e têm compras não apuradas. */
async function findBustedCandidates(limit: number): Promise<string[]> {
  const res = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN affiliates a ON a.user_id = u.referred_by_user_id
     WHERE a.active = TRUE
       AND a.revshare_bps > 0
       AND u.paid_tokens + u.bonus_tokens = 0
       AND EXISTS (
         SELECT 1 FROM payments p
         WHERE p.user_id = u.id
           AND p.kind = 'token_package'
           AND p.status = 'paid'
           AND p.refund_status IS NULL
           AND NOT EXISTS (SELECT 1 FROM revshare_payments rp WHERE rp.payment_id = p.id)
       )
     LIMIT $1`,
    [limit]
  );
  return res.rows.map((r) => String(r.id));
}

export async function settleRevshareForUser(
  userId: string,
  client: pg.PoolClient
): Promise<RevshareSettlementResult | null> {
  const userRes = await client.query(
    `SELECT id, referred_by_user_id, referred_at, created_at, revshare_settled_at,
            paid_tokens, bonus_tokens
     FROM users WHERE id = $1 FOR UPDATE`,
    [userId]
  );
  const user = userRes.rows[0];
  if (!user?.referred_by_user_id) return null;
  // Ainda tem lances: não "gastou tudo" (pode ter comprado de novo desde a busca).
  if (Number(user.paid_tokens) + Number(user.bonus_tokens) > 0) return null;

  const affRes = await client.query(
    `SELECT user_id, revshare_bps, purchase_mode
     FROM affiliates
     WHERE user_id = $1 AND active = TRUE AND revshare_bps > 0`,
    [user.referred_by_user_id]
  );
  const aff = affRes.rows[0];
  if (!aff || Number(aff.revshare_bps) <= 0) return null;
  const purchaseMode = String(aff.purchase_mode || "percent");

  const payRes = await client.query(
    `SELECT p.id, p.amount_cents, p.created_at
     FROM payments p
     WHERE p.user_id = $1
       AND p.kind = 'token_package'
       AND p.status = 'paid'
       AND p.refund_status IS NULL
       AND NOT EXISTS (SELECT 1 FROM revshare_payments rp WHERE rp.payment_id = p.id)
     ORDER BY p.created_at
     FOR UPDATE OF p`,
    [userId]
  );
  if (payRes.rowCount === 0) return null;

  // Só compras dentro da janela de indicação contam; as de fora são marcadas como apuradas sem comissão.
  const referredAtMs = user.referred_at ? toMs(user.referred_at) : null;
  const windowEndMs =
    referredAtMs === null ? Infinity : referredAtMs + config.referralWindowMonths * MONTH_MS;
  const windowStartMs = referredAtMs ?? -Infinity;
  const inWindow = payRes.rows.filter((p) => {
    const t = toMs(p.created_at);
    return t >= windowStartMs && t <= windowEndMs;
  });

  // No modo CPA, a 1ª recarga já foi remunerada pelos R$ 10,00 fixos garantidos de CPA;
  // o revshare incide sobre as recargas seguintes (sem abater os R$ 10,00 da 1ª recarga).
  // No modo percent, todas as compras entram na base e descontam o que já foi pago por recarga.
  let eligibleForRevshare = inWindow;
  let alreadyEarnedCents = 0;
  if (inWindow.length > 0) {
    if (purchaseMode === "cpa") {
      const cpaCommRes = await client.query(
        `SELECT payment_id, amount_cents, details
         FROM referral_commissions
         WHERE beneficiary_user_id = $1
           AND payment_id = ANY($2::uuid[])
           AND status <> 'revoked'`,
        [String(user.referred_by_user_id), inWindow.map((p) => String(p.id))]
      );
      const firstCpaPaymentIds = new Set<string>();
      for (const r of cpaCommRes.rows) {
        const d = (r.details || {}) as Record<string, unknown>;
        const isFirstCpa =
          d.isFirstPurchase === true ||
          (d.isFirstPurchase !== false && d.cpaCents !== undefined);
        if (isFirstCpa) {
          firstCpaPaymentIds.add(String(r.payment_id));
        }
      }
      eligibleForRevshare = inWindow.filter((p) => !firstCpaPaymentIds.has(String(p.id)));
      const eligibleIds = new Set(eligibleForRevshare.map((p) => String(p.id)));
      alreadyEarnedCents = cpaCommRes.rows
        .filter((r) => eligibleIds.has(String(r.payment_id)))
        .reduce((acc, r) => acc + Number(r.amount_cents || 0), 0);
    } else {
      const earnedRes = await client.query(
        `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS earned
         FROM referral_commissions
         WHERE beneficiary_user_id = $1 AND payment_id = ANY($2::uuid[]) AND status <> 'revoked'`,
        [String(user.referred_by_user_id), inWindow.map((p) => String(p.id))]
      );
      alreadyEarnedCents = Number(earnedRes.rows[0]?.earned || 0);
    }
  }

  const spentCents = eligibleForRevshare.reduce((acc, p) => acc + Number(p.amount_cents), 0);

  const since = user.revshare_settled_at || user.created_at;
  // Soma arremates reais em disputas + resgates físicos reais na Loja de Recompra.
  // Registros manuais de recuperação de conta (`is_manual = TRUE`) nunca entram na conta.
  const wonRes = await client.query(
    `SELECT (
       COALESCE((
         SELECT SUM(COALESCE(sh.prize_retail_cents, pr.retail_price_cents))::bigint
         FROM auctions a
         JOIN products pr ON pr.id = a.product_id
         LEFT JOIN shipments sh ON sh.auction_id = a.id
         WHERE a.winner_id = $1 AND a.status = 'finished' AND a.finished_at > $2
       ), 0) +
       COALESCE((
         SELECT SUM(COALESCE(s.prize_retail_cents, pr2.retail_price_cents))::bigint
         FROM shipments s
         JOIN products pr2 ON pr2.id = s.product_id
         WHERE s.user_id = $1
           AND s.source = 'rebuy_store'
           AND s.is_manual = FALSE
           AND s.status <> 'canceled'
           AND s.created_at > $2
       ), 0)
     )::bigint AS won_value`,
    [userId, since]
  );
  const wonValueCents = Number(wonRes.rows[0]?.won_value || 0);

  const netLossCents = Math.max(0, spentCents - wonValueCents);
  // O teto do revshare é do admin (Configurações): vale mesmo para quem foi cadastrado antes.
  const { commission_hold_days: holdDays, revshare_max_pct: revshareMaxPct } =
    await getPlatformSettings(client);
  const capBps = Math.max(0, Math.min(8000, Math.floor(Number(revshareMaxPct ?? 30) * 100)));
  const rateBps = Math.min(Number(aff.revshare_bps), capBps);
  const { grossCents, amountCents: commissionCents } = computeRevshareCommission({
    netLossCents,
    revshareBps: rateBps,
    alreadyEarnedCents,
  });

  let commissionId: string | null = null;
  if (commissionCents > 0) {
    const ins = await client.query(
      `INSERT INTO referral_commissions (
         beneficiary_user_id, referred_user_id, payment_id, kind,
         rate_bps, amount_cents, status, releases_at, details
       ) VALUES ($1, $2, NULL, 'revshare', $3, $4, 'holding', NOW() + make_interval(days => $5), $6)
       RETURNING id`,
      [
        String(aff.user_id),
        userId,
        rateBps,
        commissionCents,
        holdDays,
        JSON.stringify({
          spentCents,
          wonValueCents,
          netLossCents,
          grossCents,
          alreadyEarnedCents,
          payments: inWindow.length,
        }),
      ]
    );
    commissionId = String(ins.rows[0].id);
  }

  for (const p of payRes.rows) {
    const counted = eligibleForRevshare.includes(p);
    await client.query(
      `INSERT INTO revshare_payments (payment_id, commission_id, user_id) VALUES ($1, $2, $3)`,
      [p.id, counted ? commissionId : null, userId]
    );
  }
  await client.query(`UPDATE users SET revshare_settled_at = NOW() WHERE id = $1`, [userId]);

  await writeAuditLog(
    {
      actorUserId: null,
      action: "affiliate.revshare_settled",
      targetType: "user",
      targetId: userId,
      metadata: {
        beneficiaryUserId: String(aff.user_id),
        spentCents,
        wonValueCents,
        netLossCents,
        rateBps,
        grossCents,
        alreadyEarnedCents,
        commissionCents,
      },
    },
    client
  );

  return {
    userId,
    beneficiaryUserId: String(aff.user_id),
    spentCents,
    wonValueCents,
    netLossCents,
    commissionCents,
    commissionId,
    paymentsSettled: payRes.rowCount || 0,
  };
}

/** Rodado pelo cleanup periódico. Uma falha num usuário não impede os demais. */
export async function settlePendingRevshare(limit = 50): Promise<RevshareSettlementResult[]> {
  const out: RevshareSettlementResult[] = [];
  for (const userId of await findBustedCandidates(limit)) {
    try {
      const r = await withTransaction((client) => settleRevshareForUser(userId, client));
      if (r) out.push(r);
    } catch (err) {
      console.error(`[revshare] falha ao apurar usuário ${userId}:`, err);
    }
  }
  return out;
}
