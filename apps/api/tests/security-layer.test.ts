import crypto from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { matchTotpCounter, generateTotpCode, generateTotpSecret } from "../src/core/totp.js";
import { pool } from "../src/db/pool.js";
import { createSession, hashPassword, hashSessionToken, sessionMaxAgeFor } from "../src/services/auth.service.js";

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
 * Camada de segurança: o cliente não vê o intermediário de pagamento, a sessão do admin é curta,
 * troca de senha derruba os outros aparelhos e o painel exige a verificação em duas etapas.
 */
describe("Segurança: respostas enxutas, sessões e admin", () => {
  const app = createApp(createDefaultContainer());
  const userIds: string[] = [];
  const PASSWORD = "Seguranca@123";

  async function user(role: "user" | "admin" = "user") {
    const s = crypto.randomBytes(5).toString("hex");
    const email = `sec_${s}@test.local`;
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role, cpf_verified, referral_code)
       VALUES ($1, $2, $3, '11999990000', $4, 'SP', $5, $6, TRUE, $2) RETURNING id`,
      [`Sec ${s}`, `sec_${s}`, email, testCpf(), await hashPassword(PASSWORD), role]
    );
    const id = String(r.rows[0].id);
    userIds.push(id);
    const token = await createSession(id, sessionMaxAgeFor(role));
    return { id, email, token, cookie: `${config.sessionCookieName}=${token}` };
  }

  afterAll(async () => {
    await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [userIds]);
    for (const id of userIds) {
      await pool
        .query(`DELETE FROM users WHERE id = $1`, [id])
        .catch(() => pool.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [id]));
    }
    await pool.end();
  });

  it("o cliente nunca recebe o nome do intermediário nem o código da cobrança nele; o admin recebe", async () => {
    const buyer = await user();
    const admin = await user("admin");
    const pay = await pool.query(
      `INSERT INTO payments (pix_qr_code, pix_copy_paste, expires_at, external_id, user_id, kind, provider,
                             status, amount_cents, paid_tokens, bonus_tokens)
       VALUES ('q', 'c', NOW() + INTERVAL '30 minutes', $2, $1, 'token_package', 'veno', 'pending', 2000, 20, 0)
       RETURNING id`,
      [buyer.id, `ext-${crypto.randomBytes(6).toString("hex")}`]
    );
    const paymentId = String(pay.rows[0].id);

    const own = await request(app).get(`/api/payments/${paymentId}`).set("Cookie", buyer.cookie);
    expect(own.status).toBe(200);
    expect(own.body.payment.id).toBe(paymentId);
    expect(own.body.payment).not.toHaveProperty("provider");
    expect(own.body.payment).not.toHaveProperty("externalId");
    expect(JSON.stringify(own.body)).not.toMatch(/veno/i);

    const list = await request(app).get(`/api/me/payments`).set("Cookie", buyer.cookie);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toMatch(/veno/i);
    expect(list.body.payments[0]).not.toHaveProperty("externalId");

    const asAdmin = await request(app).get(`/api/payments/${paymentId}`).set("Cookie", admin.cookie);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.payment.provider).toBe("veno");
  });

  it("trocar a senha exige a atual, derruba os outros aparelhos e mantém este", async () => {
    const u = await user();
    const other = await createSession(u.id);
    const otherCookie = `${config.sessionCookieName}=${other}`;

    const wrong = await request(app)
      .post("/api/auth/password")
      .set("Cookie", u.cookie)
      .send({ currentPassword: "errada-123", newPassword: "NovaSenha@456" });
    expect(wrong.status).toBe(400);

    const short = await request(app)
      .post("/api/auth/password")
      .set("Cookie", u.cookie)
      .send({ currentPassword: PASSWORD, newPassword: "curta" });
    expect(short.status).toBe(400);

    const ok = await request(app)
      .post("/api/auth/password")
      .set("Cookie", u.cookie)
      .send({ currentPassword: PASSWORD, newPassword: "NovaSenha@456" });
    expect(ok.status).toBe(200);

    expect((await request(app).get("/api/auth/me").set("Cookie", u.cookie)).body.user?.id).toBe(u.id);
    expect((await request(app).get("/api/auth/me").set("Cookie", otherCookie)).body.user).toBeNull();

    const login = await request(app).post("/api/auth/login").send({ email: u.email, password: "NovaSenha@456" });
    expect(login.status).toBe(200);
  });

  it("sessão de admin cai depois de 12h de vida ou 30 min parada; a de cliente não", async () => {
    const admin = await user("admin");
    const idle = await createSession(admin.id, sessionMaxAgeFor("admin"));
    const old = await createSession(admin.id, sessionMaxAgeFor("admin"));
    const hash = hashSessionToken;
    await pool.query(`UPDATE sessions SET last_seen_at = NOW() - INTERVAL '31 minutes' WHERE user_id = $1 AND token_hash = $2`, [
      admin.id,
      hash(idle),
    ]);
    await pool.query(
      `UPDATE sessions SET created_at = NOW() - INTERVAL '13 hours' WHERE user_id = $1 AND token_hash = $2`,
      [admin.id, hash(old)]
    );
    const me = (t: string) => request(app).get("/api/auth/me").set("Cookie", `${config.sessionCookieName}=${t}`);
    expect((await me(admin.token)).body.user?.id).toBe(admin.id);
    expect((await me(idle)).body.user).toBeNull();
    expect((await me(old)).body.user).toBeNull();

    const client = await user();
    await pool.query(`UPDATE sessions SET last_seen_at = NOW() - INTERVAL '3 days' WHERE user_id = $1`, [client.id]);
    expect((await me(client.token)).body.user?.id).toBe(client.id);
    expect(sessionMaxAgeFor("admin")).toBeLessThan(sessionMaxAgeFor("user"));
  });

  it("com a verificação em duas etapas exigida, admin sem ela só acessa a configuração dela", async () => {
    const admin = await user("admin");
    const previous = config.adminRequire2fa;
    (config as { adminRequire2fa: boolean }).adminRequire2fa = true;
    try {
      const blocked = await request(app).get("/api/admin/overview").set("Cookie", admin.cookie);
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe("ADMIN_2FA_REQUIRED");

      const status = await request(app).get("/api/admin/security/2fa").set("Cookie", admin.cookie);
      expect(status.status).toBe(200);
      expect(status.body.required).toBe(true);

      const setup = await request(app).post("/api/admin/security/2fa/setup").set("Cookie", admin.cookie);
      expect(setup.status).toBe(200);
      const enable = await request(app)
        .post("/api/admin/security/2fa/enable")
        .set("Cookie", admin.cookie)
        .send({ password: PASSWORD, code: generateTotpCode(String(setup.body.secret)) });
      expect(enable.status).toBe(200);

      const open = await request(app).get("/api/admin/overview").set("Cookie", admin.cookie);
      expect(open.status).toBe(200);
    } finally {
      (config as { adminRequire2fa: boolean }).adminRequire2fa = previous;
    }
  });

  it("código do autenticador: aceita só a janela de ±30s e diz qual passo bateu", () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    const step = Math.floor(now / 1000 / 30);
    expect(matchTotpCounter(secret, generateTotpCode(secret, now), 1, now)).toBe(step);
    expect(matchTotpCounter(secret, generateTotpCode(secret, now - 30_000), 1, now)).toBe(step - 1);
    expect(matchTotpCounter(secret, generateTotpCode(secret, now - 90_000), 1, now)).toBeNull();
  });

  it("cadastro com senha vazada (aviso do Cloudflare) é recusado com mensagem clara", async () => {
    const s = crypto.randomBytes(5).toString("hex");
    const email = `leak_${s}@test.local`;
    const body = {
      name: `Vazada ${s}`,
      email,
      phone: "11999990000",
      cpf: testCpf(),
      password: "Test@12345",
      acceptTerms: true,
    };
    const leaked = await request(app)
      .post("/api/auth/register")
      .set("Exposed-Credential-Check", "4")
      .send(body);
    expect(leaked.status).toBe(400);
    expect(leaked.body.code).toBe("PASSWORD_LEAKED");
    const none = await pool.query(`SELECT id FROM users WHERE email = $1`, [email]);
    expect(none.rowCount).toBe(0);

    // Só o e-mail vazado (2) não impede o cadastro.
    const ok = await request(app)
      .post("/api/auth/register")
      .set("Exposed-Credential-Check", "2")
      .send(body);
    const created = await pool.query(`SELECT id FROM users WHERE email = $1`, [email]);
    if (created.rowCount) userIds.push(String(created.rows[0].id));
    expect(ok.status).toBe(201);
  });

  it("webhook de intermediário inexistente responde igual a assinatura errada (não revela qual está ativo)", async () => {
    const fake = await request(app).post("/api/webhooks/payments/stripe").send({});
    const mock = await request(app).post("/api/webhooks/payments/mock").set("x-signature", "errada").send({});
    expect(fake.status).toBe(401);
    expect(fake.body).toEqual({ error: "Assinatura inválida" });
    expect(mock.status).toBe(fake.status);
    expect(mock.body).toEqual(fake.body);
  });

  it("saúde pública e configuração pública não citam o intermediário", async () => {
    const health = await request(app).get("/api/health");
    expect(health.status).toBe(200);
    const cfg = await request(app).get("/api/public-config");
    expect(cfg.status).toBe(200);
    expect(cfg.body.turnstileSiteKey ?? null).toBeNull();
    expect(JSON.stringify(cfg.body)).not.toMatch(/veno/i);
  });
});
