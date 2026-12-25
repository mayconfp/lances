import crypto from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createProductSchema } from "@lances/shared";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { publicUserKey } from "../src/core/public-id.js";
import { generateTotpCode } from "../src/core/totp.js";
import { pool } from "../src/db/pool.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import { fileSignatureMatches } from "../src/services/media.service.js";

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

describe("Blindagem: dados públicos, arquivos e entradas inválidas", () => {
  const app = createApp(createDefaultContainer());
  const ids = { user: "", product: "", auction: "" };

  afterAll(async () => {
    if (ids.auction) await pool.query(`DELETE FROM auctions WHERE id = $1`, [ids.auction]);
    if (ids.product) await pool.query(`DELETE FROM products WHERE id = $1`, [ids.product]);
    if (ids.user) {
      await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [ids.user]);
      await pool.query(`DELETE FROM users WHERE id = $1`, [ids.user]);
    }
    await pool.end();
  });

  it("disputa pública não expõe ID real nem username (código de indicação) de quem deu lance", async () => {
    const s = crypto.randomBytes(5).toString("hex");
    const u = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role, cpf_verified, referral_code)
       VALUES ('Fulano Teste', $1, $2, '11988887777', $3, 'SP', $4, 'user', TRUE, $1) RETURNING id`,
      [`sec_${s}`, `sec_${s}@test.local`, testCpf(), await hashPassword("Test@12345")]
    );
    ids.user = String(u.rows[0].id);
    const p = await pool.query(
      `INSERT INTO products (name, slug, description, images, retail_price_cents, stock, active)
       VALUES ($1, $1, 'x', '[]', 10000, 1, TRUE) RETURNING id`,
      [`sec-prod-${s}`]
    );
    ids.product = String(p.rows[0].id);
    const a = await pool.query(
      `INSERT INTO auctions (product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens,
                             starts_at, ends_at, last_bidder_id, price_cents, bid_count)
       VALUES ($1, 'live', 15, 1, 1, NOW(), NOW() + INTERVAL '1 hour', $2, 1, 1) RETURNING id`,
      [ids.product, ids.user]
    );
    ids.auction = String(a.rows[0].id);
    await pool.query(
      `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key)
       VALUES ($1, $2, 1, 'paid', 'manual', $3)`,
      [ids.auction, ids.user, crypto.randomUUID()]
    );

    const pub = await request(app).get(`/api/auctions/${ids.auction}`);
    expect(pub.status).toBe(200);
    const raw = JSON.stringify(pub.body);
    expect(raw).not.toContain(ids.user);
    expect(raw).not.toContain(`sec_${s}`);
    expect(pub.body.auction.lastBidderId).toBe(publicUserKey(ids.user));
    expect(pub.body.history[0].username).toBe(publicUserKey(ids.user));

    // A própria pessoa recebe o mesmo código em /api/auth/me para saber que está na frente
    const cookie = `${config.sessionCookieName}=${await createSession(ids.user)}`;
    const me = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(me.body.user.bidderKey).toBe(publicUserKey(ids.user));
  });

  it("ID inválido na URL vira 400 sem detalhes do banco", async () => {
    const r = await request(app).get("/api/auctions/nao-e-um-uuid");
    expect([400, 404]).toContain(r.status);
    expect(JSON.stringify(r.body)).not.toMatch(/syntax|uuid|postgres|pg_/i);
  });

  it("confere a assinatura real do arquivo (não aceita HTML/ZIP disfarçado de imagem ou vídeo)", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom")]);
    const html = Buffer.from("<html><script>alert(1)</script>");
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
    expect(fileSignatureMatches("image/png", png)).toBe(true);
    expect(fileSignatureMatches("image/jpeg", jpg)).toBe(true);
    expect(fileSignatureMatches("video/mp4", mp4)).toBe(true);
    expect(fileSignatureMatches("image/png", html)).toBe(false);
    expect(fileSignatureMatches("image/jpeg", zip)).toBe(false);
    expect(fileSignatureMatches("video/mp4", html)).toBe(false);
    expect(fileSignatureMatches("application/pdf", html)).toBe(false);
  });

  it("imagem de produto só aceita https:// ou arquivo do próprio site", () => {
    const base = { name: "Produto", description: "Descrição", retailPriceCents: 1000 };
    expect(createProductSchema.safeParse({ ...base, images: ["/products/a.webp"] }).success).toBe(true);
    expect(createProductSchema.safeParse({ ...base, images: ["https://cdn.x.com/a.jpg"] }).success).toBe(true);
    for (const bad of ["javascript:alert(1)", "data:text/html,<script>", "http://x.com/a.jpg", "//evil.com/a.jpg"]) {
      expect(createProductSchema.safeParse({ ...base, images: [bad] }).success).toBe(false);
    }
  });

  it("2FA TOTP do admin: configura, valida código, exige no login e desativa com senha + código", async () => {
    const s = crypto.randomBytes(5).toString("hex");
    const email = `adm2fa_${s}@test.local`;
    const password = "Admin2fa@12345";
    const u = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role, cpf_verified, referral_code)
       VALUES ('Admin 2FA', $1, $2, '11988887777', $3, 'SP', $4, 'admin', TRUE, $1) RETURNING id`,
      [`adm2fa_${s}`, email, testCpf(), await hashPassword(password)]
    );
    const adminId = String(u.rows[0].id);
    const cookie = `${config.sessionCookieName}=${await createSession(adminId)}`;

    try {
      const st0 = await request(app).get("/api/admin/security/2fa").set("Cookie", cookie);
      expect(st0.status).toBe(200);
      expect(st0.body.enabled).toBe(false);

      const setup = await request(app).post("/api/admin/security/2fa/setup").set("Cookie", cookie);
      expect(setup.status).toBe(200);
      expect(typeof setup.body.secret).toBe("string");
      expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
      const secret = String(setup.body.secret);

      // Código errado é recusado
      const badEnable = await request(app)
        .post("/api/admin/security/2fa/enable")
        .set("Cookie", cookie)
        .send({ password, code: "000000" === generateTotpCode(secret) ? "111111" : "000000" });
      expect(badEnable.status).toBe(400);

      // Ativa com senha + código válido
      const enableCode = generateTotpCode(secret);
      const okEnable = await request(app)
        .post("/api/admin/security/2fa/enable")
        .set("Cookie", cookie)
        .send({ password, code: enableCode });
      expect(okEnable.status).toBe(200);
      expect(okEnable.body.enabled).toBe(true);

      // Login sem código -> 401 TOTP_REQUIRED
      const loginNoCode = await request(app)
        .post("/api/auth/login")
        .send({ email, password });
      expect(loginNoCode.status).toBe(401);
      expect(loginNoCode.body.code).toBe("TOTP_REQUIRED");

      // Login com código errado -> 401 TOTP_INVALID
      const wrongCode = generateTotpCode(secret) === "999999" ? "888888" : "999999";
      const loginBadCode = await request(app)
        .post("/api/auth/login")
        .send({ email, password, totpCode: wrongCode });
      expect(loginBadCode.status).toBe(401);
      expect(loginBadCode.body.code).toBe("TOTP_INVALID");

      // O mesmo código já usado (na ativação) não vale de novo, nem dentro dos 30s.
      const replay = await request(app)
        .post("/api/auth/login")
        .send({ email, password, totpCode: enableCode });
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe("TOTP_INVALID");

      // Código do passo seguinte (ainda dentro da janela aceita) -> 200 OK
      await pool.query(`UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1`, [adminId]);
      const nextCode = generateTotpCode(secret, Date.now() + 30_000);
      const loginOk = await request(app)
        .post("/api/auth/login")
        .send({ email, password, totpCode: nextCode });
      expect(loginOk.status).toBe(200);
      expect(loginOk.body.user.role).toBe("admin");
      expect(loginOk.body.user.twoFactorEnabled).toBe(true);

      // Reusar o código do login para desativar também é recusado.
      const disableReplay = await request(app)
        .post("/api/admin/security/2fa/disable")
        .set("Cookie", cookie)
        .send({ password, code: nextCode });
      expect(disableReplay.status).toBe(400);

      // Desativa com senha + código ainda não usado (simula o próximo minuto zerando o marcador).
      await pool.query(`UPDATE users SET totp_last_counter = NULL WHERE id = $1`, [adminId]);
      const disable = await request(app)
        .post("/api/admin/security/2fa/disable")
        .set("Cookie", cookie)
        .send({ password, code: generateTotpCode(secret) });
      expect(disable.status).toBe(200);
      expect(disable.body.enabled).toBe(false);
    } finally {
      await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [adminId]);
      await pool.query(`DELETE FROM users WHERE id = $1`, [adminId]).catch(() =>
        pool.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [adminId])
      );
    }
  });
});
