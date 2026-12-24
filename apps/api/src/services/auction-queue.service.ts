import type pg from "pg";
import { writeAuditLog } from "../core/audit.js";
import { pool, withTransaction } from "../db/pool.js";
import { wsHub } from "../realtime/ws-hub.js";
import { getAuctionDtoById } from "./auction-engine.service.js";
import { getPlatformSettings } from "./settings.service.js";

/**
 * SQL que coloca uma disputa agendada no ar (mesma regra do botão "Iniciar" do admin):
 * contagem longa (tempo na loja) e prazo da trava contado depois dela.
 */
export const START_AUCTION_SET_SQL = `
  status = 'live',
  time_tbd = FALSE,
  queue_position = NULL,
  starts_at = NOW(),
  ends_at = NOW() + make_interval(secs => COALESCE(opening_seconds, GREATEST(timer_seconds, 60))),
  deadline_at = CASE
    WHEN max_duration_seconds IS NOT NULL AND max_duration_seconds > 0
      THEN NOW() + make_interval(secs => COALESCE(opening_seconds, GREATEST(timer_seconds, 60)))
           + make_interval(secs => max_duration_seconds)
    ELSE deadline_at
  END`;

/** Próximo número da fila (fim da fila). */
export async function nextQueuePosition(runner: Pick<pg.Pool, "query"> | pg.PoolClient): Promise<number> {
  const r = await runner.query(`SELECT nextval('auction_queue_seq') AS n`);
  return Number(r.rows[0].n);
}

/**
 * Preenche as vagas ao vivo com a fila. Roda a cada poucos segundos; seguro com
 * várias instâncias (trava de banco) e nunca coloca no ar:
 *  - produto inativo, arquivado ou sem estoque;
 *  - dois leilões do mesmo produto ao mesmo tempo.
 * Retorna os IDs que entraram no ar.
 */
export async function fillLiveSlotsFromQueue(): Promise<string[]> {
  const settings = await getPlatformSettings();
  const max = Number(settings.max_live_auctions || 0);
  if (!settings.queue_enabled || max <= 0) return [];

  const started = await withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('lances:auction_queue'))`);
    const liveRes = await client.query(`SELECT COUNT(*)::int AS n FROM auctions WHERE status = 'live'`);
    let free = max - Number(liveRes.rows[0].n);
    const ids: string[] = [];
    while (free > 0) {
      const next = await client.query(
        `SELECT a.id
         FROM auctions a
         JOIN products p ON p.id = a.product_id
         WHERE a.status = 'scheduled'
           AND a.queue_position IS NOT NULL
           AND p.active = TRUE
           AND p.archived_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM auctions l WHERE l.product_id = a.product_id AND l.status = 'live'
           )
         ORDER BY a.queue_position ASC
         LIMIT 1
         FOR UPDATE OF a SKIP LOCKED`
      );
      if (next.rowCount === 0) break;
      const id = String(next.rows[0].id);
      await client.query(`UPDATE auctions SET ${START_AUCTION_SET_SQL} WHERE id = $1 AND status = 'scheduled'`, [id]);
      ids.push(id);
      free -= 1;
    }
    return ids;
  });

  for (const id of started) {
    const dto = await getAuctionDtoById(id);
    if (dto) wsHub.broadcastAuctionUpdate(dto);
    await writeAuditLog({
      actorUserId: null,
      action: "auction.queue_started",
      targetType: "auction",
      targetId: id,
      metadata: { maxLive: max },
    }).catch(() => undefined);
  }
  return started;
}

/** Itens da fila, na ordem em que vão entrar no ar. */
export async function listQueue() {
  const r = await pool.query(
    `SELECT a.id, a.queue_position, a.auto_requeue, a.opening_seconds, a.max_duration_seconds,
            a.revenue_multiplier, a.target_revenue_cents, a.timer_seconds,
            p.id AS product_id, p.name AS product_name, p.stock, p.active, p.archived_at,
            p.retail_price_cents, p.images
     FROM auctions a
     JOIN products p ON p.id = a.product_id
     WHERE a.status = 'scheduled' AND a.queue_position IS NOT NULL
     ORDER BY a.queue_position ASC
     LIMIT 200`
  );
  return r.rows.map((row) => {
    // Sem estoque não bloqueia: a disputa arrecada e o produto é comprado depois.
    const blocked = !row.active || row.archived_at ? "Produto fora da loja" : null;
    return {
      auctionId: String(row.id),
      position: Number(row.queue_position),
      autoRequeue: Boolean(row.auto_requeue),
      openingSeconds: row.opening_seconds === null ? null : Number(row.opening_seconds),
      maxDurationSeconds: row.max_duration_seconds === null ? null : Number(row.max_duration_seconds),
      revenueMultiplier: Number(row.revenue_multiplier),
      targetRevenueCents: Number(row.target_revenue_cents || 0),
      timerSeconds: Number(row.timer_seconds),
      product: {
        id: String(row.product_id),
        name: String(row.product_name),
        stock: Number(row.stock),
        retailPriceCents: Number(row.retail_price_cents),
        image: Array.isArray(row.images) && row.images.length ? String(row.images[0]) : null,
      },
      blockedReason: blocked,
    };
  });
}

/** Cria uma nova disputa igual a outra (mesmo produto e configuração), na fila ou só agendada. */
export async function repeatAuction(auctionId: string, addToQueue: boolean): Promise<string> {
  const src = await pool.query(
    `SELECT a.*, p.archived_at FROM auctions a JOIN products p ON p.id = a.product_id WHERE a.id = $1`,
    [auctionId]
  );
  const a = src.rows[0];
  if (!a) throw Object.assign(new Error("Disputa não encontrada"), { statusCode: 404 });
  if (a.archived_at) throw Object.assign(new Error("O produto desta disputa foi excluído"), { statusCode: 409 });
  const queuePos = addToQueue ? await nextQueuePosition(pool) : null;
  const ins = await pool.query(
    `INSERT INTO auctions (
       product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens, time_tbd,
       opening_seconds, auto_extend_enabled, revenue_multiplier, target_revenue_cents,
       max_duration_seconds, auto_reset_on_fail, guard_extension_seconds, auto_requeue, queue_position
     ) VALUES ($1, 'scheduled', $2, $3, $4, TRUE, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      a.product_id,
      a.timer_seconds,
      a.bid_increment_cents,
      a.bid_cost_tokens,
      a.opening_seconds ?? null,
      // Trava de meta sempre ligada (mesmo repetindo uma disputa antiga criada sem ela).
      true,
      a.revenue_multiplier,
      a.target_revenue_cents,
      a.max_duration_seconds ?? null,
      a.auto_reset_on_fail,
      a.guard_extension_seconds ?? 600,
      a.auto_requeue,
      queuePos,
    ]
  );
  return String(ins.rows[0].id);
}

/**
 * Criação rápida (usada pelo bot do Telegram): padrões do painel — cronômetro 15s,
 * lance R$ 0,01, trava ligada, janela extra 10 min, prazo da trava sem limite.
 */
export async function createQuickAuction(input: {
  productId: string;
  openingSeconds: number | null;
  revenueMultiplier: number;
  mode: "now" | "queue" | "queue_requeue";
}): Promise<string> {
  const queuePos = input.mode === "now" ? null : await nextQueuePosition(pool);
  const ins = await pool.query(
    `INSERT INTO auctions (
       product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens, time_tbd,
       opening_seconds, auto_extend_enabled, revenue_multiplier, target_revenue_cents,
       max_duration_seconds, auto_reset_on_fail, guard_extension_seconds, auto_requeue, queue_position
     ) VALUES ($1, 'scheduled', 15, 1, 1, TRUE, $2, TRUE, $3, 0, NULL, TRUE, 600, $4, $5)
     RETURNING id`,
    [input.productId, input.openingSeconds, input.revenueMultiplier, input.mode === "queue_requeue", queuePos]
  );
  const id = String(ins.rows[0].id);
  if (input.mode === "now") {
    await pool.query(`UPDATE auctions SET ${START_AUCTION_SET_SQL} WHERE id = $1`, [id]);
    const dto = await getAuctionDtoById(id);
    if (dto) wsHub.broadcastAuctionUpdate(dto);
  }
  return id;
}
