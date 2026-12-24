import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool } from "../src/db/pool.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import { gatewayRegistry } from "../src/gateways/gateway.registry.js";
import { getPlatformSettings, updatePlatformSettings } from "../src/services/settings.service.js";
import { confirmPaymentPaid } from "../src/services/payment.service.js";
import { getCommissionBalanceCents } from "../src/services/commission.service.js";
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

describe("Painel admin: listas paginadas, ficha do usuário e exclusões", () => {
  const container = createDefaultContainer();
  const app = createApp(container);
  const userIds: string[] = [];
  const productIds: string[] = [];
  const auctionIds: string[] = [];
  const tag = crypto.randomBytes(4).toString("hex");

  async function createUser(role: "user" | "admin" = "user", name = "Teste") {
    const s = crypto.randomBytes(5).toString("hex");
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role,
                          paid_tokens, cpf_verified, referral_code)
       VALUES ($1, $2, $3, '11988887777', $4, 'RJ', $5, $6, 30, TRUE, $2) RETURNING id`,
      [`${name} ${tag} ${s}`, `am_${s}`, `am_${s}@test.local`, testCpf(), await hashPassword("Test@12345"), role]
    );
    const id = String(r.rows[0].id);
    userIds.push(id);
    return { id, cookie: `${config.sessionCookieName}=${await createSession(id)}` };
  }

  async function createProduct() {
    const r = await pool.query(
      `INSERT INTO products (name, slug, description, images, retail_price_cents, cost_cents, stock, active)
       VALUES ($1, $1, 'x', '[]', 10000, 5000, 1, TRUE) RETURNING id`,
      [`prod-adm-${tag}-${crypto.randomBytes(3).toString("hex")}`]
    );
    const id = String(r.rows[0].id);
    productIds.push(id);
    return id;
  }

  async function createAuction(productId: string, status: string, winnerId: string | null = null) {
    const r = await pool.query(
      `INSERT INTO auctions (product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens, winner_id, price_cents)
       VALUES ($1, $2, 15, 1, 1, $3, 500) RETURNING id`,
      [productId, status, winnerId]
    );
    const id = String(r.rows[0].id);
    auctionIds.push(id);
    return id;
  }

  let bidPrice = 1;
  async function addBid(auctionId: string, userId: string) {
    bidPrice += 1;
    await pool.query(
      `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent)
       VALUES ($1, $2, $4, 'paid', 'manual', $3, 1)`,
      [auctionId, userId, crypto.randomUUID(), bidPrice]
    );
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
      await pool.query(`DELETE FROM bids WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM shipments WHERE user_id = ANY($1::uuid[])`, [userIds]);
    }
    if (productIds.length) {
      await pool.query(`DELETE FROM auctions WHERE product_id = ANY($1::uuid[])`, [productIds]);
      await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [productIds]);
    }
    if (userIds.length) {
      await pool.query(`DELETE FROM audit_logs WHERE actor_user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
    }
  });

  it("lista usuários paginada, com busca, e abre a ficha com recargas e lances por disputa", async () => {
    const admin = await createUser("admin");
    const player = await createUser("user", "Jogador");
    await pool.query(
      `INSERT INTO user_addresses (user_id, cep, street, number, complement, district, city, state)
       VALUES ($1, '20000000', 'Rua A', '10', '', 'Centro', 'Niterói', 'RJ')`,
      [player.id]
    );
    await pool.query(
      `INSERT INTO payments (pix_qr_code, pix_copy_paste, expires_at, external_id, user_id, kind, provider, status, amount_cents, paid_tokens, bonus_tokens, paid_at)
       VALUES ('x', 'x', NOW() - INTERVAL '1 hour', gen_random_uuid()::text, $1, 'token_package', 'mock', 'paid', 5000, 50, 5, NOW())`,
      [player.id]
    );
    const product = await createProduct();
    const auction = await createAuction(product, "finished");
    await addBid(auction, player.id);
    await addBid(auction, player.id);

    const forbidden = await request(app).get("/api/admin/users").set("Cookie", player.cookie);
    expect(forbidden.status).toBe(403);

    const page = await request(app)
      .get(`/api/admin/users?q=${encodeURIComponent(`Jogador ${tag}`)}&pageSize=5`)
      .set("Cookie", admin.cookie);
    expect(page.status).toBe(200);
    expect(page.body.total).toBe(1);
    expect(page.body.pageSize).toBe(5);
    expect(page.body.users[0].id).toBe(player.id);
    expect(page.body.users[0].city).toBe("Niterói");
    expect(page.body.users[0].rechargedCents).toBe(5000);

    const huge = await request(app).get("/api/admin/users?pageSize=100000").set("Cookie", admin.cookie);
    expect(huge.body.pageSize).toBe(100);

    const detail = await request(app).get(`/api/admin/users/${player.id}`).set("Cookie", admin.cookie);
    expect(detail.status).toBe(200);
    expect(detail.body.address.city).toBe("Niterói");
    expect(detail.body.totals.rechargedCents).toBe(5000);
    expect(detail.body.totals.boughtPaidTokens).toBe(50);
    expect(detail.body.totals.bids).toBe(2);
    expect(detail.body.totals.paidSpent).toBe(2);
    expect(detail.body.auctions).toHaveLength(1);
    expect(detail.body.auctions[0].productActive).toBe(true);
    expect(detail.body.auctions[0].bids).toBe(2);
  });

  it("excluir usuário: sem histórico apaga; com histórico anonimiza e mantém pagamentos", async () => {
    const admin = await createUser("admin");
    const empty = await createUser();
    const r1 = await request(app).delete(`/api/admin/users/${empty.id}`).set("Cookie", admin.cookie);
    expect(r1.status).toBe(200);
    expect(r1.body.mode).toBe("deleted");
    expect((await pool.query(`SELECT 1 FROM users WHERE id = $1`, [empty.id])).rowCount).toBe(0);

    const buyer = await createUser();
    await pool.query(
      `INSERT INTO payments (pix_qr_code, pix_copy_paste, expires_at, external_id, user_id, kind, provider, status, amount_cents, paid_tokens, bonus_tokens, paid_at)
       VALUES ('x', 'x', NOW() - INTERVAL '1 hour', gen_random_uuid()::text, $1, 'token_package', 'mock', 'paid', 2000, 20, 0, NOW())`,
      [buyer.id]
    );
    const r2 = await request(app).delete(`/api/admin/users/${buyer.id}`).set("Cookie", admin.cookie);
    expect(r2.status).toBe(200);
    expect(r2.body.mode).toBe("anonymized");
    const row = (await pool.query(`SELECT * FROM users WHERE id = $1`, [buyer.id])).rows[0];
    expect(row.name).toBe("Conta excluída");
    expect(row.email).not.toContain("test.local");
    expect(row.phone).toBe("");
    expect(row.paid_tokens).toBe(0);
    expect(row.is_blocked).toBe(true);
    expect(row.deleted_at).not.toBeNull();
    expect((await pool.query(`SELECT 1 FROM sessions WHERE user_id = $1`, [buyer.id])).rowCount).toBe(0);
    expect((await pool.query(`SELECT 1 FROM payments WHERE user_id = $1`, [buyer.id])).rowCount).toBe(1);
    // Some da lista e da ficha; a sessão antiga não funciona mais.
    const gone = await request(app).get(`/api/admin/users/${buyer.id}`).set("Cookie", admin.cookie);
    expect(gone.status).toBe(404);
    const me = await request(app).get("/api/me").set("Cookie", buyer.cookie);
    expect(me.status).toBe(401);

    // Não exclui admin nem a si mesmo.
    const other = await createUser("admin");
    expect((await request(app).delete(`/api/admin/users/${other.id}`).set("Cookie", admin.cookie)).status).toBe(409);
    expect((await request(app).delete(`/api/admin/users/${admin.id}`).set("Cookie", admin.cookie)).status).toBe(400);

    // Entrega em andamento bloqueia.
    const winner = await createUser();
    const prod = await createProduct();
    const auc = await createAuction(prod, "finished", winner.id);
    await pool.query(
      `INSERT INTO shipments (auction_id, user_id, status) VALUES ($1, $2, 'preparing')`,
      [auc, winner.id]
    );
    const r3 = await request(app).delete(`/api/admin/users/${winner.id}`).set("Cookie", admin.cookie);
    expect(r3.status).toBe(409);
  });

  it("excluir produto e disputa respeita o histórico", async () => {
    const admin = await createUser("admin");
    const player = await createUser();

    // Produto sem disputa: apaga de vez.
    const free = await createProduct();
    const d1 = await request(app).delete(`/api/admin/products/${free}`).set("Cookie", admin.cookie);
    expect(d1.body.mode).toBe("deleted");

    // Produto com disputa agendada: precisa excluir a disputa antes.
    const prod = await createProduct();
    const scheduled = await createAuction(prod, "scheduled");
    expect((await request(app).delete(`/api/admin/products/${prod}`).set("Cookie", admin.cookie)).status).toBe(409);

    // Disputa ao vivo não pode ser excluída.
    const live = await createAuction(prod, "live");
    expect((await request(app).delete(`/api/admin/auctions/${live}`).set("Cookie", admin.cookie)).status).toBe(409);
    await pool.query(`UPDATE auctions SET status = 'canceled' WHERE id = $1`, [live]);
    await addBid(live, player.id);
    const del = await request(app).delete(`/api/admin/auctions/${live}`).set("Cookie", admin.cookie);
    expect(del.status).toBe(200);
    expect((await pool.query(`SELECT 1 FROM bids WHERE auction_id = $1`, [live])).rowCount).toBe(0);

    // Arremate pago é venda real: não exclui.
    const sold = await createAuction(prod, "finished", player.id);
    await pool.query(
      `INSERT INTO payments (pix_qr_code, pix_copy_paste, expires_at, external_id, user_id, kind, auction_id, provider, status, amount_cents, paid_at)
       VALUES ('x', 'x', NOW() - INTERVAL '1 hour', gen_random_uuid()::text, $1, 'auction_win', $2, 'mock', 'paid', 500, NOW())`,
      [player.id, sold]
    );
    expect((await request(app).delete(`/api/admin/auctions/${sold}`).set("Cookie", admin.cookie)).status).toBe(409);

    // Agendada sai; o produto, que tem histórico (arremate), é arquivado.
    expect((await request(app).delete(`/api/admin/auctions/${scheduled}`).set("Cookie", admin.cookie)).status).toBe(200);
    const d2 = await request(app).delete(`/api/admin/products/${prod}`).set("Cookie", admin.cookie);
    expect(d2.body.mode).toBe("archived");
    const list = await request(app).get("/api/admin/products").set("Cookie", admin.cookie);
    expect(list.body.products.some((p: { id: string }) => p.id === prod)).toBe(false);
    const pub = await request(app).get("/api/products");
    expect((pub.body.products || []).some((p: { id: string }) => p.id === prod)).toBe(false);
    // Arquivado não aceita disputa nova.
    const create = await request(app)
      .post("/api/admin/auctions")
      .set("Cookie", admin.cookie)
      .send({ productId: prod, timerSeconds: 15, bidIncrementCents: 1, bidCostTokens: 1 });
    expect(create.status).toBeGreaterThanOrEqual(400);

    const auctions = await request(app).get("/api/admin/auctions?status=finished&pageSize=5").set("Cookie", admin.cookie);
    expect(auctions.status).toBe(200);
    expect(auctions.body.pageSize).toBe(5);
    expect(auctions.body.auctions.every((a: { status: string }) => a.status === "finished")).toBe(true);
  });

  it("tempo na loja: contagem longa ao iniciar; lance não encurta; trava conta depois", async () => {
    const admin = await createUser("admin", "Admin");
    const player = await createUser("user", "Jogador");
    const player2 = await createUser("user", "Jogador");
    const prod = await createProduct();
    const create = await request(app)
      .post("/api/admin/auctions")
      .set("Cookie", admin.cookie)
      .send({
        productId: prod,
        timerSeconds: 15,
        startImmediately: true,
        timeTbd: false,
        openingSeconds: 7200,
        maxDurationSeconds: 3600,
        revenueMultiplier: 2,
      });
    expect(create.status).toBe(201);
    const auctionId = String(create.body.auction.id);
    auctionIds.push(auctionId);

    const row = async () =>
      (
        await pool.query(
          `SELECT EXTRACT(EPOCH FROM ends_at - NOW())::int AS ends_in,
                  EXTRACT(EPOCH FROM deadline_at - NOW())::int AS deadline_in, opening_seconds
           FROM auctions WHERE id = $1`,
          [auctionId]
        )
      ).rows[0];
    const r1 = await row();
    expect(Number(r1.opening_seconds)).toBe(7200);
    expect(Number(r1.ends_in)).toBeGreaterThan(7190);
    expect(Number(r1.deadline_in)).toBeGreaterThan(7200 + 3590);

    // Lance durante a contagem longa não derruba o tempo para 15s
    await placeBid({ auctionId, userId: player.id, idempotencyKey: `open-${crypto.randomUUID()}`, source: "manual" });
    expect(Number((await row()).ends_in)).toBeGreaterThan(7180);

    // Na reta final o lance volta o cronômetro para 15s
    await pool.query(`UPDATE auctions SET ends_at = NOW() + INTERVAL '5 seconds' WHERE id = $1`, [auctionId]);
    await placeBid({ auctionId, userId: player2.id, idempotencyKey: `open-${crypto.randomUUID()}`, source: "manual" });
    const r3 = Number((await row()).ends_in);
    expect(r3).toBeGreaterThanOrEqual(13);
    expect(r3).toBeLessThanOrEqual(15);
  });

  it("PIX do arremate soma a taxa de entrega definida no admin", async () => {
    if (gatewayRegistry.getActivePaymentGateway().name !== "mock") {
      throw new Error("Testes precisam do gateway mock");
    }
    const original = (await getPlatformSettings()).shipping_fee_cents;
    try {
      const admin = await createUser("admin");
      const save = await request(app)
        .patch("/api/admin/settings")
        .set("Cookie", admin.cookie)
        .send({ shipping_fee_cents: 10000 });
      expect(save.status).toBe(200);
      const cfg = await request(app).get("/api/public-config");
      expect(cfg.body.shippingFeeCents).toBe(10000);

      const winner = await createUser();
      const prod = await createProduct();
      const auction = await createAuction(prod, "finished", winner.id); // price_cents = 500
      // O encerramento real sempre cria a entrega "aguardando pagamento" do ganhador.
      await pool.query(
        `INSERT INTO shipments (auction_id, source, product_id, user_id, status)
         VALUES ($1, 'auction_win', $2, $3, 'awaiting_payment')
         ON CONFLICT (auction_id) DO NOTHING`,
        [auction, prod, winner.id]
      );
      const pay = await request(app).post(`/api/auctions/${auction}/pay`).set("Cookie", winner.cookie);
      expect(pay.status).toBe(201);
      expect(pay.body.payment.amountCents).toBe(500 + 10000);
      expect(pay.body.payment.shippingFeeCents).toBe(10000);
    } finally {
      await updatePlatformSettings({ shipping_fee_cents: original });
    }
  });

  it("ganhador escolhe receber em dinheiro: preço de loja − taxa %, pela fila de saques", async () => {
    const before = await getPlatformSettings();
    try {
      await updatePlatformSettings({ shipping_fee_cents: 10000, prize_cash_fee_pct: 20 });
      const admin = await createUser("admin");
      const winner = await createUser();
      const prod = await createProduct(); // preço de loja R$ 100,00
      const auction = await createAuction(prod, "finished", winner.id);
      const ship = await pool.query(
        `INSERT INTO shipments (auction_id, user_id, status) VALUES ($1, $2, 'awaiting_payment') RETURNING id`,
        [auction, winner.id]
      );
      const shipmentId = String(ship.rows[0].id);

      // Pedir dinheiro antes de pagar o arremate não vale.
      const cpf = (await pool.query(`SELECT cpf FROM users WHERE id = $1`, [winner.id])).rows[0].cpf;
      const early = await request(app)
        .post(`/api/me/prizes/${shipmentId}/cash-payout`)
        .set("Cookie", winner.cookie)
        .send({ pixKey: cpf });
      expect(early.status).toBe(409);

      // Escolhe dinheiro: paga arremate + taxa fixa (igual ao produto).
      const pay = await request(app)
        .post(`/api/auctions/${auction}/pay`)
        .set("Cookie", winner.cookie)
        .send({ choice: "cash" });
      expect(pay.status).toBe(201);
      expect(pay.body.payment.amountCents).toBe(500 + 10000);
      await confirmPaymentPaid(pay.body.payment.id);
      const st = await pool.query(`SELECT status, delivery_choice FROM shipments WHERE id = $1`, [shipmentId]);
      expect(st.rows[0]).toMatchObject({ status: "cash_pending", delivery_choice: "cash" });

      // Chave PIX de outra pessoa é recusada.
      const wrong = await request(app)
        .post(`/api/me/prizes/${shipmentId}/cash-payout`)
        .set("Cookie", winner.cookie)
        .send({ pixKey: "52998224725" });
      expect(wrong.status).toBe(400);

      const req1 = await request(app)
        .post(`/api/me/prizes/${shipmentId}/cash-payout`)
        .set("Cookie", winner.cookie)
        .send({ pixKey: cpf });
      expect(req1.status).toBe(201);
      expect(req1.body.amountCents).toBe(8000); // R$ 100 − 20%
      const dup = await request(app)
        .post(`/api/me/prizes/${shipmentId}/cash-payout`)
        .set("Cookie", winner.cookie)
        .send({ pixKey: cpf });
      expect(dup.status).toBe(409);

      // Não mexe no saldo de comissão da pessoa.
      const bal = await getCommissionBalanceCents(pool, winner.id);
      expect(bal.requestedCents).toBe(0);

      // Aparece na fila de saques do admin como prêmio; verificação passa.
      const list = await request(app).get("/api/admin/payouts?pageSize=100").set("Cookie", admin.cookie);
      const row = list.body.payouts.find((x: { userId: string }) => x.userId === winner.id);
      expect(row.kind).toBe("prize");
      expect(row.prize.feePct).toBe(20);
      const verify = await request(app).get(`/api/admin/payouts/${row.id}/verify`).set("Cookie", admin.cookie);
      expect(verify.body.clean).toBe(true);

      // Admin não pode jogar o prêmio em dinheiro para "enviado".
      const ship409 = await request(app)
        .patch(`/api/admin/shipments/${shipmentId}`)
        .set("Cookie", admin.cookie)
        .send({ status: "shipped", carrier: "", trackingCode: "" });
      expect(ship409.status).toBe(409);

      // Pago (qualquer caminho) → arremate fica "pago em dinheiro".
      await pool.query(`UPDATE referral_redemptions SET status = 'completed', processed_at = NOW() WHERE id = $1`, [row.id]);
      const done = await pool.query(`SELECT status FROM shipments WHERE id = $1`, [shipmentId]);
      expect(done.rows[0].status).toBe("cash_paid");
      await pool.query(`DELETE FROM referral_redemptions WHERE user_id = $1`, [winner.id]);
    } finally {
      await updatePlatformSettings({
        shipping_fee_cents: before.shipping_fee_cents,
        prize_cash_fee_pct: before.prize_cash_fee_pct,
      });
    }
  });

  it("entregas paginadas com contagem por status", async () => {
    const admin = await createUser("admin");
    const res = await request(app).get("/api/admin/shipments?status=preparing,shipped&pageSize=5").set("Cookie", admin.cookie);
    expect(res.status).toBe(200);
    expect(res.body.pageSize).toBe(5);
    expect(typeof res.body.total).toBe("number");
    expect(typeof res.body.statusCounts).toBe("object");
    expect(res.body.shipments.every((s: { status: string }) => ["preparing", "shipped"].includes(s.status))).toBe(true);
  });

  it("pacotes no admin: cria (POST), edita (PATCH), bloqueia nome duplicado e permite recriar nome arquivado", async () => {
    const admin = await createUser("admin");
    const buyer = await createUser("user");
    const createdPkgIds: string[] = [];
    const baseName = `VIP Test ${tag}`;

    try {
      // 1. Cria pacote VIP R$ 500,00 com bônus
      const createRes = await request(app)
        .post("/api/admin/packages")
        .set("Cookie", admin.cookie)
        .send({
          name: baseName,
          priceCents: 50_000,
          paidTokens: 500,
          bonusTokens: 250,
          highlight: true,
        });
      expect(createRes.status).toBe(201);
      expect(createRes.body.package).toMatchObject({
        name: baseName,
        priceCents: 50_000,
        paidTokens: 500,
        bonusTokens: 250,
        totalTokens: 750,
        highlight: true,
        active: true,
      });
      const pkgId = String(createRes.body.package.id);
      createdPkgIds.push(pkgId);

      // 2. Bloqueia nome duplicado ativo
      const dupRes = await request(app)
        .post("/api/admin/packages")
        .set("Cookie", admin.cookie)
        .send({
          name: baseName.toLowerCase(),
          priceCents: 100_000,
          paidTokens: 1000,
          bonusTokens: 500,
        });
      expect(dupRes.status).toBe(409);

      // 3. Edita valores para R$ 1.000,00
      const patchRes = await request(app)
        .patch(`/api/admin/packages/${pkgId}`)
        .set("Cookie", admin.cookie)
        .send({
          priceCents: 100_000,
          paidTokens: 1000,
          bonusTokens: 600,
          highlight: false,
        });
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.package).toMatchObject({
        priceCents: 100_000,
        paidTokens: 1000,
        bonusTokens: 600,
        totalTokens: 1600,
        highlight: false,
      });

      // 4. Se o pacote teve pagamento e foi excluído (arquivado), permite criar novo com o mesmo nome
      await pool.query(
        `INSERT INTO payments (pix_qr_code, pix_copy_paste, expires_at, external_id, user_id, kind, package_id, provider, status, amount_cents, paid_tokens, bonus_tokens, paid_at)
         VALUES ('x', 'x', NOW() - INTERVAL '1 hour', gen_random_uuid()::text, $1, 'token_package', $2, 'mock', 'paid', 100000, 1000, 600, NOW())`,
        [buyer.id, pkgId]
      );
      const delRes = await request(app)
        .delete(`/api/admin/packages/${pkgId}`)
        .set("Cookie", admin.cookie);
      expect(delRes.status).toBe(200);
      expect(delRes.body.mode).toBe("archived");

      const recreateRes = await request(app)
        .post("/api/admin/packages")
        .set("Cookie", admin.cookie)
        .send({
          name: baseName,
          priceCents: 2000,
          paidTokens: 20,
          bonusTokens: 0,
          highlight: false,
        });
      expect(recreateRes.status).toBe(201);
      createdPkgIds.push(String(recreateRes.body.package.id));
      expect(recreateRes.body.package).toMatchObject({
        name: baseName,
        priceCents: 2000,
        paidTokens: 20,
        bonusTokens: 0,
        totalTokens: 20,
      });
    } finally {
      if (createdPkgIds.length) {
        await pool.query(`DELETE FROM payments WHERE package_id = ANY($1::uuid[])`, [createdPkgIds]);
        await pool.query(`DELETE FROM bid_packages WHERE id = ANY($1::uuid[])`, [createdPkgIds]);
      }
    }
  });
});
