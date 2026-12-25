import {
  auctionWinPaySchema,
  autobidSchema,
  placeBidSchema,
  type NextAuctionSummaryDto,
} from "@lances/shared";
import { Router } from "express";
import { config } from "../config.js";
import {
  createRateLimitMiddleware,
  type SlidingWindowRateLimiter,
} from "../core/rate-limit.js";
import { pool } from "../db/pool.js";
import { optionalAuth, requireAuth } from "../middleware/auth.js";
import { wsHub } from "../realtime/ws-hub.js";
import {
  AuctionError,
  getAuctionDtoById,
  placeBid,
} from "../services/auction-engine.service.js";
import {
  AUCTION_SELECT_SQL,
  mapAuctionRow,
  mapBidRow,
  mapCustomerPaymentRow,
  toCustomerPayment,
} from "../services/mappers.js";
import {
  PaymentError,
  createAuctionWinPixPayment,
} from "../services/payment.service.js";

export function createAuctionRouter(limiter: SlidingWindowRateLimiter) {
  const router = Router();

  const bidLimiter = createRateLimitMiddleware(limiter, {
    bucket: "auctions:bid:user",
    limit: 90,
    windowMs: 60_000,
    keyFn: (req) => `u:${req.user?.id || req.ip}`,
  });

  router.get("/", async (_req, res) => {
    const [liveRes, upcomingRes, finishedRes] = await Promise.all([
      pool.query(
        `${AUCTION_SELECT_SQL} WHERE a.status = 'live' ORDER BY a.ends_at ASC NULLS LAST`
      ),
      pool.query(
        `${AUCTION_SELECT_SQL} WHERE a.status = 'scheduled' ORDER BY a.scheduled_for ASC NULLS LAST, a.created_at ASC`
      ),
      pool.query(
        `${AUCTION_SELECT_SQL} WHERE a.status = 'finished' ORDER BY a.finished_at DESC NULLS LAST LIMIT 24`
      ),
    ]);

    res.json({
      serverTime: new Date().toISOString(),
      demoMode: config.devPayments,
      live: liveRes.rows.map(mapAuctionRow),
      upcoming: upcomingRes.rows.map(mapAuctionRow),
      finished: finishedRes.rows.map(mapAuctionRow),
    });
  });

  router.get("/:id", optionalAuth, async (req, res) => {
    const auctionId = String(req.params.id);
    const auction = await getAuctionDtoById(auctionId);
    if (!auction) {
      res.status(404).json({ error: "Disputa não encontrada" });
      return;
    }

    const [historyRes, statsRes, nextRes] = await Promise.all([
      pool.query(
        `SELECT b.*, u.username, u.name, u.state
         FROM bids b
         JOIN users u ON u.id = b.user_id
         WHERE b.auction_id = $1
         ORDER BY b.id DESC
         LIMIT 3`, // a página mostra só os 3 últimos lances (nome curto + UF)
        [auctionId]
      ),
      pool.query(
        `SELECT
           COUNT(DISTINCT user_id)::int AS participants_count,
           COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '60 seconds')::int AS recent_bids_count,
           COUNT(DISTINCT user_id) FILTER (WHERE source = 'auto' AND created_at >= NOW() - INTERVAL '10 minutes')::int AS active_auto_accounts
         FROM bids
         WHERE auction_id = $1`,
        [auctionId]
      ),
      auction.status === "finished" || auction.status === "canceled"
        ? pool.query(
            `SELECT a.id, a.status, a.price_cents, a.ends_at, a.scheduled_for, a.time_tbd,
                    p.name AS product_name, p.images AS product_images, p.retail_price_cents
             FROM auctions a
             JOIN products p ON p.id = a.product_id
             WHERE a.status IN ('live', 'scheduled')
               AND a.id <> $1
             ORDER BY CASE WHEN a.status = 'live' THEN 0 ELSE 1 END,
                      a.ends_at ASC NULLS LAST,
                      a.scheduled_for ASC NULLS LAST,
                      a.created_at ASC
             LIMIT 1`,
            [auctionId]
          )
        : Promise.resolve(null),
    ]);

    const nextRow = nextRes?.rows[0];
    const nextAuction: NextAuctionSummaryDto | null = nextRow
      ? {
          id: String(nextRow.id),
          status: nextRow.status as NextAuctionSummaryDto["status"],
          priceCents: Number(nextRow.price_cents || 0),
          endsAt: nextRow.ends_at ? new Date(String(nextRow.ends_at)).toISOString() : null,
          scheduledFor: nextRow.scheduled_for
            ? new Date(String(nextRow.scheduled_for)).toISOString()
            : null,
          timeTbd: Boolean(nextRow.time_tbd),
          productName: String(nextRow.product_name),
          productImage:
            Array.isArray(nextRow.product_images) && nextRow.product_images[0]
              ? String(nextRow.product_images[0])
              : "/products/iphone-17-pro-max.svg",
          retailPriceCents: Number(nextRow.retail_price_cents || 0),
        }
      : null;

    let myAutobid = null;
    let winPayment = null;
    let iWon = false;

    if (req.user) {
      iWon = auction.status === "finished" && auction.winnerId === req.user.bidderKey;
      const abRes = await pool.query(
        `SELECT * FROM autobids WHERE auction_id = $1 AND user_id = $2`,
        [auctionId, req.user.id]
      );
      if (abRes.rowCount && abRes.rowCount > 0) {
        const ab = abRes.rows[0];
        myAutobid = {
          auctionId: String(ab.auction_id),
          maxBids: Number(ab.max_bids),
          usedBids: Number(ab.used_bids),
          active: Boolean(ab.active),
          updatedAt: new Date(String(ab.updated_at)).toISOString(),
        };
      }

      if (iWon) {
        const payRes = await pool.query(
          `SELECT pay.*, pkg.name AS package_name, p.name AS auction_product_name
           FROM payments pay
           LEFT JOIN bid_packages pkg ON pkg.id = pay.package_id
           LEFT JOIN auctions a ON a.id = pay.auction_id
           LEFT JOIN products p ON p.id = a.product_id
           WHERE pay.auction_id = $1 AND pay.user_id = $2 AND pay.kind = 'auction_win'
           ORDER BY pay.created_at DESC LIMIT 1`,
          [auctionId, req.user.id]
        );
        if (payRes.rowCount && payRes.rowCount > 0) {
          winPayment = mapCustomerPaymentRow(payRes.rows[0]);
        }
      }
    }

    res.json({
      serverTime: new Date().toISOString(),
      auction,
      history: historyRes.rows.map((r) => mapBidRow(r, false)),
      myAutobid,
      iWon,
      winPayment,
      viewersCount: Math.max(
        1,
        wsHub.getAuctionViewerCount(auctionId),
        wsHub.getAuctionSocketCount(auctionId) +
          Number(statsRes.rows[0]?.active_auto_accounts || 0)
      ),
      participantsCount: Number(statsRes.rows[0]?.participants_count || 0),
      recentBidsCount: Number(statsRes.rows[0]?.recent_bids_count || 0),
      nextAuction,
      devPayments: config.devPayments,
    });
  });

  router.post("/:id/bid", requireAuth, bidLimiter, async (req, res) => {
    const parsed = placeBidSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Identificador de lance inválido" });
      return;
    }

    try {
      const result = await placeBid({
        auctionId: String(req.params.id),
        userId: req.user!.id,
        idempotencyKey: parsed.data.idempotencyKey,
        source: "manual",
      });
      res.json({
        serverTime: new Date().toISOString(),
        ...result,
      });
    } catch (err) {
      if (err instanceof AuctionError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }
  });

  // Auto-bid allowed on both LIVE and SCHEDULED auctions
  router.put("/:id/autobid", requireAuth, async (req, res) => {
    const parsed = autobidSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Quantidade inválida",
      });
      return;
    }

    const auctionId = String(req.params.id);
    const auction = await getAuctionDtoById(auctionId);
    if (!auction || (auction.status !== "live" && auction.status !== "scheduled")) {
      res.status(409).json({
        error: "O lance automático só pode ser configurado em disputas ativas ou agendadas",
      });
      return;
    }

    const result = await pool.query(
      `INSERT INTO autobids (auction_id, user_id, max_bids, used_bids, active, updated_at)
       VALUES ($1, $2, $3, 0, TRUE, NOW())
       ON CONFLICT (auction_id, user_id)
       DO UPDATE SET max_bids = EXCLUDED.max_bids, used_bids = 0, active = TRUE, updated_at = NOW()
       RETURNING *`,
      [auctionId, req.user!.id, parsed.data.maxBids]
    );

    const ab = result.rows[0];
    res.json({
      autobid: {
        auctionId: String(ab.auction_id),
        maxBids: Number(ab.max_bids),
        usedBids: Number(ab.used_bids),
        active: Boolean(ab.active),
        updatedAt: new Date(String(ab.updated_at)).toISOString(),
      },
    });
  });

  router.delete("/:id/autobid", requireAuth, async (req, res) => {
    await pool.query(
      `UPDATE autobids SET active = FALSE, updated_at = NOW()
       WHERE auction_id = $1 AND user_id = $2`,
      [String(req.params.id), req.user!.id]
    );
    res.json({ ok: true });
  });

  router.post("/:id/pay", requireAuth, async (req, res) => {
    const parsed = auctionWinPaySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Escolha inválida" });
      return;
    }
    try {
      const payment = await createAuctionWinPixPayment(
        req.user!.id,
        String(req.params.id),
        parsed.data.choice
      );
      res.status(201).json({ payment: toCustomerPayment(payment) });
    } catch (err) {
      if (err instanceof PaymentError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post("/:id/paid-notice", requireAuth, async (req, res) => {
    const upd = await pool.query(
      `UPDATE payments
       SET manual_notice_at = NOW()
       WHERE auction_id = $1 AND user_id = $2 AND kind = 'auction_win' AND status = 'pending'
       RETURNING id`,
      [String(req.params.id), req.user!.id]
    );
    if (upd.rowCount === 0) {
      res.status(404).json({ error: "Cobrança pendente não encontrada" });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
