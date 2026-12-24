import crypto from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { resetStuckGatewayPayouts } from "../src/core/cleanup.js";
import { cpfFingerprint } from "../src/core/public-id.js";
import { pool } from "../src/db/pool.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import { computePurchaseCommission } from "../src/services/commission-rules.js";
import { getPayoutBlockReason } from "../src/services/commission.service.js";
import {
  confirmPaymentPaid,
  createAuctionWinPixPayment,
  expireUnpaidAuctionWins,
} from "../src/services/payment.service.js";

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

describe("Proteções de dinheiro: MED, saques, entregas, arremate e influenciador", () => {
  const app = createApp(createDefaultContainer());
  const userIds: string[] = [];
  const productIds: string[] = [];
  const auctionIds: string[] = [];
  const packageIds: string[] = [];

  async function user(opts: { role?: "user" | "admin"; influencer?: boolean; points?: number } = {}) {
    const s = crypto.randomBytes(5).toString("hex");
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role,
                          cpf_verified, referral_code, is_influencer, rebuy_points)
       VALUES ($1,$2,$3,'11999990000',$4,'SP',$5,$6,TRUE,$2,$7,$8) RETURNING id`,
      [
        `Seg ${s}`,
        `sg_${s}`,
        `sg_${s}@test.local`,
        testCpf(),
        await hashPassword("Test@12345"),
        opts.role || "user",
        Boolean(opts.influencer),
        opts.points ?? 0,
      ]
    );
    const id = String(r.rows[0].id);
    userIds.push(id);
    return { id, cookie: `${config.sessionCookieName}=${await createSession(id)}` };
  }

  async function product(stock = 1) {
    const s = crypto.randomBytes(4).toString("hex");
    const r = await pool.query(
      `INSERT INTO products (name, slug, description, retail_price_cents, stock, active)
       VALUES ($1, $1, 'x', 10000, $2, TRUE) RETURNING id`,
      [`seg-${s}`, stock]
    );
    const id = String(r.rows[0].id);
    productIds.push(id);
    return id;
  }

  /** Arremate encerrado com a entrega do ganhador, como o encerramento real cria. */
  async function wonAuction(winnerId: string, opts: { finishedHoursAgo?: number; stockReserved?: boolean } = {}) {
    const p = await product();
    const a = await pool.query(
      `INSERT INTO auctions (product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens,
                             winner_id, price_cents, finished_at)
       VALUES ($1, 'finished', 15, 1, 1, $2, 500, NOW() - make_interval(hours => $3)) RETURNING id`,
      [p, winnerId, opts.finishedHoursAgo ?? 0]
    );
    const auctionId = String(a.rows[0].id);
    auctionIds.push(auctionId);
    const sh = await pool.query(
      `INSERT INTO shipments (auction_id, source, product_id, user_id, status, stock_reserved)
       VALUES ($1, 'auction_win', $2, $3, 'awaiting_payment', $4) RETURNING id`,
      [auctionId, p, winnerId, Boolean(opts.stockReserved)]
    );
    return { auctionId, productId: p, shipmentId: String(sh.rows[0].id) };
  }

  afterAll(async () => {
    await pool.query(`DELETE FROM referral_commissions WHERE beneficiary_user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM referral_reward_grants WHERE beneficiary_user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM affiliates WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM bid_packages WHERE id = ANY($1::uuid[])`, [packageIds]).catch(() => {});
    await pool.query(`DELETE FROM payments WHERE auction_id = ANY($1::uuid[])`, [auctionIds]);
    await pool.query(`DELETE FROM shipments WHERE auction_id = ANY($1::uuid[]) OR user_id = ANY($2::uuid[])`, [
      auctionIds,
      userIds,
    ]);
    await pool.query(`DELETE FROM auctions WHERE id = ANY($1::uuid[])`, [auctionIds]);
    await pool.query(`DELETE FROM referral_redemptions WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM rebuy_ledger WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM idempotency_records WHERE user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
    await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [productIds]).catch(() => {});
    await pool.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [userIds]);
    // audit_logs é só-inclusão: quem tiver registro fica (bloqueado).
    for (const id of userIds) {
      await pool
        .query(`DELETE FROM users WHERE id = $1`, [id])
        .catch(() => pool.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [id]));
    }
    await pool.end();
  });

  it("CPA de R$ 10 só a partir do valor mínimo de compra do painel", () => {
    const base = { mode: "cpa" as const, rateBps: 0, isFirstPurchase: true, maxPctOfPurchase: 30 };
    expect(computePurchaseCommission({ ...base, amountCents: 300, minPurchaseCents: 2000 }).amountCents).toBe(0);
    expect(computePurchaseCommission({ ...base, amountCents: 1999, minPurchaseCents: 2000 }).amountCents).toBe(0);
    expect(computePurchaseCommission({ ...base, amountCents: 2000, minPurchaseCents: 2000 }).amountCents).toBe(1000);
  });

  it("impressão do CPF é estável e não revela o CPF", () => {
    const cpf = testCpf();
    const fp = cpfFingerprint(cpf);
    expect(fp).toBe(cpfFingerprint(`${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`));
    expect(fp).not.toContain(cpf);
    expect(cpfFingerprint("123")).toBeNull();
  });

  it("entrega: não envia sem o arremate pago, não pula etapas e trava com MED", async () => {
    const admin = await user({ role: "admin" });
    const winner = await user();
    const { auctionId, shipmentId } = await wonAuction(winner.id);
    const patch = (status: string) =>
      request(app).patch(`/api/admin/shipments/${shipmentId}`).set("Cookie", admin.cookie).send({ status });

    // Aguardando pagamento -> enviado: pula etapa
    expect((await patch("shipped")).status).toBe(409);
    // Preparar sem o PIX do arremate pago
    const prep = await patch("preparing");
    expect(prep.status).toBe(409);
    expect(prep.body.error).toMatch(/não pagou/);

    // Arremate pago -> pode preparar
    await pool.query(
      `INSERT INTO payments (user_id, kind, auction_id, provider, external_id, status, amount_cents,
                             paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'auction_win', $2, 'mock', $3, 'paid', 10500, 0, 0, 'q', 'c', NOW() + INTERVAL '1 hour')`,
      [winner.id, auctionId, `w-${crypto.randomUUID()}`]
    );
    expect((await patch("preparing")).status).toBe(200);

    // MED aberto em outra compra do cliente: não pode enviar
    await pool.query(
      `INSERT INTO payments (user_id, kind, provider, external_id, status, amount_cents,
                             paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', 'mock', $2, 'contested', 2000, 20, 0, 'q', 'c', NOW())`,
      [winner.id, `m-${crypto.randomUUID()}`]
    );
    const ship = await patch("shipped");
    expect(ship.status).toBe(409);
    expect(ship.body.error).toMatch(/MED/);
    await pool.query(`DELETE FROM payments WHERE user_id = $1 AND kind = 'token_package'`, [winner.id]);
  });

  it("saque: a conferência é refeita na hora de pagar (saldo revogado ou conta bloqueada)", async () => {
    const aff = await user();
    const red = await pool.query(
      `INSERT INTO referral_redemptions (user_id, kind, mode, amount_cents, status, med_verified)
       VALUES ($1, 'affiliate', 'pix', 1000, 'pending', TRUE) RETURNING id, user_id, kind`,
      [aff.id]
    );
    // Sem comissão disponível que cubra o pedido (ex.: revogada por MED depois da verificação)
    expect(await getPayoutBlockReason(pool, red.rows[0])).toMatch(/saldo/);

    await pool.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [aff.id]);
    expect(await getPayoutBlockReason(pool, red.rows[0])).toMatch(/bloqueada/);

    // Prêmio em dinheiro sem o PIX do arremate pago
    const winner = await user();
    const { shipmentId } = await wonAuction(winner.id);
    expect(
      await getPayoutBlockReason(pool, { id: "x", user_id: winner.id, kind: "prize", shipment_id: shipmentId })
    ).toMatch(/arremate/);
  });

  it("PIX do arremate: dois pedidos ao mesmo tempo geram um PIX só", async () => {
    const winner = await user();
    const { auctionId } = await wonAuction(winner.id);
    const [p1, p2] = await Promise.all([
      createAuctionWinPixPayment(winner.id, auctionId),
      createAuctionWinPixPayment(winner.id, auctionId),
    ]);
    expect(p1.id).toBe(p2.id);
    const n = await pool.query(`SELECT COUNT(*)::int AS n FROM payments WHERE auction_id = $1`, [auctionId]);
    expect(n.rows[0].n).toBe(1);
  });

  it("PIX do arremate: recusado depois do prazo do painel ou com a entrega cancelada", async () => {
    const winner = await user();
    const late = await wonAuction(winner.id, { finishedHoursAgo: 100 });
    await expect(createAuctionWinPixPayment(winner.id, late.auctionId)).rejects.toMatchObject({ statusCode: 409 });

    const canceled = await wonAuction(winner.id);
    await pool.query(`UPDATE shipments SET status = 'canceled' WHERE id = $1`, [canceled.shipmentId]);
    await expect(createAuctionWinPixPayment(winner.id, canceled.auctionId)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("arremate não pago no prazo é cancelado e a unidade volta ao estoque", async () => {
    const winner = await user();
    const { productId, shipmentId } = await wonAuction(winner.id, { finishedHoursAgo: 100, stockReserved: true });
    const before = Number((await pool.query(`SELECT stock FROM products WHERE id = $1`, [productId])).rows[0].stock);

    await expireUnpaidAuctionWins(500);

    const s = await pool.query(`SELECT status FROM shipments WHERE id = $1`, [shipmentId]);
    expect(s.rows[0].status).toBe("canceled");
    const after = Number((await pool.query(`SELECT stock FROM products WHERE id = $1`, [productId])).rows[0].stock);
    expect(after).toBe(before + 1);
  });

  it("influenciador não troca pontos por produto físico na Loja de recompra", async () => {
    const inf = await user({ influencer: true, points: 100000 });
    const p = await product(5);
    const res = await request(app)
      .post(`/api/rebuy/store/${p}`)
      .set("Cookie", inf.cookie)
      .send({ idempotencyKey: crypto.randomUUID() });
    expect(res.status).toBe(403);
    const stock = await pool.query(`SELECT stock FROM products WHERE id = $1`, [p]);
    expect(Number(stock.rows[0].stock)).toBe(5);
  });

  it("saque manual: pedido preso em 'enviando' sem resposta do gateway volta para pendente com aviso", async () => {
    const u = await user();
    const r = await pool.query(
      `INSERT INTO referral_redemptions (user_id, kind, mode, amount_cents, pix_key, status, med_verified, provider)
       VALUES ($1, 'affiliate', 'pix', 5000, 'x@test.local', 'processing', TRUE, 'veno') RETURNING id`,
      [u.id]
    );
    const sent = await pool.query(
      `INSERT INTO referral_redemptions (user_id, kind, mode, amount_cents, pix_key, status, med_verified, provider, external_id)
       VALUES ($1, 'affiliate', 'pix', 3000, 'x@test.local', 'processing', TRUE, 'veno', $2) RETURNING id`,
      [u.id, `ext-${crypto.randomUUID()}`]
    );
    await resetStuckGatewayPayouts(pool);
    const a = (await pool.query(`SELECT status, med_verified, failure_reason FROM referral_redemptions WHERE id = $1`, [r.rows[0].id])).rows[0];
    expect(a.status).toBe("pending");
    expect(a.med_verified).toBe(false);
    expect(String(a.failure_reason)).toMatch(/Veno/);
    // O que chegou ao gateway (tem external_id) espera o webhook: não mexe
    const b = (await pool.query(`SELECT status FROM referral_redemptions WHERE id = $1`, [sent.rows[0].id])).rows[0];
    expect(b.status).toBe("processing");
  });

  it("meta manual abaixo do preço de loja é recusada ao criar a disputa", async () => {
    const admin = await user({ role: "admin" });
    const p = await product(1); // preço de loja R$ 100
    const res = await request(app)
      .post("/api/admin/auctions")
      .set("Cookie", admin.cookie)
      .send({ productId: p, targetRevenueCents: 5000, revenueMultiplier: 5, startImmediately: false });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/preço de loja/);
  });

  it("extrato do admin separa CPA, % das recargas seguintes e Indique e Ganhe (pontos na hora)", async () => {
    const admin = await user({ role: "admin" });
    const pay = async (userId: string, cents: number, packageId: string | null = null) => {
      const r = await pool.query(
        `INSERT INTO payments (user_id, kind, package_id, provider, external_id, status, amount_cents,
                               paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
         VALUES ($1, 'token_package', $2, 'mock', $3, 'pending', $4, $5, 0, 'q', 'c', NOW() + INTERVAL '30 minutes')
         RETURNING id`,
        [userId, packageId, `ex-${crypto.randomUUID()}`, cents, Math.floor(cents / 100)]
      );
      await confirmPaymentPaid(String(r.rows[0].id), { manualByAdmin: admin.id }, { actorUserId: admin.id });
    };

    // Influenciador em CPA (R$ 10 na 1ª) + 10% nas recargas seguintes
    const inf = await user();
    await pool.query(
      `INSERT INTO affiliates (user_id, code, kind, purchase_mode, commission_bps, first_purchase_bps, revshare_bps, active)
       VALUES ($1, $2, 'influencer', 'cpa', 1000, 0, 0, TRUE)`,
      [inf.id, `EX${crypto.randomBytes(4).toString("hex").toUpperCase()}`]
    );
    const fan = await user();
    await pool.query(
      `UPDATE users SET referred_by_user_id = $1, referred_at = NOW() - INTERVAL '1 minute' WHERE id = $2`,
      [inf.id, fan.id]
    );
    await pay(fan.id, 5000);
    await pay(fan.id, 10000);

    const r = await request(app).get(`/api/admin/users/${inf.id}/earnings`).set("Cookie", admin.cookie);
    expect(r.status).toBe(200);
    const byKey = Object.fromEntries(
      (r.body.byType as { key: string; count: number; earnedCents: number }[]).map((t) => [t.key, t])
    );
    expect(byKey.cpa.count).toBe(1);
    expect(byKey.cpa.earnedCents).toBe(1000);
    expect(byKey.percent_repeat.count).toBe(1);
    expect(byKey.percent_repeat.earnedCents).toBeGreaterThan(0);
    expect(r.body.summary.earnedCents).toBe(byKey.cpa.earnedCents + byKey.percent_repeat.earnedCents);
    // Recém-criada: tudo retido, nada disponível para saque ainda
    expect(r.body.summary.holdingCents).toBe(r.body.summary.earnedCents);
    expect(r.body.summary.availableCents).toBe(0);
    expect(r.body.referred.total).toBe(1);
    expect(r.body.referred.items[0].recharges).toBe(2);
    expect(r.body.referred.items[0].rechargedCents).toBe(15000);
    expect(r.body.referred.items[0].commissionCents).toBe(r.body.summary.earnedCents);

    // Indique e Ganhe: usuário comum ganha lances + pontos NA HORA da 1ª recarga paga do amigo
    const pk = await pool.query(
      `INSERT INTO bid_packages (name, price_cents, paid_tokens, bonus_tokens, active, sort_order,
                                 referral_bonus_tokens, referral_rebuy_points)
       VALUES ($1, 2000, 20, 0, FALSE, 999, 5, 2) RETURNING id`,
      [`ex-${crypto.randomBytes(3).toString("hex")}`]
    );
    packageIds.push(String(pk.rows[0].id));
    const common = await user();
    const friend = await user();
    // Cadastro sozinho não gera nada
    await pool.query(
      `UPDATE users SET referred_by_user_id = $1, referred_at = NOW() - INTERVAL '1 minute' WHERE id = $2`,
      [common.id, friend.id]
    );
    const before = await request(app).get(`/api/admin/users/${common.id}/earnings`).set("Cookie", admin.cookie);
    expect(before.body.referralRewards.friendsRewarded).toBe(0);
    expect(before.body.referred.items[0].firstPaidAt).toBeNull();

    await pay(friend.id, 2000, String(pk.rows[0].id));
    const pts = await pool.query(`SELECT bonus_tokens, rebuy_points FROM users WHERE id = $1`, [common.id]);
    expect(Number(pts.rows[0].bonus_tokens)).toBe(5);
    expect(Number(pts.rows[0].rebuy_points)).toBe(2);

    const after = await request(app).get(`/api/admin/users/${common.id}/earnings`).set("Cookie", admin.cookie);
    expect(after.body.referralRewards.friendsRewarded).toBe(1);
    expect(after.body.referralRewards.bonusTokens).toBe(5);
    expect(after.body.referralRewards.rebuyPoints).toBe(2);
    expect(after.body.referralRewards.items[0].status).toBe("released");
    expect(after.body.byType).toEqual([]);

    // Usuário comum não acessa o extrato do admin
    const denied = await request(app).get(`/api/admin/users/${common.id}/earnings`).set("Cookie", common.cookie);
    expect([401, 403]).toContain(denied.status);
  });
});
