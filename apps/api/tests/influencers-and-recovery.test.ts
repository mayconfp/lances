import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool, withTransaction } from "../src/db/pool.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import { confirmPaymentPaid } from "../src/services/payment.service.js";
import { settleRevshareForUser } from "../src/services/revshare.service.js";
import { placeBid } from "../src/services/auction-engine.service.js";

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

describe("Influenciadores, ajuste de pontos de recompra e registro manual de prêmios", () => {
  const container = createDefaultContainer();
  const app = createApp(container);
  const tag = crypto.randomBytes(4).toString("hex");
  const userIds: string[] = [];
  const productIds: string[] = [];
  const auctionIds: string[] = [];

  async function createUser(role: "user" | "admin" = "user", name = "Teste") {
    const s = crypto.randomBytes(5).toString("hex");
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role,
                          paid_tokens, cpf_verified, referral_code)
       VALUES ($1, $2, $3, '11988887777', $4, 'SP', $5, $6, 0, TRUE, $2)
       RETURNING id`,
      [
        `${name} ${tag} ${s}`,
        `inf_${s}`,
        `inf_${s}@test.local`,
        testCpf(),
        await hashPassword("Test@12345"),
        role,
      ]
    );
    const id = String(r.rows[0].id);
    userIds.push(id);
    return { id, cookie: `${config.sessionCookieName}=${await createSession(id)}` };
  }

  async function createProduct(name: string, retailCents = 100000) {
    const r = await pool.query(
      `INSERT INTO products (name, slug, description, images, retail_price_cents, cost_cents, stock, active)
       VALUES ($1, $2, 'Produto teste', '[]', $3, 50000, 1, TRUE)
       RETURNING id`,
      [name, `prod-inf-${tag}-${crypto.randomBytes(3).toString("hex")}`, retailCents]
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
      await pool.query(`DELETE FROM revshare_payments WHERE payment_id IN (SELECT id FROM payments WHERE user_id = ANY($1::uuid[]))`, [userIds]);
      await pool.query(`DELETE FROM referral_commissions WHERE beneficiary_user_id = ANY($1::uuid[]) OR referred_user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM rebuy_ledger WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM shipments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM bids WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM affiliates WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [userIds]);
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

  it("bloqueia usuário comum (403) em todas as novas rotas de admin", async () => {
    const user = await createUser("user");
    const productId = await createProduct(`Prod Guard ${tag}`);

    const r1 = await request(app).get("/api/admin/influencers").set("Cookie", user.cookie);
    const r2 = await request(app)
      .post("/api/admin/influencers")
      .set("Cookie", user.cookie)
      .send({ name: "Hacker", email: `h_${tag}@test.local`, password: "Password123", state: "SP" });
    const r3 = await request(app)
      .post(`/api/admin/users/${user.id}/rebuy-points`)
      .set("Cookie", user.cookie)
      .send({ delta: 100, description: "Tentativa indevida" });
    const r4 = await request(app)
      .post(`/api/admin/users/${user.id}/manual-wins`)
      .set("Cookie", user.cookie)
      .send({ productId, source: "auction_win", reason: "Tentativa indevida" });

    expect(r1.status).toBe(403);
    expect(r2.status).toBe(403);
    expect(r3.status).toBe(403);
    expect(r4.status).toBe(403);
  });

  it("cria influenciador em modo CPA + revshare, preserva regra de R$ 10 na 1ª recarga e revshare nas seguintes, e grava auditoria sem senha", async () => {
    const admin = await createUser("admin");
    const infEmail = `influ_${tag}@test.local`;
    const infCode = `infcode_${tag}`;

    const createRes = await request(app)
      .post("/api/admin/influencers")
      .set("Cookie", admin.cookie)
      .send({
        name: "Influenciador Teste",
        email: infEmail,
        password: "SecretPassword99!",
        state: "MG",
        code: infCode,
        paidTokens: 50,
        bonusTokens: 20,
        courtesyTokens: 10,
        rebuyPoints: 300,
        revshareBps: 3000, // 30%
      });

    expect(createRes.status).toBe(201);
    const infId = String(createRes.body.user.id);
    userIds.push(infId);

    expect(createRes.body.user.role).toBe("user");
    expect(createRes.body.user.isInfluencer).toBe(true);
    expect(createRes.body.user.tokens).toMatchObject({
      paid: 50,
      bonus: 20,
      courtesy: 10,
      rebuy: 300,
      total: 80,
    });
    expect(createRes.body.affiliate).toMatchObject({
      kind: "influencer",
      purchaseMode: "cpa",
      revshareBps: 3000,
      code: infCode,
      active: true,
    });

    // Verifica listagem separada em /api/admin/influencers
    const listRes = await request(app)
      .get(`/api/admin/influencers?q=${infCode}`)
      .set("Cookie", admin.cookie);
    expect(listRes.status).toBe(200);
    expect(listRes.body.influencers.some((r: { userId: string }) => r.userId === infId)).toBe(true);

    // Verifica extrato inicial de rebuy_points
    const ledRes = await pool.query(
      `SELECT kind, points_delta, balance_after FROM rebuy_ledger WHERE user_id = $1`,
      [infId]
    );
    expect(ledRes.rowCount).toBe(1);
    expect(ledRes.rows[0].kind).toBe("manual_adjustment");
    expect(Number(ledRes.rows[0].points_delta)).toBe(300);

    // Verifica auditoria sem vazar a senha
    const auditRes = await pool.query(
      `SELECT action, target_id, metadata FROM audit_logs WHERE action = 'influencer.created' AND target_id = $1 ORDER BY id DESC LIMIT 1`,
      [infId]
    );
    expect(auditRes.rowCount).toBe(1);
    expect(JSON.stringify(auditRes.rows[0].metadata)).not.toContain("SecretPassword99!");

    // Indicado faz 1ª recarga de R$ 20,00 -> CPA exato de R$ 10,00 (1000 cents)
    const referred = await createUser("user", "Indicado");
    await pool.query(
      `UPDATE users SET referred_by_user_id = $1, referred_at = NOW() - INTERVAL '1 minute' WHERE id = $2`,
      [infId, referred.id]
    );

    const p1 = await pool.query(
      `INSERT INTO payments (user_id, kind, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', 'mock', $2, 'pending', 2000, 20, 0, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [referred.id, `ext1-${crypto.randomUUID()}`]
    );
    await confirmPaymentPaid(
      String(p1.rows[0].id),
      { manualByAdmin: admin.id, confirmedAt: new Date().toISOString() },
      { actorUserId: admin.id, requestId: "test-1" }
    );

    const comm1 = await pool.query(
      `SELECT amount_cents, kind FROM referral_commissions WHERE payment_id = $1`,
      [p1.rows[0].id]
    );
    expect(comm1.rowCount).toBe(1);
    expect(Number(comm1.rows[0].amount_cents)).toBe(1000);

    // Indicado faz 2ª recarga de R$ 50,00 -> R$ 0,00 de CPA, e ao zerar lances ganha 30% de revshare (R$ 15,00)
    const p2 = await pool.query(
      `INSERT INTO payments (user_id, kind, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', 'mock', $2, 'pending', 5000, 50, 0, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [referred.id, `ext2-${crypto.randomUUID()}`]
    );
    await confirmPaymentPaid(
      String(p2.rows[0].id),
      { manualByAdmin: admin.id, confirmedAt: new Date().toISOString() },
      { actorUserId: admin.id, requestId: "test-2" }
    );

    const comm2 = await pool.query(
      `SELECT amount_cents FROM referral_commissions WHERE payment_id = $1`,
      [p2.rows[0].id]
    );
    expect(comm2.rowCount).toBe(0);

    await pool.query(`UPDATE users SET paid_tokens = 0, bonus_tokens = 0 WHERE id = $1`, [referred.id]);
    const rev = await withTransaction((client) => settleRevshareForUser(referred.id, client));
    expect(rev).not.toBeNull();
    expect(rev!.commissionCents).toBe(1500); // 30% de R$ 50,00
  });

  it("ajusta rebuy_points (+ / - / bloqueio negativo), registra ganhos manuais sem afetar revshare/auctions/payments e ignora lances de influenciador na meta", async () => {
    const admin = await createUser("admin");
    const user = await createUser("user", "Recuperado");
    const productA = await createProduct(`iPhone Rec ${tag}`, 500000);
    const productB = await createProduct(`Fone Rec ${tag}`, 50000);

    // 1. Ajuste positivo
    const addRes = await request(app)
      .post(`/api/admin/users/${user.id}/rebuy-points`)
      .set("Cookie", admin.cookie)
      .send({ delta: 250, description: "Migração de saldo antigo", mode: "adjustment" });
    expect(addRes.status).toBe(200);
    expect(addRes.body.user.tokens.rebuy).toBe(250);
    expect(addRes.body.ledgerEntry.kind).toBe("manual_adjustment");

    // 2. Resgate manual negativo
    const redRes = await request(app)
      .post(`/api/admin/users/${user.id}/rebuy-points`)
      .set("Cookie", admin.cookie)
      .send({ delta: -100, description: "Resgate manual de voucher", mode: "redemption" });
    expect(redRes.status).toBe(200);
    expect(redRes.body.user.tokens.rebuy).toBe(150);
    expect(redRes.body.ledgerEntry.kind).toBe("manual_redemption");

    // 3. Bloqueia saldo negativo
    const negRes = await request(app)
      .post(`/api/admin/users/${user.id}/rebuy-points`)
      .set("Cookie", admin.cookie)
      .send({ delta: -999, description: "Tentativa saldo negativo", mode: "adjustment" });
    expect(negRes.status).toBe(400);

    // 4. Registro manual de 2 ganhos no mesmo usuário (sem violar UNIQUE (auction_id))
    const auctionsBefore = Number(
      (
        await pool.query(
          `SELECT COUNT(*)::int AS n FROM auctions WHERE product_id = ANY($1::uuid[])`,
          [[productA, productB]]
        )
      ).rows[0].n
    );
    const paymentsBefore = Number(
      (await pool.query(`SELECT COUNT(*)::int AS n FROM payments WHERE user_id = $1`, [user.id]))
        .rows[0].n
    );

    const w1 = await request(app)
      .post(`/api/admin/users/${user.id}/manual-wins`)
      .set("Cookie", admin.cookie)
      .send({
        productId: productA,
        source: "auction_win",
        finalPriceCents: 125,
        bidsUsed: 42,
        wonAt: "2026-01-15T12:00:00.000Z",
        status: "delivered",
        reason: "Migração de arremate da conta anterior",
      });
    expect(w1.status).toBe(201);
    expect(w1.body.shipment.isManual).toBe(true);
    expect(w1.body.shipment.finalPriceCents).toBe(125);
    expect(w1.body.shipment.manualBidsUsed).toBe(42);
    expect(w1.body.shipment.manualNotes).toBe("Migração de arremate da conta anterior");

    const w2 = await request(app)
      .post(`/api/admin/users/${user.id}/manual-wins`)
      .set("Cookie", admin.cookie)
      .send({
        productId: productB,
        source: "rebuy_store",
        pointsSpent: 50,
        deductPoints: true,
        status: "preparing",
        reason: "Resgate manual via pontos migrados",
      });
    expect(w2.status).toBe(201);
    expect(w2.body.shipment.isManual).toBe(true);
    expect(w2.body.user.tokens.rebuy).toBe(100); // 150 - 50

    // Nenhuma linha criada em auctions ou payments
    const auctionsAfter = Number(
      (
        await pool.query(
          `SELECT COUNT(*)::int AS n FROM auctions WHERE product_id = ANY($1::uuid[])`,
          [[productA, productB]]
        )
      ).rows[0].n
    );
    const paymentsAfter = Number(
      (await pool.query(`SELECT COUNT(*)::int AS n FROM payments WHERE user_id = $1`, [user.id]))
        .rows[0].n
    );
    expect(auctionsAfter).toBe(auctionsBefore);
    expect(paymentsAfter).toBe(paymentsBefore);

    // Visível no perfil do usuário (sem expor manualNotes) e incrementa totalWins
    const prizesRes = await request(app).get("/api/me/prizes").set("Cookie", user.cookie);
    expect(prizesRes.status).toBe(200);
    expect(prizesRes.body.prizes.length).toBe(2);
    expect(prizesRes.body.prizes[0].manualNotes).toBeUndefined();

    const ovRes = await request(app).get("/api/me/overview").set("Cookie", user.cookie);
    expect(ovRes.status).toBe(200);
    expect(ovRes.body.totalWins).toBe(2);

    // Revshare ignora os ganhos manuais (valor de mercado de R$ 5.000 não abate perda líquida)
    const aff = await createUser("user", "AfiliadoRev");
    await pool.query(
      `INSERT INTO affiliates (user_id, code, kind, purchase_mode, revshare_bps, active)
       VALUES ($1, $2, 'affiliate', 'none', 2000, TRUE)`,
      [aff.id, `rev_${tag}`]
    );
    await pool.query(
      `UPDATE users SET referred_by_user_id = $1, referred_at = NOW() - INTERVAL '1 minute', paid_tokens = 0, bonus_tokens = 0 WHERE id = $2`,
      [aff.id, user.id]
    );
    await pool.query(
      `INSERT INTO payments (user_id, kind, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at, paid_at)
       VALUES ($1, 'token_package', 'mock', $2, 'paid', 10000, 100, 0, 'q', 'c', NOW() + INTERVAL '1 hour', NOW())`,
      [user.id, `revpay-${crypto.randomUUID()}`]
    );
    const rev = await withTransaction((client) => settleRevshareForUser(user.id, client));
    expect(rev).not.toBeNull();
    expect(rev!.wonValueCents).toBe(0);
    expect(rev!.netLossCents).toBe(10000);
    expect(rev!.commissionCents).toBe(2000);

    // Auditoria gravada para ajuste e ganhos manuais
    const auditAdj = await pool.query(
      `SELECT metadata FROM audit_logs WHERE action = 'user.rebuy_points_adjusted' AND target_id = $1`,
      [user.id]
    );
    expect(auditAdj.rowCount).toBe(2);

    const auditWin = await pool.query(
      `SELECT metadata FROM audit_logs WHERE action = 'user.manual_win_recorded' AND target_id = ANY($1::text[])`,
      [[w1.body.shipment.id, w2.body.shipment.id]]
    );
    expect(auditWin.rowCount).toBe(2);

    // Lances de influenciador com paid_tokens concedidos NÃO contam na meta real da disputa
    const inf = await createUser("user", "InfMeta");
    await pool.query(
      `UPDATE users SET is_influencer = TRUE, paid_tokens = 20 WHERE id = $1`,
      [inf.id]
    );
    const aRes = await pool.query(
      `INSERT INTO auctions (
         product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens,
         starts_at, ends_at, auto_extend_enabled, target_revenue_cents
       )
       VALUES ($1, 'live', 15, 1, 1, NOW(), NOW() + INTERVAL '60 seconds', TRUE, 500)
       RETURNING id`,
      [productB]
    );
    const aucId = String(aRes.rows[0].id);
    auctionIds.push(aucId);

    await placeBid({
      auctionId: aucId,
      userId: inf.id,
      idempotencyKey: `inf-bid-${crypto.randomUUID()}`,
      source: "manual",
    });

    const admAuc = await request(app)
      .get("/api/admin/auctions?status=live&pageSize=100")
      .set("Cookie", admin.cookie);
    const found = admAuc.body.auctions.find((x: { id: string }) => x.id === aucId);
    expect(found).toBeDefined();
    expect(found.adminReserve.realRevenueCents).toBe(0);
    expect(found.adminReserve.autoExtendEnabled).toBe(true);
  });

  it("permite registrar produto ganho manual criando produto avulso (estoque 0, inativo, fora da loja pública)", async () => {
    const admin = await createUser("admin");
    const inf = await createUser("user", "InfCustomProd");
    const customName = `PS5 Avulso ${tag}`;
    const customImg = "https://cdn.example.com/ps5-avulso.png";

    const res = await request(app)
      .post(`/api/admin/users/${inf.id}/manual-wins`)
      .set("Cookie", admin.cookie)
      .send({
        customProduct: {
          name: customName,
          retailPriceCents: 389900,
          imageUrl: customImg,
        },
        source: "auction_win",
        finalPriceCents: 215,
        bidsUsed: 30,
        status: "delivered",
        reason: "Produto avulso cadastrado para histórico do influenciador",
      });

    expect(res.status).toBe(201);
    expect(res.body.shipment.isManual).toBe(true);
    expect(res.body.shipment.productName).toBe(customName);
    expect(res.body.shipment.productImage).toBe(customImg);
    expect(res.body.shipment.finalPriceCents).toBe(215);

    const pRow = await pool.query(`SELECT id, stock, active FROM products WHERE name = $1`, [customName]);
    expect(pRow.rowCount).toBe(1);
    const createdProductId = String(pRow.rows[0].id);
    productIds.push(createdProductId);
    expect(Number(pRow.rows[0].stock)).toBe(0);
    expect(Boolean(pRow.rows[0].active)).toBe(false);

    // Aparece em /api/me/prizes, mas NÃO aparece em /api/rebuy/store
    const prizesRes = await request(app).get("/api/me/prizes").set("Cookie", inf.cookie);
    expect(prizesRes.body.prizes.some((p: { productName: string }) => p.productName === customName)).toBe(true);

    const storeRes = await request(app).get("/api/rebuy/store");
    expect(storeRes.body.items.some((i: { id: string }) => i.id === createdProductId)).toBe(false);

    // Auditoria marca customProductCreated = true
    const aud = await pool.query(
      `SELECT metadata FROM audit_logs WHERE action = 'user.manual_win_recorded' AND target_id = $1`,
      [res.body.shipment.id]
    );
    expect(aud.rowCount).toBe(1);
    expect(aud.rows[0].metadata.customProductCreated).toBe(true);
  });

  it("modo CPA com % configurável nas recargas 2+: paga R$ 10 na 1ª, 10% (R$ 2) na 2ª de R$ 20 e desconta no revshare sem pagar 2x", async () => {
    const admin = await createUser("admin");
    const infRes = await request(app)
      .post("/api/admin/influencers")
      .set("Cookie", admin.cookie)
      .send({
        name: "Influenciador Repeat Pct",
        email: `infrpt_${tag}@test.local`,
        password: "SecretPassword99!",
        state: "SP",
        code: `rpt_${tag}`,
        commissionBps: 1000, // 10% nas recargas seguintes
        revshareBps: 3000,   // 30% de revshare sobre perda líquida
      });
    expect(infRes.status).toBe(201);
    const infId = String(infRes.body.user.id);
    userIds.push(infId);
    expect(infRes.body.affiliate.commissionBps).toBe(1000);

    const player = await createUser("user", "ClienteRepeat");
    await pool.query(
      `UPDATE users SET referred_by_user_id = $1, referred_at = NOW() - INTERVAL '1 minute' WHERE id = $2`,
      [infId, player.id]
    );

    // 1ª recarga de R$ 20,00 -> CPA fixo de R$ 10,00 (1000 centavos)
    const p1 = await pool.query(
      `INSERT INTO payments (user_id, kind, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', 'mock', $2, 'pending', 2000, 20, 0, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [player.id, `rpt1-${crypto.randomUUID()}`]
    );
    await confirmPaymentPaid(
      String(p1.rows[0].id),
      { manualByAdmin: admin.id, confirmedAt: new Date().toISOString() },
      { actorUserId: admin.id, requestId: "rpt-1" }
    );
    const c1 = await pool.query(
      `SELECT amount_cents FROM referral_commissions WHERE payment_id = $1`,
      [p1.rows[0].id]
    );
    expect(Number(c1.rows[0].amount_cents)).toBe(1000);

    // 2ª recarga de R$ 20,00 -> 10% = R$ 2,00 (200 centavos)
    const p2 = await pool.query(
      `INSERT INTO payments (user_id, kind, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', 'mock', $2, 'pending', 2000, 20, 0, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [player.id, `rpt2-${crypto.randomUUID()}`]
    );
    await confirmPaymentPaid(
      String(p2.rows[0].id),
      { manualByAdmin: admin.id, confirmedAt: new Date().toISOString() },
      { actorUserId: admin.id, requestId: "rpt-2" }
    );
    const c2 = await pool.query(
      `SELECT amount_cents FROM referral_commissions WHERE payment_id = $1`,
      [p2.rows[0].id]
    );
    expect(c2.rowCount).toBe(1);
    expect(Number(c2.rows[0].amount_cents)).toBe(200);

    // Zera os lances: perda líquida na 2ª recarga = R$ 20,00 -> revshare bruto = R$ 6,00 (30%)
    // Desconta os R$ 2,00 já pagos na 2ª recarga -> credita exatos R$ 4,00 (400 centavos)
    await pool.query(`UPDATE users SET paid_tokens = 0, bonus_tokens = 0 WHERE id = $1`, [player.id]);
    const rev = await withTransaction((client) => settleRevshareForUser(player.id, client));
    expect(rev).not.toBeNull();
    expect(rev!.spentCents).toBe(2000);
    expect(rev!.commissionCents).toBe(400);

    // Admin altera commissionBps via PATCH -> 15% e audita
    const patchRes = await request(app)
      .patch(`/api/admin/influencers/${infId}`)
      .set("Cookie", admin.cookie)
      .send({ commissionBps: 1500 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.affiliate.commissionBps).toBe(1500);
  });
});
