import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool, withTransaction } from "../src/db/pool.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import { finalizeExpiredAuctions } from "../src/services/auction-engine.service.js";
import { resetExpiredUnfundedAuctions, tryExtendAuctionTimer } from "../src/services/auction-timer.service.js";
import {
  applyChargeStatus,
  confirmPaymentPaid,
  createAuctionWinPixPayment,
} from "../src/services/payment.service.js";
import { settleRevshareForUser } from "../src/services/revshare.service.js";

function testCpf(): string {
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

describe("Blindagens financeiras contra prejuízo", () => {
  const container = createDefaultContainer();
  const app = createApp(container);
  const tag = crypto.randomBytes(4).toString("hex");
  const userIds: string[] = [];
  const productIds: string[] = [];
  const auctionIds: string[] = [];
  const packageIds: string[] = [];

  async function createUser(opts: {
    role?: "user" | "admin";
    isInfluencer?: boolean;
    paidTokens?: number;
  } = {}) {
    const s = crypto.randomBytes(5).toString("hex");
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role,
                          is_influencer, paid_tokens, cpf_verified, allow_courtesy, referral_code)
       VALUES ($1, $2, $3, '11988887777', $4, 'SP', $5, $6, $7, $8, TRUE, TRUE, $2)
       RETURNING id`,
      [
        `Guard ${tag} ${s}`,
        `fg_${s}`,
        `fg_${s}@test.local`,
        testCpf(),
        await hashPassword("Test@12345"),
        opts.role ?? "user",
        Boolean(opts.isInfluencer),
        opts.paidTokens ?? 0,
      ]
    );
    const id = String(r.rows[0].id);
    userIds.push(id);
    return { id, cookie: `${config.sessionCookieName}=${await createSession(id)}` };
  }

  async function createProduct(retailCents = 10000, stock = 3) {
    const r = await pool.query(
      `INSERT INTO products (name, slug, description, images, retail_price_cents, cost_cents, stock, active)
       VALUES ($1, $2, 'Produto guard', '[]', $3, 5000, $4, TRUE)
       RETURNING id`,
      [`GuardProd ${tag} ${crypto.randomBytes(3).toString("hex")}`, `fg-prod-${tag}-${crypto.randomBytes(3).toString("hex")}`, retailCents, stock]
    );
    const id = String(r.rows[0].id);
    productIds.push(id);
    return id;
  }

  beforeEach(() => container.rateLimiter.reset());

  afterAll(async () => {
    if (auctionIds.length) {
      await pool.query(`DELETE FROM shipments WHERE auction_id = ANY($1::uuid[])`, [auctionIds]);
      await pool.query(`DELETE FROM bids WHERE auction_id = ANY($1::uuid[])`, [auctionIds]);
      await pool.query(`DELETE FROM payments WHERE auction_id = ANY($1::uuid[])`, [auctionIds]);
      await pool.query(`DELETE FROM auctions WHERE id = ANY($1::uuid[])`, [auctionIds]);
    }
    if (userIds.length) {
      await pool.query(`DELETE FROM referral_reward_grants WHERE beneficiary_user_id = ANY($1::uuid[]) OR referred_user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM revshare_payments WHERE payment_id IN (SELECT id FROM payments WHERE user_id = ANY($1::uuid[]))`, [userIds]);
      await pool.query(`DELETE FROM referral_commissions WHERE beneficiary_user_id = ANY($1::uuid[]) OR referred_user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM rebuy_ledger WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM shipments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM bids WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM affiliates WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [userIds]);
    }
    if (packageIds.length) {
      await pool.query(`DELETE FROM bid_packages WHERE id = ANY($1::uuid[])`, [packageIds]);
    }
    if (productIds.length) {
      await pool.query(`DELETE FROM auctions WHERE product_id = ANY($1::uuid[])`, [productIds]);
      await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [productIds]);
    }
    if (userIds.length) {
      await pool.query(`UPDATE users SET referred_by_user_id = NULL WHERE referred_by_user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
    }
  });

  it("1) influenciador (mesmo com recarga PIX paga) vencendo disputa não consome estoque, gera shipment manual e bloqueia prêmio em dinheiro", async () => {
    const admin = await createUser({ role: "admin" });
    const inf = await createUser({ isInfluencer: true, paidTokens: 10 });
    const productId = await createProduct(50000, 2);

    // Mesmo com recarga PIX real paga de teste, allow_real_prize = FALSE impede envio físico real.
    await pool.query(
      `INSERT INTO payments (user_id, kind, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at, paid_at)
       VALUES ($1, 'token_package', 'mock', $2, 'paid', 2000, 20, 0, 'q', 'c', NOW() + INTERVAL '1 hour', NOW())`,
      [inf.id, `inf-pix-${crypto.randomUUID()}`]
    );

    const aRes = await pool.query(
      `INSERT INTO auctions (
         product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens,
         price_cents, last_bidder_id, starts_at, ends_at, auto_extend_enabled
       )
       VALUES ($1, 'live', 15, 1, 1, 100, $2, NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '10 seconds', FALSE)
       RETURNING id`,
      [productId, inf.id]
    );
    const aucId = String(aRes.rows[0].id);
    auctionIds.push(aucId);

    await finalizeExpiredAuctions();
    const overviewAfter = await request(app).get("/api/admin/overview").set("Cookie", admin.cookie);
    expect(overviewAfter.status).toBe(200);
    // Não entra em métricas reais de entregas pendentes: a entrega é manual (o painel conta só
    // is_manual = FALSE). Confere a entrega desta disputa — outros testes mexem no total ao mesmo tempo.
    const infShip = await pool.query(`SELECT is_manual FROM shipments WHERE auction_id = $1`, [aucId]);
    expect(infShip.rowCount).toBe(1);
    expect(Boolean(infShip.rows[0].is_manual)).toBe(true);

    // Estoque intacto (continua 2)
    const prodAfter = await pool.query(`SELECT stock FROM products WHERE id = $1`, [productId]);
    expect(Number(prodAfter.rows[0].stock)).toBe(2);

    // Shipment criado como manual / preparing (sem liberar awaiting_payment com cash)
    const shipRes = await pool.query(
      `SELECT id, status, is_manual FROM shipments WHERE auction_id = $1`,
      [aucId]
    );
    expect(shipRes.rowCount).toBe(1);
    expect(shipRes.rows[0].status).toBe("preparing");
    expect(Boolean(shipRes.rows[0].is_manual)).toBe(true);

    // Bloqueia escolha em dinheiro no payment service
    await expect(createAuctionWinPixPayment(inf.id, aucId, "cash")).rejects.toMatchObject({
      statusCode: 403,
    });

    // Bloqueia endpoint de saque de prêmio em dinheiro
    const cashRes = await request(app)
      .post(`/api/me/prizes/${shipRes.rows[0].id}/cash-payout`)
      .set("Cookie", inf.cookie)
      .send({ pixKey: "11988887777" });
    expect(cashRes.status).toBe(403);
  });

  it("2) rodada expirada sem meta não gera pontos de recompra para influenciador, mas gera para cliente real", async () => {
    const inf = await createUser({ isInfluencer: true });
    const player = await createUser({ isInfluencer: false });
    const productId = await createProduct(50000, 1);

    const aRes = await pool.query(
      `INSERT INTO auctions (
         product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens,
         price_cents, starts_at, ends_at, deadline_at, auto_extend_enabled, auto_reset_on_fail, target_revenue_cents
       )
       VALUES ($1, 'live', 15, 1, 1, 200, NOW() - INTERVAL '2 hours', NOW() + INTERVAL '30 seconds', NOW() + INTERVAL '1 hour', TRUE, TRUE, 500000)
       RETURNING id`,
      [productId]
    );
    const aucId = String(aRes.rows[0].id);
    auctionIds.push(aucId);

    // 20 lances "pagos" do influenciador (não pode gerar pontos) e 20 do cliente real (gera 2 pts)
    for (let i = 0; i < 20; i++) {
      await pool.query(
        `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent)
         VALUES ($1, $2, $3, 'paid', 'manual', $4, 1)`,
        [aucId, inf.id, 100 + i, crypto.randomUUID()]
      );
      await pool.query(
        `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent)
         VALUES ($1, $2, $3, 'paid', 'manual', $4, 1)`,
        [aucId, player.id, 300 + i, crypto.randomUUID()]
      );
    }

    // Só vence o deadline depois que todos os lances foram gravados
    await pool.query(
      `UPDATE auctions SET deadline_at = NOW() - INTERVAL '1 minute' WHERE id = $1`,
      [aucId]
    );
    await resetExpiredUnfundedAuctions();

    const infPts = Number((await pool.query(`SELECT rebuy_points FROM users WHERE id = $1`, [inf.id])).rows[0].rebuy_points);
    const playerPts = Number((await pool.query(`SELECT rebuy_points FROM users WHERE id = $1`, [player.id])).rows[0].rebuy_points);
    expect(infPts).toBe(0);
    expect(playerPts).toBe(2);
  });

  it("3) resgate físico real na Loja de Recompra abate do Revshare (mas registro manual continua ignorado)", async () => {
    const inf = await createUser({ isInfluencer: true });
    await pool.query(
      `INSERT INTO affiliates (user_id, code, kind, purchase_mode, commission_bps, revshare_bps, active)
       VALUES ($1, $2, 'influencer', 'none', 0, 2000, TRUE)`,
      [inf.id, `rs_${tag}`]
    );
    const player = await createUser();
    await pool.query(
      `UPDATE users SET referred_by_user_id = $1, referred_at = NOW() - INTERVAL '5 minutes', paid_tokens = 0, bonus_tokens = 0 WHERE id = $2`,
      [inf.id, player.id]
    );

    const rebuyProd = await createProduct(4000, 1); // R$ 40,00
    const manualProd = await createProduct(50000, 0); // R$ 500,00 (manual, deve ser ignorado)

    await pool.query(
      `INSERT INTO payments (user_id, kind, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at, paid_at)
       VALUES ($1, 'token_package', 'mock', $2, 'paid', 10000, 100, 0, 'q', 'c', NOW() + INTERVAL '1 hour', NOW())`,
      [player.id, `rs-pay-${crypto.randomUUID()}`]
    );
    await pool.query(
      `INSERT INTO shipments (auction_id, source, product_id, user_id, status, is_manual, created_at)
       VALUES (NULL, 'rebuy_store', $1, $2, 'preparing', FALSE, NOW())`,
      [rebuyProd, player.id]
    );
    await pool.query(
      `INSERT INTO shipments (auction_id, source, product_id, user_id, status, is_manual, created_at)
       VALUES (NULL, 'rebuy_store', $1, $2, 'delivered', TRUE, NOW())`,
      [manualProd, player.id]
    );

    const rev = await withTransaction((client) => settleRevshareForUser(player.id, client));
    expect(rev).not.toBeNull();
    expect(rev!.wonValueCents).toBe(4000);
    expect(rev!.netLossCents).toBe(6000);
    expect(rev!.commissionCents).toBe(1200); // 20% de R$ 60,00
  });

  it("4) estorno/chargeback revoga lances bônus e pontos ganhos no Indique e Ganhe", async () => {
    const admin = await createUser({ role: "admin" });
    const referrer = await createUser();
    const friend = await createUser();

    const pkgRes = await pool.query(
      `INSERT INTO bid_packages (name, price_cents, paid_tokens, bonus_tokens, active, sort_order, referral_bonus_tokens, referral_rebuy_points)
       VALUES ($1, 5000, 50, 10, TRUE, 98, 10, 3)
       RETURNING id`,
      [`ClawbackPkg ${tag}`]
    );
    const pkgId = String(pkgRes.rows[0].id);
    packageIds.push(pkgId);

    await pool.query(
      `UPDATE users SET referred_by_user_id = $1, referred_at = NOW() - INTERVAL '1 minute' WHERE id = $2`,
      [referrer.id, friend.id]
    );

    const pRes = await pool.query(
      `INSERT INTO payments (user_id, kind, package_id, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', $2, 'mock', $3, 'pending', 5000, 50, 10, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [friend.id, pkgId, `cb-${crypto.randomUUID()}`]
    );
    const paymentId = String(pRes.rows[0].id);
    await confirmPaymentPaid(paymentId, { manualByAdmin: admin.id }, { actorUserId: admin.id });

    // Lances bônus entram na hora; os 3 pontos ficam retidos pelo prazo do MED (não entram no saldo).
    let refRow = (await pool.query(`SELECT bonus_tokens, rebuy_points FROM users WHERE id = $1`, [referrer.id])).rows[0];
    expect(Number(refRow.bonus_tokens)).toBe(10);
    expect(Number(refRow.rebuy_points)).toBe(0);

    // Estorno do pagamento -> revoga bônus + pontos e marca revoked_at
    await applyChargeStatus(paymentId, { status: "refunded", rawStatus: "refunded" });

    refRow = (await pool.query(`SELECT bonus_tokens, rebuy_points FROM users WHERE id = $1`, [referrer.id])).rows[0];
    expect(Number(refRow.bonus_tokens)).toBe(0);
    expect(Number(refRow.rebuy_points)).toBe(0);

    const grantRow = (
      await pool.query(`SELECT revoked_at FROM referral_reward_grants WHERE payment_id = $1`, [paymentId])
    ).rows[0];
    expect(grantRow.revoked_at).not.toBeNull();

    const meRef = await request(app).get("/api/me/referral").set("Cookie", referrer.cookie);
    expect(meRef.body.rewards.totalFriendsRewarded).toBe(0);
    expect(meRef.body.rewards.totalBonusTokens).toBe(0);
    expect(meRef.body.rewards.totalRebuyPoints).toBe(0);
  });

  it("5) bloqueia criação e edição de pacote onde paidTokens * 100 > priceCents", async () => {
    const admin = await createUser({ role: "admin" });

    const badCreate = await request(app)
      .post("/api/admin/packages")
      .set("Cookie", admin.cookie)
      .send({
        name: `BadPkg ${tag}`,
        priceCents: 2000,
        paidTokens: 25,
        bonusTokens: 0,
      });
    expect(badCreate.status).toBe(400);

    const okCreate = await request(app)
      .post("/api/admin/packages")
      .set("Cookie", admin.cookie)
      .send({
        name: `OkPkg ${tag}`,
        priceCents: 2000,
        paidTokens: 20,
        bonusTokens: 5,
      });
    expect(okCreate.status).toBe(201);
    const pkgId = String(okCreate.body.package.id);
    packageIds.push(pkgId);

    const badPatch = await request(app)
      .patch(`/api/admin/packages/${pkgId}`)
      .set("Cookie", admin.cookie)
      .send({ paidTokens: 30 });
    expect(badPatch.status).toBe(400);
  });

  it("6) vitória programada de influenciador + pausa do bot + encerramento manual (finish-now)", async () => {
    const admin = await createUser({ role: "admin" });
    const inf = await createUser({ isInfluencer: true, paidTokens: 50 });
    const otherHuman = await createUser({ isInfluencer: false, paidTokens: 50 });
    const productId = await createProduct(50000, 3);

    const endsAt = new Date(Date.now() + 2000);
    const aRes = await pool.query(
      `INSERT INTO auctions (
         product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens,
         price_cents, starts_at, ends_at, auto_extend_enabled, target_revenue_cents, guard_extension_seconds
       )
       VALUES ($1, 'live', 15, 1, 1, 0, NOW() - INTERVAL '1 minute', $2, TRUE, 500000, 600)
       RETURNING id`,
      [productId, endsAt.toISOString()]
    );
    const aucId = String(aRes.rows[0].id);
    auctionIds.push(aucId);

    // Configura vitória programada: influenciador precisa dar ao menos 3 lances
    const ctrlRes = await request(app)
      .patch(`/api/admin/auctions/${aucId}/control`)
      .set("Cookie", admin.cookie)
      .send({ demoWinnerUserId: inf.id, demoWinnerMinBids: 3 });
    expect(ctrlRes.status).toBe(200);
    expect(ctrlRes.body.auction.adminReserve.demoWinnerUserId).toBe(inf.id);
    expect(ctrlRes.body.auction.adminReserve.demoWinnerMinBids).toBe(3);

    // Com 2 lances (< 3), o bot continua cobrindo
    await pool.query(
      `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent)
       VALUES ($1, $2, 1, 'paid', 'manual', $3, 1), ($1, $2, 2, 'paid', 'manual', $4, 1)`,
      [aucId, inf.id, crypto.randomUUID(), crypto.randomUUID()]
    );
    await pool.query(`UPDATE auctions SET last_bidder_id = $2, price_cents = 2, bid_count = 2 WHERE id = $1`, [aucId, inf.id]);
    const extendedBeforeMin = await tryExtendAuctionTimer(aucId, endsAt.getTime());
    expect(extendedBeforeMin).toBe(true);

    // Influenciador dá o 3º lance e lidera (>= 3): bot NÃO cobre e deixa vencer
    const endsAt2 = new Date(
      (await pool.query(`SELECT ends_at FROM auctions WHERE id = $1`, [aucId])).rows[0].ends_at
    );
    await pool.query(
      `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent)
       VALUES ($1, $2, 5, 'paid', 'manual', $3, 1)`,
      [aucId, inf.id, crypto.randomUUID()]
    );
    await pool.query(`UPDATE auctions SET last_bidder_id = $2, price_cents = 5, bid_count = 4 WHERE id = $1`, [aucId, inf.id]);
    const extendedAtMin = await tryExtendAuctionTimer(aucId, endsAt2.getTime());
    expect(extendedAtMin).toBe(false);

    // Outro usuário real assume a liderança antes da meta real na reta final (<= 4,5s): bot VOLTA a cobrir
    const endsAtFinal = new Date(Date.now() + 2000);
    await pool.query(
      `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent)
       VALUES ($1, $2, 6, 'paid', 'manual', $3, 1)`,
      [aucId, otherHuman.id, crypto.randomUUID()]
    );
    await pool.query(
      `UPDATE auctions SET last_bidder_id = $2, price_cents = 6, bid_count = 5, ends_at = $3 WHERE id = $1`,
      [aucId, otherHuman.id, endsAtFinal.toISOString()]
    );
    const extendedOnOther = await tryExtendAuctionTimer(aucId, endsAtFinal.getTime());
    expect(extendedOnOther).toBe(true);

    // Pausa rápida do bot via PATCH /control
    const pauseRes = await request(app)
      .patch(`/api/admin/auctions/${aucId}/control`)
      .set("Cookie", admin.cookie)
      .send({ autoExtendEnabled: false });
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.auction.adminReserve.autoExtendEnabled).toBe(false);

    // Influenciador retoma liderança e admin encerra manualmente (finish-now)
    await pool.query(
      `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent)
       VALUES ($1, $2, 10, 'paid', 'manual', $3, 1)`,
      [aucId, inf.id, crypto.randomUUID()]
    );
    await pool.query(`UPDATE auctions SET last_bidder_id = $2, price_cents = 10, bid_count = 6 WHERE id = $1`, [aucId, inf.id]);

    const finRes = await request(app)
      .post(`/api/admin/auctions/${aucId}/finish-now`)
      .set("Cookie", admin.cookie);
    expect(finRes.status).toBe(200);
    expect(finRes.body.auction.status).toBe("finished");
    expect(finRes.body.auction.winnerId).toBeTruthy();

    // Estoque continua 3 e shipment é is_manual = TRUE
    const prodAfter = await pool.query(`SELECT stock FROM products WHERE id = $1`, [productId]);
    expect(Number(prodAfter.rows[0].stock)).toBe(3);
    const shipAfter = await pool.query(`SELECT is_manual, status FROM shipments WHERE auction_id = $1`, [aucId]);
    expect(shipAfter.rowCount).toBe(1);
    expect(Boolean(shipAfter.rows[0].is_manual)).toBe(true);
    expect(shipAfter.rows[0].status).toBe("preparing");

    // Auditoria registrada
    const aud = await pool.query(
      `SELECT action FROM audit_logs WHERE target_id = $1 AND action IN ('auction.control_updated', 'auction.finished_manually')`,
      [aucId]
    );
    expect(aud.rowCount).toBeGreaterThanOrEqual(3);
  });
});
