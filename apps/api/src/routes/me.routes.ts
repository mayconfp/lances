import {
  addressSchema,
  classifyCashoutPixKey,
  createReviewSchema,
  prizeCashPayoutSchema,
  selfExclusionSchema,
  submitDeliveryVideoSchema,
  updateLimitsSchema,
} from "@lances/shared";
import { Router } from "express";
import { writeAuditLog } from "../core/audit.js";
import type { SlidingWindowRateLimiter } from "../core/rate-limit.js";
import { isPgUniqueViolation } from "../core/errors.js";
import { pool, withTransaction } from "../db/pool.js";
import { getPlatformSettings } from "../services/settings.service.js";
import { requireAuth } from "../middleware/auth.js";
import { getReadyUpload } from "../services/media.service.js";
import {
  AUCTION_SELECT_SQL,
  mapAuctionRow,
  mapCustomerPaymentRow,
  mapShipmentRow,
} from "../services/mappers.js";

export function createMeRouter(limiter: SlidingWindowRateLimiter) {
  const router = Router();
  router.use(requireAuth);

  router.get("/overview", async (req, res) => {
    const userId = req.user!.id;
    const [bidsCountRes, bids30Res, winsRes, spentRes, activeAuctionsRes] =
      await Promise.all([
        pool.query("SELECT COUNT(*)::int AS cnt FROM bids WHERE user_id = $1", [
          userId,
        ]),
        pool.query(
          "SELECT COUNT(*)::int AS cnt FROM bids WHERE user_id = $1 AND created_at >= NOW() - INTERVAL '30 days'",
          [userId]
        ),
        pool.query(
          `SELECT (
             (SELECT COUNT(*)::int FROM auctions WHERE status = 'finished' AND winner_id = $1) +
             (SELECT COUNT(*)::int FROM shipments WHERE user_id = $1 AND is_manual = TRUE AND status <> 'canceled')
           ) AS cnt`,
          [userId]
        ),
        pool.query(
          `SELECT COALESCE(SUM(amount_cents - refunded_cents), 0)::bigint AS pkgs
           FROM payments WHERE user_id = $1 AND kind = 'token_package' AND status = 'paid'`,
          [userId]
        ),
        pool.query(
          `${AUCTION_SELECT_SQL}
           WHERE a.status = 'live'
             AND EXISTS (
               SELECT 1 FROM bids b WHERE b.auction_id = a.id AND b.user_id = $1
             )
           ORDER BY a.ends_at ASC`,
          [userId]
        ),
      ]);

    res.json({
      tokens: req.user!.tokens,
      totalBids: Number(bidsCountRes.rows[0]?.cnt || 0),
      bids30: Number(bids30Res.rows[0]?.cnt || 0),
      totalWins: Number(winsRes.rows[0]?.cnt || 0),
      packagesCents: Number(spentRes.rows[0]?.pkgs || 0),
      activeAuctions: activeAuctionsRes.rows.map((r) => {
        const dto = mapAuctionRow(r);
        return { ...dto, leading: dto.lastBidderId === req.user!.bidderKey };
      }),
    });
  });

  router.get("/prizes", async (req, res) => {
    const userId = req.user!.id;
    const [shipmentsRes, addrRes] = await Promise.all([
      pool.query(
        `SELECT
           s.*,
           COALESCE(p.name, p2.name) AS product_name,
           COALESCE(p.images, p2.images) AS product_images,
           COALESCE(s.prize_retail_cents, p.retail_price_cents, p2.retail_price_cents) AS product_retail_price_cents,
           COALESCE(a.price_cents, s.manual_final_price_cents, 0) AS final_price_cents,
           r.id AS review_id,
           dv.status AS delivery_video_status
         FROM shipments s
         LEFT JOIN auctions a ON a.id = s.auction_id
         LEFT JOIN products p ON p.id = a.product_id
         LEFT JOIN products p2 ON p2.id = s.product_id
         LEFT JOIN reviews r ON r.shipment_id = s.id
         LEFT JOIN delivery_videos dv ON dv.shipment_id = s.id
         LEFT JOIN LATERAL (
           SELECT rr.id AS cp_id, rr.status AS cp_status, rr.amount_cents AS cp_amount_cents,
                  rr.fee_pct AS cp_fee_pct, rr.pix_key AS cp_pix_key,
                  rr.created_at AS cp_created_at, rr.processed_at AS cp_processed_at
           FROM referral_redemptions rr
           WHERE rr.shipment_id = s.id AND rr.kind = 'prize'
           ORDER BY rr.created_at DESC LIMIT 1
         ) cp ON TRUE
         WHERE s.user_id = $1
         ORDER BY COALESCE(s.won_at, s.updated_at) DESC`,
        [userId]
      ),
      pool.query("SELECT * FROM user_addresses WHERE user_id = $1", [userId]),
    ]);

    const address = addrRes.rowCount
      ? {
          cep: String(addrRes.rows[0].cep),
          street: String(addrRes.rows[0].street),
          number: String(addrRes.rows[0].number),
          complement: String(addrRes.rows[0].complement || ""),
          district: String(addrRes.rows[0].district),
          city: String(addrRes.rows[0].city),
          state: String(addrRes.rows[0].state).trim(),
          updatedAt: new Date(String(addrRes.rows[0].updated_at)).toISOString(),
        }
      : null;

    res.json({
      prizes: shipmentsRes.rows.map((r) => mapShipmentRow(r, false)),
      address,
    });
  });

  router.get("/payments", async (req, res) => {
    const result = await pool.query(
      `SELECT
         pay.*,
         pkg.name AS package_name,
         p.name AS auction_product_name
       FROM payments pay
       LEFT JOIN bid_packages pkg ON pkg.id = pay.package_id
       LEFT JOIN auctions a ON a.id = pay.auction_id
       LEFT JOIN products p ON p.id = a.product_id
       WHERE pay.user_id = $1
       ORDER BY pay.created_at DESC
       LIMIT 50`,
      [req.user!.id]
    );

    res.json({ payments: result.rows.map((r) => mapCustomerPaymentRow(r)) });
  });

  router.get("/address", async (req, res) => {
    const resAddr = await pool.query(
      "SELECT * FROM user_addresses WHERE user_id = $1",
      [req.user!.id]
    );
    if (resAddr.rowCount === 0) {
      res.json({ address: null });
      return;
    }
    const r = resAddr.rows[0];
    res.json({
      address: {
        cep: String(r.cep),
        street: String(r.street),
        number: String(r.number),
        complement: String(r.complement || ""),
        district: String(r.district),
        city: String(r.city),
        state: String(r.state).trim(),
        updatedAt: new Date(String(r.updated_at)).toISOString(),
      },
    });
  });

  router.put("/address", async (req, res) => {
    const parsed = addressSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Endereço inválido",
      });
      return;
    }

    const d = parsed.data;
    const result = await pool.query(
      `INSERT INTO user_addresses (user_id, cep, street, number, complement, district, city, state, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (user_id)
       DO UPDATE SET
         cep = EXCLUDED.cep,
         street = EXCLUDED.street,
         number = EXCLUDED.number,
         complement = EXCLUDED.complement,
         district = EXCLUDED.district,
         city = EXCLUDED.city,
         state = EXCLUDED.state,
         updated_at = NOW()
       RETURNING *`,
      [
        req.user!.id,
        d.cep,
        d.street,
        d.number,
        d.complement,
        d.district,
        d.city,
        d.state,
      ]
    );

    const snapshot = {
      cep: d.cep,
      street: d.street,
      number: d.number,
      complement: d.complement,
      district: d.district,
      city: d.city,
      state: d.state,
    };
    await pool.query(
      `UPDATE shipments
       SET status = 'preparing', address_snapshot = $1, updated_at = NOW()
       WHERE user_id = $2 AND status = 'awaiting_address'`,
      [JSON.stringify(snapshot), req.user!.id]
    );

    res.json({
      address: {
        ...snapshot,
        updatedAt: new Date(String(result.rows[0].updated_at)).toISOString(),
      },
    });
  });

  // Responsible Participation limits (7-day cooling-off on increases/removal)
  router.get("/limits", async (req, res) => {
    const [uRes, spentRes] = await Promise.all([
      pool.query(
        `SELECT monthly_limit_cents, pending_limit_cents, pending_limit_effective_at, self_excluded_until
         FROM users WHERE id = $1`,
        [req.user!.id]
      ),
      pool.query(
        `SELECT COALESCE(SUM(amount_cents - refunded_cents), 0)::bigint AS spent
         FROM payments
         WHERE user_id = $1 AND kind = 'token_package' AND status = 'paid'
           AND paid_at >= date_trunc('month', NOW())`,
        [req.user!.id]
      ),
    ]);
    const u = uRes.rows[0];
    res.json({
      monthlyLimitCents:
        u.monthly_limit_cents !== null ? Number(u.monthly_limit_cents) : null,
      pendingLimitCents:
        u.pending_limit_cents !== null ? Number(u.pending_limit_cents) : null,
      pendingLimitEffectiveAt: u.pending_limit_effective_at
        ? new Date(String(u.pending_limit_effective_at)).toISOString()
        : null,
      spentThisMonthCents: Number(spentRes.rows[0]?.spent || 0),
      selfExcludedUntil: u.self_excluded_until
        ? new Date(String(u.self_excluded_until)).toISOString()
        : null,
      exclusionDays: [30, 90, 180, 365],
    });
  });

  router.put("/limits", async (req, res) => {
    const parsed = updateLimitsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Limite inválido",
      });
      return;
    }

    const curRes = await pool.query(
      `SELECT monthly_limit_cents FROM users WHERE id = $1`,
      [req.user!.id]
    );
    const current =
      curRes.rows[0]?.monthly_limit_cents !== null
        ? Number(curRes.rows[0].monthly_limit_cents)
        : null;
    const next = parsed.data.monthlyLimitCents;

    // Lowering or setting first limit takes effect immediately; raising or removing waits 7 days
    const isDecreaseOrFirst =
      next !== null && (current === null || next <= current);

    if (isDecreaseOrFirst) {
      await pool.query(
        `UPDATE users
         SET monthly_limit_cents = $1, pending_limit_cents = NULL, pending_limit_effective_at = NULL
         WHERE id = $2`,
        [next, req.user!.id]
      );
    } else {
      await pool.query(
        `UPDATE users
         SET pending_limit_cents = $1, pending_limit_effective_at = NOW() + INTERVAL '7 days'
         WHERE id = $2`,
        [next, req.user!.id]
      );
    }

    await writeAuditLog({
      actorUserId: req.user!.id,
      action: "user.limit_updated",
      targetType: "user",
      targetId: req.user!.id,
      metadata: { immediate: isDecreaseOrFirst, limitCents: next },
      requestId: req.requestId,
    });

    res.json({
      ok: true,
      immediate: isDecreaseOrFirst,
      message: isDecreaseOrFirst
        ? "Limite mensal atualizado imediatamente."
        : "Por segurança, o aumento/remoção do limite entrará em vigor em 7 dias.",
    });
  });

  router.post("/self-exclusion", async (req, res) => {
    const parsed = selfExclusionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Período de pausa inválido" });
      return;
    }

    // A pausa só pode ser estendida, nunca encurtada: pedir 30 dias durante
    // uma pausa de 365 mantém os 365.
    const requested = new Date(Date.now() + parsed.data.days * 24 * 60 * 60 * 1000);
    const upd = await pool.query(
      `UPDATE users
       SET self_excluded_until = GREATEST(COALESCE(self_excluded_until, NOW()), $1::timestamptz)
       WHERE id = $2
       RETURNING self_excluded_until`,
      [requested, req.user!.id]
    );
    const until = new Date(String(upd.rows[0].self_excluded_until));
    await pool.query(
      `UPDATE autobids SET active = FALSE, updated_at = NOW() WHERE user_id = $1`,
      [req.user!.id]
    );

    await writeAuditLog({
      actorUserId: req.user!.id,
      action: "user.self_excluded",
      targetType: "user",
      targetId: req.user!.id,
      metadata: { days: parsed.data.days, until: until.toISOString() },
      requestId: req.requestId,
    });

    res.json({
      ok: true,
      selfExcludedUntil: until.toISOString(),
      ...(until.getTime() > requested.getTime() + 1000
        ? { message: "Você já tem uma pausa mais longa em andamento; ela foi mantida." }
        : {}),
    });
  });

  // Reviews & Delivery Unboxing Videos (+10 bonus lances when approved by admin)
  router.post("/reviews", async (req, res) => {
    const parsed = createReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Avaliação inválida",
      });
      return;
    }

    const shipRes = await pool.query(
      `SELECT id, auction_id, user_id FROM shipments WHERE id = $1`,
      [parsed.data.shipmentId]
    );
    if (shipRes.rowCount === 0 || shipRes.rows[0].user_id !== req.user!.id) {
      res.status(403).json({ error: "Entrega não encontrada para sua conta" });
      return;
    }

    await pool.query(
      `INSERT INTO reviews (user_id, shipment_id, auction_id, rating, comment, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       ON CONFLICT (shipment_id)
       DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment, status = 'pending'`,
      [
        req.user!.id,
        parsed.data.shipmentId,
        shipRes.rows[0].auction_id,
        parsed.data.rating,
        parsed.data.comment,
      ]
    );

    res.status(201).json({ ok: true });
  });

  /**
   * Ganhador que escolheu receber em dinheiro informa a chave PIX (do próprio CPF).
   * Valor = preço de loja − taxa % (Config). Entra na fila de saques do admin como "prêmio".
   */
  router.post("/prizes/:id/cash-payout", async (req, res) => {
    if (req.user!.isInfluencer) {
      res.status(403).json({
        error: "Contas de influenciador não podem solicitar prêmio em dinheiro. Fale com a administração.",
      });
      return;
    }
    const parsed = prizeCashPayoutSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
      return;
    }
    const destination = classifyCashoutPixKey(parsed.data.pixKey, req.user!.cpf);
    if (!destination.ok) {
      res.status(400).json({ error: destination.error });
      return;
    }
    const shipmentId = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(shipmentId)) {
      res.status(400).json({ error: "Arremate inválido" });
      return;
    }
    try {
      const out = await withTransaction(async (client) => {
        const sRes = await client.query(
          `SELECT s.id, s.user_id, s.status, s.delivery_choice, p.name AS product_name,
                  COALESCE(s.prize_retail_cents, p.retail_price_cents) AS retail_price_cents
           FROM shipments s
           JOIN auctions a ON a.id = s.auction_id
           JOIN products p ON p.id = a.product_id
           WHERE s.id = $1
           FOR UPDATE OF s`,
          [shipmentId]
        );
        const s = sRes.rows[0];
        if (!s || s.user_id !== req.user!.id) return { status: 404, error: "Arremate não encontrado" };
        if (s.delivery_choice !== "cash" || s.status !== "cash_pending") {
          return { status: 409, error: "Este arremate não está aguardando o pagamento em dinheiro." };
        }
        // Preço de loja guardado no arremate: editar o produto depois não muda o prêmio.
        const { prize_cash_fee_pct: feePct } = await getPlatformSettings(client);
        const pct = Math.min(90, Math.max(0, Number(feePct) || 0));
        const amountCents = Math.floor((Number(s.retail_price_cents) * (100 - pct)) / 100);
        if (amountCents <= 0) return { status: 409, error: "Valor do prêmio indisponível." };
        const ins = await client.query(
          `INSERT INTO referral_redemptions
             (user_id, kind, mode, amount_cents, pix_key, pix_type, pix_document, status, shipment_id, fee_pct)
           VALUES ($1, 'prize', 'pix', $2, $3, $4, $5, 'pending', $6, $7)
           RETURNING id`,
          [req.user!.id, amountCents, destination.pixKey, destination.pixType, destination.document, shipmentId, pct]
        );
        await writeAuditLog(
          {
            actorUserId: req.user!.id,
            action: "prize.cash_requested",
            targetType: "referral_redemption",
            targetId: String(ins.rows[0].id),
            metadata: { shipmentId, amountCents, feePct: pct, product: s.product_name },
            requestId: req.requestId,
          },
          client
        );
        return { status: 201, body: { ok: true, amountCents } };
      });
      if ("error" in out) {
        res.status(out.status).json({ error: out.error });
        return;
      }
      res.status(201).json(out.body);
    } catch (err) {
      if (isPgUniqueViolation(err).isUnique) {
        res.status(409).json({ error: "O pagamento deste prêmio já foi pedido." });
        return;
      }
      throw err;
    }
  });

  router.post("/delivery-videos/:shipmentId", async (req, res) => {
    const parsed = submitDeliveryVideoSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Dados de vídeo inválidos",
      });
      return;
    }

    const shipmentId = String(req.params.shipmentId);
    const shipRes = await pool.query(
      `SELECT id, user_id FROM shipments WHERE id = $1`,
      [shipmentId]
    );
    if (shipRes.rowCount === 0 || shipRes.rows[0].user_id !== req.user!.id) {
      res.status(403).json({ error: "Entrega não encontrada para sua conta" });
      return;
    }

    let uploadId: string | null = null;
    if (parsed.data.uploadId) {
      const upload = await getReadyUpload(pool, parsed.data.uploadId, "delivery_video", req.user!.id);
      if (upload.refId !== shipmentId) {
        res.status(400).json({ error: "Este vídeo foi enviado para outra entrega" });
        return;
      }
      uploadId = upload.id;
    }

    const existing = await pool.query(
      `SELECT status, bonus_granted FROM delivery_videos WHERE shipment_id = $1`,
      [shipmentId]
    );
    if (existing.rows[0]?.status === "approved") {
      res.status(409).json({ error: "O vídeo desta entrega já foi aprovado." });
      return;
    }

    await pool.query(
      `INSERT INTO delivery_videos (user_id, shipment_id, video_url, upload_id, public_url, consent_marketing, status)
       VALUES ($1, $2, $3, $4, NULL, $5, 'pending')
       ON CONFLICT (shipment_id)
       DO UPDATE SET video_url = EXCLUDED.video_url,
                     upload_id = EXCLUDED.upload_id,
                     public_url = NULL,
                     consent_marketing = EXCLUDED.consent_marketing,
                     status = 'pending'`,
      [
        req.user!.id,
        shipmentId,
        parsed.data.videoUrl || null,
        uploadId,
        parsed.data.consentMarketing,
      ]
    );

    res.status(201).json({
      ok: true,
      message:
        "Vídeo enviado! Após a aprovação, você ganha +10 lances bônus se autorizou o uso promocional.",
    });
  });

  return router;
}
