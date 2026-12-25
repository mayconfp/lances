import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool } from "../src/db/pool.js";
import { GatewayError, WebhookSignatureError } from "../src/gateways/gateway.interface.js";
import { signMockWebhook } from "../src/gateways/mock.gateway.js";
import { VenoPixGateway, isValidVenoSignature } from "../src/gateways/veno.gateway.js";
import { finalizeExpiredAuctions, placeBid } from "../src/services/auction-engine.service.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import {
  applyChargeStatus,
  confirmPaymentPaid,
  createPackagePixPayment,
} from "../src/services/payment.service.js";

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Pagamentos Veno + correções do code review", () => {
  const container = createDefaultContainer();
  const app = createApp(container);
  let pkg: { id: string; paid: number; bonus: number; price: number };
  const userIds: string[] = [];
  const auctionIds: string[] = [];
  const productIds: string[] = [];

  async function createUser(opts: { paid?: number; bonus?: number; role?: "user" | "admin" } = {}) {
    const suffix = crypto.randomBytes(5).toString("hex");
    const res = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role,
                          paid_tokens, bonus_tokens, cpf_verified, referral_code)
       VALUES ($1,$2,$3,'11999990000',$4,'SP',$5,$6,$7,$8,TRUE,$2)
       RETURNING id, cpf`,
      [
        `Teste ${suffix}`,
        `tp_${suffix}`,
        `tp_${suffix}@test.local`,
        generateTestCpf(),
        await hashPassword("Test@12345"),
        opts.role || "user",
        opts.paid ?? 0,
        opts.bonus ?? 0,
      ]
    );
    const id = String(res.rows[0].id);
    userIds.push(id);
    const cookie = `${config.sessionCookieName}=${await createSession(id)}`;
    return { id, cpf: String(res.rows[0].cpf), cookie };
  }

  async function tokens(userId: string) {
    const r = await pool.query(
      `SELECT paid_tokens, bonus_tokens, is_blocked FROM users WHERE id = $1`,
      [userId]
    );
    return {
      paid: Number(r.rows[0].paid_tokens),
      bonus: Number(r.rows[0].bonus_tokens),
      blocked: Boolean(r.rows[0].is_blocked),
    };
  }

  async function paidPackage(userId: string) {
    const p = await createPackagePixPayment(userId, pkg.id);
    await confirmPaymentPaid(p.id);
    return p;
  }

  async function createProduct(stock: number, alwaysOn: boolean) {
    const suffix = crypto.randomBytes(5).toString("hex");
    const r = await pool.query(
      `INSERT INTO products (name, slug, description, retail_price_cents, stock, always_on)
       VALUES ($1, $2, 'teste', 100, $3, $4) RETURNING id`,
      [`Produto ${suffix}`, `produto-${suffix}`, stock, alwaysOn]
    );
    const id = String(r.rows[0].id);
    productIds.push(id);
    return id;
  }

  async function createLiveAuction(productId: string) {
    const r = await pool.query(
      `INSERT INTO auctions (product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
                             timer_seconds, time_tbd, starts_at, ends_at, target_revenue_cents)
       VALUES ($1, 'live', 0, 1, 1, 15, FALSE, NOW(), NOW() + INTERVAL '60 seconds', 100)
       RETURNING id`,
      [productId]
    );
    const id = String(r.rows[0].id);
    auctionIds.push(id);
    return id;
  }

  async function expire(auctionId: string) {
    await pool.query(`UPDATE auctions SET ends_at = NOW() - INTERVAL '10 seconds' WHERE id = $1`, [
      auctionId,
    ]);
  }

  /** Comissão liberada de R$ X para `beneficiaryId` (com um pagamento real por trás). */
  async function grantAvailableCommission(beneficiaryId: string, cents: number, kind: string) {
    const buyer = await createUser();
    const pay = await paidPackage(buyer.id);
    await pool.query(
      `INSERT INTO referral_commissions (beneficiary_user_id, referred_user_id, payment_id, kind,
                                         rate_bps, amount_cents, status, releases_at)
       VALUES ($1, $2, $3, $4, 1000, $5, 'available', NOW())
       ON CONFLICT (payment_id) DO UPDATE SET beneficiary_user_id = EXCLUDED.beneficiary_user_id,
         amount_cents = EXCLUDED.amount_cents, status = 'available', kind = EXCLUDED.kind`,
      [beneficiaryId, buyer.id, pay.id, kind, cents]
    );
  }

  beforeAll(async () => {
    const r = await pool.query(
      `SELECT id, paid_tokens, bonus_tokens, price_cents FROM bid_packages
       WHERE active = TRUE AND bonus_tokens > 0 ORDER BY sort_order ASC LIMIT 1`
    );
    pkg = {
      id: String(r.rows[0].id),
      paid: Number(r.rows[0].paid_tokens),
      bonus: Number(r.rows[0].bonus_tokens),
      price: Number(r.rows[0].price_cents),
    };
  });

  beforeEach(() => {
    container.rateLimiter.reset();
  });

  afterAll(async () => {
    if (auctionIds.length) {
      await pool.query(`DELETE FROM auctions WHERE id = ANY($1::uuid[])`, [auctionIds]);
    }
    if (productIds.length) {
      await pool.query(`DELETE FROM auctions WHERE product_id = ANY($1::uuid[])`, [productIds]);
      await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [productIds]);
    }
    if (userIds.length) {
      await pool.query(`DELETE FROM shipments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM referral_commissions WHERE beneficiary_user_id = ANY($1::uuid[]) OR referred_user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM bids WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
    }
    await pool.end();
  });

  // ------------------------------------------------------------------ Veno
  describe("adaptador Veno (servidor falso, nada vai para a Veno real)", () => {
    let server: http.Server;
    let baseUrl = "";
    const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: any }[] = [];
    let nextResponse: { body: unknown; headers?: Record<string, string>; status?: number } = {
      body: { ok: true },
    };

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : null });
          res.writeHead(nextResponse.status || 200, { "Content-Type": "application/json", ...(nextResponse.headers || {}) });
          res.end(JSON.stringify(nextResponse.body));
        });
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await new Promise<void>((r) => server.close(() => r()));
    });

    const gateway = () =>
      new VenoPixGateway({
        baseUrl,
        clientId: "np_test",
        clientSecret: "sk_test",
        webhookSecret: "whsec_test",
        webhookUrl: "https://example.test/api/webhooks/payments/veno",
        timeoutMs: 5000,
      });

    it("cria Cash In em reais, com credenciais nos cabeçalhos, e monta o QR em data-URI", async () => {
      nextResponse = {
        body: {
          ok: true, status: "pending", amount: 19.9, request_number: "veo_abc",
          transaction_id: "tx_1", copyPaste: "000201XYZ", qr_url: "https://venopagments.com/qr",
          qr_img: "iVBORw0KGgo", checkout_url: "", expire_minutes: 30,
        },
      };
      const out = await gateway().createPixCharge({
        paymentId: "p1", amountCents: 1990, description: "Pacote", expiresInSeconds: 900,
        customer: { id: "u", name: "Fulano", email: "f@x.com", cpf: "123.456.789-09", phone: "(11) 99999-0000" },
      });
      const call = seen.at(-1)!;
      expect(call.method).toBe("POST");
      expect(call.url).toBe("/api/cashin");
      expect(call.headers["x-client-id"]).toBe("np_test");
      expect(call.headers["x-client-secret"]).toBe("sk_test");
      expect(call.body).toMatchObject({ amount: 19.9, document: "12345678909", phone: "11999990000" });
      expect(call.body.webhook_url).toContain("/api/webhooks/payments/veno");
      expect(out.externalId).toBe("veo_abc");
      expect(out.pixQrCode).toBe("data:image/png;base64,iVBORw0KGgo");
      expect(out.pixCopyPaste).toBe("000201XYZ");
    });

    it("decide pelo campo ok (HTTP 200 com ok:false é erro) e lê X-App-Error-Code", async () => {
      nextResponse = {
        body: { ok: false, error: "Valor máximo para PIX é de R$ 5.000,00" },
        headers: { "X-App-Error-Code": "400" },
      };
      const err = await gateway()
        .createPixCharge({
          paymentId: "p2", amountCents: 999999, description: "x", expiresInSeconds: 900,
          customer: { id: "u", name: "F", email: "f@x.com", cpf: "12345678909", phone: "11999990000" },
        })
        .catch((e) => e);
      expect(err).toBeInstanceOf(GatewayError);
      expect(err.code).toBe(400);
      expect(err.transient).toBe(false);
      expect(err.message).toContain("Valor máximo");

      nextResponse = { body: { ok: false, error: "Muitas requisições." }, status: 429 };
      const rl = await gateway().getChargeStatus("veo_x").catch((e) => e);
      expect(rl.code).toBe(429);
      expect(rl.transient).toBe(true);
    });

    it("'Falha ao gerar PIX' (HTTP 200 + código 502) é recusa desta cobrança, não queda do gateway", async () => {
      const charge = () =>
        gateway()
          .createPixCharge({
            paymentId: crypto.randomUUID(),
            amountCents: 100,
            description: "Teste",
            expiresInSeconds: 900,
            customer: { id: "u", name: "F", email: "f@x.com", cpf: "11144477735", phone: "11999990000" },
          })
          .catch((e) => e);

      nextResponse = { body: { ok: false, error: "Falha ao gerar PIX" }, headers: { "X-App-Error-Code": "502" } };
      const rejected = await charge();
      expect(rejected).toBeInstanceOf(GatewayError);
      expect(rejected.code).toBe(502);
      expect(rejected.perRequest).toBe(true);

      // Queda de verdade (HTTP 5xx) continua derrubando o gateway
      nextResponse = { body: { ok: false, error: "Bad gateway" }, status: 502 };
      const down = await charge();
      expect(down.perRequest).toBe(false);
      expect(down.transient).toBe(true);
    });

    it("mapeia os 7 status do Cash In; status desconhecido é NÃO pago", async () => {
      const cases: [string, string][] = [
        ["pending", "pending"], ["confirmed", "paid"], ["expired", "expired"], ["canceled", "canceled"],
        ["contested", "contested"], ["chargedback", "chargedback"], ["refunded", "refunded"], ["novo_status", "unknown"],
      ];
      for (const [raw, expected] of cases) {
        nextResponse = { body: { ok: true, type: "cashin", status: raw, amount: 10, fee: 0.5, request_number: "veo_s" } };
        const st = await gateway().getChargeStatus("veo_s");
        expect(st.status).toBe(expected);
        expect(st.amountCents).toBe(1000);
      }
      expect(seen.at(-1)!.url).toBe("/api/consult-transaction?request_number=veo_s");
    });

    it("Cash Out envia Idempotency-Key (cabeçalho e corpo) e marca replay", async () => {
      nextResponse = { body: { ok: true, e2e: "WD_1", fee: 2.5, status: "pending", auto: true, idempotent: true } };
      const out = await gateway().sendPixPayout({
        idempotencyKey: "payout-1-1", amountCents: 2500, name: "F", document: "12345678909",
        pixKey: "f@x.com", pixType: "EMAIL", description: "x",
      });
      const call = seen.at(-1)!;
      expect(call.url).toBe("/api/cashout");
      expect(call.headers["idempotency-key"]).toBe("payout-1-1");
      expect(call.body).toMatchObject({ amount: 25, pix_type: "EMAIL", idempotency_key: "payout-1-1" });
      expect(out).toMatchObject({ externalId: "WD_1", status: "pending", feeCents: 250, replayed: true });
    });

    it("confere a assinatura X-Veno-Signature sobre o corpo bruto e recusa assinatura errada ou velha", async () => {
      const raw = Buffer.from('{"type":"cashin","status":"confirmed","amount":300.00,"request_number":"veo_1"}');
      const t = Math.floor(Date.now() / 1000);
      const v1 = crypto.createHmac("sha256", "whsec_test").update(`${t}.${raw.toString()}`).digest("hex");
      expect(isValidVenoSignature(`t=${t},v1=${v1}`, raw, "whsec_test")).toBe(true);
      expect(isValidVenoSignature(`t=${t},v1=${v1}`, Buffer.from(raw.toString().replace("300.00", "300")), "whsec_test")).toBe(false);
      expect(isValidVenoSignature(`t=${t - 600},v1=${v1}`, raw, "whsec_test")).toBe(false);
      expect(isValidVenoSignature(undefined, raw, "whsec_test")).toBe(false);

      const ev = await gateway().verifyAndParseWebhook(
        { "x-veno-signature": `t=${t},v1=${v1}` }, raw, JSON.parse(raw.toString())
      );
      expect(ev).toMatchObject({ kind: "cashin", externalId: "veo_1", status: "paid", amountCents: 30000, signatureVerified: true });
      await expect(
        gateway().verifyAndParseWebhook({ "x-veno-signature": "t=1,v1=00" }, raw, {})
      ).rejects.toBeInstanceOf(WebhookSignatureError);
    });
  });

  // ------------------------------------------------------- máquina de estados
  it("pagamento devolvido pelo banco nunca volta a creditar lances (confirmação repetida/admin)", async () => {
    const u = await createUser();
    const p = await paidPackage(u.id);
    await applyChargeStatus(p.id, { status: "refunded" });
    const after = await tokens(u.id);
    expect(after.paid).toBe(0);

    await confirmPaymentPaid(p.id);
    await applyChargeStatus(p.id, { status: "paid" });
    expect((await tokens(u.id)).paid).toBe(0);
    const row = await pool.query(`SELECT status FROM payments WHERE id = $1`, [p.id]);
    expect(row.rows[0].status).toBe("refunded");
  });

  it("valor pago divergente não credita o pacote", async () => {
    const u = await createUser();
    const p = await createPackagePixPayment(u.id, pkg.id);
    await applyChargeStatus(p.id, { status: "paid", amountCents: 100 });
    expect((await tokens(u.id)).paid).toBe(0);
    const row = await pool.query(`SELECT status FROM payments WHERE id = $1`, [p.id]);
    expect(row.rows[0].status).toBe("pending");
  });

  it("cobrança expirada que confirma depois é creditada uma única vez", async () => {
    const u = await createUser();
    const p = await createPackagePixPayment(u.id, pkg.id);
    await applyChargeStatus(p.id, { status: "expired" });
    await Promise.all([
      applyChargeStatus(p.id, { status: "paid", amountCents: pkg.price }),
      applyChargeStatus(p.id, { status: "paid", amountCents: pkg.price }),
    ]);
    expect((await tokens(u.id)).paid).toBe(pkg.paid);
  });

  it("MED: contested bloqueia a conta; chargeback retira os lances não usados", async () => {
    const u = await createUser();
    const p = await paidPackage(u.id);
    await applyChargeStatus(p.id, { status: "contested" });
    expect((await tokens(u.id)).blocked).toBe(true);

    await applyChargeStatus(p.id, { status: "chargedback" });
    const t = await tokens(u.id);
    expect(t.paid).toBe(0);
    expect(t.bonus).toBe(0);
    const row = await pool.query(`SELECT status FROM payments WHERE id = $1`, [p.id]);
    expect(row.rows[0].status).toBe("chargedback");
  });

  it("MED resolvido (contested → confirmed) volta a valer sem creditar de novo", async () => {
    const u = await createUser();
    const p = await paidPackage(u.id);
    await applyChargeStatus(p.id, { status: "contested" });
    await applyChargeStatus(p.id, { status: "paid" });
    expect((await tokens(u.id)).paid).toBe(pkg.paid);
    const row = await pool.query(`SELECT status, dispute_status FROM payments WHERE id = $1`, [p.id]);
    expect(row.rows[0]).toMatchObject({ status: "paid", dispute_status: "resolved" });
  });

  it("limite mensal conta cobranças PIX pendentes", async () => {
    const u = await createUser();
    await pool.query(`UPDATE users SET monthly_limit_cents = $1 WHERE id = $2`, [pkg.price, u.id]);
    await createPackagePixPayment(u.id, pkg.id);
    await expect(createPackagePixPayment(u.id, pkg.id)).rejects.toThrow(/limite mensal/);
  });

  // --------------------------------------------------------------- webhook
  it("webhook mock sem assinatura → 401; assinado → 200 e credita", async () => {
    const u = await createUser();
    const p = await createPackagePixPayment(u.id, pkg.id);
    const body = JSON.stringify({ externalId: p.externalId, status: "paid" });

    const unsigned = await request(app)
      .post("/api/webhooks/payments/mock")
      .set("Content-Type", "application/json")
      .send(body);
    expect(unsigned.status).toBe(401);
    expect((await tokens(u.id)).paid).toBe(0);

    const signed = await request(app)
      .post("/api/webhooks/payments/mock")
      .set("Content-Type", "application/json")
      .set("X-Mock-Signature", signMockWebhook(body, config.hmacSecret))
      .send(body);
    expect(signed.status).toBe(200);
    for (let i = 0; i < 20 && (await tokens(u.id)).paid === 0; i++) await sleep(50);
    expect((await tokens(u.id)).paid).toBe(pkg.paid);
  });

  it("X-Forwarded-For forjado não burla o limite de cadastro por IP (sem proxy confiável)", async () => {
    // O supertest conecta por loopback, que por padrão é proxy confiável (Next).
    // Aqui simulamos a API exposta sem proxy: TRUST_PROXY=false.
    const previous = config.trustProxy;
    config.trustProxy = false;
    const directApp = createApp(container);
    config.trustProxy = previous;
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await request(directApp)
        .post("/api/auth/register")
        .set("X-Forwarded-For", `10.0.0.${i + 1}`)
        .send({ name: "x" });
      statuses.push(r.status);
    }
    expect(statuses.at(-1)).toBe(429);
  });

  // ------------------------------------------------------------- comissões
  it("comissão não pode ser sacada duas vezes (indicação + afiliado)", async () => {
    const aff = await createUser();
    await pool.query(
      `INSERT INTO affiliates (user_id, code, commission_bps, first_purchase_bps) VALUES ($1, $2, 1000, 1500)`,
      [aff.id, `aff${crypto.randomBytes(4).toString("hex")}`]
    );
    await grantAvailableCommission(aff.id, 5000, "affiliate");

    const first = await request(app)
      .post("/api/me/referral/redeem")
      .set("Cookie", aff.cookie)
      .send({ mode: "pix", pixKey: "aff@exemplo.com", idempotencyKey: crypto.randomUUID() });
    expect(first.status).toBe(200);

    const second = await request(app)
      .post("/api/affiliate/payout")
      .set("Cookie", aff.cookie)
      .send({ pixKey: "aff@exemplo.com", idempotencyKey: crypto.randomUUID() });
    expect(second.status).toBe(400);
  });

  it("dois saques simultâneos de afiliado: só um passa", async () => {
    const aff = await createUser();
    await pool.query(
      `INSERT INTO affiliates (user_id, code, commission_bps, first_purchase_bps) VALUES ($1, $2, 1000, 1500)`,
      [aff.id, `aff${crypto.randomBytes(4).toString("hex")}`]
    );
    await grantAvailableCommission(aff.id, 5000, "affiliate");
    const results = await Promise.all(
      [1, 2].map(() =>
        request(app)
          .post("/api/affiliate/payout")
          .set("Cookie", aff.cookie)
          .send({ pixKey: "aff@exemplo.com", idempotencyKey: crypto.randomUUID() })
      )
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it("admin: saque manual por padrão; com envio pelo gateway ligado exige MED verificado, sai só de pending e não pode ser revertido", async () => {
    const admin = await createUser({ role: "admin" });
    const previousViaGateway = config.payoutViaGateway;
    const u = await createUser();
    await grantAvailableCommission(u.id, 5000, "referral");
    const req1 = await request(app)
      .post("/api/me/referral/redeem")
      .set("Cookie", u.cookie)
      .send({ mode: "pix", pixKey: "user@exemplo.com", idempotencyKey: crypto.randomUUID() });
    expect(req1.status).toBe(200);
    const red = await pool.query(`SELECT id FROM referral_redemptions WHERE user_id = $1`, [u.id]);
    const id = String(red.rows[0].id);

    // Padrão: saque é manual (PIX pelo banco + comprovante); o envio pelo gateway é recusado.
    config.payoutViaGateway = false;
    const manualOnly = await request(app).post(`/api/admin/payouts/${id}`).set("Cookie", admin.cookie).send({ action: "complete" });
    expect(manualOnly.status).toBe(409);
    expect(manualOnly.body.error).toMatch(/manualmente/);

    config.payoutViaGateway = true;
    try {
    const noMed = await request(app).post(`/api/admin/payouts/${id}`).set("Cookie", admin.cookie).send({ action: "complete" });
    expect(noMed.status).toBe(409);

    await request(app).get(`/api/admin/payouts/${id}/verify`).set("Cookie", admin.cookie);
    const ok = await request(app).post(`/api/admin/payouts/${id}`).set("Cookie", admin.cookie).send({ action: "complete" });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("completed");

    const flip = await request(app).post(`/api/admin/payouts/${id}`).set("Cookie", admin.cookie).send({ action: "reject" });
    expect(flip.status).toBe(409);
    const again = await request(app).post(`/api/admin/payouts/${id}`).set("Cookie", admin.cookie).send({ action: "complete" });
    expect(again.status).toBe(409);
    } finally {
      config.payoutViaGateway = previousViaGateway;
    }
  });

  it("gerente não consegue tomar afiliado de outra equipe", async () => {
    const managerA = await createUser();
    const victim = await createUser();
    await pool.query(
      `INSERT INTO affiliates (user_id, code, commission_bps, first_purchase_bps, is_manager)
       VALUES ($1, $2, 2000, 2000, TRUE)`,
      [managerA.id, `mgr${crypto.randomBytes(4).toString("hex")}`]
    );
    const victimCode = `vic${crypto.randomBytes(4).toString("hex")}`;
    await pool.query(
      `INSERT INTO affiliates (user_id, code, commission_bps, first_purchase_bps) VALUES ($1, $2, 1500, 1500)`,
      [victim.id, victimCode]
    );
    const email = (await pool.query(`SELECT email FROM users WHERE id = $1`, [victim.id])).rows[0].email;
    const r = await request(app)
      .post("/api/affiliate/team")
      .set("Cookie", managerA.cookie)
      .send({ email, code: `x${crypto.randomBytes(4).toString("hex")}` });
    expect(r.status).toBe(409);
    const after = await pool.query(`SELECT code, commission_bps, parent_affiliate_id FROM affiliates WHERE user_id = $1`, [victim.id]);
    expect(after.rows[0]).toMatchObject({ code: victimCode, commission_bps: 1500, parent_affiliate_id: null });
  });

  it("autoexclusão só pode ser estendida, nunca encurtada", async () => {
    const u = await createUser();
    const long = await request(app).post("/api/me/self-exclusion").set("Cookie", u.cookie).send({ days: 365 });
    expect(long.status).toBe(200);
    const short = await request(app).post("/api/me/self-exclusion").set("Cookie", u.cookie).send({ days: 30 });
    expect(short.status).toBe(200);
    expect(new Date(short.body.selfExcludedUntil).getTime()).toBe(new Date(long.body.selfExcludedUntil).getTime());
  });

  // --------------------------------------------------------------- leilões
  it("uma disputa com erro no encerramento não trava as outras", async () => {
    const productId = await createProduct(5, false);
    const broken = await createLiveAuction(productId);
    const healthy = await createLiveAuction(productId);
    const a = await createUser({ paid: 5 });
    await placeBid({ auctionId: broken, userId: a.id, idempotencyKey: crypto.randomUUID(), source: "manual" });
    await placeBid({ auctionId: healthy, userId: a.id, idempotencyKey: crypto.randomUUID(), source: "manual" });
    await expire(broken);
    await expire(healthy);

    const fn = `test_fail_${crypto.randomBytes(4).toString("hex")}`;
    // Criar gatilho é coisa do dono do banco (a aplicação não pode): usa a conexão das migrações.
    const owner = new pg.Pool({ connectionString: process.env.MIGRATION_DATABASE_URL || config.databaseUrl, max: 1 });
    await owner.query(`
      CREATE FUNCTION ${fn}() RETURNS trigger AS $$
      BEGIN
        IF NEW.id = '${broken}'::uuid AND NEW.status = 'finished' THEN
          RAISE EXCEPTION 'falha simulada';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE TRIGGER ${fn} BEFORE UPDATE ON auctions FOR EACH ROW EXECUTE FUNCTION ${fn}();
    `);
    try {
      // A ordem do SELECT não é garantida: roda duas vezes para cobrir as duas ordens.
      await finalizeExpiredAuctions();
      await finalizeExpiredAuctions();
    } finally {
      await owner.query(`DROP TRIGGER IF EXISTS ${fn} ON auctions; DROP FUNCTION IF EXISTS ${fn}();`);
      await owner.end();
    }
    const st = await pool.query(`SELECT id, status FROM auctions WHERE id = ANY($1::uuid[])`, [[broken, healthy]]);
    const byId = Object.fromEntries(st.rows.map((r) => [String(r.id), r.status]));
    expect(byId[healthy]).toBe("finished");
    expect(byId[broken]).toBe("live");
  });

  it("arremate baixa o estoque e o leilão fixo para quando o estoque acaba", async () => {
    const productId = await createProduct(2, true);
    const winner = await createUser({ paid: 10 });

    for (const expectedStock of [1, 0]) {
      const live = await pool.query(
        `SELECT id FROM auctions WHERE product_id = $1 AND status IN ('live', 'scheduled') ORDER BY created_at DESC LIMIT 1`,
        [productId]
      );
      const auctionId = live.rowCount ? String(live.rows[0].id) : await createLiveAuction(productId);
      auctionIds.push(auctionId);
      await pool.query(
        `UPDATE auctions SET status = 'live', starts_at = NOW(), ends_at = NOW() + INTERVAL '60 seconds' WHERE id = $1`,
        [auctionId]
      );
      await placeBid({ auctionId, userId: winner.id, idempotencyKey: crypto.randomUUID(), source: "manual" });
      await expire(auctionId);
      await finalizeExpiredAuctions(auctionId);
      const p = await pool.query(`SELECT stock FROM products WHERE id = $1`, [productId]);
      expect(Number(p.rows[0].stock)).toBe(expectedStock);
    }
    const pending = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM auctions WHERE product_id = $1 AND status = 'scheduled'`,
      [productId]
    );
    expect(pending.rows[0].cnt).toBe(0);
  });

  it("chave de idempotência de lance é por usuário (mesma chave, usuários diferentes)", async () => {
    const productId = await createProduct(5, false);
    const auctionId = await createLiveAuction(productId);
    const a = await createUser({ paid: 5 });
    const b = await createUser({ paid: 5 });
    const key = `shared-${crypto.randomBytes(4).toString("hex")}`;
    await placeBid({ auctionId, userId: a.id, idempotencyKey: key, source: "manual" });
    await placeBid({ auctionId, userId: b.id, idempotencyKey: key, source: "manual" });
    const bids = await pool.query(`SELECT COUNT(*)::int AS cnt FROM bids WHERE auction_id = $1`, [auctionId]);
    expect(bids.rows[0].cnt).toBe(2);

    const other = await createLiveAuction(productId);
    await expect(
      placeBid({ auctionId: other, userId: a.id, idempotencyKey: key, source: "manual" })
    ).rejects.toThrow(/outra disputa/);
  });
});
