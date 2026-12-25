import crypto from "node:crypto";
import type { AuctionDto, BidDto, TokenBalances } from "@lances/shared";
import type pg from "pg";
import { isPgUniqueViolation } from "../core/errors.js";
import { pool, withTransaction } from "../db/pool.js";
import { wsHub } from "../realtime/ws-hub.js";
import { isAuctionTargetReached } from "./auction-meta.js";
import { AUCTION_SELECT_SQL, mapAuctionRow, mapBidRow } from "./mappers.js";
import { getPlatformSettings } from "./settings.service.js";

export class AuctionError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code?: string
  ) {
    super(message);
  }
}

export async function getAuctionDtoById(
  auctionId: string,
  client?: pg.PoolClient
): Promise<AuctionDto | null> {
  const runner = client || pool;
  const res = await runner.query(`${AUCTION_SELECT_SQL} WHERE a.id = $1`, [
    auctionId,
  ]);
  if (res.rowCount === 0) return null;
  return mapAuctionRow(res.rows[0]);
}

export interface PlaceBidResult {
  auction: AuctionDto;
  bid: BidDto;
  tokens: TokenBalances;
}

async function decrementFifoPaidToken(
  client: pg.PoolClient,
  userId: string,
  qty: number
) {
  let remaining = qty;
  const payments = await client.query(
    `SELECT id, paid_tokens_remaining
     FROM payments
     WHERE user_id = $1
       AND kind = 'token_package'
       AND status = 'paid'
       AND paid_tokens_remaining > 0
     ORDER BY paid_at ASC NULLS LAST, created_at ASC
     FOR UPDATE`,
    [userId]
  );

  for (const row of payments.rows) {
    if (remaining <= 0) break;
    const avail = Number(row.paid_tokens_remaining);
    const take = Math.min(avail, remaining);
    await client.query(
      `UPDATE payments SET paid_tokens_remaining = paid_tokens_remaining - $1 WHERE id = $2`,
      [take, row.id]
    );
    remaining -= take;
  }
}

/**
 * Bônus de pacote consumido em lance: baixa FIFO em `payments.bonus_tokens_remaining`.
 * Sem isso o reembolso CDC retiraria bônus vindos de outra origem
 * (Loja de Recompra, indicação, vídeo).
 */
async function decrementFifoBonusToken(
  client: pg.PoolClient,
  userId: string,
  qty: number
) {
  let remaining = qty;
  const payments = await client.query(
    `SELECT id, bonus_tokens_remaining
     FROM payments
     WHERE user_id = $1
       AND kind = 'token_package'
       AND status = 'paid'
       AND bonus_tokens_remaining > 0
     ORDER BY paid_at ASC NULLS LAST, created_at ASC
     FOR UPDATE`,
    [userId]
  );

  for (const row of payments.rows) {
    if (remaining <= 0) break;
    const take = Math.min(Number(row.bonus_tokens_remaining), remaining);
    await client.query(
      `UPDATE payments SET bonus_tokens_remaining = bonus_tokens_remaining - $1 WHERE id = $2`,
      [take, row.id]
    );
    remaining -= take;
  }
}

async function replayBidByIdempotencyKey(
  auctionId: string,
  userId: string,
  idempotencyKey: string
): Promise<PlaceBidResult | null> {
  const existingBid = await pool.query(
    `SELECT b.*, u.username, u.name, u.state
     FROM bids b
     JOIN users u ON u.id = b.user_id
     WHERE b.idempotency_key = $1 AND b.user_id = $2`,
    [idempotencyKey, userId]
  );
  if (!existingBid.rowCount || existingBid.rowCount === 0) return null;
  if (String(existingBid.rows[0].auction_id) !== auctionId) {
    throw new AuctionError(
      409,
      "Esta chave de lance já foi usada em outra disputa. Recarregue a página e tente novamente.",
      "IDEMPOTENCY_KEY_REUSED"
    );
  }

  const auction = await getAuctionDtoById(auctionId);
  const userRes = await pool.query(
    "SELECT paid_tokens, bonus_tokens, courtesy_tokens, rebuy_points FROM users WHERE id = $1",
    [userId]
  );
  if (!auction || userRes.rowCount === 0) return null;
  const u = userRes.rows[0];
  const paid = Number(u.paid_tokens);
  const bonus = Number(u.bonus_tokens);
  const courtesy = Number(u.courtesy_tokens);
  return {
    auction,
    bid: mapBidRow(existingBid.rows[0]),
    tokens: {
      total: paid + bonus + courtesy,
      paid,
      bonus,
      courtesy,
      rebuy: Number(u.rebuy_points),
    },
  };
}

/**
 * Colocação de lance atômica com:
 * 1. Ordem determinística de locks (`auctions` -> `users`) para evitar deadlocks.
 * 2. Idempotência em dupla camada (fast-path + captura 23505 no commit).
 * 3. Constraint física UNIQUE (auction_id, price_cents) impedindo dois lances no mesmo centavo.
 * 4. Janela de graça de 3s após ends_at.
 * 5. Barreira `pixVerified` configurável via `platform_settings`.
 */
export async function placeBid(input: {
  auctionId: string;
  userId: string;
  idempotencyKey: string;
  source: "manual" | "auto";
}): Promise<PlaceBidResult> {
  // Layer 1 fast-path idempotency check
  const fastReplay = await replayBidByIdempotencyKey(
    input.auctionId,
    input.userId,
    input.idempotencyKey
  );
  if (fastReplay) return fastReplay;

  try {
    const result = await withTransaction(async (client) => {
      const settings = await getPlatformSettings(client);

      // Lock 1: Auction row (always first)
      const auctionRes = await client.query(
        `SELECT *, NOW() AS db_now FROM auctions WHERE id = $1 FOR UPDATE`,
        [input.auctionId]
      );
      if (auctionRes.rowCount === 0) {
        throw new AuctionError(404, "Disputa não encontrada");
      }
      const auctionRow = auctionRes.rows[0];

      if (auctionRow.status !== "live") {
        throw new AuctionError(409, "Esta disputa não está ao vivo no momento");
      }

      const dbNowMs = new Date(String(auctionRow.db_now)).getTime();
      const endsAtMs = auctionRow.ends_at
        ? new Date(String(auctionRow.ends_at)).getTime()
        : 0;
      if (endsAtMs && dbNowMs > endsAtMs + 3000) {
        throw new AuctionError(409, "Tempo esgotado! Conferindo o arremate.");
      }

      if (auctionRow.last_bidder_id === input.userId) {
        throw new AuctionError(409, "Você já está na frente!");
      }

      // Lock 2: User row (always second)
      const userRes = await client.query(
        `SELECT * FROM users WHERE id = $1 FOR UPDATE`,
        [input.userId]
      );
      if (userRes.rowCount === 0) {
        throw new AuctionError(404, "Usuário não encontrado");
      }
      const user = userRes.rows[0];

      if (user.is_blocked) {
        throw new AuctionError(403, "Sua conta está temporariamente bloqueada");
      }

      if (
        user.self_excluded_until &&
        new Date(String(user.self_excluded_until)).getTime() > dbNowMs
      ) {
        throw new AuctionError(
          403,
          "Sua conta está em pausa de participação responsável.",
          "SELF_EXCLUDED"
        );
      }

      if (
        settings.require_pix_verified_for_live_bid &&
        !user.cpf_verified &&
        !user.allow_courtesy
      ) {
        throw new AuctionError(
          403,
          "Faça sua primeira recarga via PIX para validar seu CPF e entrar nas disputas.",
          "PIX_VERIFICATION_REQUIRED"
        );
      }

      const cost = Number(auctionRow.bid_cost_tokens || 1);
      let paid = Number(user.paid_tokens);
      let bonus = Number(user.bonus_tokens);
      let courtesy = Number(user.courtesy_tokens);
      const rebuy = Number(user.rebuy_points);

      if (paid + bonus + courtesy < cost) {
        throw new AuctionError(
          402,
          "Você não tem lances suficientes. Adquira um pacote para continuar!",
          "INSUFFICIENT_TOKENS"
        );
      }

      // Configurable consumption order (`paid_first` vs `bonus_first`)
      let bucket: "paid" | "bonus" | "courtesy" = "paid";
      let paidSpent = 0;
      let bonusSpent = 0;
      let courtesySpent = 0;

      const consumeBucket = (order: ("paid" | "bonus" | "courtesy")[]) => {
        let remaining = cost;
        let firstUsed: "paid" | "bonus" | "courtesy" | null = null;
        for (const b of order) {
          if (remaining <= 0) break;
          if (b === "paid" && paid > 0) {
            const take = Math.min(paid, remaining);
            paid -= take;
            paidSpent += take;
            remaining -= take;
            if (!firstUsed) firstUsed = "paid";
          } else if (b === "bonus" && bonus > 0) {
            const take = Math.min(bonus, remaining);
            bonus -= take;
            bonusSpent += take;
            remaining -= take;
            if (!firstUsed) firstUsed = "bonus";
          } else if (b === "courtesy" && courtesy > 0) {
            const take = Math.min(courtesy, remaining);
            courtesy -= take;
            courtesySpent += take;
            remaining -= take;
            if (!firstUsed) firstUsed = "courtesy";
          }
        }
        return firstUsed || "paid";
      };

      bucket = consumeBucket(
        settings.bid_consumption_order === "bonus_first"
          ? ["bonus", "paid", "courtesy"]
          : ["paid", "bonus", "courtesy"]
      );

      await client.query(
        `UPDATE users
         SET paid_tokens = $1, bonus_tokens = $2, courtesy_tokens = $3
         WHERE id = $4`,
        [paid, bonus, courtesy, input.userId]
      );

      if (paidSpent > 0) {
        await decrementFifoPaidToken(client, input.userId, paidSpent);
      }
      if (bonusSpent > 0) {
        await decrementFifoBonusToken(client, input.userId, bonusSpent);
      }

      const newPriceCents =
        Number(auctionRow.price_cents) + Number(auctionRow.bid_increment_cents);
      const timerSeconds = Number(auctionRow.timer_seconds || 15);

      await client.query(
        `UPDATE auctions
         SET price_cents = $1,
             bid_count = bid_count + 1,
             last_bidder_id = $2,
             -- Durante a contagem inicial longa o lance não encurta o tempo;
             -- na reta final ele volta o cronômetro para timer_seconds.
             ends_at = GREATEST(ends_at, NOW() + make_interval(secs => $3))
         WHERE id = $4`,
        [newPriceCents, input.userId, timerSeconds, input.auctionId]
      );

      const bidInsert = await client.query(
        `INSERT INTO bids (
           auction_id, user_id, price_cents, token_bucket, source, idempotency_key,
           paid_spent, bonus_spent, courtesy_spent
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          input.auctionId,
          input.userId,
          newPriceCents,
          bucket,
          input.source,
          input.idempotencyKey,
          paidSpent,
          bonusSpent,
          courtesySpent,
        ]
      );

      // Meta atingida por lances pagos reais: desliga imediatamente a trava/bot
      // sem encerrar a disputa — pessoas reais continuam disputando livremente acima da meta.
      // Lances de contas influenciadoras (lances concedidos pelo admin) não contam.
      if (paidSpent > 0 && !user.is_influencer && Boolean(auctionRow.auto_extend_enabled)) {
        const prodRes = await client.query(
          `SELECT retail_price_cents FROM products WHERE id = $1`,
          [auctionRow.product_id]
        );
        // Mesma regra de meta da trava e do encerramento (auction-meta.ts).
        const meta = await isAuctionTargetReached(client, {
          ...auctionRow,
          id: input.auctionId,
          retail_price_cents: prodRes.rows[0]?.retail_price_cents,
        });
        if (meta.reached) {
          await client.query(
            `UPDATE auctions SET auto_extend_enabled = FALSE WHERE id = $1`,
            [input.auctionId]
          );
        }
      }

      const updatedAuction = await getAuctionDtoById(input.auctionId, client);
      if (!updatedAuction) {
        throw new AuctionError(500, "Erro ao atualizar disputa");
      }

      const bidDto: BidDto = mapBidRow({
        ...bidInsert.rows[0],
        username: user.username,
        name: user.name,
        state: user.state,
      });

      return {
        auction: updatedAuction,
        bid: bidDto,
        tokens: {
          total: paid + bonus + courtesy,
          paid,
          bonus,
          courtesy,
          rebuy,
        },
      };
    });

    if (input.source === "auto") {
      wsHub.recordActiveAccount(input.auctionId, result.bid.username);
    }
    wsHub.broadcastAuctionUpdate(result.auction, result.bid);
    return result;
  } catch (err) {
    const uniq = isPgUniqueViolation(err);
    if (uniq.isUnique) {
      if (uniq.constraint?.includes("idem")) {
        const replay = await replayBidByIdempotencyKey(
          input.auctionId,
          input.userId,
          input.idempotencyKey
        );
        if (replay) return replay;
      }
      throw new AuctionError(
        409,
        "Outro participante enviou um lance no mesmo instante. Tente novamente!"
      );
    }
    throw err;
  }
}

let tickRunning = false;
const autobidTargetCache = new Map<string, number>();

function toMs(v: unknown): number {
  return v instanceof Date ? v.getTime() : new Date(String(v)).getTime();
}

/**
 * Sorteia o momento de disparo do lance automático (com jitter em ms),
 * evitando o padrão mecânico fixo em 3s.
 * - 65%: 1,4s – 3,6s restantes
 * - 25%: 3,6s – 5,0s restantes
 * - 10%: 0,8s – 1,4s restantes
 */
export function sampleAutoBidRemainingMs(): number {
  const r = Math.random();
  if (r < 0.65) return 1400 + Math.floor(Math.random() * 2201);
  if (r < 0.9) return 3601 + Math.floor(Math.random() * 1400);
  return 800 + Math.floor(Math.random() * 600);
}

function getAutoBidTargetMs(auctionId: string, userId: string, endsAtMs: number): number {
  const key = `${auctionId}:${userId}:${endsAtMs}`;
  const cached = autobidTargetCache.get(key);
  if (cached !== undefined) return cached;
  if (autobidTargetCache.size > 500) {
    autobidTargetCache.clear();
  }
  const chosen = sampleAutoBidRemainingMs();
  autobidTargetCache.set(key, chosen);
  return chosen;
}

async function processAutoBids() {
  const candidates = await pool.query(
    `SELECT ab.auction_id, ab.user_id, ab.max_bids, ab.used_bids, a.ends_at, NOW() AS db_now
     FROM autobids ab
     JOIN auctions a ON a.id = ab.auction_id
     JOIN users u ON u.id = ab.user_id
     WHERE ab.active = TRUE
       AND ab.used_bids < ab.max_bids
       AND a.status = 'live'
       AND a.ends_at IS NOT NULL
       AND a.ends_at <= NOW() + INTERVAL '5.5 seconds'
       AND a.ends_at + INTERVAL '3 seconds' >= NOW()
       AND (a.last_bidder_id IS DISTINCT FROM ab.user_id)
       AND u.is_blocked = FALSE
       AND (u.self_excluded_until IS NULL OR u.self_excluded_until <= NOW())
       AND (u.paid_tokens + u.bonus_tokens + u.courtesy_tokens) >= a.bid_cost_tokens
     ORDER BY ab.updated_at ASC
     LIMIT 10`
  );

  for (const row of candidates.rows) {
    const auctionId = String(row.auction_id);
    const userId = String(row.user_id);
    const endsAtMs = toMs(row.ends_at);
    const dbNowMs = toMs(row.db_now);
    const remainingMs = endsAtMs - dbNowMs;
    const targetMs = getAutoBidTargetMs(auctionId, userId, endsAtMs);

    if (remainingMs > targetMs) {
      continue;
    }

    try {
      const idemKey = `auto:${auctionId}:${userId}:${Date.now()}:${crypto
        .randomBytes(3)
        .toString("hex")}`;
      await placeBid({
        auctionId,
        userId,
        idempotencyKey: idemKey,
        source: "auto",
      });
      await pool.query(
        `UPDATE autobids
         SET used_bids = used_bids + 1,
             active = (used_bids + 1 < max_bids),
             updated_at = NOW()
         WHERE auction_id = $1 AND user_id = $2`,
        [auctionId, userId]
      );
      autobidTargetCache.delete(`${auctionId}:${userId}:${endsAtMs}`);
    } catch {
      // ignore race conditions when another bidder beats the auto-bid
    }
  }
}

/** Leilões cujo encerramento falhou: esperam antes de tentar de novo (evita loop de erro a cada 500ms). */
const finalizeBackoff = new Map<string, { failures: number; retryAt: number }>();
const FINALIZE_BACKOFF_MAX_MS = 5 * 60_000;

export async function finalizeExpiredAuctions(targetAuctionId?: string) {
  const expired = targetAuctionId
    ? await pool.query(
      `SELECT id FROM auctions
         WHERE id = $1 AND status = 'live' AND ends_at IS NOT NULL AND ends_at + INTERVAL '3 seconds' < NOW()`,
      [targetAuctionId]
    )
    : await pool.query(
      `SELECT id FROM auctions
         WHERE status = 'live' AND ends_at IS NOT NULL AND ends_at + INTERVAL '3 seconds' < NOW()`
    );

  for (const row of expired.rows) {
    const auctionId = String(row.id);
    const backoff = finalizeBackoff.get(auctionId);
    if (!targetAuctionId && backoff && backoff.retryAt > Date.now()) continue;

    // Um leilão com erro não pode travar o encerramento dos outros.
    try {
      await finalizeAuction(auctionId);
      finalizeBackoff.delete(auctionId);
    } catch (err) {
      const failures = (backoff?.failures || 0) + 1;
      const waitMs = Math.min(FINALIZE_BACKOFF_MAX_MS, 1000 * 2 ** Math.min(failures, 12));
      finalizeBackoff.set(auctionId, { failures, retryAt: Date.now() + waitMs });
      console.error(
        `[engine] falha ao encerrar disputa ${auctionId} (tentativa ${failures}, nova tentativa em ${Math.round(waitMs / 1000)}s):`,
        err
      );
    }
  }
}

export async function finishAuctionNow(auctionId: string): Promise<AuctionDto | null> {
  return finalizeAuction(auctionId, { force: true });
}

async function finalizeAuction(
  auctionId: string,
  opts?: { force?: boolean }
): Promise<AuctionDto | null> {
  {
    let heldBelowTarget = false;
    const finalized = await withTransaction(async (client) => {
      const lockRes = await client.query(
        `SELECT a.*, p.always_on, p.stock, p.name AS product_name, p.retail_price_cents
         FROM auctions a
         JOIN products p ON p.id = a.product_id
         WHERE a.id = $1
         FOR UPDATE OF a`,
        [auctionId]
      );
      if (lockRes.rowCount === 0) return null;
      const a = lockRes.rows[0];
      if (a.status !== "live") return null;

      if (!opts?.force) {
        // Re-validate grace deadline INSIDE lock to beat last-ms bids
        const checkRes = await client.query(
          `SELECT (ends_at + INTERVAL '3 seconds' < NOW()) AS is_done FROM auctions WHERE id = $1`,
          [auctionId]
        );
        if (!checkRes.rows[0]?.is_done) return null;
      }

      const winnerId = a.last_bidder_id ? String(a.last_bidder_id) : null;
      let isInternalWinner = false;
      let isInfluencerWinner = false;
      let isSimulatedInfluencerWin = false;
      if (winnerId) {
        const wRes = await client.query(
          `SELECT email, is_influencer, allow_real_prize FROM users WHERE id = $1`,
          [winnerId]
        );
        isInternalWinner = String(wRes.rows[0]?.email || "").endsWith("@sys.internal");
        isInfluencerWinner = !isInternalWinner && Boolean(wRes.rows[0]?.is_influencer);
        if (isInfluencerWinner) {
          // Qualquer vitória de conta influenciador gera apenas registro manual (sem consumo de estoque
          // nem envio físico real), a menos que `allow_real_prize = TRUE` esteja liberado no banco.
          isSimulatedInfluencerWin = !Boolean(wRes.rows[0]?.allow_real_prize);
        }
      }
      const hasRealWinner = Boolean(winnerId) && !isInternalWinner;
      const shouldConsumeStock = hasRealWinner && !isSimulatedInfluencerWin;

      // REGRA ABSOLUTA: ninguém leva produto de verdade abaixo da meta — nem com atraso do servidor,
      // reinício da API, trava desligada pelo admin ou encerramento forçado. Vale para cliente e para
      // influenciador com prêmio real liberado. Só a vitória de gravação do influenciador (registro
      // manual, sem estoque nem envio) fica fora.
      if (hasRealWinner && !isSimulatedInfluencerWin) {
        const meta = await isAuctionTargetReached(client, a);
        if (!meta.reached) {
          if (opts?.force) {
            throw new AuctionError(
              409,
              "A meta desta disputa ainda não foi batida, então ela não pode terminar com vencedor. Para tirar do ar, use Cancelar.",
              "TARGET_NOT_REACHED"
            );
          }
          // Religa a trava e devolve alguns segundos ao relógio: a trava cobre o lance em seguida.
          await client.query(
            `UPDATE auctions
             SET auto_extend_enabled = TRUE,
                 ends_at = NOW() + INTERVAL '2 seconds'
             WHERE id = $1`,
            [auctionId]
          );
          console.warn(
            `[engine] disputa ${auctionId} chegou ao fim abaixo da meta (R$ ${(meta.revenueCents / 100).toFixed(2)} de R$ ${(meta.targetCents / 100).toFixed(2)}): encerramento bloqueado, trava religada.`
          );
          heldBelowTarget = true;
          return getAuctionDtoById(auctionId, client);
        }
      }

      await client.query(
        `UPDATE auctions
         SET status = 'finished',
             finished_at = NOW(),
             winner_id = $1
         WHERE id = $2`,
        [winnerId, auctionId]
      );

      // Disputa com vencedor real: nenhum outro participante recebe pontos de recompra,
      // lances ou reembolso. Perfis @sys.internal não geram envio nem consomem estoque.
      // Contas influenciador (allow_real_prize = FALSE) geram apenas registro manual para validação
      // do admin, sem consumir estoque físico e sem entrar nas métricas reais de envio.
      if (hasRealWinner && winnerId) {
        const addrRes = await client.query(
          `SELECT cep, street, number, complement, district, city, state
           FROM user_addresses WHERE user_id = $1`,
          [winnerId]
        );
        const addrSnapshot = addrRes.rowCount ? addrRes.rows[0] : null;
        if (isSimulatedInfluencerWin) {
          await client.query(
            `INSERT INTO shipments (
               auction_id, source, product_id, user_id, status, address_snapshot,
               is_manual, manual_final_price_cents, manual_notes, won_at, prize_retail_cents
             )
             VALUES ($1, 'auction_win', $2, $3, 'preparing', $4, TRUE, $5, $6, NOW(), $7)
             ON CONFLICT (auction_id) DO NOTHING`,
            [
              auctionId,
              a.product_id,
              winnerId,
              addrSnapshot ? JSON.stringify(addrSnapshot) : null,
              Number(a.price_cents || 0),
              "Vitória em disputa com conta influenciador (sem consumo de estoque / envio físico real — validar com admin)",
              Number(a.retail_price_cents || 0),
            ]
          );
        } else {
          // Guarda o preço de loja do momento do arremate (base do prêmio em dinheiro).
          await client.query(
            `INSERT INTO shipments (auction_id, source, product_id, user_id, status, address_snapshot, prize_retail_cents)
             VALUES ($1, 'auction_win', $2, $3, 'awaiting_payment', $4, $5)
             ON CONFLICT (auction_id) DO NOTHING`,
            [
              auctionId,
              a.product_id,
              winnerId,
              addrSnapshot ? JSON.stringify(addrSnapshot) : null,
              Number(a.retail_price_cents || 0),
            ]
          );
        }
      }

      // O arremate real consome 1 unidade do estoque; o leilão fixo só recomeça se ainda houver.
      let stockLeft = Number(a.stock);
      if (shouldConsumeStock) {
        const stockRes = await client.query(
          `UPDATE products SET stock = stock - 1
           WHERE id = $1 AND stock > 0
           RETURNING stock`,
          [a.product_id]
        );
        stockLeft = stockRes.rowCount ? Number(stockRes.rows[0].stock) : 0;
        if (stockRes.rowCount) {
          // A entrega "segura" esta unidade: se o ganhador não pagar no prazo, ela volta ao estoque.
          await client.query(`UPDATE shipments SET stock_reserved = TRUE WHERE auction_id = $1`, [auctionId]);
        }
      }

      // Nova rodada com a mesma configuração:
      //  - leilão fixo com estoque; ou
      //  - "voltar para a fila" marcado e sem vencedor real.
      const requeue = Boolean(a.auto_requeue);
      const shouldReturnToQueue = requeue || Boolean(a.always_on);
      // Sem vencedor real não sai produto nenhum: volta para a fila mesmo sem estoque
      // (o produto pode ser comprado depois de arrecadar).
      if ((a.always_on && stockLeft > 0) || (requeue && !hasRealWinner)) {
        await client.query(
          `INSERT INTO auctions (
             product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens, time_tbd,
             opening_seconds, auto_extend_enabled, revenue_multiplier, target_revenue_cents,
             max_duration_seconds, auto_reset_on_fail, guard_extension_seconds, auto_requeue, queue_position
           ) VALUES ($1, 'scheduled', $2, $3, $4, TRUE, $5, $6, $7, $8, $9, $10, $11, $12,
                     CASE WHEN $13 THEN nextval('auction_queue_seq') ELSE NULL END)`,
          [
            a.product_id,
            a.timer_seconds,
            a.bid_increment_cents,
            a.bid_cost_tokens,
            a.opening_seconds ?? null,
            // Rodada nova SEMPRE nasce com a trava ligada (a anterior pode ter desligado ao bater a meta).
            true,
            a.revenue_multiplier,
            a.target_revenue_cents,
            a.max_duration_seconds ?? null,
            a.auto_reset_on_fail,
            a.guard_extension_seconds ?? 600,
            requeue,
            shouldReturnToQueue,
          ]
        );
      }

      await client.query(
        `UPDATE autobids SET active = FALSE, updated_at = NOW() WHERE auction_id = $1`,
        [auctionId]
      );

      return getAuctionDtoById(auctionId, client);
    });

    if (finalized && heldBelowTarget) {
      wsHub.broadcastAuctionUpdate(finalized);
      return null;
    }
    if (finalized) {
      wsHub.clearActiveAccounts(auctionId);
      wsHub.broadcastAuctionUpdate(finalized);
    }
    return finalized;
  }
}

export function startAuctionEngine() {
  const interval = setInterval(async () => {
    if (tickRunning) return;
    tickRunning = true;
    try {
      await processAutoBids();
      await finalizeExpiredAuctions();
    } catch (err) {
      console.error("[engine] tick error:", err);
    } finally {
      tickRunning = false;
    }
  }, 500);

  return () => clearInterval(interval);
}
