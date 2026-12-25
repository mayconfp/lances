import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool, withTransaction } from "../src/db/pool.js";
import { finishAuctionNow, placeBid } from "../src/services/auction-engine.service.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import { collectIntegrityFindings, runIntegrityChecks } from "../src/services/integrity.service.js";
import { confirmPaymentPaid, expireUnpaidAuctionWins } from "../src/services/payment.service.js";
import { settleRevshareForUser } from "../src/services/revshare.service.js";
import { getPlatformSettings, updatePlatformSettings } from "../src/services/settings.service.js";

function testCpf(): string {
  const n = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  if (n.every((d) => d === n[0])) n[0] = (n[0] + 1) % 10;
  let s = 0;
  for (let i = 0; i < 9; i++) s += n[i] * (10 - i);
  let d1 = (s * 10) % 11;
  if (d1 === 10) d1 = 0;
  n.push(d1);
  s = 0;
  for (let i = 0; i < 10; i++) s += n[i] * (11 - i);
  let d2 = (s * 10) % 11;
  if (d2 === 10) d2 = 0;
  n.push(d2);
  return n.join("");
}

/**
 * Valores de comissão controlados pelo admin (CPA e teto de revshare), preço de loja guardado no
 * arremate, PIX do arremate atrasado e conferência automática do dinheiro.
 */
describe("Controles do admin, preço guardado no arremate e conferência automática", () => {
  const container = createDefaultContainer();
  const app = createApp(container);
  const userIds: string[] = [];
  const productIds: string[] = [];
  const auctionIds: string[] = [];
  const unknownIds: string[] = [];
  const alertKeys: string[] = [];

  async function user(opts: { role?: "user" | "admin"; referredBy?: string; paid?: number } = {}) {
    const s = crypto.randomBytes(5).toString("hex");
    const cpf = testCpf();
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role, paid_tokens,
                          cpf_verified, referral_code, referred_by_user_id, referred_at)
       VALUES ($1,$2,$3,'11999990000',$4,'SP',$5,$6,$7,TRUE,$2,$8,
               CASE WHEN $8::uuid IS NULL THEN NULL ELSE NOW() - INTERVAL '1 minute' END)
       RETURNING id`,
      [
        `Ctl ${s}`,
        `ct_${s}`,
        `ct_${s}@test.local`,
        cpf,
        await hashPassword("Test@12345"),
        opts.role || "user",
        opts.paid ?? 0,
        opts.referredBy || null,
      ]
    );
    const id = String(r.rows[0].id);
    userIds.push(id);
    return {
      id,
      cpf,
      email: `ct_${s}@test.local`,
      cookie: `${config.sessionCookieName}=${await createSession(id)}`,
    };
  }

  async function product(retail = 10000, stock = 1) {
    const s = crypto.randomBytes(4).toString("hex");
    const r = await pool.query(
      `INSERT INTO products (name, slug, description, retail_price_cents, stock, active)
       VALUES ($1, $1, 'x', $2, $3, TRUE) RETURNING id`,
      [`ctl-${s}`, retail, stock]
    );
    const id = String(r.rows[0].id);
    productIds.push(id);
    return id;
  }

  async function finishedAuction(productId: string, winnerId: string, finishedHoursAgo = 0) {
    const a = await pool.query(
      `INSERT INTO auctions (product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens,
                             winner_id, price_cents, finished_at, revenue_multiplier)
       VALUES ($1, 'finished', 15, 1, 1, $2, 500, NOW() - make_interval(hours => $3), 5) RETURNING id`,
      [productId, winnerId, finishedHoursAgo]
    );
    const id = String(a.rows[0].id);
    auctionIds.push(id);
    return id;
  }

  async function pay(
    userId: string,
    cents: number,
    opts: { kind?: "token_package" | "auction_win"; auctionId?: string; status?: string } = {}
  ) {
    const r = await pool.query(
      `INSERT INTO payments (user_id, kind, auction_id, provider, external_id, status, amount_cents,
                             paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, $2, $3, 'mock', $4, $5, $6, $7, 0, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [
        userId,
        opts.kind || "token_package",
        opts.auctionId || null,
        `ctl-${crypto.randomUUID()}`,
        opts.status || "pending",
        cents,
        opts.kind === "auction_win" ? 0 : Math.floor(cents / 100),
      ]
    );
    return String(r.rows[0].id);
  }

  async function affiliate(userId: string, o: { mode: "percent" | "cpa" | "none"; cpaCents?: number; revshareBps?: number }) {
    await pool.query(
      `INSERT INTO affiliates (user_id, code, commission_bps, first_purchase_bps, purchase_mode, revshare_bps, cpa_cents)
       VALUES ($1, $2, 0, 0, $3, $4, $5)`,
      [userId, `ct${crypto.randomBytes(4).toString("hex")}`, o.mode, o.revshareBps ?? 0, o.cpaCents ?? 1000]
    );
  }

  beforeEach(() => container.rateLimiter.reset());

  afterAll(async () => {
    await pool.query(`DELETE FROM integrity_alerts WHERE alert_key = ANY($1::text[])`, [alertKeys]);
    await pool.query(`DELETE FROM gateway_unknown_events WHERE id = ANY($1::uuid[])`, [unknownIds]);
    await pool.query(`DELETE FROM revshare_payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM referral_commissions WHERE beneficiary_user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM affiliates WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM referral_redemptions WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM bids WHERE auction_id = ANY($1::uuid[])`, [auctionIds]);
    await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[]) OR auction_id = ANY($2::uuid[])`, [
      userIds,
      auctionIds,
    ]);
    await pool.query(`DELETE FROM shipments WHERE auction_id = ANY($1::uuid[]) OR user_id = ANY($2::uuid[])`, [
      auctionIds,
      userIds,
    ]);
    await pool.query(`DELETE FROM auctions WHERE id = ANY($1::uuid[]) OR product_id = ANY($2::uuid[])`, [
      auctionIds,
      productIds,
    ]);
    await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [productIds]).catch(() => {});
    await pool.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [userIds]);
    for (const id of userIds) {
      await pool
        .query(`DELETE FROM users WHERE id = $1`, [id])
        .catch(() => pool.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [id]));
    }
    await pool.end();
  });

  // ------------------------------------------------------------------ CPA do admin
  it("CPA é o valor que o admin definiu no afiliado (R$ 25); CPA zero não paga nada", async () => {
    const aff = await user();
    await affiliate(aff.id, { mode: "cpa", cpaCents: 2500 });
    const player = await user({ referredBy: aff.id });
    const p1 = await pay(player.id, 3000);
    await confirmPaymentPaid(p1);
    const c1 = await pool.query(`SELECT amount_cents, details FROM referral_commissions WHERE payment_id = $1`, [p1]);
    expect(Number(c1.rows[0].amount_cents)).toBe(2500);
    expect(c1.rows[0].details).toMatchObject({ mode: "cpa", isFirstPurchase: true, cpaCents: 2500 });

    const noCpa = await user();
    await affiliate(noCpa.id, { mode: "cpa", cpaCents: 0 });
    const player2 = await user({ referredBy: noCpa.id });
    const p2 = await pay(player2.id, 3000);
    await confirmPaymentPaid(p2);
    const c2 = await pool.query(`SELECT 1 FROM referral_commissions WHERE payment_id = $1`, [p2]);
    expect(c2.rowCount).toBe(0);
  });

  it("admin grava o valor do CPA pelo painel e o afiliado vê esse valor no painel dele", async () => {
    const admin = await user({ role: "admin" });
    const target = await user();
    const res = await request(app)
      .post("/api/admin/affiliates")
      .set("Cookie", admin.cookie)
      .send({
        email: target.email,
        code: `cpa${crypto.randomBytes(3).toString("hex")}`,
        purchaseMode: "cpa",
        commissionBps: 0,
        firstPurchaseBps: 0,
        cpaCents: 1500,
        revshareBps: 2000,
      });
    expect(res.status).toBe(201);
    const row = await pool.query(`SELECT cpa_cents FROM affiliates WHERE user_id = $1`, [target.id]);
    expect(Number(row.rows[0].cpa_cents)).toBe(1500);

    const dash = await request(app).get("/api/affiliate/me").set("Cookie", target.cookie);
    expect(dash.status).toBe(200);
    expect(dash.body.affiliate.cpaCents).toBe(1500);
    expect(dash.body.affiliate.revshareBps).toBe(2000);
  });

  // ------------------------------------------------------------------ Teto do revshare
  it("teto do revshare: o painel recusa acima do teto e a apuração nunca paga mais que ele", async () => {
    const before = await getPlatformSettings();
    try {
      await updatePlatformSettings({ revshare_max_pct: 30 });
      const admin = await user({ role: "admin" });
      const target = await user();
      const body = {
        email: target.email,
        code: `rv${crypto.randomBytes(3).toString("hex")}`,
        purchaseMode: "none",
        commissionBps: 0,
        firstPurchaseBps: 0,
      };
      const over = await request(app)
        .post("/api/admin/affiliates")
        .set("Cookie", admin.cookie)
        .send({ ...body, revshareBps: 4000 });
      expect(over.status).toBe(400);
      expect(String(over.body.error)).toMatch(/teto de 30%/);
      const ok = await request(app)
        .post("/api/admin/affiliates")
        .set("Cookie", admin.cookie)
        .send({ ...body, revshareBps: 3000 });
      expect(ok.status).toBe(201);

      // Afiliado antigo com 50% gravado direto no banco: a apuração usa no máximo 30%.
      const legacy = await user();
      await affiliate(legacy.id, { mode: "none", revshareBps: 5000 });
      const player = await user({ referredBy: legacy.id });
      const p = await pay(player.id, 10000);
      await confirmPaymentPaid(p);
      await pool.query(`UPDATE users SET paid_tokens = 0, bonus_tokens = 0 WHERE id = $1`, [player.id]);
      const r = await withTransaction((c) => settleRevshareForUser(player.id, c));
      expect(r!.netLossCents).toBe(10000);
      expect(r!.commissionCents).toBe(3000); // 30% de R$ 100, não 50%
    } finally {
      await updatePlatformSettings({ revshare_max_pct: before.revshare_max_pct });
    }
  });

  // ------------------------------------------------------------------ Preço guardado no arremate
  it("encerramento guarda o preço de loja; o prêmio em dinheiro não muda se o produto for editado", async () => {
    const before = await getPlatformSettings();
    try {
      await updatePlatformSettings({ prize_cash_fee_pct: 20 });
      const winner = await user({ paid: 10 });
      const prod = await product(100, 1); // R$ 1,00: meta 1x = 1 lance pago
      const a = await pool.query(
        `INSERT INTO auctions (product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
                               timer_seconds, time_tbd, starts_at, ends_at, auto_extend_enabled, revenue_multiplier)
         VALUES ($1, 'live', 0, 1, 1, 15, FALSE, NOW() - INTERVAL '5 minutes', NOW() + INTERVAL '60 seconds', TRUE, 1)
         RETURNING id`,
        [prod]
      );
      const auctionId = String(a.rows[0].id);
      auctionIds.push(auctionId);
      await placeBid({ auctionId, userId: winner.id, idempotencyKey: crypto.randomUUID(), source: "manual" });
      await finishAuctionNow(auctionId);

      const ship = await pool.query(
        `SELECT id, prize_retail_cents FROM shipments WHERE auction_id = $1`,
        [auctionId]
      );
      expect(Number(ship.rows[0].prize_retail_cents)).toBe(100);
      const shipmentId = String(ship.rows[0].id);

      // Ganhador escolheu dinheiro e pagou; depois alguém edita o preço do produto para R$ 500.
      await pool.query(
        `UPDATE shipments SET status = 'cash_pending', delivery_choice = 'cash' WHERE id = $1`,
        [shipmentId]
      );
      await pool.query(`UPDATE products SET retail_price_cents = 50000 WHERE id = $1`, [prod]);
      const res = await request(app)
        .post(`/api/me/prizes/${shipmentId}/cash-payout`)
        .set("Cookie", winner.cookie)
        .send({ pixKey: winner.cpf });
      expect(res.status).toBe(201);
      expect(res.body.amountCents).toBe(80); // R$ 1,00 − 20%, não R$ 500 − 20%
    } finally {
      await updatePlatformSettings({ prize_cash_fee_pct: before.prize_cash_fee_pct });
    }
  });

  // ------------------------------------------------------------------ PIX do arremate atrasado
  it("PIX do arremate confirmado depois do prazo reabre a entrega e avisa na conferência", async () => {
    const winner = await user();
    const prod = await product(10000, 0);
    const auctionId = await finishedAuction(prod, winner.id, 500);
    const sh = await pool.query(
      `INSERT INTO shipments (auction_id, source, product_id, user_id, status, stock_reserved, prize_retail_cents)
       VALUES ($1, 'auction_win', $2, $3, 'awaiting_payment', TRUE, 10000) RETURNING id`,
      [auctionId, prod, winner.id]
    );
    const shipmentId = String(sh.rows[0].id);
    await expireUnpaidAuctionWins(500);
    const canceled = await pool.query(`SELECT status FROM shipments WHERE id = $1`, [shipmentId]);
    expect(canceled.rows[0].status).toBe("canceled");
    expect(Number((await pool.query(`SELECT stock FROM products WHERE id = $1`, [prod])).rows[0].stock)).toBe(1);

    // A confirmação da gateway chega depois (PIX tinha vencido no nosso lado).
    const payId = await pay(winner.id, 10500, { kind: "auction_win", auctionId, status: "expired" });
    await confirmPaymentPaid(payId);

    const after = await pool.query(`SELECT status, stock_reserved FROM shipments WHERE id = $1`, [shipmentId]);
    expect(after.rows[0].status).toBe("awaiting_address"); // reaberta (ganhador ainda sem endereço)
    expect(after.rows[0].stock_reserved).toBe(true);
    expect(Number((await pool.query(`SELECT stock FROM products WHERE id = $1`, [prod])).rows[0].stock)).toBe(0);

    const findings = await collectIntegrityFindings();
    expect(findings.some((f) => f.key === `late_paid:${shipmentId}`)).toBe(true);
    alertKeys.push(`late_paid:${shipmentId}`);
  });

  it("arremate pago com a entrega cancelada pelo admin não é reaberto, mas aparece na conferência", async () => {
    const winner = await user();
    const prod = await product();
    const auctionId = await finishedAuction(prod, winner.id);
    await pool.query(
      `INSERT INTO shipments (auction_id, source, product_id, user_id, status) VALUES ($1, 'auction_win', $2, $3, 'canceled')`,
      [auctionId, prod, winner.id]
    );
    const payId = await pay(winner.id, 10500, { kind: "auction_win", auctionId });
    await confirmPaymentPaid(payId);
    const st = await pool.query(`SELECT status FROM shipments WHERE auction_id = $1`, [auctionId]);
    expect(st.rows[0].status).toBe("canceled");
    const findings = await collectIntegrityFindings();
    expect(findings.some((f) => f.key === `paid_canceled:${payId}`)).toBe(true);
    alertKeys.push(`paid_canceled:${payId}`);
  });

  // ------------------------------------------------------------------ Conferência automática
  it("arremate que caiu abaixo da meta por MED de participante depois do fim aparece uma vez", async () => {
    const winner = await user();
    const bidder = await user();
    const prod = await product(100); // meta 5x = R$ 5,00 = 5 lances pagos
    const auctionId = await finishedAuction(prod, winner.id);
    await pool.query(
      `INSERT INTO shipments (auction_id, source, product_id, user_id, status) VALUES ($1, 'auction_win', $2, $3, 'preparing')`,
      [auctionId, prod, winner.id]
    );
    for (let i = 1; i <= 5; i++) {
      await pool.query(
        `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent)
         VALUES ($1, $2, $3, 'paid', 'manual', $4, 1)`,
        [auctionId, bidder.id, i, crypto.randomUUID()]
      );
    }
    const key = `below_meta:${auctionId}`;
    alertKeys.push(key);
    expect((await collectIntegrityFindings()).some((f) => f.key === key)).toBe(false);

    // O participante pede MED de uma recarga: os lances dele deixam de valer na meta.
    await pay(bidder.id, 2000, { status: "contested" });
    expect((await collectIntegrityFindings()).some((f) => f.key === key)).toBe(true);

    await runIntegrityChecks();
    const once = await pool.query(`SELECT COUNT(*)::int AS n FROM integrity_alerts WHERE alert_key = $1`, [key]);
    expect(once.rows[0].n).toBe(1);
    await runIntegrityChecks();
    const still = await pool.query(`SELECT COUNT(*)::int AS n FROM integrity_alerts WHERE alert_key = $1`, [key]);
    expect(still.rows[0].n).toBe(1);
  });

  it("PIX pago que o sistema não reconhece aparece na conferência e no painel do admin", async () => {
    const admin = await user({ role: "admin" });
    const ins = await pool.query(
      `INSERT INTO gateway_unknown_events (provider, external_id, raw_status, status, amount_cents)
       VALUES ('veno', $1, 'COMPLETED', 'paid', 4990) RETURNING id`,
      [`unk-${crypto.randomUUID()}`]
    );
    const id = String(ins.rows[0].id);
    unknownIds.push(id);
    alertKeys.push(`unknown_charge:${id}`);
    const res = await request(app).get("/api/admin/integrity").set("Cookie", admin.cookie);
    expect(res.status).toBe(200);
    expect(res.body.findings.some((f: { key: string }) => f.key === `unknown_charge:${id}`)).toBe(true);

    const notAdmin = await user();
    const denied = await request(app).get("/api/admin/integrity").set("Cookie", notAdmin.cookie);
    expect([401, 403]).toContain(denied.status);
  });
});
