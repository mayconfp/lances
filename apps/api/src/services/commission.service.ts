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
