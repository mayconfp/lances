import type pg from "pg";

type Runner = Pick<pg.Pool, "query"> | pg.PoolClient;

/** Status de resgate que já consomem saldo de comissão. */
export const REDEMPTION_CONSUMING_STATUSES = ["pending", "processing", "completed"] as const;

/**
 * Carteira ÚNICA de comissões por usuário (indicação + afiliado).
 * disponível = comissões liberadas (qualquer tipo) − resgates em aberto/concluídos (qualquer tipo).
 *
 * Usar a mesma regra em /me/referral/redeem e /affiliate/payout impede que a
 * mesma comissão seja sacada duas vezes, uma por cada rota.
 */
export async function getCommissionBalanceCents(
  runner: Runner,
  userId: string
): Promise<{ availableCents: number; requestedCents: number; paidOutCents: number }> {
  const [commRes, redRes] = await Promise.all([
    runner.query(
      `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS available
       FROM referral_commissions
       WHERE beneficiary_user_id = $1 AND status = 'available'`,
      [userId]
    ),
    runner.query(
      `SELECT
         COALESCE(SUM(amount_cents) FILTER (WHERE status = ANY($2::text[])), 0)::bigint AS used,
         COALESCE(SUM(amount_cents) FILTER (WHERE status IN ('pending', 'processing') AND mode = 'pix'), 0)::bigint AS requested,
         COALESCE(SUM(amount_cents) FILTER (WHERE status = 'completed' AND mode = 'pix'), 0)::bigint AS paid_out
       FROM referral_redemptions
       WHERE user_id = $1 AND kind <> 'prize'`,
      [userId, REDEMPTION_CONSUMING_STATUSES]
    ),
  ]);

  const available = Number(commRes.rows[0]?.available || 0);
  const used = Number(redRes.rows[0]?.used || 0);
  return {
    availableCents: Math.max(0, available - used),
    requestedCents: Number(redRes.rows[0]?.requested || 0),
    paidOutCents: Number(redRes.rows[0]?.paid_out || 0),
  };
}

/**
 * Conferência de segurança de um saque/prêmio em dinheiro, feita NA HORA de pagar
 * (não vale verificação antiga). Devolve o motivo do bloqueio ou null se está liberado.
 * - prêmio em dinheiro: o PIX do arremate tem de seguir pago;
 * - comissão: o saldo ainda cobre o pedido (comissões podem ter sido revogadas por MED);
 * - em ambos: conta não bloqueada e nenhum pagamento ligado em contestação/estorno.
 */
export async function getPayoutBlockReason(
  runner: Runner,
  redemption: { id: unknown; user_id: unknown; kind?: unknown; shipment_id?: unknown }
): Promise<string | null> {
  const userId = String(redemption.user_id);
  const userRes = await runner.query(`SELECT is_blocked FROM users WHERE id = $1`, [userId]);
  if (!userRes.rowCount) return "Usuário não encontrado.";
  if (userRes.rows[0].is_blocked) return "A conta deste usuário está bloqueada.";

  if (redemption.kind === "prize") {
    const r = await runner.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM shipments sh
           JOIN payments pay ON pay.auction_id = sh.auction_id AND pay.kind = 'auction_win'
           WHERE sh.id = $1 AND sh.status = 'cash_pending' AND pay.status = 'paid'
         ) AS win_paid,
         EXISTS (
           SELECT 1 FROM payments WHERE user_id = $2
             AND (status IN ('refunded', 'chargedback', 'contested') OR refund_status IS NOT NULL)
         ) AS has_med`,
      [redemption.shipment_id ?? null, userId]
    );
    if (!r.rows[0]?.win_paid) return "O PIX do arremate não está mais pago.";
    if (r.rows[0]?.has_med) return "O ganhador tem pagamento contestado ou estornado (MED).";
    return null;
  }

  const med = await runner.query(
    `SELECT EXISTS (
       SELECT 1
       FROM referral_commissions rc
       JOIN payments pay
         ON pay.id = rc.payment_id
         OR pay.id IN (SELECT rp.payment_id FROM revshare_payments rp WHERE rp.commission_id = rc.id)
       WHERE rc.beneficiary_user_id = $1
         AND (pay.status IN ('refunded', 'chargedback', 'contested') OR pay.refund_status IS NOT NULL)
     ) AS has_med`,
    [userId]
  );
  if (med.rows[0]?.has_med) return "Há compra de indicado contestada ou estornada (MED) nas comissões.";

  // Saldo bruto (sem o piso em zero): se comissões foram revogadas depois do pedido, ele fica negativo.
  const bal = await runner.query(
    `SELECT
       (SELECT COALESCE(SUM(amount_cents), 0)::bigint FROM referral_commissions
         WHERE beneficiary_user_id = $1 AND status = 'available')
       -
       (SELECT COALESCE(SUM(amount_cents), 0)::bigint FROM referral_redemptions
         WHERE user_id = $1 AND kind <> 'prize' AND status = ANY($2::text[])) AS raw`,
    [userId, REDEMPTION_CONSUMING_STATUSES]
  );
  if (Number(bal.rows[0]?.raw || 0) < 0) {
    return "O saldo de comissões não cobre mais este saque (houve comissão revogada).";
  }
  return null;
}
