import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool } from "../src/db/pool.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import {
  applyChargeStatus,
  confirmPaymentPaid,
  createPackagePixPayment,
} from "../src/services/payment.service.js";
import { settlePendingRevshare, settleRevshareForUser } from "../src/services/revshare.service.js";
import { getPlatformSettings } from "../src/services/settings.service.js";
import { computePurchaseCommission, computeRevshareCommission } from "../src/services/commission-rules.js";
import {
  type BucketKind,
  type ObjectStorage,
  getObjectStorage,
  setObjectStorage,
} from "../src/services/storage.service.js";
import { withTransaction } from "../src/db/pool.js";
import { gatewayRegistry } from "../src/gateways/gateway.registry.js";

function generateTestCpf(): string {
  const n = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  if (n.every((d) => d === n[0])) n[0] = (n[0] + 1) % 10;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += n[i] * (10 - i);
  let d1 = (sum * 10) % 11;
  if (d1 === 10) d1 = 0;
  n.push(d1);
  sum = 0;
  for (let i = 0; i < 10; i++) sum += n[i] * (11 - i);
  let d2 = (sum * 10) % 11;
  if (d2 === 10) d2 = 0;
  n.push(d2);
  return n.join("");
}

/** R2 em memória: nada sai da máquina. */
class FakeStorage implements ObjectStorage {
  configured = true;
  objects = new Map<string, { size: number; type: string }>();
  presigned: { bucket: BucketKind; key: string; type: string; size: number }[] = [];
  copies: string[] = [];
  removed: string[] = [];

  async presignPut(bucket: BucketKind, key: string, type: string, size: number) {
    this.presigned.push({ bucket, key, type, size });
    return `https://fake-r2.test/${bucket}/${key}?signed=1`;
  }
  async presignGet(bucket: BucketKind, key: string) {
    return `https://fake-r2.test/${bucket}/${key}?get=1`;
  }
  async head(bucket: BucketKind, key: string) {
    const o = this.objects.get(`${bucket}/${key}`);
    return o ? { sizeBytes: o.size, contentType: o.type } : null;
  }
  async copyPrivateToPublic(key: string) {
    const o = this.objects.get(`private/${key}`);
    if (!o) throw new Error("NoSuchKey");
    this.objects.set(`public/${key}`, o);
    this.copies.push(key);
  }
  async remove(bucket: BucketKind, key: string) {
    this.objects.delete(`${bucket}/${key}`);
    this.removed.push(`${bucket}/${key}`);
  }
  publicUrl(key: string) {
    return `https://midia.test/${key}`;
  }
  /** Simula o PUT do navegador na URL pré-assinada. */
  put(bucket: BucketKind, key: string, size: number, type: string) {
    this.objects.set(`${bucket}/${key}`, { size, type });
  }
}

describe("Mídia no R2, revshare de afiliado e saques", () => {
  const container = createDefaultContainer();
  const app = createApp(container);
  const fake = new FakeStorage();
  const original = getObjectStorage();
  const userIds: string[] = [];
  const productIds: string[] = [];
  let pkg: { id: string; price: number };

  async function createUser(opts: { role?: "user" | "admin"; referredBy?: string; paid?: number } = {}) {
    const suffix = crypto.randomBytes(5).toString("hex");
    const res = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role,
                          paid_tokens, bonus_tokens, cpf_verified, referral_code, referred_by_user_id, referred_at)
       VALUES ($1,$2,$3,'11999990000',$4,'SP',$5,$6,$7,0,TRUE,$2,$8, CASE WHEN $8::uuid IS NULL THEN NULL ELSE NOW() END)
       RETURNING id`,
      [
        `Teste ${suffix}`,
        `mr_${suffix}`,
        `mr_${suffix}@test.local`,
        generateTestCpf(),
        await hashPassword("Test@12345"),
        opts.role || "user",
        opts.paid ?? 0,
        opts.referredBy || null,
      ]
    );
    const id = String(res.rows[0].id);
    userIds.push(id);
    const cookie = `${config.sessionCookieName}=${await createSession(id)}`;
    return { id, cookie };
  }

  async function makeAffiliate(
    userId: string,
    purchaseMode: "percent" | "cpa" | "none",
    revshareBps: number,
    commissionBps = 1000
  ) {
    await pool.query(
      `INSERT INTO affiliates (user_id, code, commission_bps, first_purchase_bps, purchase_mode, revshare_bps)
       VALUES ($1, $2, $3, $3, $4, $5)`,
      [userId, `af${crypto.randomBytes(4).toString("hex")}`, commissionBps, purchaseMode, revshareBps]
    );
  }

  async function buyPackage(userId: string) {
    const p = await createPackagePixPayment(userId, pkg.id);
    await confirmPaymentPaid(p.id);
    return p;
  }

  async function spendAll(userId: string) {
    await pool.query(`UPDATE users SET paid_tokens = 0, bonus_tokens = 0 WHERE id = $1`, [userId]);
  }

  async function createShipment(userId: string) {
    const suffix = crypto.randomBytes(5).toString("hex");
    const prod = await pool.query(
      `INSERT INTO products (name, slug, description, retail_price_cents, stock)
       VALUES ($1, $2, 'teste', 50000, 0) RETURNING id`,
      [`Produto ${suffix}`, `produto-mr-${suffix}`]
    );
    productIds.push(String(prod.rows[0].id));
    const auc = await pool.query(
      `INSERT INTO auctions (product_id, status, winner_id, finished_at)
       VALUES ($1, 'finished', $2, NOW()) RETURNING id`,
      [prod.rows[0].id, userId]
    );
    const ship = await pool.query(
      `INSERT INTO shipments (auction_id, user_id, status) VALUES ($1, $2, 'delivered') RETURNING id`,
      [auc.rows[0].id, userId]
    );
    return { shipmentId: String(ship.rows[0].id), auctionId: String(auc.rows[0].id) };
  }

  async function presignAndUpload(
    cookie: string,
    body: { purpose: string; contentType: string; sizeBytes: number; refId?: string },
    actualSize = body.sizeBytes
  ) {
    const pre = await request(app).post("/api/uploads/presign").set("Cookie", cookie).send(body);
    expect(pre.status).toBe(201);
    const last = fake.presigned[fake.presigned.length - 1]!;
    fake.put(last.bucket, last.key, actualSize, body.contentType);
    return { uploadId: String(pre.body.uploadId), key: last.key, bucket: last.bucket };
  }

  beforeAll(async () => {
    // Trava de segurança: estes testes criam cobranças; nunca podem ir para a Veno real.
    if (gatewayRegistry.getActivePaymentGateway().name !== "mock") {
      throw new Error("Testes precisam do gateway mock (veja vitest.config.ts)");
    }
    setObjectStorage(fake);
    const r = await pool.query(
      `SELECT id, price_cents FROM bid_packages WHERE active = TRUE ORDER BY price_cents DESC LIMIT 1`
    );
    pkg = { id: String(r.rows[0].id), price: Number(r.rows[0].price_cents) };
  });

  beforeEach(() => {
    container.rateLimiter.reset();
    fake.configured = true;
  });

  afterAll(async () => {
    setObjectStorage(original);
    if (userIds.length) {
      await pool.query(`DELETE FROM shipments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM auctions WHERE winner_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(
        `DELETE FROM referral_commissions WHERE beneficiary_user_id = ANY($1::uuid[]) OR referred_user_id = ANY($1::uuid[])`,
        [userIds]
      );
      await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM affiliates WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`UPDATE users SET referred_by_user_id = NULL WHERE id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
    }
    if (productIds.length) {
      await pool.query(`DELETE FROM auctions WHERE product_id = ANY($1::uuid[])`, [productIds]);
      await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [productIds]);
    }
    await pool.end();
  });

  // ------------------------------------------------------------------ R2
  describe("uploads diretos para o R2", () => {
    it("sem R2 configurado responde 503 explicando o que falta", async () => {
      fake.configured = false;
      const admin = await createUser({ role: "admin" });
      const res = await request(app)
        .post("/api/uploads/presign")
        .set("Cookie", admin.cookie)
        .send({ purpose: "product_image", contentType: "image/jpeg", sizeBytes: 1000 });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("STORAGE_NOT_CONFIGURED");
    });

    it("exige login, bloqueia usuário comum em envios de admin e valida tipo/tamanho", async () => {
      const anon = await request(app)
        .post("/api/uploads/presign")
        .send({ purpose: "product_image", contentType: "image/jpeg", sizeBytes: 1000 });
      expect(anon.status).toBe(401);

      const user = await createUser();
      const notAdmin = await request(app)
        .post("/api/uploads/presign")
        .set("Cookie", user.cookie)
        .send({ purpose: "product_image", contentType: "image/jpeg", sizeBytes: 1000 });
      expect(notAdmin.status).toBe(403);

      const admin = await createUser({ role: "admin" });
      const badType = await request(app)
        .post("/api/uploads/presign")
        .set("Cookie", admin.cookie)
        .send({ purpose: "product_image", contentType: "image/svg+xml", sizeBytes: 1000 });
      expect(badType.status).toBe(400);

      const tooBig = await request(app)
        .post("/api/uploads/presign")
        .set("Cookie", admin.cookie)
        .send({ purpose: "product_image", contentType: "image/png", sizeBytes: 11 * 1024 * 1024 });
      expect(tooBig.status).toBe(400);
    });

    it("cliente não envia vídeo para a entrega de outra pessoa", async () => {
      const owner = await createUser();
      const other = await createUser();
      const { shipmentId } = await createShipment(owner.id);
      const res = await request(app)
        .post("/api/uploads/presign")
        .set("Cookie", other.cookie)
        .send({ purpose: "delivery_video", contentType: "video/mp4", sizeBytes: 5000, refId: shipmentId });
      expect(res.status).toBe(403);
    });

    it("foto de produto: tipo e tamanho vão na assinatura e o complete devolve a URL pública", async () => {
      const admin = await createUser({ role: "admin" });
      const up = await presignAndUpload(admin.cookie, {
        purpose: "product_image",
        contentType: "image/webp",
        sizeBytes: 4000,
      });
      const signed = fake.presigned[fake.presigned.length - 1]!;
      // Chega primeiro na área de espera (privada); só vai ao público depois da limpeza.
      expect(signed).toMatchObject({ bucket: "private", type: "image/webp", size: 4000 });
      expect(up.key).toMatch(/^produtos\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.webp$/);

      const done = await request(app)
        .post(`/api/uploads/${up.uploadId}/complete`)
        .set("Cookie", admin.cookie);
      expect(done.status).toBe(200);
      expect(done.body.publicUrl).toBe(`https://midia.test/${up.key}`);
      expect(fake.objects.has(`public/${up.key}`)).toBe(true);
      expect(fake.objects.has(`private/${up.key}`)).toBe(false);
    });

    it("complete recusa arquivo que não chegou ou que é maior do que o declarado", async () => {
      const admin = await createUser({ role: "admin" });
      const pre = await request(app)
        .post("/api/uploads/presign")
        .set("Cookie", admin.cookie)
        .send({ purpose: "product_image", contentType: "image/jpeg", sizeBytes: 3000 });
      const missing = await request(app)
        .post(`/api/uploads/${pre.body.uploadId}/complete`)
        .set("Cookie", admin.cookie);
      expect(missing.status).toBe(409);

      const big = await presignAndUpload(
        admin.cookie,
        { purpose: "product_image", contentType: "image/jpeg", sizeBytes: 3000 },
        9000
      );
      const res = await request(app)
        .post(`/api/uploads/${big.uploadId}/complete`)
        .set("Cookie", admin.cookie);
      expect(res.status).toBe(400);
      expect(fake.removed).toContain(`private/${big.key}`);

      // Outro usuário não conclui o envio de ninguém
      const other = await createUser({ role: "admin" });
      const steal = await request(app)
        .post(`/api/uploads/${pre.body.uploadId}/complete`)
        .set("Cookie", other.cookie);
      expect(steal.status).toBe(404);
    });

    it("vídeo do cliente fica privado, o admin assiste por URL temporária e só publica com consentimento", async () => {
      const user = await createUser();
      const admin = await createUser({ role: "admin" });
      const { shipmentId } = await createShipment(user.id);
      const up = await presignAndUpload(user.cookie, {
        purpose: "delivery_video",
        contentType: "video/mp4",
        sizeBytes: 50_000,
        refId: shipmentId,
      });
      expect(up.bucket).toBe("private");
      const done = await request(app).post(`/api/uploads/${up.uploadId}/complete`).set("Cookie", user.cookie);
      expect(done.body.publicUrl).toBeNull();

      const sent = await request(app)
        .post(`/api/me/delivery-videos/${shipmentId}`)
        .set("Cookie", user.cookie)
        .send({ uploadId: up.uploadId, consentMarketing: true });
      expect(sent.status).toBe(201);

      const list = await request(app).get("/api/admin/delivery-videos").set("Cookie", admin.cookie);
      const v = list.body.videos.find((x: { shipmentId: string }) => x.shipmentId === shipmentId);
      expect(v.isUpload).toBe(true);
      expect(v.videoUrl).toBeNull();
      expect(v.previewUrl).toContain("private/");

      const before = await pool.query(`SELECT bonus_tokens FROM users WHERE id = $1`, [user.id]);
      const ok = await request(app)
        .post(`/api/admin/delivery-videos/${v.id}`)
        .set("Cookie", admin.cookie)
        .send({ action: "approve" });
      expect(ok.status).toBe(200);
      expect(ok.body.bonusAwarded).toBe(true);
      expect(fake.copies).toContain(up.key);
      const after = await pool.query(
        `SELECT u.bonus_tokens, dv.public_url FROM users u JOIN delivery_videos dv ON dv.user_id = u.id
         WHERE u.id = $1 AND dv.shipment_id = $2`,
        [user.id, shipmentId]
      );
      expect(Number(after.rows[0].bonus_tokens)).toBe(Number(before.rows[0].bonus_tokens) + config.videoRewardBonusTokens);
      expect(after.rows[0].public_url).toBe(`https://midia.test/${up.key}`);

      // Recusar depois tira o vídeo do ar (apaga a cópia pública)
      await request(app).post(`/api/admin/delivery-videos/${v.id}`).set("Cookie", admin.cookie).send({ action: "reject" });
      expect(fake.removed).toContain(`public/${up.key}`);
    });

    it("sem consentimento o vídeo aprovado continua privado", async () => {
      const user = await createUser();
      const admin = await createUser({ role: "admin" });
      const { shipmentId } = await createShipment(user.id);
      const up = await presignAndUpload(user.cookie, {
        purpose: "delivery_video",
        contentType: "video/mp4",
        sizeBytes: 1000,
        refId: shipmentId,
      });
      await request(app).post(`/api/uploads/${up.uploadId}/complete`).set("Cookie", user.cookie);
      await request(app)
        .post(`/api/me/delivery-videos/${shipmentId}`)
        .set("Cookie", user.cookie)
        .send({ uploadId: up.uploadId, consentMarketing: false });
      const dv = await pool.query(`SELECT id FROM delivery_videos WHERE shipment_id = $1`, [shipmentId]);
      await request(app)
        .post(`/api/admin/delivery-videos/${dv.rows[0].id}`)
        .set("Cookie", admin.cookie)
        .send({ action: "approve" });
      expect(fake.copies).not.toContain(up.key);
      const row = await pool.query(`SELECT public_url FROM delivery_videos WHERE id = $1`, [dv.rows[0].id]);
      expect(row.rows[0].public_url).toBeNull();
    });

    it("admin anexa o vídeo do envio à disputa (aparece como proofVideoUrl)", async () => {
      const admin = await createUser({ role: "admin" });
      const winner = await createUser();
      const { auctionId } = await createShipment(winner.id);
      const up = await presignAndUpload(admin.cookie, {
        purpose: "auction_proof_video",
        contentType: "video/mp4",
        sizeBytes: 20_000,
        refId: auctionId,
      });
      // Antes de concluir o envio, não pode ser usado
      const early = await request(app)
        .put(`/api/admin/auctions/${auctionId}/proof-video`)
        .set("Cookie", admin.cookie)
        .send({ uploadId: up.uploadId });
      expect(early.status).toBe(409);

      await request(app).post(`/api/uploads/${up.uploadId}/complete`).set("Cookie", admin.cookie);
      const res = await request(app)
        .put(`/api/admin/auctions/${auctionId}/proof-video`)
        .set("Cookie", admin.cookie)
        .send({ uploadId: up.uploadId });
      expect(res.status).toBe(200);
      expect(res.body.auction.proofVideoUrl).toBe(`https://midia.test/${up.key}`);
    });
  });

  // ------------------------------------------------------------------ Revshare
  describe("revshare sobre a perda líquida do indicado", () => {
    it("indicado gasta tudo sem arrematar: afiliado ganha a % da perda e não ganha por compra", async () => {
      const aff = await createUser();
      // 30% = teto padrão do revshare em Configurações.
      await makeAffiliate(aff.id, "none", 3000);
      const player = await createUser({ referredBy: aff.id });
      const p = await buyPackage(player.id);

      const purchaseComm = await pool.query(`SELECT 1 FROM referral_commissions WHERE payment_id = $1`, [p.id]);
      expect(purchaseComm.rowCount).toBe(0);

      // Ainda tem lances: nada a apurar
      const early = await withTransaction((c) => settleRevshareForUser(player.id, c));
      expect(early).toBeNull();

      await spendAll(player.id);
      const r = await withTransaction((c) => settleRevshareForUser(player.id, c));
      expect(r).toMatchObject({ spentCents: pkg.price, wonValueCents: 0, netLossCents: pkg.price });
      expect(r!.commissionCents).toBe(Math.floor(pkg.price * 0.3));

      const c = await pool.query(`SELECT * FROM referral_commissions WHERE id = $1`, [r!.commissionId]);
      expect(c.rows[0]).toMatchObject({ kind: "revshare", status: "holding", beneficiary_user_id: aff.id });

      // A mesma compra nunca é apurada duas vezes
      const again = await withTransaction((cl) => settleRevshareForUser(player.id, cl));
      expect(again).toBeNull();
    });

    it("produto arrematado abate da perda; perda zero não gera comissão", async () => {
      const aff = await createUser();
      await makeAffiliate(aff.id, "none", 4000);
      const player = await createUser({ referredBy: aff.id });
      await buyPackage(player.id);
      await createShipment(player.id); // arrematou produto de R$ 500 (> compra)
      await spendAll(player.id);

      const r = await withTransaction((c) => settleRevshareForUser(player.id, c));
      expect(r!.wonValueCents).toBe(50000);
      expect(r!.commissionCents).toBe(pkg.price >= 50000 ? Math.floor((pkg.price - 50000) * 0.4) : 0);
      const settled = await pool.query(`SELECT COUNT(*)::int AS n FROM revshare_payments WHERE user_id = $1`, [player.id]);
      expect(settled.rows[0].n).toBe(1);
    });

    it("% por recarga + revshare: o revshare desconta o que já foi pago por recarga", async () => {
      const aff = await createUser();
      await makeAffiliate(aff.id, "percent", 3000, 1000);
      const player = await createUser({ referredBy: aff.id });
      const p = await buyPackage(player.id);
      const purchase = await pool.query(`SELECT amount_cents FROM referral_commissions WHERE payment_id = $1`, [p.id]);
      expect(Number(purchase.rows[0].amount_cents)).toBe(Math.floor(pkg.price * 0.1));

      await spendAll(player.id);
      const results = await settlePendingRevshare(500);
      const mine = results.find((x) => x.userId === player.id);
      // 30% da perda − 10% já ganho na recarga = 20%: o total nunca passa de 30%.
      expect(mine?.commissionCents).toBe(Math.floor(pkg.price * 0.3) - Math.floor(pkg.price * 0.1));
    });

    it("estorno (chargeback) de uma compra apurada revoga o revshare", async () => {
      const aff = await createUser();
      await makeAffiliate(aff.id, "none", 4000);
      const player = await createUser({ referredBy: aff.id });
      const p = await buyPackage(player.id);
      await spendAll(player.id);
      const r = await withTransaction((c) => settleRevshareForUser(player.id, c));

      await applyChargeStatus(p.id, { status: "chargedback" });
      const c = await pool.query(`SELECT status FROM referral_commissions WHERE id = $1`, [r!.commissionId]);
      expect(c.rows[0].status).toBe("revoked");
    });
  });

  // ------------------------------------------------------------------ Regras de comissão
  describe("comissão por recarga: CPA R$ 10 fixos na 1ª recarga + Revshare nas seguintes", () => {
    const base = { rateBps: 0, cpaCents: 1000, minPurchaseCents: 2000, maxPctOfPurchase: 30 };

    it("CPA paga exatos R$ 10,00 (1000 centavos) na 1ª compra de R$ 20,00 sem redução pelo teto de 30%", () => {
      const first = computePurchaseCommission({
        ...base,
        amountCents: 2000,
        mode: "cpa",
        isFirstPurchase: true,
      });
      expect(first).toMatchObject({
        amountCents: 1000,
        rateBps: 5000,
        uncappedCents: 1000,
        limitedBy: null,
      });
    });

    it("CPA paga R$ 0,00 da 2ª recarga em diante quando rateBps = 0 e aplica % configurável respeitando travas quando rateBps > 0", () => {
      const repeatZero = computePurchaseCommission({
        ...base,
        amountCents: 2000,
        mode: "cpa",
        isFirstPurchase: false,
      });
      expect(repeatZero).toMatchObject({
        amountCents: 0,
        rateBps: 0,
        uncappedCents: 0,
        limitedBy: "cpa_repeat",
      });

      // 10% sobre R$ 20,00 = R$ 2,00
      const repeat10Pct = computePurchaseCommission({
        ...base,
        amountCents: 2000,
        mode: "cpa",
        rateBps: 1000,
        isFirstPurchase: false,
      });
      expect(repeat10Pct).toMatchObject({
        amountCents: 200,
        rateBps: 1000,
        uncappedCents: 200,
        limitedBy: null,
      });

      // Abaixo do mínimo global -> R$ 0,00
      const repeatLow = computePurchaseCommission({
        ...base,
        amountCents: 1000,
        mode: "cpa",
        rateBps: 1000,
        isFirstPurchase: false,
      });
      expect(repeatLow).toMatchObject({ amountCents: 0, limitedBy: "min_purchase" });

      // Acima do teto global de 30% -> cortado em 30%
      const repeatCapped = computePurchaseCommission({
        ...base,
        amountCents: 10000,
        mode: "cpa",
        rateBps: 5000,
        isFirstPurchase: false,
      });
      expect(repeatCapped).toMatchObject({ amountCents: 3000, limitedBy: "max_pct" });
    });

    it("pacote de R$ 1 de teste em modo % nunca gera comissão e % acima do teto é cortado", () => {
      const low = computePurchaseCommission({ ...base, amountCents: 100, mode: "percent", rateBps: 1000 });
      expect(low.amountCents).toBe(0);
      expect(
        computePurchaseCommission({ ...base, amountCents: 10000, mode: "percent", rateBps: 5000 })
      ).toMatchObject({ amountCents: 3000, limitedBy: "max_pct" });
      expect(
        computePurchaseCommission({ ...base, amountCents: 10000, mode: "none", rateBps: 5000 }).amountCents
      ).toBe(0);
    });

    it("revshare desconta o que já foi pago por recarga em modo % e nunca fica negativo", () => {
      expect(computeRevshareCommission({ netLossCents: 100000, revshareBps: 4000, alreadyEarnedCents: 10000 }))
        .toEqual({ grossCents: 40000, amountCents: 30000 });
      expect(computeRevshareCommission({ netLossCents: 10000, revshareBps: 4000, alreadyEarnedCents: 9000 }))
        .toEqual({ grossCents: 4000, amountCents: 0 });
    });

    it("integração E2E: (a) 1ª compra de R$ 20,00 paga exatos R$ 10,00 de CPA; (b) 2ª compra paga R$ 0,00 de CPA e gera apenas Revshare", async () => {
      // Pacote de R$ 20,00 próprio deste teste: reaproveitar um pacote de outro teste que roda em
      // paralelo deixava o teste instável (o outro apaga os pagamentos do pacote dele ao terminar).
      const ins = await pool.query(
        `INSERT INTO bid_packages (name, price_cents, paid_tokens, bonus_tokens, active, sort_order)
         VALUES ($1, 2000, 20, 0, TRUE, 99) RETURNING id`,
        [`Inicial Teste 20 ${crypto.randomBytes(3).toString("hex")}`]
      );
      const pkg20Id = String(ins.rows[0].id);
      const createdTempPkg = true;

      try {
        const aff = await createUser();
        // Afiliado CPA com commission_bps = 0 (somente R$ 10 na 1ª) + 30% de Revshare (3000 bps)
        await makeAffiliate(aff.id, "cpa", 3000, 0);
        const player = await createUser({ referredBy: aff.id });

        // (a) 1ª compra de R$ 20,00 -> deve creditar exatos R$ 10,00 (1000 centavos), mesmo com teto global 30%
        const p1 = await createPackagePixPayment(player.id, pkg20Id);
        expect(p1.amountCents).toBe(2000);
        await confirmPaymentPaid(p1.id);

        const c1 = await pool.query(
          `SELECT amount_cents, kind, status FROM referral_commissions WHERE payment_id = $1`,
          [p1.id]
        );
        expect(c1.rowCount).toBe(1);
        expect(Number(c1.rows[0].amount_cents)).toBe(1000); // Exatos R$ 10,00
        expect(c1.rows[0].kind).toBe("affiliate");

        // (b) 2ª compra do MESMO cliente (R$ 20,00) -> R$ 0,00 de CPA
        const p2 = await createPackagePixPayment(player.id, pkg20Id);
        await confirmPaymentPaid(p2.id);

        const c2 = await pool.query(
          `SELECT amount_cents FROM referral_commissions WHERE payment_id = $1`,
          [p2.id]
        );
        expect(c2.rowCount).toBe(0); // R$ 0,00 de CPA na 2ª recarga

        // Quando o cliente consome todos os lances, o afiliado ganha apenas o Revshare (30% sobre a 2ª compra = R$ 6,00),
        // sem abater os R$ 10,00 garantidos da 1ª recarga!
        await spendAll(player.id);
        const rev = await withTransaction((cl) => settleRevshareForUser(player.id, cl));
        expect(rev).not.toBeNull();
        expect(rev!.spentCents).toBe(2000);
        expect(rev!.commissionCents).toBe(600); // 30% de R$ 20,00 = R$ 6,00 de revshare na 2ª compra

        // Cadastra também um 2º convidado que só criou conta (sem recarga) para testar a aba Pessoas Convidadas
        const leadOnly = await createUser({ referredBy: aff.id });

        // Confere também o resumo e a lista de convidados (LGPD) em /api/affiliate/me
        const dash = await request(app).get("/api/affiliate/me").set("Cookie", aff.cookie);
        expect(dash.status).toBe(200);
        const p20Earn = dash.body.affiliate.packageEarnings.find(
          (x: { priceCents: number }) => x.priceCents === 2000
        );
        expect(p20Earn).toMatchObject({
          firstPurchaseCents: 1000,
          repeatPurchaseCents: 0,
        });

        const invited: Array<{
          id: string;
          shortName: string;
          stage: string;
          paidPurchasesCount: number;
          purchaseCommissionCents: number;
          revshareCommissionCents: number;
        }> = dash.body.affiliate.invitedUsers;
        expect(invited.length).toBe(2);

        const rowLead = invited.find((u) => u.id === leadOnly.id);
        expect(rowLead).toMatchObject({
          stage: "registered",
          paidPurchasesCount: 0,
          purchaseCommissionCents: 0,
          revshareCommissionCents: 0,
        });

        const rowPaid = invited.find((u) => u.id === player.id);
        expect(rowPaid).toMatchObject({
          stage: "recurring",
          paidPurchasesCount: 2,
          purchaseCommissionCents: 1000,
          revshareCommissionCents: 600,
        });

        // Garante proteção LGPD: nem e-mail, nem CPF, nem telefone vazam na listagem de indicados
        const rawInvitedJson = JSON.stringify(invited);
        expect(rawInvitedJson).not.toContain("@test.local");
        expect(rawInvitedJson).not.toContain("11999990000");
      } finally {
        if (createdTempPkg) {
          await pool.query(`DELETE FROM bid_packages WHERE id = $1`, [pkg20Id]);
        }
      }
    });
  });

  describe("admin vincula o afiliado que trouxe o usuário", () => {
    it("só admin, só para afiliado ativo, sem auto-indicação nem ciclo", async () => {
      const admin = await createUser({ role: "admin" });
      const user = await createUser();
      const aff = await createUser();
      const notAff = await createUser();
      await makeAffiliate(aff.id, "percent", 0);

      const asUser = await request(app)
        .patch(`/api/admin/users/${user.id}/referrer`)
        .set("Cookie", user.cookie)
        .send({ referrerUserId: aff.id });
      expect(asUser.status).toBe(403);

      const toNonAffiliate = await request(app)
        .patch(`/api/admin/users/${user.id}/referrer`)
        .set("Cookie", admin.cookie)
        .send({ referrerUserId: notAff.id });
      expect(toNonAffiliate.status).toBe(400);

      const self = await request(app)
        .patch(`/api/admin/users/${aff.id}/referrer`)
        .set("Cookie", admin.cookie)
        .send({ referrerUserId: aff.id });
      expect(self.status).toBe(400);

      // aff foi indicado por "user": "user" não pode passar a ser indicado por aff.
      await pool.query(`UPDATE users SET referred_by_user_id = $1, referred_at = NOW() WHERE id = $2`, [user.id, aff.id]);
      const cycle = await request(app)
        .patch(`/api/admin/users/${user.id}/referrer`)
        .set("Cookie", admin.cookie)
        .send({ referrerUserId: aff.id });
      expect(cycle.status).toBe(400);
    });

    it("compras feitas antes do vínculo não geram comissão nem revshare para o novo afiliado", async () => {
      const admin = await createUser({ role: "admin" });
      const aff = await createUser();
      await makeAffiliate(aff.id, "percent", 4000, 1000);
      const player = await createUser();
      const old = await buyPackage(player.id);

      const res = await request(app)
        .patch(`/api/admin/users/${player.id}/referrer`)
        .set("Cookie", admin.cookie)
        .send({ referrerUserId: aff.id });
      expect(res.status).toBe(200);

      const audit = await pool.query(
        `SELECT 1 FROM audit_logs WHERE action = 'user.referrer_set' AND target_id = $1`,
        [player.id]
      );
      expect(audit.rowCount).toBe(1);

      await spendAll(player.id);
      const r = await withTransaction((c) => settleRevshareForUser(player.id, c));
      expect(r?.commissionCents ?? 0).toBe(0);
      const comm = await pool.query(
        `SELECT 1 FROM referral_commissions WHERE beneficiary_user_id = $1`,
        [aff.id]
      );
      expect(comm.rowCount).toBe(0);
      expect(old.id).toBeTruthy();

      const list = await request(app).get("/api/admin/users").set("Cookie", admin.cookie);
      const row = list.body.users.find((u: { id: string }) => u.id === player.id);
      expect(row.referredBy.userId).toBe(aff.id);
    });
  });

  describe("gerente não define quanto o subafiliado ganha", () => {
    it("recusa campos de taxa e cria o membro sem comissão até o admin configurar", async () => {
      const manager = await createUser();
      await makeAffiliate(manager.id, "percent", 0, 2000);
      await pool.query(`UPDATE affiliates SET is_manager = TRUE WHERE user_id = $1`, [manager.id]);
      const member = await createUser();
      const memberEmail = (await pool.query(`SELECT email FROM users WHERE id = $1`, [member.id])).rows[0].email;
      const code = `sub${crypto.randomBytes(4).toString("hex")}`;

      const withRate = await request(app)
        .post("/api/affiliate/team")
        .set("Cookie", manager.cookie)
        .send({ email: memberEmail, code, commissionBps: 5000 });
      expect(withRate.status).toBe(400);

      const ok = await request(app)
        .post("/api/affiliate/team")
        .set("Cookie", manager.cookie)
        .send({ email: memberEmail, code });
      expect(ok.status).toBe(201);
      const row = await pool.query(
        `SELECT purchase_mode, commission_bps, revshare_bps FROM affiliates WHERE user_id = $1`,
        [member.id]
      );
      expect(row.rows[0]).toMatchObject({ purchase_mode: "none", commission_bps: 0, revshare_bps: 0 });
    });
  });

  describe("cadastro", () => {
    it("cadastro sem código de indicação funciona (regressão do erro 500)", async () => {
      const suffix = crypto.randomBytes(5).toString("hex");
      const email = `reg_${suffix}@test.local`;
      const res = await request(app).post("/api/auth/register").send({
        name: `Cadastro ${suffix}`,
        email,
        phone: "11999990000",
        cpf: generateTestCpf(),
        password: "Test@12345",
        acceptTerms: true,
      });
      const created = await pool.query(`SELECT id FROM users WHERE email = $1`, [email]);
      if (created.rowCount) userIds.push(String(created.rows[0].id));
      expect(res.status).toBe(201);
    });
  });

  // ------------------------------------------------------------------ Saques
  describe("saques com mínimo configurável e comprovante", () => {
    async function availableCommission(beneficiaryId: string, cents: number) {
      const buyer = await createUser();
      const pay = await buyPackage(buyer.id);
      await pool.query(
        `INSERT INTO referral_commissions (beneficiary_user_id, referred_user_id, payment_id, kind,
                                           rate_bps, amount_cents, status, releases_at)
         VALUES ($1, $2, $3, 'affiliate', 1000, $4, 'available', NOW())
         ON CONFLICT (payment_id) DO UPDATE SET beneficiary_user_id = EXCLUDED.beneficiary_user_id,
           amount_cents = EXCLUDED.amount_cents, status = 'available'`,
        [beneficiaryId, buyer.id, pay.id, cents]
      );
    }

    it("respeita o saque mínimo definido pelo admin", async () => {
      const { payout_min_cents: min } = await getPlatformSettings();
      const aff = await createUser();
      await makeAffiliate(aff.id, "percent", 0);
      await availableCommission(aff.id, min - 1);
      const low = await request(app)
        .post("/api/affiliate/payout")
        .set("Cookie", aff.cookie)
        .send({ pixKey: "aff@exemplo.com", idempotencyKey: crypto.randomUUID() });
      expect(low.status).toBe(400);
      expect(low.body.error).toContain("mínimo");

      const dash = await request(app).get("/api/affiliate/me").set("Cookie", aff.cookie);
      expect(dash.body.affiliate.payoutMinCents).toBe(min);
    });

    it("admin paga por fora, anexa comprovante e o afiliado consegue ver", async () => {
      const admin = await createUser({ role: "admin" });
      const aff = await createUser();
      await makeAffiliate(aff.id, "percent", 0);
      await availableCommission(aff.id, 5000);
      const reqPay = await request(app)
        .post("/api/affiliate/payout")
        .set("Cookie", aff.cookie)
        .send({ pixKey: "aff@exemplo.com", idempotencyKey: crypto.randomUUID() });
      expect(reqPay.status).toBe(200);
      const red = await pool.query(
        `SELECT id FROM referral_redemptions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [aff.id]
      );
      const redemptionId = String(red.rows[0].id);

      // Admin vê quem pediu, a chave e o valor
      const list = await request(app).get("/api/admin/payouts").set("Cookie", admin.cookie);
      const row = list.body.payouts.find((x: { id: string }) => x.id === redemptionId);
      expect(row).toMatchObject({ pixKey: "aff@exemplo.com", amountCents: 5000, status: "pending" });

      const noReceipt = await request(app)
        .post(`/api/admin/payouts/${redemptionId}`)
        .set("Cookie", admin.cookie)
        .send({ action: "mark_paid" });
      expect(noReceipt.status).toBe(400);

      const up = await presignAndUpload(admin.cookie, {
        purpose: "payout_receipt",
        contentType: "application/pdf",
        sizeBytes: 2000,
        refId: redemptionId,
      });
      await request(app).post(`/api/uploads/${up.uploadId}/complete`).set("Cookie", admin.cookie);

      const notVerified = await request(app)
        .post(`/api/admin/payouts/${redemptionId}`)
        .set("Cookie", admin.cookie)
        .send({ action: "mark_paid", receiptUploadId: up.uploadId });
      expect(notVerified.status).toBe(409);

      await request(app).get(`/api/admin/payouts/${redemptionId}/verify`).set("Cookie", admin.cookie);
      const paid = await request(app)
        .post(`/api/admin/payouts/${redemptionId}`)
        .set("Cookie", admin.cookie)
        .send({ action: "mark_paid", receiptUploadId: up.uploadId });
      expect(paid.status).toBe(200);

      const again = await request(app)
        .post(`/api/admin/payouts/${redemptionId}`)
        .set("Cookie", admin.cookie)
        .send({ action: "mark_paid", receiptUploadId: up.uploadId });
      expect(again.status).toBe(409);

      const receipt = await request(app).get(`/api/me/payouts/${redemptionId}/receipt`).set("Cookie", aff.cookie);
      expect(receipt.status).toBe(200);
      expect(receipt.body.url).toContain(`private/${up.key}`);

      const stranger = await createUser();
      const denied = await request(app).get(`/api/me/payouts/${redemptionId}/receipt`).set("Cookie", stranger.cookie);
      expect(denied.status).toBe(404);
    });
  });

  describe("Avaliação registrada pelo atendimento", () => {
    it("publica no nome do dono da entrega, exige consentimento e bloqueia duplicada", async () => {
      const admin = await createUser({ role: "admin" });
      const customer = await createUser();
      const { shipmentId } = await createShipment(customer.id);

      const noConsent = await request(app)
        .post("/api/admin/reviews")
        .set("Cookie", admin.cookie)
        .send({ shipmentId, rating: 5, comment: "Chegou certinho, amei!" });
      expect(noConsent.status).toBe(400);

      const notAdmin = await request(app)
        .post("/api/admin/reviews")
        .set("Cookie", customer.cookie)
        .send({ shipmentId, rating: 5, comment: "Chegou certinho, amei!", customerConsent: true });
      expect(notAdmin.status).toBe(403);

      const ok = await request(app)
        .post("/api/admin/reviews")
        .set("Cookie", admin.cookie)
        .send({ shipmentId, rating: 4, comment: "Chegou certinho, amei!", customerConsent: true });
      expect(ok.status).toBe(201);

      const row = await pool.query(
        `SELECT user_id, status, source, created_by FROM reviews WHERE id = $1`,
        [ok.body.id]
      );
      expect(String(row.rows[0].user_id)).toBe(customer.id);
      expect(row.rows[0].status).toBe("approved");
      expect(row.rows[0].source).toBe("support");
      expect(String(row.rows[0].created_by)).toBe(admin.id);

      const pub = await request(app).get("/api/reviews");
      expect(pub.body.reviews.some((r: { id: string }) => r.id === ok.body.id)).toBe(true);
      expect(JSON.stringify(pub.body)).not.toContain("support");

      const dup = await request(app)
        .post("/api/admin/reviews")
        .set("Cookie", admin.cookie)
        .send({ shipmentId, rating: 5, comment: "Outra avaliação aqui", customerConsent: true });
      expect(dup.status).toBe(409);

      const del = await request(app).delete(`/api/admin/reviews/${ok.body.id}`).set("Cookie", admin.cookie);
      expect(del.status).toBe(200);
      const gone = await pool.query(`SELECT 1 FROM reviews WHERE id = $1`, [ok.body.id]);
      expect(gone.rowCount).toBe(0);
      const audit = await pool.query(
        `SELECT 1 FROM audit_logs WHERE action = 'review.deleted' AND target_id = $1`,
        [ok.body.id]
      );
      expect(audit.rowCount).toBe(1);
    });

    it("recusa entrega que ainda não foi enviada", async () => {
      const admin = await createUser({ role: "admin" });
      const customer = await createUser();
      const { shipmentId } = await createShipment(customer.id);
      await pool.query(`UPDATE shipments SET status = 'preparing' WHERE id = $1`, [shipmentId]);
      const res = await request(app)
        .post("/api/admin/reviews")
        .set("Cookie", admin.cookie)
        .send({ shipmentId, rating: 5, comment: "Ainda nem chegou", customerConsent: true });
      expect(res.status).toBe(409);
    });
  });
});
