import type pg from "pg";

/**
 * Regras únicas da META da disputa. Todo lugar que decide se a meta foi batida
 * (lance, trava, encerramento e reinício de rodada) usa estas funções, para que
 * nunca existam dois cálculos diferentes.
 */

/** Multiplicador padrão quando a disputa não tem um válido (nulo, 0 ou negativo). */
export const DEFAULT_REVENUE_MULTIPLIER = 5;

/** Valor de cada lance pago na conta da meta: R$ 1,00 (o pacote garante preço >= R$ 1 por lance pago). */
export const PAID_TOKEN_UNIT_CENTS = 100;

/** Multiplicador mínimo: a meta nunca fica abaixo do preço de loja do produto. */
export const MIN_REVENUE_MULTIPLIER = 1;

/**
 * As mesmas regras em SQL, para listas e alertas (Telegram, conferência automática).
 * Precisam dos aliases `a` (auctions) e `p` (products) na consulta.
 */
export const REAL_REVENUE_SQL = `(COALESCE((
    SELECT SUM(CASE
      WHEN b.paid_spent > 0 OR b.bonus_spent > 0 OR b.courtesy_spent > 0 THEN b.paid_spent
      WHEN b.token_bucket = 'paid' THEN GREATEST(1, COALESCE(a.bid_cost_tokens, 1))
      ELSE 0 END)
    FROM bids b JOIN users u ON u.id = b.user_id
    WHERE b.auction_id = a.id
      AND u.email NOT LIKE '%@sys.internal'
      AND u.is_influencer = FALSE
      AND u.is_blocked = FALSE
      AND NOT EXISTS (
        SELECT 1 FROM payments px
        WHERE px.user_id = u.id AND px.status IN ('contested', 'chargedback', 'refunded')
      )
  ), 0)::bigint * 100)`;

export const TARGET_SQL = `(CASE
    WHEN a.target_revenue_cents > 0 THEN GREATEST(a.target_revenue_cents, p.retail_price_cents)
    ELSE GREATEST(
      ROUND(p.retail_price_cents * GREATEST(1, CASE WHEN a.revenue_multiplier > 0 THEN a.revenue_multiplier ELSE 5 END))::bigint,
      p.retail_price_cents
    )
  END)`;

/**
 * Meta efetiva em centavos. A meta manual (> 0) tem prioridade; senão, preço de loja x multiplicador.
 * Multiplicador inválido (0, negativo ou ausente) vale o padrão 5x — nunca meta zero.
 * Piso absoluto: nunca abaixo do preço de loja (multiplicador < 1x ou meta manual menor que o
 * produto dariam prejuízo certo no arremate).
 */
export function getEffectiveTargetRevenueCents(auction: Record<string, unknown>): number {
  const retail = Math.max(0, Math.round(Number(auction.retail_price_cents || 0)));
  const manualTarget = Math.max(0, Math.floor(Number(auction.target_revenue_cents || 0)));
  if (manualTarget > 0) return Math.max(manualTarget, retail);
  const rawMult = Number(auction.revenue_multiplier);
  const multiplier =
    Number.isFinite(rawMult) && rawMult > 0 ? rawMult : DEFAULT_REVENUE_MULTIPLIER;
  return Math.max(Math.round(retail * Math.max(MIN_REVENUE_MULTIPLIER, multiplier)), retail);
}

/**
 * Arrecadação REAL da disputa em centavos: só lances pagos de clientes reais.
 * Ficam de fora: lances bônus e cortesia, perfis automáticos (`@sys.internal`), influenciadores,
 * contas bloqueadas e quem tem pagamento contestado/estornado (MED) — dinheiro que pode voltar
 * não conta para liberar um produto.
 */
export async function getAuctionRealRevenueCents(
  client: pg.PoolClient,
  auctionId: string,
  bidCostTokens: number
): Promise<number> {
  const res = await client.query(
    `SELECT COALESCE(SUM(
       CASE
         WHEN b.paid_spent > 0 OR b.bonus_spent > 0 OR b.courtesy_spent > 0 THEN b.paid_spent
         WHEN b.token_bucket = 'paid' THEN $2::int
         ELSE 0
       END
     ), 0)::int AS paid_tokens_spent
     FROM bids b
     JOIN users u ON u.id = b.user_id
     WHERE b.auction_id = $1
       AND u.email NOT LIKE '%@sys.internal'
       AND u.is_influencer = FALSE
       AND u.is_blocked = FALSE
       AND NOT EXISTS (
         SELECT 1 FROM payments p
         WHERE p.user_id = u.id
           AND p.status IN ('contested', 'chargedback', 'refunded')
       )`,
    [auctionId, Math.max(1, Number(bidCostTokens || 1))]
  );
  return Number(res.rows[0]?.paid_tokens_spent || 0) * PAID_TOKEN_UNIT_CENTS;
}

/** A meta foi batida? (meta sempre > 0 pela regra acima). */
export async function isAuctionTargetReached(
  client: pg.PoolClient,
  auction: Record<string, unknown> & { id: unknown; bid_cost_tokens?: unknown }
): Promise<{ reached: boolean; revenueCents: number; targetCents: number }> {
  const targetCents = getEffectiveTargetRevenueCents(auction);
  const revenueCents = await getAuctionRealRevenueCents(
    client,
    String(auction.id),
    Number(auction.bid_cost_tokens || 1)
  );
  return { reached: targetCents > 0 && revenueCents >= targetCents, revenueCents, targetCents };
}
