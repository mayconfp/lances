import {
  discountPercent,
  formatShortName,
  supportTicketSchema,
} from "@lances/shared";
import { Router } from "express";
import { config } from "../config.js";
import { publicUserKey } from "../core/public-id.js";
import { isTurnstileEnabled } from "../core/turnstile.js";
import { pool } from "../db/pool.js";
import { optionalAuth } from "../middleware/auth.js";
import {
  AUCTION_SELECT_SQL,
  mapAuctionRow,
  mapPackageRow,
  mapProductRow,
} from "../services/mappers.js";
import { getPlatformSettings } from "../services/settings.service.js";

export const publicRouter = Router();

publicRouter.get("/health", async (_req, res) => {
  await pool.query("SELECT 1");
  // Em produção só diz se está no ar: nada sobre pagamento, intermediário ou modo de teste.
  if (config.isProduction) {
    res.json({ ok: true });
    return;
  }
  res.json({
    ok: true,
    realMoney: config.paymentProvider !== "mock",
    demoMode: config.devPayments,
    provider: config.paymentProvider,
  });
});

publicRouter.get("/public-config", async (_req, res) => {
  const settings = await getPlatformSettings();
  res.json({
    brandName: "Lance Pro",
    requirePixVerifiedForLiveBid: settings.require_pix_verified_for_live_bid,
    winnerPaymentHours: settings.winner_payment_hours,
    shippingFeeCents: Number(settings.shipping_fee_cents) || 0,
    prizeCashFeePct: Number(settings.prize_cash_fee_pct) || 0,
    siteTheme: settings.site_theme,
    company: {
      legalName: settings.company_legal_name || null,
      cnpj: settings.company_cnpj || null,
    },
    pixels: { ga4: null, meta: null, tiktok: null },
    // Chave pública da caixinha anti-robô (só aparece quando a verificação está ligada).
    turnstileSiteKey: isTurnstileEnabled() ? config.turnstile.siteKey : null,
  });
});

publicRouter.get("/stats", async (_req, res) => {
  const [liveRes, finishedRes] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS cnt FROM auctions WHERE status = 'live'"),
    pool.query(
      `SELECT a.price_cents, p.retail_price_cents
       FROM auctions a
       JOIN products p ON p.id = a.product_id
       WHERE a.status = 'finished' AND a.winner_id IS NOT NULL`
    ),
  ]);

  const finishedRows = finishedRes.rows;
  let avgSavingPct = 98;
  if (finishedRows.length > 0) {
    const sum = finishedRows.reduce(
      (acc, r) =>
        acc +
        discountPercent(Number(r.retail_price_cents), Number(r.price_cents)),
      0
    );
    avgSavingPct = Math.round(sum / finishedRows.length);
  }

  res.json({
    live: Number(liveRes.rows[0]?.cnt || 0),
    finishedWithWinner: finishedRows.length,
    avgSavingPct,
  });
});

publicRouter.get("/transparency", async (_req, res) => {
  const [usersRes, playersRes, bidsRes, wonRes, deliveredRes, liveRes, winnersRes, savedRes] =
    await Promise.all([
      // Só contas reais de clientes: fora perfis internos e equipe.
      pool.query(
        `SELECT COUNT(*)::int AS cnt FROM users
         WHERE role = 'user' AND email NOT LIKE '%@sys.internal'`
      ),
      pool.query(
        "SELECT COUNT(DISTINCT user_id)::int AS cnt FROM bids WHERE source = 'manual'"
      ),
      pool.query("SELECT COUNT(*)::int AS cnt FROM bids WHERE source = 'manual'"),
      pool.query(
        `SELECT COUNT(*)::int AS cnt
         FROM auctions a
         JOIN users w ON w.id = a.winner_id
         WHERE a.status = 'finished' AND w.email NOT LIKE '%@sys.internal'`
      ),
      pool.query(
        "SELECT COUNT(*)::int AS cnt FROM shipments WHERE status IN ('shipped', 'delivered')"
      ),
      pool.query("SELECT COUNT(*)::int AS cnt FROM auctions WHERE status = 'live'"),
      pool.query(
        `${AUCTION_SELECT_SQL}
         WHERE a.status = 'finished' AND a.winner_id IS NOT NULL
           AND w.email NOT LIKE '%@sys.internal'
         ORDER BY a.finished_at DESC NULLS LAST
         LIMIT 20`
      ),
      // Economia dos arrematantes: valor de loja menos o valor final do arremate.
      pool.query(
        `SELECT COALESCE(SUM(GREATEST(p.retail_price_cents - a.price_cents, 0)), 0)::bigint AS cents
         FROM auctions a
         JOIN products p ON p.id = a.product_id
         JOIN users w ON w.id = a.winner_id
         WHERE a.status = 'finished' AND w.email NOT LIKE '%@sys.internal'`
      ),
    ]);

  res.json({
    generatedAt: new Date().toISOString(),
    stats: {
      registered: Number(usersRes.rows[0]?.cnt || 0),
      players: Number(playersRes.rows[0]?.cnt || 0),
      bids: Number(bidsRes.rows[0]?.cnt || 0),
      auctionsWon: Number(wonRes.rows[0]?.cnt || 0),
      delivered: Number(deliveredRes.rows[0]?.cnt || 0),
      live: Number(liveRes.rows[0]?.cnt || 0),
      savedCents: Number(savedRes.rows[0]?.cents || 0),
    },
    winners: winnersRes.rows.map(mapAuctionRow),
  });
});

publicRouter.get("/reviews", async (_req, res) => {
  const result = await pool.query(
    `SELECT
       r.*,
       u.name AS user_name,
       u.state AS user_state,
       p.name AS product_name
     FROM reviews r
     JOIN users u ON u.id = r.user_id
     JOIN shipments s ON s.id = r.shipment_id
     LEFT JOIN products p ON p.id = s.product_id
     WHERE r.status = 'approved'
     ORDER BY r.created_at DESC
     LIMIT 24`
  );

  res.json({
    reviews: result.rows.map((r) => ({
      id: String(r.id),
      userId: String(publicUserKey(String(r.user_id))),
      userName: formatShortName(String(r.user_name)),
      userPlace: String(r.user_state).trim(),
      shipmentId: String(r.shipment_id),
      productName: String(r.product_name || "Produto"),
      rating: Number(r.rating),
      comment: String(r.comment),
      status: r.status,
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
  });
});

publicRouter.get("/products", async (_req, res) => {
  const result = await pool.query(
    `SELECT * FROM products WHERE active = TRUE ORDER BY created_at DESC`
  );
  res.json({ products: result.rows.map((r) => mapProductRow(r, false)) });
});

publicRouter.get("/prize-calendar", async (_req, res) => {
  const result = await pool.query(
    `SELECT p.*, a.id AS auction_id, a.scheduled_for, a.time_tbd
     FROM products p
     LEFT JOIN LATERAL (
       SELECT id, scheduled_for, time_tbd
       FROM auctions
       WHERE product_id = p.id AND status = 'scheduled'
       ORDER BY created_at ASC
       LIMIT 1
     ) a ON TRUE
     WHERE p.active = TRUE
     ORDER BY (a.id IS NULL) ASC, p.retail_price_cents DESC
     LIMIT 24`
  );

  res.json({
    products: result.rows.map((r) => ({
      ...mapProductRow(r, false),
      auctionId: r.auction_id ? String(r.auction_id) : null,
      scheduledFor: r.scheduled_for
        ? new Date(String(r.scheduled_for)).toISOString()
        : null,
      timeTbd: Boolean(r.time_tbd),
    })),
  });
});

publicRouter.get("/packages", async (_req, res) => {
  const result = await pool.query(
    `SELECT * FROM bid_packages WHERE active = TRUE AND archived_at IS NULL ORDER BY price_cents ASC, sort_order ASC`
  );
  res.json({
    tokenValueCents: 100,
    packages: result.rows.map(mapPackageRow),
  });
});

publicRouter.post("/support", optionalAuth, async (req, res) => {
  const parsed = supportTicketSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || "Dados inválidos",
    });
    return;
  }

  // Honeypot silent drop (anti-spam bot protection)
  if (parsed.data.website && parsed.data.website.trim().length > 0) {
    res.status(201).json({ ok: true });
    return;
  }

  await pool.query(
    `INSERT INTO support_tickets (user_id, name, email, message, page)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      req.user?.id ?? null,
      parsed.data.name,
      parsed.data.email,
      parsed.data.message,
      parsed.data.page,
    ]
  );

  res.status(201).json({ ok: true });
});
