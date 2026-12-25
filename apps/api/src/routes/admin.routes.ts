import crypto from "node:crypto";
import {
  adminAdjustRebuyPointsSchema,
  adminAuctionControlSchema,
  adminCreateAffiliateSchema,
  adminCreateInfluencerSchema,
  adminCreateManualWinSchema,
  adminCreatePackageSchema,
  adminCreateReviewSchema,
  adminSetReferrerSchema,
  adminModerateContentSchema,
  adminProcessPayoutSchema,
  adminTotpConfirmSchema,
  adminUpdateInfluencerSchema,
  adminUpdatePackageSchema,
  adminUpdateSettingsSchema,
  createAuctionSchema,
  formatBrlFromCents,
  queueReorderSchema,
  repeatAuctionSchema,
  createProductSchema,
  setAuctionProofVideoSchema,
  grantCourtesySchema,
  slugify,
  updateProductSchema,
  updateShipmentSchema,
} from "@lances/shared";
import type { ProviderBalanceDto } from "@lances/shared";
import { Router } from "express";
import QRCode from "qrcode";
import { config } from "../config.js";
import { writeAuditLog } from "../core/audit.js";
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
} from "../core/totp.js";
import { pool, withTransaction } from "../db/pool.js";
import { gatewayRegistry } from "../gateways/gateway.registry.js";
import { requireAdmin } from "../middleware/auth.js";
import { wsHub } from "../realtime/ws-hub.js";
import { AuctionError, finishAuctionNow, getAuctionDtoById } from "../services/auction-engine.service.js";
import { getPayoutBlockReason, REDEMPTION_CONSUMING_STATUSES } from "../services/commission.service.js";
import { cpfFingerprint } from "../core/public-id.js";
import { fillLiveSlotsFromQueue, listQueue, nextQueuePosition, repeatAuction } from "../services/auction-queue.service.js";
import { createTelegramLinkCode, getTelegramStatus, unlinkTelegram } from "../services/telegram.service.js";
import { collectIntegrityFindings } from "../services/integrity.service.js";
import {
  buildUsernameFromName,
  consumeTotpCode,
  hashPassword,
  mapUserRow,
  verifyPassword,
} from "../services/auth.service.js";
import {
  AUCTION_SELECT_SQL,
  mapAdminAuctionRow,
  mapBidRow,
  mapPackageRow,
  mapPaymentRow,
  mapProductRow,
  mapShipmentRow,
} from "../services/mappers.js";
import {
  PaymentError,
  confirmPaymentPaid,
  dispatchRedemptionPayout,
  getPaymentById,
  syncChargeFromProvider,
} from "../services/payment.service.js";
import {
  getPlatformSettings,
  updatePlatformSettings,
} from "../services/settings.service.js";
import {
  getReadyUpload,
  publishPrivateUpload,
  signedViewUrl,
  unpublishUpload,
} from "../services/media.service.js";

/**
 * Painel Administrativo (9 módulos operacionais).
 * REGRA DE SEGURANÇA (CRM-SaaS ADR 010): NENHUMA rota aqui cria ou promove admin.
 */
export const adminRouter = Router();

adminRouter.use(requireAdmin);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Paginação das listas do painel: nunca devolve mais que `maxSize` linhas. */
function readPaging(query: Record<string, unknown>, defSize = 25, maxSize = 100) {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const pageSize = Math.min(maxSize, Math.max(5, Math.floor(Number(query.pageSize) || defSize)));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

/** Termo de busca para ILIKE, com % e _ escapados. */
function readSearch(q: unknown): string | null {
  const s = typeof q === "string" ? q.trim().slice(0, 80) : "";
  return s ? `%${s.replace(/[\\%_]/g, (c) => "\\" + c)}%` : null;
}

/** Erro de regra de negócio dentro de transação (vira resposta HTTP). */
class AdminRuleError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function sendRuleError(res: import("express").Response, err: unknown): boolean {
  if (err instanceof AdminRuleError) {
    res.status(err.status).json({ error: err.message });
    return true;
  }
  return false;
}

/**
 * O revshare de um afiliado/influenciador nunca passa do teto que o próprio admin definiu em
 * Configurações (`revshare_max_pct`). Devolve a mensagem de erro, ou null se está dentro do teto.
 */
async function revshareCapError(
  revshareBps: number,
  client?: import("pg").PoolClient
): Promise<string | null> {
  const { revshare_max_pct: capPct } = await getPlatformSettings(client);
  const cap = Math.max(0, Math.min(80, Number(capPct) || 0));
  if (revshareBps > cap * 100) {
    const asked = (revshareBps / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
    return `O revshare de ${asked}% passa do teto de ${cap}% definido em Configurações. Para dar mais, aumente o teto lá antes.`;
  }
  return null;
}

/**
 * Conferência automática do dinheiro: o que precisa de atenção agora (calculado na hora) e os
 * últimos avisos já mandados ao Telegram.
 */
adminRouter.get("/integrity", async (_req, res) => {
  const [findings, history] = await Promise.all([
    collectIntegrityFindings(),
    pool.query(
      `SELECT alert_key, kind, message, created_at FROM integrity_alerts
       ORDER BY created_at DESC LIMIT 30`
    ),
  ]);
  res.json({
    findings: findings.map((f) => ({ key: f.key, kind: f.kind, title: f.title, text: f.text })),
    history: history.rows.map((r) => ({
      key: String(r.alert_key),
      kind: String(r.kind),
      message: String(r.message),
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
  });
});

adminRouter.get("/overview", async (_req, res) => {
  const [usersRes, liveRes, scheduledRes, finishedRes, revRes, pendingShipRes] =
    await Promise.all([
      pool.query(
        "SELECT COUNT(*)::int AS cnt FROM users WHERE email NOT LIKE '%@sys.internal'"
      ),
      pool.query("SELECT COUNT(*)::int AS cnt FROM auctions WHERE status = 'live'"),
      pool.query(
        "SELECT COUNT(*)::int AS cnt FROM auctions WHERE status = 'scheduled'"
      ),
      pool.query(
        "SELECT COUNT(*)::int AS cnt FROM auctions WHERE status = 'finished'"
      ),
      pool.query(
        "SELECT COALESCE(SUM(amount_cents - refunded_cents), 0)::bigint AS total FROM payments WHERE status IN ('paid', 'refunded')"
      ),
      pool.query(
        "SELECT COUNT(*)::int AS cnt FROM shipments WHERE is_manual = FALSE AND status IN ('awaiting_payment', 'awaiting_address', 'preparing')"
      ),
    ]);

  res.json({
    users: Number(usersRes.rows[0]?.cnt || 0),
    liveAuctions: Number(liveRes.rows[0]?.cnt || 0),
    scheduledAuctions: Number(scheduledRes.rows[0]?.cnt || 0),
    finishedAuctions: Number(finishedRes.rows[0]?.cnt || 0),
    revenueCents: Number(revRes.rows[0]?.total || 0),
    pendingShipments: Number(pendingShipRes.rows[0]?.cnt || 0),
    presence: wsHub.getPresenceStats(),
  });
});

adminRouter.get("/online", (_req, res) => {
  res.json(wsHub.getPresenceStats());
});

// Financial Health: 4-bucket token reconciliation + automation anti-bot score
adminRouter.get("/financial-health", async (_req, res) => {
  const [bucketsRes, revRes, commRes, redRes, autoRes] = await Promise.all([
    pool.query(`
      SELECT
        COALESCE(SUM(paid_tokens), 0)::bigint AS paid,
        COALESCE(SUM(bonus_tokens), 0)::bigint AS bonus,
        COALESCE(SUM(courtesy_tokens), 0)::bigint AS courtesy,
        COALESCE(SUM(rebuy_points), 0)::bigint AS rebuy
      FROM users
    `),
    pool.query(`
      SELECT
        COALESCE(SUM(amount_cents) FILTER (WHERE status IN ('paid', 'refunded')), 0)::bigint AS gross,
        COALESCE(SUM(refunded_cents), 0)::bigint AS refunded,
        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_cnt
      FROM payments
    `),
    pool.query(`
      SELECT
        COALESCE(SUM(amount_cents) FILTER (WHERE status = 'holding'), 0)::bigint AS holding,
        COALESCE(SUM(amount_cents) FILTER (WHERE status = 'available'), 0)::bigint AS available
      FROM referral_commissions
    `),
    pool.query(`
      SELECT
        COALESCE(SUM(amount_cents) FILTER (WHERE status = 'pending' AND mode = 'pix'), 0)::bigint AS requested,
        COALESCE(SUM(amount_cents) FILTER (WHERE status = 'completed' AND mode = 'pix'), 0)::bigint AS paid_out
      FROM referral_redemptions
      WHERE kind <> 'prize'
    `),
    pool.query(`
      SELECT
        u.id AS user_id,
        u.name,
        u.email,
        COUNT(b.id)::int AS total_bids,
        COUNT(b.id) FILTER (WHERE b.source = 'auto')::int AS auto_bids,
        COUNT(b.id) FILTER (WHERE b.created_at >= NOW() - INTERVAL '1 hour')::int AS bids_last_hour
      FROM users u
      JOIN bids b ON b.user_id = u.id
      GROUP BY u.id, u.name, u.email
      ORDER BY bids_last_hour DESC, total_bids DESC
      LIMIT 10
    `),
  ]);

  const gross = Number(revRes.rows[0]?.gross || 0);
  const refunded = Number(revRes.rows[0]?.refunded || 0);

  res.json({
    buckets: {
      paidInCirculation: Number(bucketsRes.rows[0]?.paid || 0),
      bonusInCirculation: Number(bucketsRes.rows[0]?.bonus || 0),
      courtesyInCirculation: Number(bucketsRes.rows[0]?.courtesy || 0),
      rebuyPointsInCirculation: Number(bucketsRes.rows[0]?.rebuy || 0),
    },
    revenue: {
      grossPaidCents: gross,
      refundedCents: refunded,
      netCents: Math.max(0, gross - refunded),
      pendingPaymentsCount: Number(revRes.rows[0]?.pending_cnt || 0),
    },
    commissions: {
      holdingCents: Number(commRes.rows[0]?.holding || 0),
      availableCents: Number(commRes.rows[0]?.available || 0),
      requestedCents: Number(redRes.rows[0]?.requested || 0),
      paidOutCents: Number(redRes.rows[0]?.paid_out || 0),
    },
    automationAlerts: autoRes.rows.map((r) => {
      const total = Number(r.total_bids);
      const auto = Number(r.auto_bids);
      const lastHr = Number(r.bids_last_hour);
      const autoPct = total > 0 ? Math.round((auto / total) * 100) : 0;
      const score = Math.min(100, Math.round(lastHr * 1.5 + autoPct * 0.4));
      return {
        userId: String(r.user_id),
        name: String(r.name),
        email: String(r.email),
        totalBids: total,
        autoBids: auto,
        autoPct,
        bidsLastHour: lastHr,
        score,
      };
    }),
  });
});

// Products CRUD
adminRouter.get("/products", async (_req, res) => {
  const result = await pool.query(
    "SELECT * FROM products WHERE archived_at IS NULL ORDER BY created_at DESC"
  );
  res.json({ products: result.rows.map((r) => mapProductRow(r, true)) });
});

adminRouter.post("/products", async (req, res) => {
  const parsed = createProductSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || "Dados de produto inválidos",
    });
    return;
  }
  const d = parsed.data;
  const baseSlug = slugify(d.name) || `produto-${Date.now()}`;
  let slug = baseSlug;
  const existing = await pool.query("SELECT 1 FROM products WHERE slug = $1", [slug]);
  if (existing.rowCount && existing.rowCount > 0) {
    slug = `${baseSlug}-${Math.floor(100 + Math.random() * 900)}`;
  }

  const result = await pool.query(
    `INSERT INTO products (
       name, slug, description, images, retail_price_cents, cost_cents,
       stock, rebuy_price_points, active, always_on
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      d.name,
      slug,
      d.description,
      JSON.stringify(d.images),
      d.retailPriceCents,
      d.costCents,
      d.stock,
      d.rebuyPricePoints ?? Math.round(d.retailPriceCents / 10),
      d.active,
      d.alwaysOn,
    ]
  );

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "product.created",
    targetType: "product",
    targetId: String(result.rows[0].id),
    metadata: { name: d.name, retailPriceCents: d.retailPriceCents },
    requestId: req.requestId,
  });

  res.status(201).json({ product: mapProductRow(result.rows[0], true) });
});

adminRouter.patch("/products/:id", async (req, res) => {
  const parsed = updateProductSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || "Dados inválidos",
    });
    return;
  }

  const currentRes = await pool.query("SELECT * FROM products WHERE id = $1", [
    String(req.params.id),
  ]);
  if (currentRes.rowCount === 0) {
    res.status(404).json({ error: "Produto não encontrado" });
    return;
  }
  const cur = currentRes.rows[0];
  const d = parsed.data;

  const updated = await pool.query(
    `UPDATE products
     SET name = $1, description = $2, images = $3, retail_price_cents = $4,
         cost_cents = $5, stock = $6, rebuy_price_points = $7, active = $8, always_on = $9
     WHERE id = $10
     RETURNING *`,
    [
      d.name ?? cur.name,
      d.description ?? cur.description,
      JSON.stringify(d.images ?? cur.images),
      d.retailPriceCents ?? cur.retail_price_cents,
      d.costCents ?? cur.cost_cents,
      d.stock ?? cur.stock,
      d.rebuyPricePoints !== undefined ? d.rebuyPricePoints : cur.rebuy_price_points,
      d.active ?? cur.active,
      d.alwaysOn ?? cur.always_on,
      String(req.params.id),
    ]
  );

  res.json({ product: mapProductRow(updated.rows[0], true) });
});

/**
 * Excluir produto. Sem disputa nem entrega ligada → apaga de vez.
 * Com histórico (disputas já feitas, entregas) → arquiva: some do painel e do site,
 * mas o histórico de quem disputou e recebeu continua no banco.
 */
adminRouter.delete("/products/:id", async (req, res) => {
  const productId = String(req.params.id);
  if (!UUID_RE.test(productId)) {
    res.status(400).json({ error: "Produto inválido" });
    return;
  }
  try {
    const out = await withTransaction(async (client) => {
      const p = await client.query(
        `SELECT id, name FROM products WHERE id = $1 AND archived_at IS NULL FOR UPDATE`,
        [productId]
      );
      if (p.rowCount === 0) throw new AdminRuleError(404, "Produto não encontrado");
      const open = await client.query(
        `SELECT 1 FROM auctions WHERE product_id = $1 AND status IN ('live', 'scheduled') LIMIT 1`,
        [productId]
      );
      if (open.rowCount) {
        throw new AdminRuleError(
          409,
          "Este produto tem disputa ao vivo ou agendada. Cancele ou exclua a disputa antes."
        );
      }
      const used = await client.query(
        `SELECT EXISTS (SELECT 1 FROM auctions WHERE product_id = $1)
             OR EXISTS (SELECT 1 FROM shipments WHERE product_id = $1) AS used`,
        [productId]
      );
      if (used.rows[0].used) {
        await client.query(
          `UPDATE products SET active = FALSE, always_on = FALSE, archived_at = NOW() WHERE id = $1`,
          [productId]
        );
        return { mode: "archived" as const, name: String(p.rows[0].name) };
      }
      await client.query(`DELETE FROM products WHERE id = $1`, [productId]);
      return { mode: "deleted" as const, name: String(p.rows[0].name) };
    });
    await writeAuditLog({
      actorUserId: req.user!.id,
      action: out.mode === "deleted" ? "product.deleted" : "product.archived",
      targetType: "product",
      targetId: productId,
      metadata: { name: out.name },
      requestId: req.requestId,
    });
    res.json({ mode: out.mode });
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

// Auctions management
adminRouter.get("/auctions", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>, 30);
  const status = String(req.query.status || "all");
  const allowed = ["live", "scheduled", "finished", "canceled"];
  const filter = allowed.includes(status) ? status : null;
  const totalRes = await pool.query(
    `SELECT COUNT(*)::int AS n FROM auctions WHERE ($1::text IS NULL OR status = $1)`,
    [filter]
  );
  const result = await pool.query(
    `SELECT sub.*,
            COALESCE(mb.paid_tokens_spent, 0)::int AS paid_tokens_spent,
            dw.name AS demo_winner_name,
            COALESCE(dwb.cnt, 0)::int AS demo_winner_bids_count
     FROM (${AUCTION_SELECT_SQL}) sub
     LEFT JOIN users dw ON dw.id = sub.demo_winner_user_id
     LEFT JOIN (
       SELECT b.auction_id, b.user_id, COUNT(*)::int AS cnt
       FROM bids b
       GROUP BY b.auction_id, b.user_id
     ) dwb ON dwb.auction_id = sub.id AND dwb.user_id = sub.demo_winner_user_id
     LEFT JOIN (
       SELECT b.auction_id,
              COALESCE(SUM(
                CASE
                  WHEN b.paid_spent > 0 OR b.bonus_spent > 0 OR b.courtesy_spent > 0 THEN b.paid_spent
                  WHEN b.token_bucket = 'paid' THEN a2.bid_cost_tokens
                  ELSE 0
                END
              ), 0)::int AS paid_tokens_spent
       FROM bids b
       JOIN auctions a2 ON a2.id = b.auction_id
       JOIN users u ON u.id = b.user_id
       WHERE u.email NOT LIKE '%@sys.internal'
         AND u.is_influencer = FALSE
       GROUP BY b.auction_id
     ) mb ON mb.auction_id = sub.id
     WHERE ($1::text IS NULL OR sub.status = $1)
     ORDER BY
       CASE sub.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 WHEN 'finished' THEN 2 ELSE 3 END,
    sub.created_at DESC
     LIMIT $2 OFFSET $3`,
    [filter, pageSize, offset]
  );
  res.json({
    auctions: result.rows.map(mapAdminAuctionRow),
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
  });
});

adminRouter.post("/auctions", async (req, res) => {
  const parsed = createAuctionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || "Dados inválidos",
    });
    return;
  }
  const d = parsed.data;

  const prodRes = await pool.query(
    "SELECT id, retail_price_cents FROM products WHERE id = $1 AND archived_at IS NULL",
    [d.productId]
  );
  if (prodRes.rowCount === 0) {
    res.status(404).json({ error: "Produto não encontrado" });
    return;
  }
  const retailCents = Number(prodRes.rows[0].retail_price_cents || 0);
  if (d.targetRevenueCents > 0 && d.targetRevenueCents < retailCents) {
    res.status(400).json({
      error: `A meta manual não pode ser menor que o preço de loja do produto (${formatBrlFromCents(retailCents)}): o arremate daria prejuízo.`,
    });
    return;
  }

  const startNow = d.startImmediately && !d.addToQueue;
  const maxDur = d.maxDurationSeconds ?? null;
  const queuePos = !startNow && d.addToQueue ? await nextQueuePosition(pool) : null;
  const insert = await pool.query(
    `INSERT INTO auctions(
      product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens,
       time_tbd, scheduled_for, starts_at, ends_at,
      auto_extend_enabled, revenue_multiplier, target_revenue_cents,
      max_duration_seconds, deadline_at, auto_reset_on_fail, opening_seconds,
      guard_extension_seconds, auto_requeue, queue_position
    ) VALUES(
      $1, $2, $3, $4, $5,
      $6, $7,
      CASE WHEN $2 = 'live' THEN NOW() ELSE NULL END,
       CASE WHEN $2 = 'live' THEN NOW() + make_interval(secs => $8) ELSE NULL END,
      $9, $10, $11,
      $12,
      CASE WHEN $2 = 'live' AND $12:: int IS NOT NULL AND $12:: int > 0
            THEN NOW() + make_interval(secs => $8) + make_interval(secs => $12:: int)
            ELSE NULL END,
      $13, $14, $15, $16, $17
    )
     RETURNING id`,
    [
      d.productId,
      startNow ? "live" : "scheduled",
      d.timerSeconds,
      d.bidIncrementCents,
      d.bidCostTokens,
      queuePos !== null ? true : d.timeTbd,
      queuePos !== null ? null : d.scheduledFor || null,
      d.openingSeconds ?? Math.max(d.timerSeconds, 60),
      // A trava nasce SEMPRE ligada: cliente real nunca arremata sem bater a meta.
      true,
      d.revenueMultiplier,
      d.targetRevenueCents,
      maxDur,
      d.autoResetOnFail,
      d.openingSeconds ?? null,
      d.guardExtensionSeconds,
      d.autoRequeue,
      queuePos,
    ]
  );

  const dto = await getAuctionDtoById(String(insert.rows[0].id));
  if (dto && startNow) {
    wsHub.broadcastAuctionUpdate(dto);
  }
  if (queuePos !== null) {
    // Se houver vaga, já entra no ar sem esperar o próximo ciclo.
    await fillLiveSlotsFromQueue().catch(() => undefined);
  }
  res.status(201).json({ auction: dto, queued: queuePos !== null });
});

// ---------------------------------------------------------------------------
// Bot do Telegram (vínculo do admin)
// ---------------------------------------------------------------------------

adminRouter.get("/telegram", async (req, res) => {
  res.json(await getTelegramStatus(req.user!.id));
});

adminRouter.post("/telegram/link-code", async (req, res) => {
  const status = await getTelegramStatus(req.user!.id);
  if (!status.configured) {
    res.status(503).json({ error: "Bot do Telegram não configurado (TELEGRAM_BOT_TOKEN no .env)." });
    return;
  }
  const out = await createTelegramLinkCode(req.user!.id);
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "telegram.link_code_created",
    targetType: "user",
    targetId: req.user!.id,
    requestId: req.requestId,
  });
  res.status(201).json(out);
});

adminRouter.delete("/telegram/link", async (req, res) => {
  await unlinkTelegram(req.user!.id);
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "telegram.unlinked",
    targetType: "user",
    targetId: req.user!.id,
    requestId: req.requestId,
  });
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Fila automática de disputas
// ---------------------------------------------------------------------------

adminRouter.get("/queue", async (_req, res) => {
  const [items, settings, live] = await Promise.all([
    listQueue(),
    getPlatformSettings(),
    pool.query(`SELECT COUNT(*)::int AS n FROM auctions WHERE status = 'live'`),
  ]);
  res.json({
    items,
    queueEnabled: settings.queue_enabled,
    maxLiveAuctions: settings.max_live_auctions,
    liveCount: Number(live.rows[0].n),
  });
});

/** Nova ordem da fila: a lista enviada passa a ser a ordem de entrada. */
adminRouter.post("/queue/reorder", async (req, res) => {
  const parsed = queueReorderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  await withTransaction(async (client) => {
    for (const id of parsed.data.auctionIds) {
      await client.query(
        `UPDATE auctions SET queue_position = nextval('auction_queue_seq')
         WHERE id = $1 AND status = 'scheduled' AND queue_position IS NOT NULL`,
        [id]
      );
    }
  });
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "auction.queue_reordered",
    targetType: "auction",
    targetId: null,
    metadata: { count: parsed.data.auctionIds.length },
    requestId: req.requestId,
  });
  res.json({ items: await listQueue() });
});

/** Coloca/tira da fila, manda para o topo ou liga/desliga "voltar para a fila". */
adminRouter.post("/auctions/:id/queue", async (req, res) => {
  const auctionId = String(req.params.id);
  if (!UUID_RE.test(auctionId)) {
    res.status(400).json({ error: "Disputa inválida" });
    return;
  }
  const action = String(req.body?.action || "");
  if (!["add", "remove", "top", "requeue_on", "requeue_off"].includes(action)) {
    res.status(400).json({ error: "Ação inválida" });
    return;
  }
  let sql = "";
  if (action === "add") sql = `queue_position = nextval('auction_queue_seq'), time_tbd = TRUE`;
  if (action === "remove") sql = `queue_position = NULL`;
  if (action === "top")
    sql = `queue_position = COALESCE((SELECT MIN(queue_position) FROM auctions WHERE queue_position IS NOT NULL), 1) - 1`;
  if (action === "requeue_on") sql = `auto_requeue = TRUE`;
  if (action === "requeue_off") sql = `auto_requeue = FALSE`;
  const statusFilter = action.startsWith("requeue") ? `status IN ('scheduled', 'live')` : `status = 'scheduled'`;
  const r = await pool.query(`UPDATE auctions SET ${sql} WHERE id = $1 AND ${statusFilter} RETURNING id`, [auctionId]);
  if (r.rowCount === 0) {
    res.status(409).json({ error: "Só disputas agendadas podem entrar ou sair da fila" });
    return;
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: `auction.queue_${action}`,
    targetType: "auction",
    targetId: auctionId,
    requestId: req.requestId,
  });
  if (action === "add" || action === "top") await fillLiveSlotsFromQueue().catch(() => undefined);
  res.json({ items: await listQueue() });
});

/** Sobe de novo uma disputa com a mesma configuração (na fila ou agendada). */
adminRouter.post("/auctions/:id/repeat", async (req, res) => {
  const auctionId = String(req.params.id);
  if (!UUID_RE.test(auctionId)) {
    res.status(400).json({ error: "Disputa inválida" });
    return;
  }
  const parsed = repeatAuctionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  let newId: string;
  try {
    newId = await repeatAuction(auctionId, parsed.data.addToQueue);
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode;
    if (code) {
      res.status(code).json({ error: (err as Error).message });
      return;
    }
    throw err;
  }
  const queuePos = parsed.data.addToQueue ? 1 : null;
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "auction.repeated",
    targetType: "auction",
    targetId: newId,
    metadata: { from: auctionId, queued: queuePos !== null },
    requestId: req.requestId,
  });
  if (queuePos !== null) await fillLiveSlotsFromQueue().catch(() => undefined);
  res.status(201).json({ auction: await getAuctionDtoById(newId), queued: queuePos !== null });
});

adminRouter.post("/auctions/:id/start", async (req, res) => {
  const auctionId = String(req.params.id);
  const resUpdate = await pool.query(
    `UPDATE auctions
     SET status = 'live',
    queue_position = NULL,
    starts_at = NOW(),
    ends_at = NOW() + make_interval(secs => COALESCE(opening_seconds, GREATEST(timer_seconds, 60))),
    deadline_at = CASE
           WHEN max_duration_seconds IS NOT NULL AND max_duration_seconds > 0
             THEN NOW() + make_interval(secs => COALESCE(opening_seconds, GREATEST(timer_seconds, 60)))
                  + make_interval(secs => max_duration_seconds)
           ELSE deadline_at
         END
     WHERE id = $1 AND status = 'scheduled'
     RETURNING id`,
    [auctionId]
  );
  if (resUpdate.rowCount === 0) {
    res.status(409).json({ error: "Apenas disputas agendadas podem ser iniciadas" });
    return;
  }
  const dto = await getAuctionDtoById(auctionId);
  if (dto) {
    wsHub.broadcastAuctionUpdate(dto);
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "auction.started",
    targetType: "auction",
    targetId: auctionId,
    requestId: req.requestId,
  });
  res.json({ auction: dto });
});

adminRouter.post("/auctions/:id/cancel", async (req, res) => {
  const auctionId = String(req.params.id);
  const resUpdate = await pool.query(
    `UPDATE auctions
     SET status = 'canceled', finished_at = NOW()
     WHERE id = $1 AND status IN('scheduled', 'live')
     RETURNING id`,
    [auctionId]
  );
  if (resUpdate.rowCount === 0) {
    res.status(409).json({ error: "Disputa não pode ser cancelada" });
    return;
  }
  const dto = await getAuctionDtoById(auctionId);
  if (dto) {
    wsHub.broadcastAuctionUpdate(dto);
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "auction.canceled",
    targetType: "auction",
    targetId: auctionId,
    requestId: req.requestId,
  });
  res.json({ auction: dto });
});

/** Pausa/ativa o bot imediatamente e/ou programa vitória simulada de influenciador (para gravação). */
adminRouter.patch("/auctions/:id/control", async (req, res) => {
  const auctionId = String(req.params.id);
  if (!UUID_RE.test(auctionId)) {
    res.status(400).json({ error: "Disputa inválida" });
    return;
  }
  const parsed = adminAuctionControlSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;
  try {
    const out = await withTransaction(async (client) => {
      const curRes = await client.query(
        `SELECT id, status, auto_extend_enabled, demo_winner_user_id, demo_winner_min_bids
         FROM auctions WHERE id = $1 FOR UPDATE`,
        [auctionId]
      );
      if (curRes.rowCount === 0) throw new AdminRuleError(404, "Disputa não encontrada");
      const cur = curRes.rows[0];
      if (!["scheduled", "live"].includes(String(cur.status))) {
        throw new AdminRuleError(409, "Apenas disputas agendadas ou ao vivo podem ser ajustadas.");
      }

      if (d.demoWinnerUserId) {
        const infRes = await client.query(
          `SELECT id FROM users WHERE id = $1 AND is_influencer = TRUE AND deleted_at IS NULL`,
          [d.demoWinnerUserId]
        );
        if (infRes.rowCount === 0) {
          throw new AdminRuleError(400, "Escolha uma conta marcada como influenciador.");
        }
      }

      const nextAutoExtend = d.autoExtendEnabled ?? Boolean(cur.auto_extend_enabled);
      // Pausar a trava é seguro: o encerramento nunca entrega a cliente real abaixo da meta
      // (religa a trava sozinho). A pausa só serve para gravações e ajustes.
      const nextDemoUserId =
        d.demoWinnerUserId === undefined
          ? (cur.demo_winner_user_id ? String(cur.demo_winner_user_id) : null)
          : d.demoWinnerUserId;
      const nextDemoMinBids =
        nextDemoUserId === null
          ? 0
          : (d.demoWinnerMinBids ?? Number(cur.demo_winner_min_bids || 0));

      await client.query(
        `UPDATE auctions
         SET auto_extend_enabled = $1,
             demo_winner_user_id = $2,
             demo_winner_min_bids = $3
         WHERE id = $4`,
        [nextAutoExtend, nextDemoUserId, nextDemoMinBids, auctionId]
      );

      await writeAuditLog(
        {
          actorUserId: req.user!.id,
          action: "auction.control_updated",
          targetType: "auction",
          targetId: auctionId,
          metadata: {
            before: {
              autoExtendEnabled: Boolean(cur.auto_extend_enabled),
              demoWinnerUserId: cur.demo_winner_user_id ? String(cur.demo_winner_user_id) : null,
              demoWinnerMinBids: Number(cur.demo_winner_min_bids || 0),
            },
            after: {
              autoExtendEnabled: nextAutoExtend,
              demoWinnerUserId: nextDemoUserId,
              demoWinnerMinBids: nextDemoMinBids,
            },
          },
          requestId: req.requestId,
        },
        client
      );
      return true;
    });

    if (out) {
      const dto = await getAuctionDtoById(auctionId);
      if (dto) wsHub.broadcastAuctionUpdate(dto);
      const extra = await pool.query(
        `SELECT dw.name AS demo_winner_name,
                (SELECT COUNT(*)::int FROM bids b WHERE b.auction_id = a.id AND b.user_id = a.demo_winner_user_id) AS demo_winner_bids_count
         FROM auctions a
         LEFT JOIN users dw ON dw.id = a.demo_winner_user_id
         WHERE a.id = $1`,
        [auctionId]
      );
      const rowRes = await pool.query(
        `SELECT sub.*,
                COALESCE((
                  SELECT SUM(
                    CASE
                      WHEN b.paid_spent > 0 OR b.bonus_spent > 0 OR b.courtesy_spent > 0 THEN b.paid_spent
                      WHEN b.token_bucket = 'paid' THEN sub.bid_cost_tokens
                      ELSE 0
                    END
                  )::int
                  FROM bids b JOIN users u ON u.id = b.user_id
                  WHERE b.auction_id = sub.id AND u.email NOT LIKE '%@sys.internal' AND u.is_influencer = FALSE
                ), 0)::int AS paid_tokens_spent
         FROM (${AUCTION_SELECT_SQL}) sub
         WHERE sub.id = $1`,
        [auctionId]
      );
      res.json({
        auction: mapAdminAuctionRow({
          ...rowRes.rows[0],
          demo_winner_name: extra.rows[0]?.demo_winner_name ?? null,
          demo_winner_bids_count: extra.rows[0]?.demo_winner_bids_count ?? 0,
        }),
      });
    }
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

/** Encerra manualmente uma disputa ao vivo imediatamente (respeitando is_manual = TRUE para influenciadores). */
adminRouter.post("/auctions/:id/finish-now", async (req, res) => {
  const auctionId = String(req.params.id);
  if (!UUID_RE.test(auctionId)) {
    res.status(400).json({ error: "Disputa inválida" });
    return;
  }
  const cur = await pool.query(`SELECT status FROM auctions WHERE id = $1`, [auctionId]);
  if (cur.rowCount === 0) {
    res.status(404).json({ error: "Disputa não encontrada" });
    return;
  }
  if (String(cur.rows[0].status) !== "live") {
    res.status(409).json({ error: "Apenas disputas ao vivo podem ser encerradas manualmente." });
    return;
  }
  let dto: Awaited<ReturnType<typeof finishAuctionNow>>;
  try {
    dto = await finishAuctionNow(auctionId);
  } catch (err) {
    if (err instanceof AuctionError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    throw err;
  }
  if (!dto) {
    res.status(409).json({ error: "Não foi possível encerrar a disputa." });
    return;
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "auction.finished_manually",
    targetType: "auction",
    targetId: auctionId,
    metadata: {
      winnerId: dto.winnerId,
      priceCents: dto.priceCents,
      bidCount: dto.bidCount,
    },
    requestId: req.requestId,
  });
  res.json({ auction: dto });
});

/**
 * Excluir disputa. Ao vivo: precisa cancelar antes. Arremate já pago, entrega enviada
 * ou PIX de arremate ainda válido: não pode (é venda real). O resto é apagado com os lances
 * e a entrega pendente; um resumo fica no registro de auditoria. Lances gastos não voltam.
 */
adminRouter.delete("/auctions/:id", async (req, res) => {
  const auctionId = String(req.params.id);
  if (!UUID_RE.test(auctionId)) {
    res.status(400).json({ error: "Disputa inválida" });
    return;
  }
  try {
    const snapshot = await withTransaction(async (client) => {
      const a = await client.query(
        `SELECT a.id, a.status, a.price_cents, a.winner_id, p.name AS product_name
         FROM auctions a JOIN products p ON p.id = a.product_id
         WHERE a.id = $1 FOR UPDATE OF a`,
        [auctionId]
      );
      if (a.rowCount === 0) throw new AdminRuleError(404, "Disputa não encontrada");
      const row = a.rows[0];
      if (row.status === "live") {
        throw new AdminRuleError(409, "Disputa ao vivo: cancele antes de excluir.");
      }
      const blockers = await client.query(
        `SELECT
           EXISTS (SELECT 1 FROM payments WHERE auction_id = $1 AND status = 'paid') AS paid,
           EXISTS (SELECT 1 FROM payments WHERE auction_id = $1 AND status = 'pending'
                     AND (expires_at IS NULL OR expires_at > NOW())) AS pending_pix,
           EXISTS (SELECT 1 FROM shipments WHERE auction_id = $1
                     AND status IN ('preparing', 'shipped', 'delivered')) AS shipped`,
        [auctionId]
      );
      const b = blockers.rows[0];
      if (b.paid || b.shipped) {
        throw new AdminRuleError(
          409,
          "O ganhador já pagou ou recebeu este produto. Essa disputa é uma venda real e fica no histórico."
        );
      }
      if (b.pending_pix) {
        throw new AdminRuleError(
          409,
          "O ganhador tem um PIX de arremate ainda válido. Aguarde vencer ou cancele a entrega antes."
        );
      }
      const counts = await client.query(
        `SELECT COUNT(*)::int AS bids,
                COUNT(*) FILTER (WHERE source = 'manual')::int AS manual_bids,
                COUNT(DISTINCT user_id)::int AS bidders
         FROM bids WHERE auction_id = $1`,
        [auctionId]
      );
      await client.query(
        `UPDATE payments SET status = 'expired' WHERE auction_id = $1 AND status = 'pending'`,
        [auctionId]
      );
      // Lances vão para o arquivo antes (prova de uso dos lances num MED).
      await client.query(
        `INSERT INTO bids_archive (bid_id, auction_id, user_id, data, reason)
         SELECT b.id, b.auction_id, b.user_id, to_jsonb(b), 'auction_deleted'
         FROM bids b WHERE b.auction_id = $1`,
        [auctionId]
      );
      await client.query(`DELETE FROM auctions WHERE id = $1`, [auctionId]);
      return {
        productName: String(row.product_name),
        status: String(row.status),
        priceCents: Number(row.price_cents),
        winnerId: row.winner_id ? String(row.winner_id) : null,
        ...counts.rows[0],
      };
    });
    await writeAuditLog({
      actorUserId: req.user!.id,
      action: "auction.deleted",
      targetType: "auction",
      targetId: auctionId,
      metadata: snapshot,
      requestId: req.requestId,
    });
    res.json({ ok: true });
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

adminRouter.get("/auctions/:id/bids", async (req, res) => {
  const result = await pool.query(
    `SELECT b.*, u.username, u.name, u.state
     FROM bids b
     JOIN users u ON u.id = b.user_id
     WHERE b.auction_id = $1
     ORDER BY b.id DESC
     LIMIT 300`,
    [String(req.params.id)]
  );
  res.json({ bids: result.rows.map((r) => mapBidRow(r, true)) });
});

/** Vídeo do envio ("Comprovante de Envio") mostrado na disputa e em Vencedores. */
adminRouter.put("/auctions/:id/proof-video", async (req, res) => {
  const parsed = setAuctionProofVideoSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const auctionId = String(req.params.id);
  let url: string | null = null;
  if (parsed.data.uploadId) {
    const upload = await getReadyUpload(pool, parsed.data.uploadId, "auction_proof_video");
    if (upload.refId && upload.refId !== auctionId) {
      res.status(400).json({ error: "Este vídeo foi enviado para outra disputa" });
      return;
    }
    url = upload.publicUrl;
  }
  const upd = await pool.query(
    `UPDATE auctions SET proof_video_url = $1 WHERE id = $2 RETURNING id`,
    [url, auctionId]
  );
  if (upd.rowCount === 0) {
    res.status(404).json({ error: "Disputa não encontrada" });
    return;
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: url ? "auction.proof_video_set" : "auction.proof_video_removed",
    targetType: "auction",
    targetId: auctionId,
    metadata: { uploadId: parsed.data.uploadId },
    requestId: req.requestId,
  });
  const dto = await getAuctionDtoById(auctionId);
  if (dto) wsHub.broadcastAuctionUpdate(dto);
  res.json({ auction: dto });
});

// Gateways, Payments & CDC Refunds
adminRouter.get("/providers", (_req, res) => {
  res.json({ providers: gatewayRegistry.getProvidersHealth() });
});

adminRouter.get("/providers/:provider/balance", async (req, res) => {
  const adapter = gatewayRegistry.getByName(String(req.params.provider));
  if (!adapter) {
    res.status(404).json({ error: "Provedor não encontrado" });
    return;
  }
  if (!adapter.getBalance) {
    res.status(400).json({ error: "Este provedor não informa saldo." });
    return;
  }
  try {
    const balance: ProviderBalanceDto = { provider: adapter.name, ...(await adapter.getBalance()) };
    res.json({ balance });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao consultar saldo";
    res.status(502).json({ error: msg });
  }
});

adminRouter.post("/providers/:provider/reset", async (req, res) => {
  const ok = gatewayRegistry.resetProvider(String(req.params.provider));
  if (!ok) {
    res.status(404).json({ error: "Provedor não encontrado" });
    return;
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "gateway.reset",
    targetType: "gateway",
    targetId: String(req.params.provider),
    requestId: req.requestId,
  });
  res.json({ providers: gatewayRegistry.getProvidersHealth() });
});

adminRouter.post("/providers/:provider/primary", async (req, res) => {
  const name = String(req.params.provider);
  const ok = gatewayRegistry.setPrimaryProvider(name);
  if (!ok) {
    res.status(404).json({ error: "Provedor não encontrado ou não permitido" });
    return;
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "gateway.primary_changed",
    targetType: "gateway",
    targetId: name,
    requestId: req.requestId,
  });
  res.json({ providers: gatewayRegistry.getProvidersHealth() });
});

// Admin 2FA (TOTP RFC 6238)
adminRouter.get("/security/2fa", async (req, res) => {
  const r = await pool.query(
    `SELECT totp_enabled, totp_enabled_at FROM users WHERE id = $1`,
    [req.user!.id]
  );
  const row = r.rows[0];
  res.json({
    enabled: Boolean(row?.totp_enabled),
    enabledAt: row?.totp_enabled_at ? new Date(String(row.totp_enabled_at)).toISOString() : null,
    required: config.adminRequire2fa,
  });
});

adminRouter.post("/security/2fa/setup", async (req, res) => {
  const r = await pool.query(`SELECT totp_enabled FROM users WHERE id = $1`, [req.user!.id]);
  if (Boolean(r.rows[0]?.totp_enabled)) {
    res.status(409).json({ error: "2FA já está ativo. Desative antes de reconfigurar." });
    return;
  }
  const secret = generateTotpSecret();
  const enc = encryptTotpSecret(secret);
  await pool.query(
    `UPDATE users SET totp_secret_enc = $1, totp_enabled = FALSE, totp_enabled_at = NULL, totp_last_counter = NULL WHERE id = $2`,
    [enc, req.user!.id]
  );
  const otpauthUri = buildOtpAuthUri(req.user!.email, secret);
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });
  res.json({ secret, otpauthUri, qrDataUrl });
});

adminRouter.post("/security/2fa/enable", async (req, res) => {
  const parsed = adminTotpConfirmSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const r = await pool.query(
    `SELECT password_hash, totp_secret_enc, totp_enabled FROM users WHERE id = $1`,
    [req.user!.id]
  );
  const row = r.rows[0];
  if (!row || !(await verifyPassword(parsed.data.password, String(row.password_hash)))) {
    res.status(401).json({ error: "Senha atual incorreta" });
    return;
  }
  if (!row.totp_secret_enc) {
    res.status(400).json({ error: "Inicie a configuração do 2FA primeiro." });
    return;
  }
  const secret = decryptTotpSecret(String(row.totp_secret_enc));
  if (!(await consumeTotpCode(req.user!.id, secret, parsed.data.code))) {
    res.status(400).json({ error: "Código de 6 dígitos inválido, expirado ou já usado." });
    return;
  }
  await pool.query(
    `UPDATE users SET totp_enabled = TRUE, totp_enabled_at = NOW() WHERE id = $1`,
    [req.user!.id]
  );
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "admin.2fa_enabled",
    targetType: "user",
    targetId: req.user!.id,
    requestId: req.requestId,
  });
  res.json({ enabled: true });
});

adminRouter.post("/security/2fa/disable", async (req, res) => {
  const parsed = adminTotpConfirmSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const r = await pool.query(
    `SELECT password_hash, totp_secret_enc, totp_enabled FROM users WHERE id = $1`,
    [req.user!.id]
  );
  const row = r.rows[0];
  if (!row || !(await verifyPassword(parsed.data.password, String(row.password_hash)))) {
    res.status(401).json({ error: "Senha atual incorreta" });
    return;
  }
  if (!row.totp_enabled || !row.totp_secret_enc) {
    res.json({ enabled: false });
    return;
  }
  const secret = decryptTotpSecret(String(row.totp_secret_enc));
  if (!(await consumeTotpCode(req.user!.id, secret, parsed.data.code))) {
    res.status(400).json({ error: "Código de 6 dígitos inválido, expirado ou já usado." });
    return;
  }
  await pool.query(
    `UPDATE users SET totp_secret_enc = NULL, totp_enabled = FALSE, totp_enabled_at = NULL, totp_last_counter = NULL WHERE id = $1`,
    [req.user!.id]
  );
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "admin.2fa_disabled",
    targetType: "user",
    targetId: req.user!.id,
    requestId: req.requestId,
  });
  res.json({ enabled: false });
});

adminRouter.get("/payments", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>, 30);
  const totalRes = await pool.query(`SELECT COUNT(*)::int AS n FROM payments`);
  const result = await pool.query(
    `SELECT
       pay.*,
    pkg.name AS package_name,
    p.name AS auction_product_name,
    u.name AS user_name,
    u.email AS user_email
     FROM payments pay
     LEFT JOIN bid_packages pkg ON pkg.id = pay.package_id
     LEFT JOIN auctions a ON a.id = pay.auction_id
     LEFT JOIN products p ON p.id = a.product_id
     LEFT JOIN users u ON u.id = pay.user_id
     ORDER BY pay.created_at DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset]
  );
  res.json({
    payments: result.rows.map(mapPaymentRow),
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
  });
});

adminRouter.post("/payments/:id/confirm-manual", async (req, res) => {
  try {
    // Cobrança de gateway real (Veno): nunca confia em comprovante. Pergunta à Veno e só credita
    // se ela disser que o PIX foi pago, com o mesmo valor.
    const row = await pool.query(`SELECT provider, external_id FROM payments WHERE id = $1`, [
      String(req.params.id),
    ]);
    if (row.rowCount === 0) {
      res.status(404).json({ error: "Pagamento não encontrado" });
      return;
    }
    const adapter = gatewayRegistry.getByName(String(row.rows[0].provider));
    if (adapter?.confirmsViaStatusQuery) {
      if (!row.rows[0].external_id) {
        res.status(409).json({ error: "Esta cobrança não chegou a ser criada no gateway. Nada foi creditado." });
        return;
      }
      const synced = await syncChargeFromProvider(adapter, String(row.rows[0].external_id), undefined, {
        actorUserId: req.user!.id,
        requestId: req.requestId,
      });
      if (!synced || synced.status !== "paid") {
        res.status(409).json({
          error: `O gateway não confirma este PIX como pago (situação: ${synced?.status ?? "desconhecida"}). Nada foi creditado.`,
          payment: synced,
        });
        return;
      }
      res.json({ payment: synced });
      return;
    }
    const payment = await confirmPaymentPaid(
      String(req.params.id),
      { manualByAdmin: req.user!.id, confirmedAt: new Date().toISOString() },
      { actorUserId: req.user!.id, requestId: req.requestId }
    );
    res.json({ payment });
  } catch (err) {
    if (err instanceof PaymentError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    throw err;
  }
});

// Users, Courtesy & Allow-Courtesy (NEVER promotes role to admin!)
function mapReferrer(r: Record<string, unknown>) {
  return r.referred_by_user_id
    ? {
        userId: String(r.referred_by_user_id),
        name: String(r.referrer_name || ""),
        email: String(r.referrer_email || ""),
        affiliateCode: r.referrer_code ? String(r.referrer_code) : null,
        referredAt: r.referred_at ? new Date(String(r.referred_at)).toISOString() : null,
      }
    : null;
}

const USER_REFERRER_JOIN = `
  LEFT JOIN users ref ON ref.id = u.referred_by_user_id
  LEFT JOIN affiliates ra ON ra.user_id = u.referred_by_user_id`;

/** Lista paginada de usuários, com busca por nome, e-mail, usuário, telefone ou CPF. */
adminRouter.get("/users", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>);
  const search = readSearch(req.query.q);
  const status = String(req.query.status || "all");
  const where = [`u.email NOT LIKE '%@sys.internal'`, `u.deleted_at IS NULL`];
  const params: unknown[] = [];
  if (search) {
    params.push(search);
    const i = params.length;
    where.push(
      `(u.name ILIKE $${i} OR u.email ILIKE $${i} OR u.username ILIKE $${i} OR u.phone ILIKE $${i} OR u.cpf ILIKE $${i})`
    );
  }
  if (status === "blocked") where.push("u.is_blocked = TRUE");
  else if (status === "admin") where.push("u.role = 'admin'");
  else if (status === "influencers") where.push("u.is_influencer = TRUE");
  else if (status === "buyers") {
    where.push(
      `EXISTS (SELECT 1 FROM payments px WHERE px.user_id = u.id AND px.kind = 'token_package' AND px.status = 'paid')`
    );
  }
  const whereSql = where.join(" AND ");
  const totalRes = await pool.query(
    `SELECT COUNT(*)::int AS n FROM users u WHERE ${whereSql}`,
    params
  );
  const result = await pool.query(
    `SELECT u.*, ref.name AS referrer_name, ref.email AS referrer_email, ra.code AS referrer_code,
            addr.city AS addr_city,
            COALESCE(pay.recharged_cents, 0)::bigint AS recharged_cents
     FROM users u
     ${USER_REFERRER_JOIN}
     LEFT JOIN user_addresses addr ON addr.user_id = u.id
     LEFT JOIN LATERAL (
       SELECT SUM(px.amount_cents) AS recharged_cents FROM payments px
       WHERE px.user_id = u.id AND px.kind = 'token_package' AND px.status = 'paid'
     ) pay ON TRUE
     WHERE ${whereSql}
     ORDER BY u.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );
  res.json({
    users: result.rows.map((r) => ({
      ...mapUserRow(r),
      referredBy: mapReferrer(r),
      city: r.addr_city ? String(r.addr_city) : null,
      rechargedCents: Number(r.recharged_cents || 0),
    })),
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
  });
});

/** Ficha completa do usuário: cadastro, endereço, recargas, lances por disputa, entregas. */
adminRouter.get("/users/:id", async (req, res) => {
  const userId = String(req.params.id);
  if (!UUID_RE.test(userId)) {
    res.status(400).json({ error: "Usuário inválido" });
    return;
  }
  const uRes = await pool.query(
    `SELECT u.*, ref.name AS referrer_name, ref.email AS referrer_email, ra.code AS referrer_code
     FROM users u ${USER_REFERRER_JOIN}
     WHERE u.id = $1 AND u.deleted_at IS NULL AND u.email NOT LIKE '%@sys.internal'`,
    [userId]
  );
  if (uRes.rowCount === 0) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }
  const [addr, pay, bids, wins, perAuction, payments, shipments, courtesy, affiliate, referred, rebuyHistory] =
    await Promise.all([
      pool.query(
        `SELECT cep, street, number, complement, district, city, state, updated_at
         FROM user_addresses WHERE user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(amount_cents) FILTER (WHERE kind = 'token_package' AND status = 'paid'), 0)::bigint AS recharged_cents,
           COUNT(*) FILTER (WHERE kind = 'token_package' AND status = 'paid')::int AS recharges,
           COALESCE(SUM(paid_tokens) FILTER (WHERE kind = 'token_package' AND status = 'paid'), 0)::bigint AS bought_paid,
           COALESCE(SUM(bonus_tokens) FILTER (WHERE kind = 'token_package' AND status = 'paid'), 0)::bigint AS bought_bonus,
           COALESCE(SUM(amount_cents) FILTER (WHERE kind = 'auction_win' AND status = 'paid'), 0)::bigint AS wins_paid_cents,
           MIN(paid_at) FILTER (WHERE status = 'paid') AS first_paid_at,
           MAX(paid_at) FILTER (WHERE status = 'paid') AS last_paid_at
         FROM payments WHERE user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS bids,
                COUNT(DISTINCT auction_id)::int AS auctions,
                COALESCE(SUM(paid_spent), 0)::bigint AS paid_spent,
                COALESCE(SUM(bonus_spent), 0)::bigint AS bonus_spent,
                COALESCE(SUM(courtesy_spent), 0)::bigint AS courtesy_spent,
                MAX(created_at) AS last_bid_at
         FROM bids WHERE user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT (
           (SELECT COUNT(*)::int FROM auctions WHERE winner_id = $1 AND status = 'finished') +
           (SELECT COUNT(*)::int FROM shipments WHERE user_id = $1 AND is_manual = TRUE AND source = 'auction_win' AND status <> 'canceled')
         ) AS n`,
        [userId]
      ),
      pool.query(
        `SELECT a.id AS auction_id, a.status, a.price_cents, a.winner_id, a.finished_at,
                p.id AS product_id, p.name AS product_name, p.active AS product_active,
                p.archived_at AS product_archived_at,
                COUNT(b.id)::int AS bids,
                COALESCE(SUM(b.paid_spent), 0)::int AS paid_spent,
                COALESCE(SUM(b.bonus_spent), 0)::int AS bonus_spent,
                COALESCE(SUM(b.courtesy_spent), 0)::int AS courtesy_spent,
                MAX(b.created_at) AS last_bid_at
         FROM bids b
         JOIN auctions a ON a.id = b.auction_id
         JOIN products p ON p.id = a.product_id
         WHERE b.user_id = $1
         GROUP BY a.id, p.id
         ORDER BY MAX(b.created_at) DESC
         LIMIT 100`,
        [userId]
      ),
      pool.query(
        `SELECT p.id, p.kind, p.status, p.amount_cents, p.paid_tokens, p.bonus_tokens,
                p.provider, p.created_at, p.paid_at, bp.name AS package_name,
                pr.name AS product_name
         FROM payments p
         LEFT JOIN bid_packages bp ON bp.id = p.package_id
         LEFT JOIN auctions a ON a.id = p.auction_id
         LEFT JOIN products pr ON pr.id = a.product_id
         WHERE p.user_id = $1
         ORDER BY p.created_at DESC
         LIMIT 50`,
        [userId]
      ),
      pool.query(
        `SELECT s.*,
                COALESCE(p.name, p2.name) AS product_name,
                COALESCE(p.images, p2.images) AS product_images,
                COALESCE(s.prize_retail_cents, p.retail_price_cents, p2.retail_price_cents) AS product_retail_price_cents,
                COALESCE(a.price_cents, s.manual_final_price_cents, 0) AS final_price_cents,
                r.id AS review_id
         FROM shipments s
         LEFT JOIN auctions a ON a.id = s.auction_id
         LEFT JOIN products p ON p.id = a.product_id
         LEFT JOIN products p2 ON p2.id = s.product_id
         LEFT JOIN reviews r ON r.shipment_id = s.id
         WHERE s.user_id = $1
         ORDER BY COALESCE(s.won_at, s.updated_at) DESC
         LIMIT 50`,
        [userId]
      ),
      pool.query(
        `SELECT COALESCE(SUM(amount), 0)::bigint AS total, COUNT(*)::int AS n
         FROM courtesy_grants WHERE user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT code, active, kind, purchase_mode, commission_bps, first_purchase_bps, revshare_bps, is_manager FROM affiliates WHERE user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS n FROM users WHERE referred_by_user_id = $1 AND deleted_at IS NULL`,
        [userId]
      ),
      pool.query(
        `SELECT id, kind, points_delta, balance_after, description, created_at
         FROM rebuy_ledger
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 30`,
        [userId]
      ),
    ]);

  const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
  const u = uRes.rows[0];
  const a = addr.rows[0];
  const pa = pay.rows[0];
  const bi = bids.rows[0];
  const af = affiliate.rows[0];
  res.json({
    user: {
      ...mapUserRow(u),
      referredBy: mapReferrer(u),
      lockedUntil: iso(u.locked_until),
      monthlyLimitCents: u.monthly_limit_cents === null ? null : Number(u.monthly_limit_cents),
    },
    address: a
      ? {
          cep: String(a.cep || "").trim(),
          street: String(a.street || ""),
          number: String(a.number || ""),
          complement: String(a.complement || ""),
          district: String(a.district || ""),
          city: String(a.city || ""),
          state: String(a.state || "").trim(),
          updatedAt: iso(a.updated_at),
        }
      : null,
    totals: {
      rechargedCents: Number(pa.recharged_cents),
      recharges: Number(pa.recharges),
      boughtPaidTokens: Number(pa.bought_paid),
      boughtBonusTokens: Number(pa.bought_bonus),
      winsPaidCents: Number(pa.wins_paid_cents),
      firstPaidAt: iso(pa.first_paid_at),
      lastPaidAt: iso(pa.last_paid_at),
      bids: Number(bi.bids),
      auctionsPlayed: Number(bi.auctions),
      paidSpent: Number(bi.paid_spent),
      bonusSpent: Number(bi.bonus_spent),
      courtesySpent: Number(bi.courtesy_spent),
      lastBidAt: iso(bi.last_bid_at),
      auctionsWon: Number(wins.rows[0].n),
      courtesyGranted: Number(courtesy.rows[0].total),
      courtesyGrants: Number(courtesy.rows[0].n),
      referredUsers: Number(referred.rows[0].n),
    },
    affiliate: af
      ? {
          code: String(af.code),
          kind: String(af.kind || "affiliate"),
          active: Boolean(af.active),
          purchaseMode: String(af.purchase_mode),
          commissionBps: Number(af.commission_bps),
          firstPurchaseBps: Number(af.first_purchase_bps),
          cpaCents: Number(af.cpa_cents ?? 1000),
          revshareBps: Number(af.revshare_bps),
          isManager: Boolean(af.is_manager),
        }
      : null,
    auctions: perAuction.rows.map((r) => ({
      auctionId: String(r.auction_id),
      status: String(r.status),
      priceCents: Number(r.price_cents),
      won: r.winner_id ? String(r.winner_id) === userId : false,
      finishedAt: iso(r.finished_at),
      productId: String(r.product_id),
      productName: String(r.product_name),
      productActive: Boolean(r.product_active) && !r.product_archived_at,
      productArchived: Boolean(r.product_archived_at),
      bids: Number(r.bids),
      paidSpent: Number(r.paid_spent),
      bonusSpent: Number(r.bonus_spent),
      courtesySpent: Number(r.courtesy_spent),
      lastBidAt: iso(r.last_bid_at),
    })),
    payments: payments.rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      status: String(r.status),
      amountCents: Number(r.amount_cents),
      paidTokens: Number(r.paid_tokens || 0),
      bonusTokens: Number(r.bonus_tokens || 0),
      provider: String(r.provider || ""),
      createdAt: iso(r.created_at),
      paidAt: iso(r.paid_at),
      packageName: r.package_name ? String(r.package_name) : null,
      productName: r.product_name ? String(r.product_name) : null,
    })),
    shipments: shipments.rows.map((r) => mapShipmentRow(r, true)),
    rebuyHistory: rebuyHistory.rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      pointsDelta: Number(r.points_delta),
      balanceAfter: Number(r.balance_after),
      description: String(r.description),
      createdAt: iso(r.created_at),
    })),
  });
});

/**
 * Extrato de ganhos de um usuário (afiliado, influenciador ou quem usa o Indique e Ganhe).
 * Mostra de onde veio cada centavo: CPA, % da 1ª recarga, % das recargas seguintes, revshare,
 * indicação antiga; o que está retido, liberado, revogado (MED/estorno), sacado e pendente;
 * prêmios do Indique e Ganhe (lances bônus + pontos) e cada indicado com o que recarregou.
 * Indicado só gera ganho depois de uma recarga PAGA: cadastro sozinho não gera nada.
 */
const EARN_TYPE_SQL = `CASE
         WHEN rc.kind = 'revshare' THEN 'revshare'
         WHEN rc.kind = 'referral' THEN 'referral'
         WHEN rc.details->>'mode' = 'cpa' AND rc.details->>'isFirstPurchase' = 'true' THEN 'cpa'
         WHEN rc.details->>'isFirstPurchase' = 'true' THEN 'percent_first'
         WHEN rc.details->>'isFirstPurchase' = 'false' THEN 'percent_repeat'
         ELSE 'other'
       END`;

const EARN_TYPE_LABEL: Record<string, string> = {
  cpa: "CPA (valor fixo na 1ª recarga do indicado)",
  percent_first: "% da 1ª recarga do indicado",
  percent_repeat: "% das recargas seguintes do indicado",
  revshare: "Revshare (% da perda líquida dos indicados)",
  referral: "Indicação comum (regra antiga)",
  other: "Outros (registros antigos)",
};
const EARN_TYPE_ORDER = ["cpa", "percent_first", "percent_repeat", "revshare", "referral", "other"];

adminRouter.get("/users/:id/earnings", async (req, res) => {
  const userId = String(req.params.id);
  if (!UUID_RE.test(userId)) {
    res.status(400).json({ error: "Usuário inválido" });
    return;
  }
  const exists = await pool.query(`SELECT 1 FROM users WHERE id = $1`, [userId]);
  if (!exists.rowCount) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }

  const [byType, commissions, payoutTotals, payouts, rewardTotals, rewards, referredCount, referred] =
    await Promise.all([
      pool.query(
        `SELECT ${EARN_TYPE_SQL} AS earn_type,
                COUNT(*)::int AS n,
                COALESCE(SUM(rc.amount_cents) FILTER (WHERE rc.status <> 'revoked'), 0)::bigint AS earned,
                COALESCE(SUM(rc.amount_cents) FILTER (WHERE rc.status = 'holding'), 0)::bigint AS holding,
                COALESCE(SUM(rc.amount_cents) FILTER (WHERE rc.status IN ('available', 'paid')), 0)::bigint AS released,
                COALESCE(SUM(rc.amount_cents) FILTER (WHERE rc.status = 'revoked'), 0)::bigint AS revoked
         FROM referral_commissions rc
         WHERE rc.beneficiary_user_id = $1
         GROUP BY 1`,
        [userId]
      ),
      pool.query(
        `SELECT rc.id, rc.kind, rc.rate_bps, rc.amount_cents, rc.status, rc.releases_at, rc.created_at,
                rc.details, rc.referred_user_id, ru.name AS referred_name, ru.deleted_at AS referred_deleted_at,
                p.amount_cents AS payment_amount_cents, p.status AS payment_status,
                ${EARN_TYPE_SQL} AS earn_type
         FROM referral_commissions rc
         LEFT JOIN users ru ON ru.id = rc.referred_user_id
         LEFT JOIN payments p ON p.id = rc.payment_id
         WHERE rc.beneficiary_user_id = $1
         ORDER BY rc.created_at DESC
         LIMIT 100`,
        [userId]
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(amount_cents) FILTER (WHERE kind <> 'prize' AND mode = 'pix' AND status = 'completed'), 0)::bigint AS paid_pix,
           COALESCE(SUM(amount_cents) FILTER (WHERE kind <> 'prize' AND mode = 'pix' AND status IN ('pending', 'processing')), 0)::bigint AS requested,
           COALESCE(SUM(amount_cents) FILTER (WHERE kind <> 'prize' AND mode = 'tokens' AND status = 'completed'), 0)::bigint AS to_tokens,
           COALESCE(SUM(amount_cents) FILTER (WHERE kind <> 'prize' AND status IN ('rejected', 'failed')), 0)::bigint AS rejected,
           COALESCE(SUM(amount_cents) FILTER (WHERE kind <> 'prize' AND status = ANY($2::text[])), 0)::bigint AS consuming,
           COALESCE(SUM(amount_cents) FILTER (WHERE kind = 'prize' AND status = 'completed'), 0)::bigint AS prize_paid,
           COALESCE(SUM(amount_cents) FILTER (WHERE kind = 'prize' AND status IN ('pending', 'processing')), 0)::bigint AS prize_pending
         FROM referral_redemptions WHERE user_id = $1`,
        [userId, REDEMPTION_CONSUMING_STATUSES]
      ),
      pool.query(
        `SELECT id, kind, mode, amount_cents, tokens_credited, status, paid_manually,
                receipt_upload_id IS NOT NULL AS has_receipt, created_at, processed_at, failure_reason
         FROM referral_redemptions
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [userId]
      ),
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE revoked_at IS NULL)::int AS friends,
                COUNT(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked,
                COALESCE(SUM(bonus_tokens) FILTER (WHERE revoked_at IS NULL), 0)::bigint AS bonus,
                COALESCE(SUM(rebuy_points) FILTER (WHERE revoked_at IS NULL), 0)::bigint AS points
         FROM referral_reward_grants WHERE beneficiary_user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT g.id, g.referred_user_id, g.package_name, g.bonus_tokens, g.rebuy_points,
                g.points_status, g.revoked_at, g.created_at, ru.name AS referred_name,
                ru.deleted_at AS referred_deleted_at, p.amount_cents AS payment_amount_cents
         FROM referral_reward_grants g
         LEFT JOIN users ru ON ru.id = g.referred_user_id
         LEFT JOIN payments p ON p.id = g.payment_id
         WHERE g.beneficiary_user_id = $1
         ORDER BY g.created_at DESC
         LIMIT 100`,
        [userId]
      ),
      pool.query(`SELECT COUNT(*)::int AS n FROM users WHERE referred_by_user_id = $1`, [userId]),
      pool.query(
        `SELECT r.id, r.name, r.created_at, r.deleted_at,
                pay.first_paid_at, pay.recharges, pay.recharged_cents, pay.med_count,
                (SELECT COALESCE(SUM(rc.amount_cents), 0)::bigint FROM referral_commissions rc
                  WHERE rc.beneficiary_user_id = $1 AND rc.referred_user_id = r.id
                    AND rc.status <> 'revoked') AS commission_cents
         FROM users r
         LEFT JOIN LATERAL (
           SELECT MIN(p.paid_at) FILTER (WHERE p.kind = 'token_package' AND p.status = 'paid') AS first_paid_at,
                  COUNT(*) FILTER (WHERE p.kind = 'token_package' AND p.status = 'paid')::int AS recharges,
                  COALESCE(SUM(p.amount_cents) FILTER (WHERE p.kind = 'token_package' AND p.status = 'paid'), 0)::bigint AS recharged_cents,
                  COUNT(*) FILTER (WHERE p.status IN ('contested', 'chargedback', 'refunded') OR p.refund_status IS NOT NULL)::int AS med_count
           FROM payments p WHERE p.user_id = r.id
         ) pay ON TRUE
         WHERE r.referred_by_user_id = $1
         ORDER BY r.created_at DESC
         LIMIT 200`,
        [userId]
      ),
    ]);

  const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
  const nameOf = (name: unknown, deletedAt: unknown) =>
    deletedAt ? "Conta excluída" : String(name || "—");

  const typeRows = new Map(byType.rows.map((r) => [String(r.earn_type), r]));
  const types = EARN_TYPE_ORDER.filter((k) => typeRows.has(k)).map((k) => {
    const r = typeRows.get(k)!;
    return {
      key: k,
      label: EARN_TYPE_LABEL[k],
      count: Number(r.n),
      earnedCents: Number(r.earned),
      holdingCents: Number(r.holding),
      releasedCents: Number(r.released),
      revokedCents: Number(r.revoked),
    };
  });
  const sum = (f: (t: (typeof types)[number]) => number) => types.reduce((acc, t) => acc + f(t), 0);
  const pt = payoutTotals.rows[0];
  const releasedCents = sum((t) => t.releasedCents);
  const rawBalanceCents = releasedCents - Number(pt.consuming);
  const rt = rewardTotals.rows[0];

  res.json({
    summary: {
      earnedCents: sum((t) => t.earnedCents),
      holdingCents: sum((t) => t.holdingCents),
      releasedCents,
      revokedCents: sum((t) => t.revokedCents),
      paidPixCents: Number(pt.paid_pix),
      requestedCents: Number(pt.requested),
      convertedToTokensCents: Number(pt.to_tokens),
      rejectedCents: Number(pt.rejected),
      availableCents: Math.max(0, rawBalanceCents),
      // Negativo = sacou comissão que depois foi revogada (MED): novos saques ficam bloqueados.
      rawBalanceCents,
      prizePaidCents: Number(pt.prize_paid),
      prizePendingCents: Number(pt.prize_pending),
    },
    byType: types,
    referralRewards: {
      friendsRewarded: Number(rt.friends),
      revokedFriends: Number(rt.revoked),
      bonusTokens: Number(rt.bonus),
      rebuyPoints: Number(rt.points),
      items: rewards.rows.map((r) => ({
        id: String(r.id),
        referredUserId: String(r.referred_user_id),
        referredName: nameOf(r.referred_name, r.referred_deleted_at),
        packageName: String(r.package_name || ""),
        rechargeCents: r.payment_amount_cents === null ? null : Number(r.payment_amount_cents),
        bonusTokens: Number(r.bonus_tokens),
        rebuyPoints: Number(r.rebuy_points),
        status: r.revoked_at ? "revoked" : String(r.points_status || "released"),
        createdAt: iso(r.created_at),
      })),
    },
    referred: {
      total: Number(referredCount.rows[0].n),
      items: referred.rows.map((r) => ({
        userId: String(r.id),
        name: nameOf(r.name, r.deleted_at),
        signupAt: iso(r.created_at),
        firstPaidAt: iso(r.first_paid_at),
        recharges: Number(r.recharges || 0),
        rechargedCents: Number(r.recharged_cents || 0),
        medCount: Number(r.med_count || 0),
        commissionCents: Number(r.commission_cents || 0),
      })),
    },
    commissions: commissions.rows.map((r) => {
      const d = (r.details || {}) as Record<string, unknown>;
      return {
        id: String(r.id),
        type: String(r.earn_type),
        typeLabel: EARN_TYPE_LABEL[String(r.earn_type)] || "Outros",
        referredName: r.referred_user_id ? nameOf(r.referred_name, r.referred_deleted_at) : "—",
        baseCents:
          String(r.kind) === "revshare"
            ? Number(d.netLossCents || 0)
            : r.payment_amount_cents === null
              ? null
              : Number(r.payment_amount_cents),
        paymentStatus: r.payment_status ? String(r.payment_status) : null,
        rateBps: Number(r.rate_bps || 0),
        amountCents: Number(r.amount_cents),
        limitedBy: d.limitedBy ? String(d.limitedBy) : null,
        status: String(r.status),
        releasesAt: iso(r.releases_at),
        createdAt: iso(r.created_at),
      };
    }),
    payouts: payouts.rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      mode: String(r.mode),
      amountCents: Number(r.amount_cents),
      tokensCredited: Number(r.tokens_credited || 0),
      status: String(r.status),
      paidManually: Boolean(r.paid_manually),
      hasReceipt: Boolean(r.has_receipt),
      failureReason: r.failure_reason ? String(r.failure_reason) : null,
      createdAt: iso(r.created_at),
      processedAt: iso(r.processed_at),
    })),
  });
});

/**
 * Excluir usuário. Sem histórico (nenhum pagamento, lance, entrega ou cortesia) → apagado de vez.
 * Com histórico → conta excluída: dados pessoais apagados, login impossível, saldo zerado;
 * pagamentos e lances continuam no banco (registro financeiro), ligados a "Conta excluída".
 */
adminRouter.delete("/users/:id", async (req, res) => {
  const userId = String(req.params.id);
  if (!UUID_RE.test(userId)) {
    res.status(400).json({ error: "Usuário inválido" });
    return;
  }
  if (userId === req.user!.id) {
    res.status(400).json({ error: "Você não pode excluir sua própria conta" });
    return;
  }
  try {
    const out = await withTransaction(async (client) => {
      const u = await client.query(
        `SELECT id, name, email, role FROM users
         WHERE id = $1 AND deleted_at IS NULL AND email NOT LIKE '%@sys.internal'
         FOR UPDATE`,
        [userId]
      );
      if (u.rowCount === 0) throw new AdminRuleError(404, "Usuário não encontrado");
      if (u.rows[0].role === "admin") {
        throw new AdminRuleError(409, "Contas de administrador não podem ser excluídas por aqui.");
      }
      const open = await client.query(
        `SELECT
           EXISTS (SELECT 1 FROM shipments WHERE user_id = $1
                     AND status IN ('awaiting_address', 'preparing', 'shipped', 'cash_pending')) AS open_shipment,
           EXISTS (SELECT 1 FROM payments WHERE user_id = $1 AND status = 'pending'
                     AND (expires_at IS NULL OR expires_at > NOW())) AS pending_pix,
           EXISTS (SELECT 1 FROM referral_redemptions WHERE user_id = $1
                     AND status IN ('pending', 'processing')) AS pending_payout,
           EXISTS (SELECT 1 FROM auctions WHERE last_bidder_id = $1 AND status = 'live') AS leading_live`,
        [userId]
      );
      const o = open.rows[0];
      if (o.open_shipment) {
        throw new AdminRuleError(409, "Este usuário tem uma entrega em andamento. Conclua ou cancele a entrega antes.");
      }
      if (o.pending_pix) {
        throw new AdminRuleError(409, "Este usuário tem um PIX gerado e ainda válido. Aguarde vencer antes de excluir.");
      }
      if (o.pending_payout) {
        throw new AdminRuleError(409, "Este usuário tem um saque em análise. Conclua ou recuse o saque antes.");
      }
      if (o.leading_live) {
        throw new AdminRuleError(409, "Este usuário está liderando uma disputa ao vivo. Aguarde a disputa terminar.");
      }
      const hist = await client.query(
        `SELECT EXISTS (SELECT 1 FROM payments WHERE user_id = $1)
             OR EXISTS (SELECT 1 FROM bids WHERE user_id = $1)
             OR EXISTS (SELECT 1 FROM shipments WHERE user_id = $1)
             OR EXISTS (SELECT 1 FROM courtesy_grants WHERE user_id = $1 OR admin_id = $1) AS has_history`,
        [userId]
      );
      // Indicados deste usuário deixam de gerar comissão para ele.
      await client.query(
        `UPDATE users SET referred_by_user_id = NULL WHERE referred_by_user_id = $1`,
        [userId]
      );
      if (!hist.rows[0].has_history) {
        await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
        return { mode: "deleted" as const, name: String(u.rows[0].name), email: String(u.rows[0].email) };
      }
      const tag = `excluido-${userId}`;
      const oldCpf = await client.query(`SELECT cpf FROM users WHERE id = $1`, [userId]);
      const fp = cpfFingerprint(oldCpf.rows[0]?.cpf);
      if (fp) {
        await client.query(
          `INSERT INTO former_account_cpfs (cpf_hash, user_id) VALUES ($1, $2)
           ON CONFLICT (cpf_hash) DO NOTHING`,
          [fp, userId]
        );
      }
      await client.query(
        `UPDATE users SET
           name = 'Conta excluída', username = $2, email = $3, phone = '', cpf = $2,
           referral_code = $2, password_hash = $4, is_blocked = TRUE, allow_courtesy = FALSE,
           cpf_verified = FALSE, paid_tokens = 0, bonus_tokens = 0, courtesy_tokens = 0,
           rebuy_points = 0, deleted_at = NOW()
         WHERE id = $1`,
        [userId, tag, `${tag}@excluido.invalid`, `deleted:${crypto.randomUUID()}`]
      );
      await client.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM user_addresses WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM autobids WHERE user_id = $1`, [userId]);
      await client.query(`UPDATE affiliates SET active = FALSE WHERE user_id = $1`, [userId]);
      return { mode: "anonymized" as const, name: String(u.rows[0].name), email: String(u.rows[0].email) };
    });
    await writeAuditLog({
      actorUserId: req.user!.id,
      action: out.mode === "deleted" ? "user.deleted" : "user.anonymized",
      targetType: "user",
      targetId: userId,
      metadata: { name: out.name, email: out.email },
      requestId: req.requestId,
    });
    res.json({ mode: out.mode });
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

/**
 * Admin define qual afiliado trouxe o usuário (ou remove o vínculo com null).
 * O vínculo vale só daqui para frente: `referred_at` = agora, então compras anteriores
 * não geram comissão por recarga nem entram no revshare do novo afiliado.
 */
adminRouter.patch("/users/:id/referrer", async (req, res) => {
  const parsed = adminSetReferrerSchema.safeParse(req.body);
  const userId = String(req.params.id);
  if (!parsed.success || !/^[0-9a-f-]{36}$/i.test(userId)) {
    res.status(400).json({ error: parsed.success ? "Usuário inválido" : parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const { referrerUserId } = parsed.data;
  if (referrerUserId === userId) {
    res.status(400).json({ error: "O usuário não pode ser afiliado de si mesmo" });
    return;
  }

  const out = await withTransaction(async (client) => {
    const uRes = await client.query(
      `SELECT id, referred_by_user_id FROM users WHERE id = $1 FOR UPDATE`,
      [userId]
    );
    if (uRes.rowCount === 0) return { status: 404, error: "Usuário não encontrado" } as const;
    const previous = uRes.rows[0].referred_by_user_id ? String(uRes.rows[0].referred_by_user_id) : null;

    if (referrerUserId) {
      const affRes = await client.query(
        `SELECT a.user_id, u.referred_by_user_id
         FROM affiliates a JOIN users u ON u.id = a.user_id
         WHERE a.user_id = $1 AND a.active = TRUE`,
        [referrerUserId]
      );
      if (affRes.rowCount === 0) {
        return { status: 400, error: "Escolha um afiliado ativo" } as const;
      }
      // Ciclo direto: A indicou B e B passaria a ter indicado A.
      if (String(affRes.rows[0].referred_by_user_id || "") === userId) {
        return { status: 400, error: "Este afiliado foi indicado por este usuário (vínculo circular)" } as const;
      }
    }
    if (previous === referrerUserId) return { status: 200, unchanged: true } as const;

    await client.query(
      `UPDATE users
       SET referred_by_user_id = $1,
           referred_at = CASE WHEN $1::uuid IS NULL THEN NULL ELSE NOW() END,
           revshare_settled_at = NOW()
       WHERE id = $2`,
      [referrerUserId, userId]
    );
    await writeAuditLog(
      {
        actorUserId: req.user!.id,
        action: "user.referrer_set",
        targetType: "user",
        targetId: userId,
        metadata: { previousReferrerUserId: previous, referrerUserId },
        requestId: req.requestId,
      },
      client
    );
    return { status: 200, unchanged: false } as const;
  });

  if ("error" in out) {
    res.status(out.status).json({ error: out.error });
    return;
  }
  res.json({ ok: true, unchanged: out.unchanged });
});

adminRouter.post("/users/:id/tokens", async (req, res) => {
  const parsed = grantCourtesySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || "Dados inválidos",
    });
    return;
  }
  const userId = String(req.params.id);
  const { amount, reason } = parsed.data;

  const updated = await withTransaction(async (client) => {
    const u = await client.query(
      `UPDATE users SET courtesy_tokens = courtesy_tokens + $1 WHERE id = $2 RETURNING * `,
      [amount, userId]
    );
    if (u.rowCount === 0) return null;
    await client.query(
      `INSERT INTO courtesy_grants(user_id, admin_id, amount, reason)
       VALUES($1, $2, $3, $4)`,
      [userId, req.user!.id, amount, reason]
    );
    await writeAuditLog(
      {
        actorUserId: req.user!.id,
        action: "user.courtesy_granted",
        targetType: "user",
        targetId: userId,
        metadata: { amount, reason },
        requestId: req.requestId,
      },
      client
    );
    return mapUserRow(u.rows[0]);
  });

  if (!updated) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }
  res.json({ user: updated });
});

adminRouter.post("/users/:id/allow-courtesy", async (req, res) => {
  const userId = String(req.params.id);
  const u = await pool.query(
    `UPDATE users SET allow_courtesy = NOT allow_courtesy WHERE id = $1 RETURNING * `,
    [userId]
  );
  if (u.rowCount === 0) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "user.allow_courtesy_toggled",
    targetType: "user",
    targetId: userId,
    metadata: { allowCourtesy: Boolean(u.rows[0].allow_courtesy) },
    requestId: req.requestId,
  });
  res.json({ user: mapUserRow(u.rows[0]) });
});

adminRouter.post("/users/:id/block", async (req, res) => {
  const userId = String(req.params.id);
  if (userId === req.user!.id) {
    res.status(400).json({ error: "Você não pode bloquear sua própria conta" });
    return;
  }
  const u = await pool.query(
    `UPDATE users SET is_blocked = NOT is_blocked WHERE id = $1 RETURNING * `,
    [userId]
  );
  if (u.rowCount === 0) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: u.rows[0].is_blocked ? "user.blocked" : "user.unblocked",
    targetType: "user",
    targetId: userId,
    requestId: req.requestId,
  });
  res.json({ user: mapUserRow(u.rows[0]) });
});

// Ajuste manual de pontos de recompra (com auditoria e extrato obrigatório)
adminRouter.post("/users/:id/rebuy-points", async (req, res) => {
  const userId = String(req.params.id);
  if (!UUID_RE.test(userId)) {
    res.status(400).json({ error: "Usuário inválido" });
    return;
  }
  const parsed = adminAdjustRebuyPointsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;
  const ledgerKind = d.mode === "redemption" ? "manual_redemption" : "manual_adjustment";

  try {
    const out = await withTransaction(async (client) => {
      const uRes = await client.query(
        `SELECT * FROM users
         WHERE id = $1 AND deleted_at IS NULL AND email NOT LIKE '%@sys.internal'
         FOR UPDATE`,
        [userId]
      );
      if (uRes.rowCount === 0) {
        throw new AdminRuleError(404, "Usuário não encontrado");
      }
      const before = Number(uRes.rows[0].rebuy_points || 0);
      const after = before + d.delta;
      if (after < 0) {
        throw new AdminRuleError(
          400,
          `Saldo de pontos não pode ficar negativo (saldo atual: ${before})`
        );
      }

      const upd = await client.query(
        `UPDATE users SET rebuy_points = $1 WHERE id = $2 RETURNING *`,
        [after, userId]
      );
      const ledRes = await client.query(
        `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, description)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [userId, ledgerKind, d.delta, after, d.description]
      );
      await writeAuditLog(
        {
          actorUserId: req.user!.id,
          action: "user.rebuy_points_adjusted",
          targetType: "user",
          targetId: userId,
          metadata: {
            before,
            delta: d.delta,
            after,
            mode: d.mode,
            kind: ledgerKind,
            description: d.description,
          },
          requestId: req.requestId,
        },
        client
      );
      const le = ledRes.rows[0];
      return {
        user: mapUserRow(upd.rows[0]),
        ledgerEntry: {
          id: String(le.id),
          kind: String(le.kind),
          pointsDelta: Number(le.points_delta),
          balanceAfter: Number(le.balance_after),
          description: String(le.description),
          createdAt: new Date(String(le.created_at)).toISOString(),
        },
      };
    });
    res.json(out);
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

// Registro manual de produtos ganhos / arrematados (recuperação de histórico sem afetar auctions/payments/revshare)
adminRouter.post("/users/:id/manual-wins", async (req, res) => {
  const userId = String(req.params.id);
  if (!UUID_RE.test(userId)) {
    res.status(400).json({ error: "Usuário inválido" });
    return;
  }
  const parsed = adminCreateManualWinSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;
  const auditReason = (d.reason || d.notes || "").trim();
  const wonAtIso = d.wonAt ? new Date(d.wonAt).toISOString() : new Date().toISOString();

  try {
    const out = await withTransaction(async (client) => {
      const uRes = await client.query(
        `SELECT * FROM users
         WHERE id = $1 AND deleted_at IS NULL AND email NOT LIKE '%@sys.internal'
         FOR UPDATE`,
        [userId]
      );
      if (uRes.rowCount === 0) {
        throw new AdminRuleError(404, "Usuário não encontrado");
      }
      let prod: { id: string; name: string; images: unknown; retail_price_cents: number };
      let customProductCreated = false;
      if (d.customProduct) {
        const imageUrl = (d.customProduct.imageUrl || "").trim();
        if (imageUrl && !/^https:\/\/|^\/(products|uploads)\//.test(imageUrl)) {
          throw new AdminRuleError(
            400,
            "URL da imagem inválida. Envie a foto pelo botão ou use um link https://."
          );
        }
        const slug = `${slugify(d.customProduct.name)}-${crypto.randomBytes(3).toString("hex")}`;
        const createdProd = await client.query(
          `INSERT INTO products (
             name, slug, description, images, retail_price_cents, cost_cents,
             stock, active, always_on
           )
           VALUES ($1, $2, $3, $4::jsonb, $5, 0, 0, FALSE, FALSE)
           RETURNING id, name, images, retail_price_cents`,
          [
            d.customProduct.name,
            slug,
            "Produto cadastrado via registro manual de histórico.",
            JSON.stringify(imageUrl ? [imageUrl] : []),
            d.customProduct.retailPriceCents,
          ]
        );
        prod = createdProd.rows[0];
        customProductCreated = true;
      } else {
        const pRes = await client.query(
          `SELECT id, name, images, retail_price_cents FROM products WHERE id = $1`,
          [d.productId]
        );
        if (pRes.rowCount === 0) {
          throw new AdminRuleError(404, "Produto não encontrado");
        }
        prod = pRes.rows[0];
      }
      const targetProductId = String(prod.id);
      const rebuyBefore = Number(uRes.rows[0].rebuy_points || 0);
      let rebuyAfter = rebuyBefore;
      let userRow = uRes.rows[0];

      if (d.deductPoints && d.pointsSpent && d.pointsSpent > 0) {
        if (rebuyBefore < d.pointsSpent) {
          throw new AdminRuleError(
            400,
            `Saldo de pontos insuficiente para descontar ${d.pointsSpent} pts (saldo atual: ${rebuyBefore})`
          );
        }
        rebuyAfter = rebuyBefore - d.pointsSpent;
        const uUpd = await client.query(
          `UPDATE users SET rebuy_points = $1 WHERE id = $2 RETURNING *`,
          [rebuyAfter, userId]
        );
        userRow = uUpd.rows[0];
        await client.query(
          `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, reference_id, description)
           VALUES ($1, 'manual_redemption', $2, $3, $4, $5)`,
          [
            userId,
            -d.pointsSpent,
            rebuyAfter,
            targetProductId,
            `Resgate manual (${String(prod.name)}): ${auditReason}`,
          ]
        );
      }

      const addrRes = await client.query(
        `SELECT cep, street, number, complement, district, city, state
         FROM user_addresses WHERE user_id = $1`,
        [userId]
      );
      const addrSnapshot = addrRes.rowCount
        ? {
            cep: String(addrRes.rows[0].cep).trim(),
            street: String(addrRes.rows[0].street),
            number: String(addrRes.rows[0].number),
            complement: String(addrRes.rows[0].complement || ""),
            district: String(addrRes.rows[0].district),
            city: String(addrRes.rows[0].city),
            state: String(addrRes.rows[0].state).trim(),
          }
        : null;

      const shipIns = await client.query(
        `INSERT INTO shipments (
           auction_id, user_id, product_id, source, status, carrier, tracking_code,
           address_snapshot, is_manual, manual_final_price_cents, manual_bids_used,
           manual_points_spent, manual_notes, won_at, created_at, updated_at
         )
         VALUES (
           NULL, $1, $2, $3, $4, '', '',
           $5, TRUE, $6, $7,
           $8, $9, $10, NOW(), NOW()
         )
         RETURNING id`,
        [
          userId,
          targetProductId,
          d.source,
          d.status,
          addrSnapshot ? JSON.stringify(addrSnapshot) : null,
          d.finalPriceCents ?? null,
          d.bidsUsed ?? null,
          d.pointsSpent ?? null,
          auditReason,
          wonAtIso,
        ]
      );
      const shipmentId = String(shipIns.rows[0].id);

      await writeAuditLog(
        {
          actorUserId: req.user!.id,
          action: "user.manual_win_recorded",
          targetType: "shipment",
          targetId: shipmentId,
          metadata: {
            userId,
            productId: targetProductId,
            productName: String(prod.name),
            customProductCreated,
            source: d.source,
            status: d.status,
            finalPriceCents: d.finalPriceCents ?? null,
            bidsUsed: d.bidsUsed ?? null,
            pointsSpent: d.pointsSpent ?? null,
            deductPoints: d.deductPoints,
            rebuyBefore,
            rebuyAfter,
            wonAt: wonAtIso,
            reason: auditReason,
          },
          requestId: req.requestId,
        },
        client
      );

      const fullShip = await client.query(
        `SELECT s.*,
                p.name AS product_name,
                p.images AS product_images,
                p.retail_price_cents AS product_retail_price_cents,
                COALESCE(s.manual_final_price_cents, 0) AS final_price_cents,
                u.name AS winner_name,
                u.email AS winner_email,
                u.state AS winner_state
         FROM shipments s
         JOIN products p ON p.id = s.product_id
         JOIN users u ON u.id = s.user_id
         WHERE s.id = $1`,
        [shipmentId]
      );

      return {
        shipment: mapShipmentRow(fullShip.rows[0], true),
        user: mapUserRow(userRow),
      };
    });
    res.status(201).json(out);
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

// Influenciadores (gestão dedicada, separada de afiliados comuns)
function generateValidSyntheticCpf(): string {
  const n = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  if (n.every((d) => d === n[0])) n[0] = (n[0] + 1) % 10;
  const dv = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += n[i] * (len + 1 - i);
    const d = (sum * 10) % 11;
    return d === 10 ? 0 : d;
  };
  n.push(dv(9));
  n.push(dv(10));
  return n.join("");
}

function buildInfluencerCodeBase(name: string): string {
  const base =
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 14) || "influencer";
  return `${base}${Math.floor(100 + Math.random() * 900)}`;
}

adminRouter.get("/influencers", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>, 25);
  const search = readSearch(req.query.q);
  const where = [
    `(u.is_influencer = TRUE OR a.kind = 'influencer')`,
    `u.deleted_at IS NULL`,
    `u.email NOT LIKE '%@sys.internal'`,
  ];
  const params: unknown[] = [];
  if (search) {
    params.push(search);
    const i = params.length;
    where.push(
      `(u.name ILIKE $${i} OR u.email ILIKE $${i} OR u.username ILIKE $${i} OR COALESCE(a.code, '') ILIKE $${i})`
    );
  }
  const whereSql = where.join(" AND ");
  const [totalRes, result] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS n
       FROM users u
       LEFT JOIN affiliates a ON a.user_id = u.id
       WHERE ${whereSql}`,
      params
    ),
    pool.query(
      `SELECT u.*,
              a.id AS affiliate_id,
              a.code AS affiliate_code,
              a.purchase_mode,
              a.commission_bps,
              a.cpa_cents,
              a.revshare_bps,
              a.active AS affiliate_active,
              (SELECT COUNT(*)::int FROM users r WHERE r.referred_by_user_id = u.id AND r.deleted_at IS NULL) AS signups,
              (SELECT COALESCE(SUM(p.amount_cents), 0)::bigint
                 FROM payments p JOIN users r ON r.id = p.user_id
                 WHERE r.referred_by_user_id = u.id AND p.kind = 'token_package' AND p.status = 'paid') AS gross_sales,
              (SELECT COALESCE(SUM(rc.amount_cents), 0)::bigint
                 FROM referral_commissions rc
                 WHERE rc.beneficiary_user_id = u.id AND rc.status <> 'revoked') AS earned,
              (SELECT COUNT(*)::int FROM shipments s WHERE s.user_id = u.id AND s.is_manual = TRUE) AS manual_wins_count
       FROM users u
       LEFT JOIN affiliates a ON a.user_id = u.id
       WHERE ${whereSql}
       ORDER BY u.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    ),
  ]);
  res.json({
    total: Number(totalRes.rows[0]?.n || 0),
    page,
    pageSize,
    influencers: result.rows.map((r) => {
      const paid = Number(r.paid_tokens || 0);
      const bonus = Number(r.bonus_tokens || 0);
      const courtesy = Number(r.courtesy_tokens || 0);
      const rebuy = Number(r.rebuy_points || 0);
      return {
        userId: String(r.id),
        affiliateId: r.affiliate_id ? String(r.affiliate_id) : "",
        name: String(r.name),
        username: String(r.username),
        email: String(r.email),
        state: String(r.state || "").trim(),
        code: String(r.affiliate_code || r.referral_code || ""),
        purchaseMode: String(r.purchase_mode || "cpa"),
        commissionBps: Number(r.commission_bps || 0),
        cpaCents: Number(r.cpa_cents ?? 1000),
        revshareBps: Number(r.revshare_bps || 0),
        active: Boolean(r.affiliate_active ?? true),
        isBlocked: Boolean(r.is_blocked),
        tokens: { total: paid + bonus + courtesy, paid, bonus, courtesy, rebuy },
        signups: Number(r.signups || 0),
        grossSalesCents: Number(r.gross_sales || 0),
        earnedCents: Number(r.earned || 0),
        manualWinsCount: Number(r.manual_wins_count || 0),
        createdAt: new Date(String(r.created_at)).toISOString(),
      };
    }),
  });
});

adminRouter.post("/influencers", async (req, res) => {
  const parsed = adminCreateInfluencerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;
  const capError = await revshareCapError(d.revshareBps);
  if (capError) {
    res.status(400).json({ error: capError });
    return;
  }

  try {
    const out = await withTransaction(async (client) => {
      const dupEmail = await client.query(
        `SELECT 1 FROM users WHERE email = $1`,
        [d.email]
      );
      if (dupEmail.rowCount) {
        throw new AdminRuleError(409, "Já existe uma conta com este e-mail.");
      }

      let cpf = d.cpf || "";
      if (cpf) {
        const dupCpf = await client.query(`SELECT 1 FROM users WHERE cpf = $1`, [cpf]);
        if (dupCpf.rowCount) {
          throw new AdminRuleError(409, "Já existe uma conta com este CPF.");
        }
      } else {
        for (let i = 0; i < 10; i++) {
          const candidate = generateValidSyntheticCpf();
          const exists = await client.query(`SELECT 1 FROM users WHERE cpf = $1`, [candidate]);
          if (!exists.rowCount) {
            cpf = candidate;
            break;
          }
        }
        if (!cpf) throw new AdminRuleError(500, "Não foi possível gerar CPF único");
      }

      let code = d.code || "";
      if (code) {
        const dupCode = await client.query(
          `SELECT 1 FROM affiliates WHERE code = $1`,
          [code]
        );
        const dupRef = await client.query(
          `SELECT 1 FROM users WHERE referral_code = $1`,
          [code]
        );
        if (dupCode.rowCount || dupRef.rowCount) {
          throw new AdminRuleError(409, "Esse código de indicação já está em uso.");
        }
      } else {
        for (let i = 0; i < 10; i++) {
          const candidate = buildInfluencerCodeBase(d.name);
          const dup = await client.query(
            `SELECT 1 FROM affiliates WHERE code = $1
             UNION SELECT 1 FROM users WHERE referral_code = $1`,
            [candidate]
          );
          if (!dup.rowCount) {
            code = candidate;
            break;
          }
        }
        if (!code) code = `inf_${crypto.randomBytes(4).toString("hex")}`;
      }

      let username = "";
      for (let i = 0; i < 10; i++) {
        const candidate = buildUsernameFromName(d.name);
        const dup = await client.query(`SELECT 1 FROM users WHERE username = $1`, [candidate]);
        if (!dup.rowCount) {
          username = candidate;
          break;
        }
      }
      if (!username) username = `inf${crypto.randomBytes(4).toString("hex")}`;

      const passwordHash = await hashPassword(d.password);
      const phone = d.phone || "11900000000";

      // SEMPRE role = 'user' — nenhuma rota HTTP pode criar ou promover admin.
      const uIns = await client.query(
        `INSERT INTO users (
           name, username, email, phone, cpf, state, password_hash, role,
           is_influencer, paid_tokens, bonus_tokens, courtesy_tokens, rebuy_points,
           cpf_verified, allow_courtesy, is_blocked, referral_code
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, 'user',
           TRUE, $8, $9, $10, $11,
           TRUE, TRUE, FALSE, $12
         )
         RETURNING *`,
        [
          d.name,
          username,
          d.email,
          phone,
          cpf,
          d.state,
          passwordHash,
          d.paidTokens,
          d.bonusTokens,
          d.courtesyTokens,
          d.rebuyPoints,
          code,
        ]
      );
      const userRow = uIns.rows[0];
      const userId = String(userRow.id);

      const affIns = await client.query(
        `INSERT INTO affiliates (
           user_id, code, kind, commission_bps, first_purchase_bps,
           purchase_mode, revshare_bps, is_manager, active, cpa_cents
         )
         VALUES ($1, $2, 'influencer', $3, 0, 'cpa', $4, FALSE, TRUE, $5)
         RETURNING *`,
        [userId, code, d.commissionBps, d.revshareBps, d.cpaCents]
      );
      const affRow = affIns.rows[0];

      if (d.rebuyPoints > 0) {
        await client.query(
          `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, description)
           VALUES ($1, 'manual_adjustment', $2, $3, $4)`,
          [userId, d.rebuyPoints, d.rebuyPoints, "Saldo inicial de pontos (criação de influenciador)"]
        );
      }

      await writeAuditLog(
        {
          actorUserId: req.user!.id,
          action: "influencer.created",
          targetType: "user",
          targetId: userId,
          metadata: {
            email: d.email,
            state: d.state,
            code,
            purchaseMode: "cpa",
            commissionBps: d.commissionBps,
            revshareBps: d.revshareBps,
            paidTokens: d.paidTokens,
            bonusTokens: d.bonusTokens,
            courtesyTokens: d.courtesyTokens,
            rebuyPoints: d.rebuyPoints,
          },
          requestId: req.requestId,
        },
        client
      );

      return {
        user: mapUserRow(userRow),
        affiliate: {
          id: String(affRow.id),
          userId,
          code: String(affRow.code),
          kind: "influencer" as const,
          purchaseMode: "cpa" as const,
          commissionBps: Number(affRow.commission_bps || 0),
          cpaCents: Number(affRow.cpa_cents ?? 1000),
          revshareBps: Number(affRow.revshare_bps || 0),
          active: Boolean(affRow.active),
        },
      };
    });

    res.status(201).json(out);
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

adminRouter.patch("/influencers/:id", async (req, res) => {
  const userId = String(req.params.id);
  if (!UUID_RE.test(userId)) {
    res.status(400).json({ error: "Influenciador inválido" });
    return;
  }
  const parsed = adminUpdateInfluencerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;

  try {
    const out = await withTransaction(async (client) => {
      const curRes = await client.query(
        `SELECT u.id, u.is_influencer, a.id AS affiliate_id, a.code, a.commission_bps, a.revshare_bps,
                a.cpa_cents, a.active
         FROM users u
         LEFT JOIN affiliates a ON a.user_id = u.id
         WHERE u.id = $1 AND u.deleted_at IS NULL AND (u.is_influencer = TRUE OR a.kind = 'influencer')
         FOR UPDATE OF u`,
        [userId]
      );
      if (curRes.rowCount === 0) {
        throw new AdminRuleError(404, "Influenciador não encontrado");
      }
      const cur = curRes.rows[0];
      const nextCode = d.code ?? String(cur.code || "");
      const nextCommissionBps = d.commissionBps ?? Number(cur.commission_bps || 0);
      const nextRevshareBps = d.revshareBps ?? Number(cur.revshare_bps || 0);
      const nextCpaCents = d.cpaCents ?? Number(cur.cpa_cents ?? 1000);
      const nextActive = d.active ?? Boolean(cur.active ?? true);
      if (d.revshareBps !== undefined && d.revshareBps > Number(cur.revshare_bps || 0)) {
        const capError = await revshareCapError(d.revshareBps, client);
        if (capError) throw new AdminRuleError(400, capError);
      }

      if (d.code && d.code !== String(cur.code || "")) {
        const dup = await client.query(
          `SELECT 1 FROM affiliates WHERE code = $1 AND user_id <> $2`,
          [d.code, userId]
        );
        if (dup.rowCount) {
          throw new AdminRuleError(409, "Esse código já pertence a outro afiliado/influenciador.");
        }
      }

      const upd = await client.query(
        `UPDATE affiliates
         SET code = $1, commission_bps = $2, revshare_bps = $3, active = $4, kind = 'influencer',
             cpa_cents = $6
         WHERE user_id = $5
         RETURNING *`,
        [nextCode, nextCommissionBps, nextRevshareBps, nextActive, userId, nextCpaCents]
      );

      await writeAuditLog(
        {
          actorUserId: req.user!.id,
          action: "influencer.updated",
          targetType: "user",
          targetId: userId,
          metadata: {
            before: {
              code: String(cur.code || ""),
              commissionBps: Number(cur.commission_bps || 0),
              cpaCents: Number(cur.cpa_cents ?? 1000),
              revshareBps: Number(cur.revshare_bps || 0),
              active: Boolean(cur.active ?? true),
            },
            after: {
              code: nextCode,
              commissionBps: nextCommissionBps,
              cpaCents: nextCpaCents,
              revshareBps: nextRevshareBps,
              active: nextActive,
            },
          },
          requestId: req.requestId,
        },
        client
      );

      const aff = upd.rows[0];
      return {
        affiliate: aff
          ? {
              id: String(aff.id),
              userId,
              code: String(aff.code),
              kind: "influencer" as const,
              purchaseMode: String(aff.purchase_mode || "cpa"),
              commissionBps: Number(aff.commission_bps || 0),
              cpaCents: Number(aff.cpa_cents ?? 1000),
              revshareBps: Number(aff.revshare_bps || 0),
              active: Boolean(aff.active),
            }
          : null,
      };
    });

    res.json(out);
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

// Shipments
const SHIPMENT_STATUSES = [
  "awaiting_payment",
  "awaiting_address",
  "preparing",
  "shipped",
  "delivered",
  "canceled",
  "cash_pending",
  "cash_paid",
];

/**
 * Entregas paginadas. Filtros: status (lista separada por vírgula), q (produto, nome, e-mail),
 * reviewable=1 (enviadas/entregues ainda sem avaliação, para registrar a avaliação do cliente).
 */
adminRouter.get("/shipments", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>);
  const search = readSearch(req.query.q);
  const statuses = String(req.query.status || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => SHIPMENT_STATUSES.includes(s));
  const where: string[] = [];
  const params: unknown[] = [];
  if (statuses.length) {
    params.push(statuses);
    where.push(`s.status = ANY($${params.length}::text[])`);
  }
  if (req.query.reviewable === "1") {
    where.push(`s.status IN ('shipped', 'delivered') AND r.id IS NULL AND u.deleted_at IS NULL`);
  }
  if (search) {
    params.push(search);
    const i = params.length;
    where.push(
      `(COALESCE(p.name, p2.name) ILIKE $${i} OR u.name ILIKE $${i} OR u.email ILIKE $${i} OR s.tracking_code ILIKE $${i})`
    );
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const fromSql = `
     FROM shipments s
     LEFT JOIN auctions a ON a.id = s.auction_id
     LEFT JOIN products p ON p.id = a.product_id
     LEFT JOIN products p2 ON p2.id = s.product_id
     LEFT JOIN reviews r ON r.shipment_id = s.id
     JOIN users u ON u.id = s.user_id
     LEFT JOIN LATERAL (
       SELECT rr.id AS cp_id, rr.status AS cp_status, rr.amount_cents AS cp_amount_cents,
              rr.fee_pct AS cp_fee_pct, rr.pix_key AS cp_pix_key,
              rr.created_at AS cp_created_at, rr.processed_at AS cp_processed_at
       FROM referral_redemptions rr
       WHERE rr.shipment_id = s.id AND rr.kind = 'prize'
       ORDER BY rr.created_at DESC LIMIT 1
     ) cp ON TRUE`;
  const [totalRes, countsRes, result] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS n ${fromSql} ${whereSql}`, params),
    pool.query(`SELECT status, COUNT(*)::int AS n FROM shipments GROUP BY status`),
    pool.query(
      `SELECT
         s.*,
         COALESCE(p.name, p2.name) AS product_name,
         COALESCE(p.images, p2.images) AS product_images,
         COALESCE(s.prize_retail_cents, p.retail_price_cents, p2.retail_price_cents) AS product_retail_price_cents,
         COALESCE(a.price_cents, s.manual_final_price_cents, 0) AS final_price_cents,
         u.name AS winner_name,
         u.email AS winner_email,
         u.state AS winner_state,
         r.id AS review_id,
         cp.*
       ${fromSql}
       ${whereSql}
       ORDER BY s.updated_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    ),
  ]);
  const statusCounts: Record<string, number> = {};
  for (const r of countsRes.rows) statusCounts[String(r.status)] = Number(r.n);
  res.json({
    shipments: result.rows.map((r) => mapShipmentRow(r, true)),
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
    statusCounts,
  });
});

adminRouter.patch("/shipments/:id", async (req, res) => {
  const parsed = updateShipmentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || "Dados de envio inválidos",
    });
    return;
  }

  const d = parsed.data;
  const cur = await pool.query(
    `SELECT s.delivery_choice, s.status, s.source, s.is_manual, s.auction_id, s.user_id,
            u.is_blocked,
            EXISTS (SELECT 1 FROM payments p WHERE p.user_id = s.user_id
                      AND p.status IN ('contested', 'chargedback', 'refunded')) AS has_med,
            EXISTS (SELECT 1 FROM payments p WHERE p.auction_id = s.auction_id
                      AND p.kind = 'auction_win' AND p.status = 'paid') AS win_paid
     FROM shipments s JOIN users u ON u.id = s.user_id
     WHERE s.id = $1`,
    [String(req.params.id)]
  );
  if (cur.rowCount === 0) {
    res.status(404).json({ error: "Entrega não encontrada" });
    return;
  }
  const ship = cur.rows[0];
  if (ship.delivery_choice === "cash" && ship.status !== "awaiting_payment") {
    res.status(409).json({
      error: "Este ganhador escolheu receber em dinheiro: o pagamento é feito em Afiliados & Saques.",
    });
    return;
  }
  // Mudanças de etapa permitidas (o produto só anda para frente; enviado/entregue não volta).
  const from = String(ship.status);
  const allowedFrom: Record<string, string[]> = {
    awaiting_payment: ["awaiting_payment", "awaiting_address", "preparing"],
    awaiting_address: ["awaiting_payment", "awaiting_address", "preparing"],
    preparing: ["awaiting_payment", "awaiting_address", "preparing"],
    shipped: ["preparing", "shipped"],
    delivered: ["shipped", "delivered"],
    canceled: ["awaiting_payment", "awaiting_address", "preparing", "canceled"],
  };
  if (!allowedFrom[d.status]?.includes(from)) {
    res.status(409).json({
      error: `Não dá para mudar de "${from}" para "${d.status}". O envio segue a ordem: preparando → enviado → entregue.`,
    });
    return;
  }
  // Produto só é preparado/enviado com o arremate pago e sem MED aberto do cliente.
  if (["preparing", "shipped", "delivered"].includes(d.status) && d.status !== from) {
    if (ship.source === "auction_win" && !ship.is_manual && !ship.win_paid) {
      res.status(409).json({ error: "O ganhador ainda não pagou o arremate (PIX). Não envie o produto." });
      return;
    }
    if (ship.is_blocked || ship.has_med) {
      res.status(409).json({
        error:
          "Este cliente tem um pagamento contestado/estornado (MED) ou a conta está bloqueada. Não envie o produto até resolver.",
      });
      return;
    }
  }
  const upd = await pool.query(
    `UPDATE shipments
     SET status = $1, carrier = $2, tracking_code = $3, updated_at = NOW()
     WHERE id = $4
     RETURNING id`,
    [d.status, d.carrier, d.trackingCode, String(req.params.id)]
  );
  if (upd.rowCount === 0) {
    res.status(404).json({ error: "Entrega não encontrada" });
    return;
  }

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "shipment.updated",
    targetType: "shipment",
    targetId: String(req.params.id),
    metadata: { status: d.status, carrier: d.carrier },
    requestId: req.requestId,
  });

  const full = await pool.query(
    `SELECT
       s.*,
    COALESCE(p.name, p2.name) AS product_name,
    COALESCE(p.images, p2.images) AS product_images,
    COALESCE(s.prize_retail_cents, p.retail_price_cents, p2.retail_price_cents) AS product_retail_price_cents,
    COALESCE(a.price_cents, s.manual_final_price_cents, 0) AS final_price_cents,
    u.name AS winner_name,
    u.email AS winner_email,
    u.state AS winner_state
     FROM shipments s
     LEFT JOIN auctions a ON a.id = s.auction_id
     LEFT JOIN products p ON p.id = a.product_id
     LEFT JOIN products p2 ON p2.id = s.product_id
     JOIN users u ON u.id = s.user_id
     WHERE s.id = $1`,
    [String(req.params.id)]
  );

  res.json({ shipment: mapShipmentRow(full.rows[0], true) });
});

// UGC Moderation: Reviews & Unboxing Videos (+10 bonus lances)
adminRouter.get("/reviews", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>, 20);
  const totalRes = await pool.query(`SELECT COUNT(*)::int AS n FROM reviews`);
  const result = await pool.query(
    `SELECT r.*, u.name AS user_name, u.state AS user_state, COALESCE(p.name, 'Produto') AS product_name
     FROM reviews r
     JOIN users u ON u.id = r.user_id
     JOIN shipments s ON s.id = r.shipment_id
     LEFT JOIN auctions a ON a.id = s.auction_id
     LEFT JOIN products p ON p.id = COALESCE(s.product_id, a.product_id)
     ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset]
  );
  res.json({
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
    reviews: result.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      userName: String(r.user_name),
      userPlace: String(r.user_state).trim(),
      shipmentId: String(r.shipment_id),
      productName: String(r.product_name),
      rating: Number(r.rating),
      comment: String(r.comment),
      status: r.status,
      createdAt: new Date(String(r.created_at)).toISOString(),
      source: r.source === "support" ? "support" : "customer",
    })),
  });
});

/**
 * Registra uma avaliação que o cliente mandou por fora (ex.: WhatsApp).
 * Sempre ligada a uma entrega real já enviada; o autor é o dono da entrega.
 */
adminRouter.post("/reviews", async (req, res) => {
  const parsed = adminCreateReviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Avaliação inválida" });
    return;
  }
  const d = parsed.data;
  const shipRes = await pool.query(
    `SELECT s.id, s.user_id, s.auction_id, s.status, u.email
     FROM shipments s JOIN users u ON u.id = s.user_id
     WHERE s.id = $1`,
    [d.shipmentId]
  );
  const ship = shipRes.rows[0];
  if (!ship || String(ship.email).endsWith("@sys.internal")) {
    res.status(404).json({ error: "Entrega não encontrada" });
    return;
  }
  if (!["shipped", "delivered"].includes(String(ship.status))) {
    res.status(409).json({ error: "Só dá para avaliar uma entrega que já foi enviada" });
    return;
  }
  const ins = await pool.query(
    `INSERT INTO reviews (user_id, shipment_id, auction_id, rating, comment, status, source, created_by)
     VALUES ($1, $2, $3, $4, $5, 'approved', 'support', $6)
     ON CONFLICT (shipment_id) DO NOTHING
     RETURNING id`,
    [ship.user_id, d.shipmentId, ship.auction_id, d.rating, d.comment, req.user!.id]
  );
  if (!ins.rowCount) {
    res.status(409).json({ error: "Essa entrega já tem uma avaliação" });
    return;
  }
  const reviewId = String(ins.rows[0].id);
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "review.registered_by_support",
    targetType: "review",
    targetId: reviewId,
    metadata: { shipmentId: d.shipmentId, customerUserId: String(ship.user_id), rating: d.rating },
    requestId: req.requestId,
  });
  res.status(201).json({ ok: true, id: reviewId });
});

adminRouter.delete("/reviews/:id", async (req, res) => {
  const del = await pool.query(
    `DELETE FROM reviews WHERE id = $1 RETURNING user_id, shipment_id, rating, comment, status, source`,
    [String(req.params.id)]
  );
  if (!del.rowCount) {
    res.status(404).json({ error: "Avaliação não encontrada" });
    return;
  }
  const r = del.rows[0];
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "review.deleted",
    targetType: "review",
    targetId: String(req.params.id),
    // Guarda uma cópia do que foi apagado, para conferência futura.
    metadata: {
      customerUserId: String(r.user_id),
      shipmentId: String(r.shipment_id),
      rating: Number(r.rating),
      comment: String(r.comment),
      status: r.status,
      source: r.source,
    },
    requestId: req.requestId,
  });
  res.json({ ok: true });
});

adminRouter.post("/reviews/:id", async (req, res) => {
  const parsed = adminModerateContentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Ação inválida" });
    return;
  }
  const nextStatus = parsed.data.action === "approve" ? "approved" : "rejected";
  await pool.query(`UPDATE reviews SET status = $1 WHERE id = $2`, [
    nextStatus,
    String(req.params.id),
  ]);
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: `review.${ nextStatus }`,
    targetType: "review",
    targetId: String(req.params.id),
    requestId: req.requestId,
  });
  res.json({ ok: true, status: nextStatus });
});

adminRouter.get("/delivery-videos", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>, 12, 50);
  const totalRes = await pool.query(`SELECT COUNT(*)::int AS n FROM delivery_videos`);
  const result = await pool.query(
    `SELECT dv.*, u.name AS user_name, COALESCE(p.name, 'Produto') AS product_name
     FROM delivery_videos dv
     JOIN users u ON u.id = dv.user_id
     JOIN shipments s ON s.id = dv.shipment_id
     LEFT JOIN auctions a ON a.id = s.auction_id
     LEFT JOIN products p ON p.id = COALESCE(s.product_id, a.product_id)
     ORDER BY CASE dv.status WHEN 'pending' THEN 0 ELSE 1 END, dv.created_at DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset]
  );
  const previews = await Promise.all(
    result.rows.map((r) =>
      r.upload_id ? signedViewUrl(String(r.upload_id)).catch(() => null) : Promise.resolve(null)
    )
  );
  res.json({
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
    videos: result.rows.map((r, i) => ({
      id: String(r.id),
      userId: String(r.user_id),
      userName: String(r.user_name),
      shipmentId: String(r.shipment_id),
      productName: String(r.product_name),
      videoUrl: r.public_url ? String(r.public_url) : r.video_url ? String(r.video_url) : null,
      previewUrl: previews[i] || (r.video_url ? String(r.video_url) : null),
      isUpload: Boolean(r.upload_id),
      consentMarketing: Boolean(r.consent_marketing),
      status: r.status,
      bonusGranted: Boolean(r.bonus_granted),
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
  });
});

adminRouter.post("/delivery-videos/:id", async (req, res) => {
  const parsed = adminModerateContentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Ação inválida" });
    return;
  }
  const nextStatus = parsed.data.action === "approve" ? "approved" : "rejected";
  const videoId = String(req.params.id);

  // Vídeo enviado como arquivo + cliente autorizou uso promocional: ao aprovar,
  // copia do bucket privado para o público (vitrine). Sem consentimento, fica privado.
  let publicUrl: string | null = null;
  if (nextStatus === "rejected") {
    const pre = await pool.query(`SELECT upload_id FROM delivery_videos WHERE id = $1`, [videoId]);
    if (pre.rows[0]?.upload_id) {
      await unpublishUpload(String(pre.rows[0].upload_id)).catch((err) =>
        console.error("[admin] falha ao despublicar vídeo:", err)
      );
    }
  }
  if (nextStatus === "approved") {
    const pre = await pool.query(
      `SELECT upload_id, consent_marketing FROM delivery_videos WHERE id = $1`,
      [videoId]
    );
    const v = pre.rows[0];
    if (v?.upload_id && v.consent_marketing) {
      try {
        publicUrl = await publishPrivateUpload(String(v.upload_id));
      } catch (err) {
        console.error("[admin] falha ao publicar vídeo do cliente:", err);
        res.status(502).json({ error: "Não foi possível publicar o vídeo no armazenamento. Tente de novo." });
        return;
      }
    }
  }

  const bonusAwarded = await withTransaction(async (client) => {
    const vRes = await client.query(
      `SELECT * FROM delivery_videos WHERE id = $1 FOR UPDATE`,
      [videoId]
    );
    if (vRes.rowCount === 0) return false;
    const v = vRes.rows[0];
    const shouldAward =
      nextStatus === "approved" && Boolean(v.consent_marketing) && !v.bonus_granted;

    await client.query(
      `UPDATE delivery_videos
       SET status = $1,
           bonus_granted = CASE WHEN $2 THEN TRUE ELSE bonus_granted END,
           public_url = CASE WHEN $1 = 'approved' THEN COALESCE($4, public_url) ELSE NULL END
       WHERE id = $3`,
      [nextStatus, shouldAward, videoId, publicUrl]
    );

    if (shouldAward) {
      await client.query(
        `UPDATE users SET bonus_tokens = bonus_tokens + $1 WHERE id = $2`,
        [config.videoRewardBonusTokens, v.user_id]
      );
    }

    await writeAuditLog(
      {
        actorUserId: req.user!.id,
        action: `delivery_video.${ nextStatus }`,
        targetType: "delivery_video",
        targetId: videoId,
        metadata: { bonusAwarded: shouldAward },
        requestId: req.requestId,
      },
      client
    );
    return shouldAward;
  });

  res.json({ ok: true, status: nextStatus, bonusAwarded });
});

// Affiliates & Payouts (with anti-MED verification)
/** Afiliados ativos (só id, nome e código) para os seletores do painel. */
adminRouter.get("/affiliates/options", async (_req, res) => {
  const result = await pool.query(
    `SELECT a.user_id, a.code, u.name
     FROM affiliates a JOIN users u ON u.id = a.user_id
     WHERE a.active = TRUE AND u.deleted_at IS NULL
     ORDER BY u.name ASC
     LIMIT 1000`
  );
  res.json({
    affiliates: result.rows.map((r) => ({
      userId: String(r.user_id),
      name: String(r.name),
      code: String(r.code),
    })),
  });
});

adminRouter.get("/affiliates", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>, 25);
  const kindFilter = req.query.kind === "affiliate" || req.query.kind === "influencer"
    ? String(req.query.kind)
    : null;
  const totalRes = await pool.query(
    `SELECT COUNT(*)::int AS n FROM affiliates WHERE ($1::text IS NULL OR kind = $1)`,
    [kindFilter]
  );
  const result = await pool.query(
    `SELECT a.*, u.name, u.email,
       (SELECT COUNT(*)::int FROM users r WHERE r.referred_by_user_id = a.user_id) AS signups,
       (SELECT COALESCE(SUM(p.amount_cents), 0)::bigint
          FROM payments p JOIN users r ON r.id = p.user_id
          WHERE r.referred_by_user_id = a.user_id AND p.kind = 'token_package' AND p.status = 'paid') AS gross_sales,
       (SELECT COALESCE(SUM(rc.amount_cents), 0)::bigint
          FROM referral_commissions rc
          WHERE rc.beneficiary_user_id = a.user_id AND rc.status <> 'revoked') AS earned
     FROM affiliates a
     JOIN users u ON u.id = a.user_id
     WHERE ($1::text IS NULL OR a.kind = $1)
     ORDER BY a.active DESC, a.created_at DESC
     LIMIT $2 OFFSET $3`,
    [kindFilter, pageSize, offset]
  );
  res.json({
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
    affiliates: result.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      kind: String(r.kind || "affiliate"),
      name: String(r.name),
      email: String(r.email),
      code: String(r.code),
      commissionBps: Number(r.commission_bps),
      firstPurchaseBps: Number(r.first_purchase_bps),
      purchaseMode: String(r.purchase_mode || "percent"),
      cpaCents: Number(r.cpa_cents ?? 1000),
      revshareBps: Number(r.revshare_bps || 0),
      isManager: Boolean(r.is_manager),
      clicks: Number(r.clicks || 0),
      active: Boolean(r.active),
      signups: Number(r.signups || 0),
      grossSalesCents: Number(r.gross_sales || 0),
      earnedCents: Number(r.earned || 0),
    })),
  });
});

adminRouter.post("/affiliates", async (req, res) => {
  const parsed = adminCreateAffiliateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;
  const userRes = await pool.query(
    `SELECT id FROM users WHERE email = $1 AND deleted_at IS NULL`,
    [d.email]
  );
  if (userRes.rowCount === 0) {
    res.status(404).json({ error: "Usuário não encontrado com este e-mail" });
    return;
  }
  const codeTaken = await pool.query(
    `SELECT 1 FROM affiliates WHERE code = $1 AND user_id <> $2`,
    [d.code.toLowerCase(), userRes.rows[0].id]
  );
  if (codeTaken.rowCount) {
    res.status(409).json({ error: "Esse código já é de outro afiliado. Escolha outro." });
    return;
  }

  const capError = await revshareCapError(d.revshareBps);
  if (capError) {
    res.status(400).json({ error: capError });
    return;
  }

  const ins = await pool.query(
    `INSERT INTO affiliates(user_id, code, commission_bps, first_purchase_bps, is_manager, active,
                            purchase_mode, revshare_bps, cpa_cents)
     VALUES($1, $2, $3, $4, $5, TRUE, $6, $7, $8)
     ON CONFLICT(user_id) DO UPDATE SET
       code = EXCLUDED.code,
       commission_bps = EXCLUDED.commission_bps,
       first_purchase_bps = EXCLUDED.first_purchase_bps,
       is_manager = EXCLUDED.is_manager,
       purchase_mode = EXCLUDED.purchase_mode,
       revshare_bps = EXCLUDED.revshare_bps,
       cpa_cents = EXCLUDED.cpa_cents,
       active = TRUE
     RETURNING id`,
    [
      userRes.rows[0].id,
      d.code.toLowerCase(),
      d.purchaseMode === "percent" || d.purchaseMode === "cpa" ? d.commissionBps : 0,
      d.purchaseMode === "percent" ? d.firstPurchaseBps : 0,
      d.isManager,
      d.purchaseMode,
      d.revshareBps,
      d.cpaCents,
    ]
  );

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "affiliate.upserted",
    targetType: "affiliate",
    targetId: String(ins.rows[0].id),
    metadata: {
      code: d.code.toLowerCase(),
      purchaseMode: d.purchaseMode,
      commissionBps: d.commissionBps,
      firstPurchaseBps: d.firstPurchaseBps,
      cpaCents: d.cpaCents,
      revshareBps: d.revshareBps,
    },
    requestId: req.requestId,
  });

  res.status(201).json({ ok: true });
});

adminRouter.get("/payouts", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>, 20);
  const totalRes = await pool.query(
    `SELECT COUNT(*)::int AS n FROM referral_redemptions WHERE mode = 'pix'`
  );
  const result = await pool.query(
    `SELECT rr.*, u.name AS user_name, u.email AS user_email,
            pr.name AS prize_product_name,
            COALESCE(sh.prize_retail_cents, pr.retail_price_cents) AS prize_retail_cents
     FROM referral_redemptions rr
     JOIN users u ON u.id = rr.user_id
     LEFT JOIN shipments sh ON sh.id = rr.shipment_id
     LEFT JOIN auctions au ON au.id = sh.auction_id
     LEFT JOIN products pr ON pr.id = au.product_id
     WHERE rr.mode = 'pix'
     ORDER BY CASE WHEN rr.status IN ('pending', 'processing') THEN 0 ELSE 1 END, rr.created_at DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset]
  );
  res.json({
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
    payouts: result.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      userName: String(r.user_name),
      userEmail: String(r.user_email),
      kind: String(r.kind),
      amountCents: Number(r.amount_cents),
      pixKey: String(r.pix_key || ""),
      pixType: r.pix_type ? String(r.pix_type) : null,
      status: String(r.status),
      medVerified: Boolean(r.med_verified),
      provider: r.provider ? String(r.provider) : null,
      externalId: r.external_id ? String(r.external_id) : null,
      feeCents: Number(r.fee_cents || 0),
      failureReason: r.failure_reason ? String(r.failure_reason) : null,
      paidManually: Boolean(r.paid_manually),
      hasReceipt: Boolean(r.receipt_upload_id),
      prize: r.kind === "prize"
        ? {
            productName: r.prize_product_name ? String(r.prize_product_name) : null,
            retailPriceCents: r.prize_retail_cents ? Number(r.prize_retail_cents) : null,
            feePct: r.fee_pct === null || r.fee_pct === undefined ? null : Number(r.fee_pct),
          }
        : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
      processedAt: r.processed_at ? new Date(String(r.processed_at)).toISOString() : null,
    })),
    payoutMinCents: (await getPlatformSettings()).payout_min_cents,
  });
});

adminRouter.get("/payouts/:id/verify", async (req, res) => {
  const payoutRes = await pool.query(
    `SELECT * FROM referral_redemptions WHERE id = $1`,
    [String(req.params.id)]
  );
  if (payoutRes.rowCount === 0) {
    res.status(404).json({ error: "Saque não encontrado" });
    return;
  }
  const p = payoutRes.rows[0];
  if (p.kind === "prize") {
    // Prêmio em dinheiro: o PIX do arremate precisa continuar pago e nenhum pagamento
    // da pessoa pode estar contestado/estornado.
    const prizeCheck = await pool.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM shipments sh
           JOIN payments pay ON pay.auction_id = sh.auction_id AND pay.kind = 'auction_win'
           WHERE sh.id = $1 AND sh.status = 'cash_pending' AND pay.status = 'paid'
         ) AS win_paid,
         (SELECT COUNT(*)::int FROM payments
          WHERE user_id = $2
            AND (status IN ('refunded', 'chargedback', 'contested') OR refund_status IS NOT NULL)) AS refunded_count`,
      [p.shipment_id, p.user_id]
    );
    const winPaid = Boolean(prizeCheck.rows[0]?.win_paid);
    const refundedCount = Number(prizeCheck.rows[0]?.refunded_count || 0);
    const clean = winPaid && refundedCount === 0 && !(await getPayoutBlockReason(pool, p));
    if (clean) {
      await pool.query(`UPDATE referral_redemptions SET med_verified = TRUE WHERE id = $1`, [p.id]);
    }
    res.json({ clean, totalCommissions: 0, refundedCount: winPaid ? refundedCount : refundedCount + 1 });
    return;
  }
  const checkRes = await pool.query(
    `SELECT
       COUNT(*):: int AS total_commissions,
    COUNT(*) FILTER(
      WHERE pay.status IN('refunded', 'chargedback', 'contested') OR pay.refund_status IS NOT NULL
    ):: int AS refunded_count
     FROM referral_commissions rc
     JOIN payments pay
       ON pay.id = rc.payment_id
       OR pay.id IN (SELECT rp.payment_id FROM revshare_payments rp WHERE rp.commission_id = rc.id)
     WHERE rc.beneficiary_user_id = $1`,
    [p.user_id]
  );
  const refundedCount = Number(checkRes.rows[0]?.refunded_count || 0);
  const blockReason = await getPayoutBlockReason(pool, p);
  const clean = refundedCount === 0 && !blockReason;
  if (clean) {
    await pool.query(
      `UPDATE referral_redemptions SET med_verified = TRUE WHERE id = $1`,
      [p.id]
    );
  }
  res.json({
    clean,
    totalCommissions: Number(checkRes.rows[0]?.total_commissions || 0),
    refundedCount,
    blockReason,
  });
});

adminRouter.get("/payouts/:id/receipt", async (req, res) => {
  const r = await pool.query(`SELECT receipt_upload_id FROM referral_redemptions WHERE id = $1`, [
    String(req.params.id),
  ]);
  const uploadId = r.rows[0]?.receipt_upload_id;
  const url = uploadId ? await signedViewUrl(String(uploadId), 15 * 60) : null;
  if (!url) {
    res.status(404).json({ error: "Comprovante não disponível" });
    return;
  }
  res.json({ url });
});

adminRouter.post("/payouts/:id", async (req, res) => {
  const parsed = adminProcessPayoutSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Ação inválida" });
    return;
  }
  const redemptionId = String(req.params.id);

  if (parsed.data.action === "mark_paid" || parsed.data.action === "attach_receipt") {
    const action = parsed.data.action;
    const upload = await getReadyUpload(pool, parsed.data.receiptUploadId!, "payout_receipt");
    if (upload.refId && upload.refId !== redemptionId) {
      res.status(400).json({ error: "Este comprovante foi enviado para outro saque" });
      return;
    }
    const out = await withTransaction(async (client) => {
      const cur = await client.query(
        `SELECT id, user_id, kind, shipment_id, status, med_verified, mode
         FROM referral_redemptions WHERE id = $1 FOR UPDATE`,
        [redemptionId]
      );
      if (cur.rowCount === 0) return { error: 404, message: "Saque não encontrado" };
      const r = cur.rows[0];
      if (r.mode !== "pix") return { error: 409, message: "Este resgate não é um saque PIX." };

      if (action === "mark_paid") {
        // PIX feito por fora do gateway (manual): só a partir de "pendente", e após checar MED.
        if (r.status !== "pending") {
          return { error: 409, message: `Saque está "${r.status}": só saques pendentes podem ser marcados como pagos.` };
        }
        if (!r.med_verified) {
          return { error: 409, message: "Rode a verificação de MED/estornos antes de pagar este saque." };
        }
        // Reconfere AGORA: um MED pode ter chegado depois da verificação.
        const blockReason = await getPayoutBlockReason(client, r);
        if (blockReason) {
          await client.query(`UPDATE referral_redemptions SET med_verified = FALSE WHERE id = $1`, [redemptionId]);
          return { error: 409, message: `Pagamento bloqueado: ${blockReason}` };
        }
        await client.query(
          `UPDATE referral_redemptions
           SET status = 'completed', paid_manually = TRUE, provider = 'manual',
               receipt_upload_id = $2, processed_by = $3, processed_at = NOW(), failure_reason = NULL
           WHERE id = $1`,
          [redemptionId, upload.id, req.user!.id]
        );
      } else {
        if (r.status !== "completed") {
          return { error: 409, message: "Só é possível anexar comprovante a um saque concluído." };
        }
        await client.query(
          `UPDATE referral_redemptions SET receipt_upload_id = $2 WHERE id = $1`,
          [redemptionId, upload.id]
        );
      }
      await client.query(`UPDATE media_uploads SET ref_id = $2 WHERE id = $1`, [upload.id, redemptionId]);
      await writeAuditLog(
        {
          actorUserId: req.user!.id,
          action: action === "mark_paid" ? "payout.marked_paid_manually" : "payout.receipt_attached",
          targetType: "referral_redemption",
          targetId: redemptionId,
          metadata: { receiptUploadId: upload.id },
          requestId: req.requestId,
        },
        client
      );
      return { ok: true as const };
    });
    if ("error" in out) {
      res.status(Number(out.error)).json({ error: out.message });
      return;
    }
    res.json({ ok: true, status: "completed" });
    return;
  }

  if (parsed.data.action === "reject") {
    // Rejeitar só vale para pedido ainda não enviado: o valor volta ao saldo do usuário.
    const upd = await pool.query(
      `UPDATE referral_redemptions SET status = 'rejected', processed_at = NOW()
       WHERE id = $1 AND status = 'pending'
       RETURNING id`,
      [redemptionId]
    );
    if (!upd.rowCount) {
      res.status(409).json({ error: "Só é possível rejeitar saques pendentes." });
      return;
    }
    await writeAuditLog({
      actorUserId: req.user!.id,
      action: "payout.rejected",
      targetType: "referral_redemption",
      targetId: redemptionId,
      requestId: req.requestId,
    });
    res.json({ ok: true, status: "rejected" });
    return;
  }

  // Saque é pago manualmente (PIX pelo banco + comprovante). Envio automático só se ligado no servidor.
  if (!config.payoutViaGateway) {
    res.status(409).json({
      error: "Os saques são pagos manualmente: faça o PIX pelo banco e use \"Já paguei (comprovante)\".",
    });
    return;
  }

  let gatewayName: string;
  try {
    gatewayName = gatewayRegistry.getActivePaymentGateway().name;
  } catch {
    res.status(503).json({ error: "Nenhum gateway de pagamento ativo para enviar o PIX." });
    return;
  }

  const claim = await withTransaction(async (client) => {
    const cur = await client.query(
      `SELECT id, user_id, kind, shipment_id, status, med_verified, mode, external_id
       FROM referral_redemptions WHERE id = $1 FOR UPDATE`,
      [redemptionId]
    );
    if (cur.rowCount === 0) return { error: 404, message: "Saque não encontrado" };
    const r = cur.rows[0];
    if (r.mode !== "pix") return { error: 409, message: "Este resgate não é um saque PIX." };

    // Reconfere AGORA (inclusive em nova tentativa): um MED pode ter chegado depois da verificação.
    if (r.status === "pending" || (r.status === "processing" && !r.external_id)) {
      const blockReason = await getPayoutBlockReason(client, r);
      if (blockReason) {
        await client.query(
          `UPDATE referral_redemptions
           SET med_verified = FALSE,
               status = CASE WHEN status = 'processing' THEN 'pending' ELSE status END
           WHERE id = $1`,
          [redemptionId]
        );
        return { error: 409, message: `Pagamento bloqueado: ${blockReason}` };
      }
    }

    // Nova tentativa de um envio que não chegou a ser registrado no provedor (timeout/5xx).
    if (r.status === "processing" && !r.external_id) return { ok: true as const };
    if (r.status !== "pending") {
      return { error: 409, message: `Saque já está "${r.status}" e não pode ser enviado de novo.` };
    }
    if (!r.med_verified) {
      return { error: 409, message: "Rode a verificação de MED/estornos antes de pagar este saque." };
    }
    await client.query(
      `UPDATE referral_redemptions
       SET status = 'processing', provider = $1, payout_attempts = payout_attempts + 1, failure_reason = NULL
       WHERE id = $2`,
      [gatewayName, redemptionId]
    );
    return { ok: true as const };
  });

  if ("error" in claim) {
    res.status(Number(claim.error)).json({ error: claim.message });
    return;
  }

  await dispatchRedemptionPayout(redemptionId);
  const after = await pool.query(
    `SELECT status, external_id, failure_reason FROM referral_redemptions WHERE id = $1`,
    [redemptionId]
  );
  const final = after.rows[0];
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "payout.dispatched",
    targetType: "referral_redemption",
    targetId: redemptionId,
    metadata: { provider: gatewayName, status: final.status, failureReason: final.failure_reason },
    requestId: req.requestId,
  });
  res.json({
    ok: final.status !== "failed",
    status: String(final.status),
    externalId: final.external_id ? String(final.external_id) : null,
    failureReason: final.failure_reason ? String(final.failure_reason) : null,
  });
});

// Packages CRUD, Platform Settings & Immutable Audit Log
adminRouter.get("/packages", async (_req, res) => {
  const result = await pool.query(
    `SELECT * FROM bid_packages WHERE archived_at IS NULL ORDER BY price_cents ASC, sort_order ASC`
  );
  res.json({ packages: result.rows.map(mapAdminPackageRow) });
});

adminRouter.post("/packages", async (req, res) => {
  const parsed = adminCreatePackageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;
  try {
    const created = await withTransaction(async (client) => {
      const dupActive = await client.query(
        `SELECT 1 FROM bid_packages WHERE LOWER(name) = LOWER($1) AND archived_at IS NULL`,
        [d.name]
      );
      if (dupActive.rowCount) {
        throw new AdminRuleError(409, "Já existe um pacote com este nome.");
      }

      // Se um pacote antigo arquivado tinha o mesmo nome, libera a constraint UNIQUE(name)
      const archivedSame = await client.query(
        `SELECT id, name FROM bid_packages WHERE LOWER(name) = LOWER($1) AND archived_at IS NOT NULL FOR UPDATE`,
        [d.name]
      );
      for (const old of archivedSame.rows) {
        await client.query(
          `UPDATE bid_packages SET name = $1 WHERE id = $2`,
          [`${String(old.name)} #${String(old.id).slice(0, 6)}`, old.id]
        );
      }

      const ordRes = await client.query(
        `SELECT COALESCE(MAX(sort_order), 0)::int + 1 AS next_order FROM bid_packages WHERE archived_at IS NULL`
      );
      const nextOrder = Number(ordRes.rows[0]?.next_order || 1);

      const ins = await client.query(
        `INSERT INTO bid_packages (
           name, price_cents, paid_tokens, bonus_tokens, highlight, active, sort_order,
           referral_bonus_tokens, referral_rebuy_points
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          d.name,
          d.priceCents,
          d.paidTokens,
          d.bonusTokens,
          d.highlight,
          d.active,
          nextOrder,
          d.referralBonusTokens,
          d.referralRebuyPoints,
        ]
      );
      return ins.rows[0];
    });

    await writeAuditLog({
      actorUserId: req.user!.id,
      action: "package.created",
      targetType: "bid_package",
      targetId: String(created.id),
      metadata: {
        name: created.name,
        priceCents: Number(created.price_cents),
        paidTokens: Number(created.paid_tokens),
        bonusTokens: Number(created.bonus_tokens),
        highlight: Boolean(created.highlight),
        referralBonusTokens: Number(created.referral_bonus_tokens || 0),
        referralRebuyPoints: Number(created.referral_rebuy_points || 0),
      },
      requestId: req.requestId,
    });
    res.status(201).json({ package: mapAdminPackageRow(created) });
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

/**
 * Excluir pacote. Nunca comprado → apagado de vez. Já comprado → arquivado
 * (sai da loja e do painel; as compras antigas continuam mostrando o nome).
 */
adminRouter.delete("/packages/:id", async (req, res) => {
  const pkgId = String(req.params.id);
  if (!UUID_RE.test(pkgId)) {
    res.status(400).json({ error: "Pacote inválido" });
    return;
  }
  const cur = await pool.query(
    `SELECT id, name, price_cents FROM bid_packages WHERE id = $1 AND archived_at IS NULL`,
    [pkgId]
  );
  if (cur.rowCount === 0) {
    res.status(404).json({ error: "Pacote não encontrado" });
    return;
  }
  const used = await pool.query(`SELECT 1 FROM payments WHERE package_id = $1 LIMIT 1`, [pkgId]);
  const mode = used.rowCount ? "archived" : "deleted";
  if (mode === "archived") {
    await pool.query(
      `UPDATE bid_packages SET active = FALSE, archived_at = NOW() WHERE id = $1`,
      [pkgId]
    );
  } else {
    await pool.query(`DELETE FROM bid_packages WHERE id = $1`, [pkgId]);
  }
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: mode === "deleted" ? "package.deleted" : "package.archived",
    targetType: "bid_package",
    targetId: pkgId,
    metadata: { name: cur.rows[0].name, priceCents: cur.rows[0].price_cents },
    requestId: req.requestId,
  });
  res.json({ mode });
});

function mapAdminPackageRow(row: Record<string, unknown>) {
  return {
    ...mapPackageRow(row),
    referralBonusTokens: Number(row.referral_bonus_tokens || 0),
    referralRebuyPoints: Number(row.referral_rebuy_points || 0),
  };
}

adminRouter.get("/referral-program", async (_req, res) => {
  const [statsRes, grantsRes] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::int AS total_grants,
         COALESCE(SUM(bonus_tokens), 0)::bigint AS total_bonus_tokens,
         COALESCE(SUM(rebuy_points), 0)::bigint AS total_rebuy_points
       FROM referral_reward_grants
       WHERE revoked_at IS NULL`
    ),
    pool.query(
      `SELECT rrg.*,
              ben.name AS beneficiary_name,
              ben.email AS beneficiary_email,
              ref.name AS referred_name
       FROM referral_reward_grants rrg
       JOIN users ben ON ben.id = rrg.beneficiary_user_id
       JOIN users ref ON ref.id = rrg.referred_user_id
       WHERE rrg.revoked_at IS NULL
       ORDER BY rrg.created_at DESC
       LIMIT 30`
    ),
  ]);
  res.json({
    stats: {
      totalGrants: Number(statsRes.rows[0]?.total_grants || 0),
      totalBonusTokens: Number(statsRes.rows[0]?.total_bonus_tokens || 0),
      totalRebuyPoints: Number(statsRes.rows[0]?.total_rebuy_points || 0),
    },
    recentGrants: grantsRes.rows.map((r) => ({
      id: String(r.id),
      beneficiaryName: String(r.beneficiary_name),
      beneficiaryEmail: String(r.beneficiary_email),
      referredName: String(r.referred_name),
      packageName: String(r.package_name || ""),
      bonusTokens: Number(r.bonus_tokens || 0),
      rebuyPoints: Number(r.rebuy_points || 0),
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
  });
});

adminRouter.patch("/packages/:id", async (req, res) => {
  const pkgId = String(req.params.id);
  if (!UUID_RE.test(pkgId)) {
    res.status(400).json({ error: "Pacote inválido" });
    return;
  }
  const parsed = adminUpdatePackageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;
  try {
    const updated = await withTransaction(async (client) => {
      const curRes = await client.query(
        `SELECT * FROM bid_packages WHERE id = $1 AND archived_at IS NULL FOR UPDATE`,
        [pkgId]
      );
      if (curRes.rowCount === 0) {
        throw new AdminRuleError(404, "Pacote não encontrado");
      }
      const cur = curRes.rows[0];

      if (d.name !== undefined && d.name.toLowerCase() !== String(cur.name).toLowerCase()) {
        const dupActive = await client.query(
          `SELECT 1 FROM bid_packages WHERE LOWER(name) = LOWER($1) AND id <> $2 AND archived_at IS NULL`,
          [d.name, pkgId]
        );
        if (dupActive.rowCount) {
          throw new AdminRuleError(409, "Já existe um pacote com este nome.");
        }
        const archivedSame = await client.query(
          `SELECT id, name FROM bid_packages WHERE LOWER(name) = LOWER($1) AND id <> $2 AND archived_at IS NOT NULL FOR UPDATE`,
          [d.name, pkgId]
        );
        for (const old of archivedSame.rows) {
          await client.query(
            `UPDATE bid_packages SET name = $1 WHERE id = $2`,
            [`${String(old.name)} #${String(old.id).slice(0, 6)}`, old.id]
          );
        }
      }

      const nextPriceCents = d.priceCents ?? Number(cur.price_cents);
      const nextPaidTokens = d.paidTokens ?? Number(cur.paid_tokens);
      if (nextPaidTokens * 100 > nextPriceCents) {
        throw new AdminRuleError(
          400,
          "Lances pagos não podem exceder o valor em R$ do pacote (coloque extras em Lances bônus)."
        );
      }

      const upd = await client.query(
        `UPDATE bid_packages
         SET name = $1, price_cents = $2, paid_tokens = $3, bonus_tokens = $4,
             highlight = $5, active = $6,
             referral_bonus_tokens = $8, referral_rebuy_points = $9
         WHERE id = $7
         RETURNING *`,
        [
          d.name ?? cur.name,
          nextPriceCents,
          nextPaidTokens,
          d.bonusTokens ?? cur.bonus_tokens,
          d.highlight ?? cur.highlight,
          d.active ?? cur.active,
          pkgId,
          d.referralBonusTokens ?? cur.referral_bonus_tokens,
          d.referralRebuyPoints ?? cur.referral_rebuy_points,
        ]
      );
      return upd.rows[0];
    });

    await writeAuditLog({
      actorUserId: req.user!.id,
      action: "package.updated",
      targetType: "bid_package",
      targetId: pkgId,
      metadata: {
        name: updated.name,
        priceCents: Number(updated.price_cents),
        paidTokens: Number(updated.paid_tokens),
        bonusTokens: Number(updated.bonus_tokens),
        highlight: Boolean(updated.highlight),
        active: Boolean(updated.active),
        referralBonusTokens: Number(updated.referral_bonus_tokens || 0),
        referralRebuyPoints: Number(updated.referral_rebuy_points || 0),
      },
      requestId: req.requestId,
    });
    res.json({ package: mapAdminPackageRow(updated) });
  } catch (err) {
    if (!sendRuleError(res, err)) throw err;
  }
});

adminRouter.get("/settings", async (_req, res) => {
  const settings = await getPlatformSettings();
  res.json({ settings });
});

adminRouter.patch("/settings", async (req, res) => {
  const parsed = adminUpdateSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Configurações inválidas" });
    return;
  }
  const settings = await updatePlatformSettings(parsed.data);
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "settings.updated",
    targetType: "platform_settings",
    metadata: parsed.data as Record<string, unknown>,
    requestId: req.requestId,
  });
  res.json({ settings });
});

adminRouter.get("/audit-logs", async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query as Record<string, unknown>, 30);
  const totalRes = await pool.query(`SELECT COUNT(*)::int AS n FROM audit_logs`);
  const result = await pool.query(
    `SELECT al.*, u.email AS actor_email
     FROM audit_logs al
     LEFT JOIN users u ON u.id = al.actor_user_id
     ORDER BY al.id DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset]
  );
  res.json({
    total: Number(totalRes.rows[0].n),
    page,
    pageSize,
    logs: result.rows.map((r) => ({
      id: Number(r.id),
      actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
      actorEmail: r.actor_email ? String(r.actor_email) : null,
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: r.target_id ? String(r.target_id) : null,
      metadata: (r.metadata || {}) as Record<string, unknown>,
      requestId: r.request_id ? String(r.request_id) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
  });
});
