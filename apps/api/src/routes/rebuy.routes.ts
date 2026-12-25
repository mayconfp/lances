import {
  redeemRebuyPackageSchema,
  redeemRebuyProductSchema,
} from "@lances/shared";
import { Router } from "express";
import {
  findIdempotencyRecord,
  saveIdempotencyRecord,
} from "../core/idempotency.js";
import { pool, withTransaction } from "../db/pool.js";
import { optionalAuth, requireAuth } from "../middleware/auth.js";
import { mapProductRow } from "../services/mappers.js";

export const rebuyRouter = Router();

rebuyRouter.get("/store", optionalAuth, async (req, res) => {
  const [pkgsRes, prodsRes] = await Promise.all([
    pool.query(`SELECT * FROM rebuy_packages ORDER BY sort_order ASC`),
    pool.query(
      `SELECT * FROM products
       WHERE active = TRUE
       ORDER BY (stock > 0) DESC, retail_price_cents ASC`
    ),
  ]);

  res.json({
    balance: req.user ? req.user.tokens.rebuy : null,
    packages: pkgsRes.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      pointsCost: Number(r.points_cost),
      lancesGranted: Number(r.lances_granted),
      sortOrder: Number(r.sort_order),
    })),
    items: prodsRes.rows.map((r) => {
      const dto = mapProductRow(r, false);
      const pricePoints =
        dto.rebuyPricePoints ?? Math.round(dto.retailPriceCents / 10);
      return {
        ...dto,
        pricePoints,
        available: dto.stock > 0,
      };
    }),
  });
});

rebuyRouter.get("/history", requireAuth, async (req, res) => {
  const result = await pool.query(
    `SELECT * FROM rebuy_ledger
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 50`,
    [req.user!.id]
  );

  res.json({
    history: result.rows.map((r) => ({
      id: String(r.id),
      kind: r.kind,
      pointsDelta: Number(r.points_delta),
      balanceAfter: Number(r.balance_after),
      description: String(r.description),
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
  });
});

rebuyRouter.post("/packages/:id", requireAuth, async (req, res) => {
  const parsed = redeemRebuyPackageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Identificador inválido" });
    return;
  }

  const pkgId = String(req.params.id);
  const out = await withTransaction(async (client) => {
    const replay = await findIdempotencyRecord(
      client,
      parsed.data.idempotencyKey,
      req.user!.id,
      "rebuy_package"
    );
    if (replay) return replay;

    const pkgRes = await client.query(
      `SELECT * FROM rebuy_packages WHERE id = $1`,
      [pkgId]
    );
    if (pkgRes.rowCount === 0) {
      return { status: 404, body: { error: "Pacote de recompra não encontrado" } };
    }
    const pkg = pkgRes.rows[0];
    const cost = Number(pkg.points_cost);
    const lances = Number(pkg.lances_granted);

    const userRes = await client.query(
      `SELECT rebuy_points, paid_tokens, bonus_tokens, courtesy_tokens
       FROM users WHERE id = $1 FOR UPDATE`,
      [req.user!.id]
    );
    const u = userRes.rows[0];
    if (Number(u.rebuy_points) < cost) {
      return {
        status: 400,
        body: { error: `Pontos insuficientes. Você precisa de ${cost} pontos.` },
      };
    }

    const newPoints = Number(u.rebuy_points) - cost;
    const newBonus = Number(u.bonus_tokens) + lances;

    await client.query(
      `UPDATE users SET rebuy_points = $1, bonus_tokens = $2 WHERE id = $3`,
      [newPoints, newBonus, req.user!.id]
    );
    await client.query(
      `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, reference_id, description)
       VALUES ($1, 'rebuy_spend', $2, $3, $4, $5)`,
      [
        req.user!.id,
        -cost,
        newPoints,
        pkgId,
        `Resgate: ${pkg.name} (${lances} lances bônus)`,
      ]
    );

    const body = {
      ok: true,
      tokens: {
        total: Number(u.paid_tokens) + newBonus + Number(u.courtesy_tokens),
        paid: Number(u.paid_tokens),
        bonus: newBonus,
        courtesy: Number(u.courtesy_tokens),
        rebuy: newPoints,
      },
    };
    await saveIdempotencyRecord(
      client,
      parsed.data.idempotencyKey,
      req.user!.id,
      "rebuy_package",
      200,
      body
    );
    return { status: 200, body };
  });

  res.status(out.status).json(out.body);
});

rebuyRouter.post("/store/:id", requireAuth, async (req, res) => {
  const parsed = redeemRebuyProductSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Identificador inválido" });
    return;
  }

  const productId = String(req.params.id);
  const out = await withTransaction(async (client) => {
    const replay = await findIdempotencyRecord(
      client,
      parsed.data.idempotencyKey,
      req.user!.id,
      "rebuy_product"
    );
    if (replay) return replay;

    // Lock product first, then user
    const prodRes = await client.query(
      `SELECT * FROM products WHERE id = $1 AND active = TRUE FOR UPDATE`,
      [productId]
    );
    if (prodRes.rowCount === 0) {
      return { status: 404, body: { error: "Produto não encontrado" } };
    }
    const p = prodRes.rows[0];
    if (Number(p.stock) <= 0) {
      return { status: 409, body: { error: "Produto sem estoque no momento" } };
    }

    const cost =
      p.rebuy_price_points !== null
        ? Number(p.rebuy_price_points)
        : Math.round(Number(p.retail_price_cents) / 10);

    const userRes = await client.query(
      `SELECT rebuy_points, paid_tokens, bonus_tokens, courtesy_tokens, is_influencer, allow_real_prize
       FROM users WHERE id = $1 FOR UPDATE`,
      [req.user!.id]
    );
    const u = userRes.rows[0];
    // Pontos de influenciador são dados pelo admin para gravação: não viram produto físico,
    // a menos que o admin tenha liberado prêmio real para a conta.
    if (u.is_influencer && !u.allow_real_prize) {
      return {
        status: 403,
        body: { error: "Esta conta não pode resgatar produtos na Loja de recompra. Fale com a administração." },
      };
    }
    if (Number(u.rebuy_points) < cost) {
      return {
        status: 400,
        body: { error: `Pontos insuficientes. Faltam ${cost - Number(u.rebuy_points)} pontos.` },
      };
    }

    const newPoints = Number(u.rebuy_points) - cost;
    await client.query(`UPDATE products SET stock = stock - 1 WHERE id = $1`, [
      productId,
    ]);
    await client.query(`UPDATE users SET rebuy_points = $1 WHERE id = $2`, [
      newPoints,
      req.user!.id,
    ]);

    const addrRes = await client.query(
      `SELECT cep, street, number, complement, district, city, state
       FROM user_addresses WHERE user_id = $1`,
      [req.user!.id]
    );
    const hasAddress = Boolean(addrRes.rowCount && addrRes.rowCount > 0);
    const shipRes = await client.query(
      `INSERT INTO shipments (auction_id, source, product_id, user_id, status, address_snapshot, prize_retail_cents)
       VALUES (NULL, 'rebuy_store', $1, $2, $3, $4, $5)
       RETURNING id`,
      [
        productId,
        req.user!.id,
        hasAddress ? "preparing" : "awaiting_address",
        hasAddress ? JSON.stringify(addrRes.rows[0]) : null,
        Number(p.retail_price_cents || 0),
      ]
    );

    await client.query(
      `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, reference_id, description)
       VALUES ($1, 'rebuy_spend', $2, $3, $4, $5)`,
      [
        req.user!.id,
        -cost,
        newPoints,
        shipRes.rows[0].id,
        `Resgate produto: ${p.name}`,
      ]
    );

    const body = {
      ok: true,
      shipmentId: String(shipRes.rows[0].id),
      tokens: {
        total:
          Number(u.paid_tokens) + Number(u.bonus_tokens) + Number(u.courtesy_tokens),
        paid: Number(u.paid_tokens),
        bonus: Number(u.bonus_tokens),
        courtesy: Number(u.courtesy_tokens),
        rebuy: newPoints,
      },
    };
    await saveIdempotencyRecord(
      client,
      parsed.data.idempotencyKey,
      req.user!.id,
      "rebuy_product",
      200,
      body
    );
    return { status: 200, body };
  });

  res.status(out.status).json(out.body);
});
