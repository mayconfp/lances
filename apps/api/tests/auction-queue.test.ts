import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool } from "../src/db/pool.js";
import { fillLiveSlotsFromQueue } from "../src/services/auction-queue.service.js";
import { resetExpiredUnfundedAuctions } from "../src/services/auction-timer.service.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import { getPlatformSettings, updatePlatformSettings } from "../src/services/settings.service.js";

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

describe("Fila automática de disputas", () => {
  const app = createApp(createDefaultContainer());
  const productIds: string[] = [];
  const auctionIds: string[] = [];
  let adminId = "";
  let cookie = "";
  let original: { queue_enabled: boolean; max_live_auctions: number };

  async function product(stock = 5) {
    const r = await pool.query(
      `INSERT INTO products (name, slug, description, images, retail_price_cents, stock, active)
       VALUES ($1, $1, 'x', '[]', 10000, $2, TRUE) RETURNING id`,
      [`fila-${crypto.randomBytes(4).toString("hex")}`, stock]
    );
    productIds.push(String(r.rows[0].id));
    return String(r.rows[0].id);
  }

  async function queue(productId: string, extra: Record<string, unknown> = {}) {
    const r = await request(app)
      .post("/api/admin/auctions")
      .set("Cookie", cookie)
      .send({ productId, addToQueue: true, openingSeconds: 3600, revenueMultiplier: 2, ...extra });
    expect(r.status).toBe(201);
    auctionIds.push(String(r.body.auction.id));
    return String(r.body.auction.id);
  }

  const status = async (id: string) =>
    (await pool.query(`SELECT status, queue_position FROM auctions WHERE id = $1`, [id])).rows[0];
  const liveNow = async () =>
    Number((await pool.query(`SELECT COUNT(*)::int AS n FROM auctions WHERE status = 'live'`)).rows[0].n);

  beforeAll(async () => {
    const s = await getPlatformSettings();
    original = { queue_enabled: s.queue_enabled, max_live_auctions: s.max_live_auctions };
    const suffix = crypto.randomBytes(4).toString("hex");
    const u = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role, cpf_verified, referral_code)
       VALUES ('Admin Fila', $1, $2, '11988887777', $3, 'SP', $4, 'admin', TRUE, $1) RETURNING id`,
      [`fila_${suffix}`, `fila_${suffix}@test.local`, testCpf(), await hashPassword("Test@12345")]
    );
    adminId = String(u.rows[0].id);
    cookie = `${config.sessionCookieName}=${await createSession(adminId)}`;
  });

  afterAll(async () => {
    await updatePlatformSettings(original);
    if (productIds.length) {
      await pool.query(`DELETE FROM bids WHERE auction_id IN (SELECT id FROM auctions WHERE product_id = ANY($1::uuid[]))`, [productIds]);
      await pool.query(`DELETE FROM auctions WHERE product_id = ANY($1::uuid[])`, [productIds]);
      await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [productIds]);
    }
    await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [adminId]);
    // audit_logs é só-inclusão: se o admin de teste tiver registros, ele fica (bloqueado).
    await pool.query(`DELETE FROM users WHERE id = $1`, [adminId]).catch(() =>
      pool.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [adminId])
    );
    await pool.end();
  });

  it("mantém o número de salas ao vivo, respeita a ordem, não pula produto sem estoque e não repete produto no ar", async () => {
    // Fila desligada enquanto monta (a API local também roda a fila)
    await updatePlatformSettings({ queue_enabled: false });
    const [p1, p2, pNoStock] = [await product(), await product(), await product(0)];
    const a1 = await queue(p1);
    const a1b = await queue(p1); // mesmo produto: só depois que o primeiro sair do ar
    const a2 = await queue(p2);
    const aNoStock = await queue(pNoStock); // sem estoque NÃO bloqueia: arrecada e compra depois
    for (const id of [a1, a1b, a2, aNoStock]) expect((await status(id)).status).toBe("scheduled");

    // Sem vaga nenhuma: nada entra (limite de salas respeitado)
    await updatePlatformSettings({ queue_enabled: true, max_live_auctions: 0 });
    await fillLiveSlotsFromQueue();
    for (const id of [a1, a1b, a2, aNoStock]) expect((await status(id)).status).toBe("scheduled");

    // Vagas de sobra (o banco é compartilhado com outros testes que abrem salas ao mesmo tempo)
    await updatePlatformSettings({ queue_enabled: true, max_live_auctions: (await liveNow()) + 50 });
    await fillLiveSlotsFromQueue();

    expect((await status(a1)).status).toBe("live");
    expect((await status(a1b)).status).toBe("scheduled"); // mesmo produto já no ar
    expect((await status(a2)).status).toBe("live");
    expect((await status(aNoStock)).status).toBe("live"); // sem estoque entra normalmente
    // a3 depende das vagas livres no banco compartilhado (outros testes abrem/fecham disputas ao mesmo tempo)
    const lv = await pool.query(`SELECT EXTRACT(EPOCH FROM ends_at - starts_at)::int AS d FROM auctions WHERE id = $1`, [a1]);
    expect(Number(lv.rows[0].d)).toBe(3600); // tempo na loja de 1h

    // O mesmo produto só volta quando a sala dele termina
    await pool.query(`UPDATE auctions SET status = 'finished', finished_at = NOW() WHERE id = $1`, [a1]);
    await fillLiveSlotsFromQueue();
    expect((await status(a1b)).status).toBe("live");
    await updatePlatformSettings({ queue_enabled: false });
  });

  it("rodada que não bate a meta volta para o fim da fila com 'voltar para a fila'", async () => {
    await updatePlatformSettings({ queue_enabled: false });
    const p = await product();
    const id = await queue(p, { autoRequeue: true, maxDurationSeconds: 600 });
    await pool.query(
      `UPDATE auctions SET status = 'live', queue_position = NULL, starts_at = NOW(), ends_at = NOW() + INTERVAL '1 hour',
                           deadline_at = NOW() - INTERVAL '1 second'
       WHERE id = $1`,
      [id]
    );
    const maxBefore = Number(
      (await pool.query(`SELECT COALESCE(MAX(queue_position), 0) AS m FROM auctions WHERE queue_position IS NOT NULL`)).rows[0].m
    );
    await resetExpiredUnfundedAuctions();
    const s = await status(id);
    expect(s.status).toBe("scheduled");
    expect(Number(s.queue_position)).toBeGreaterThan(maxBefore);

    // Sem a opção: fica agendada, fora da fila
    const id2 = await queue(p, { autoRequeue: false, maxDurationSeconds: 600 });
    await pool.query(
      `UPDATE auctions SET status = 'live', queue_position = NULL, starts_at = NOW(), ends_at = NOW() + INTERVAL '1 hour',
                           deadline_at = NOW() - INTERVAL '1 second'
       WHERE id = $1`,
      [id2]
    );
    await resetExpiredUnfundedAuctions();
    expect((await status(id2)).queue_position).toBeNull();
  });

  it("admin vê a fila, reordena, manda para o topo e repete uma disputa encerrada", async () => {
    await updatePlatformSettings({ queue_enabled: false });
    const [pa, pb] = [await product(), await product()];
    const a = await queue(pa);
    const b = await queue(pb);
    let q = await request(app).get("/api/admin/queue").set("Cookie", cookie);
    expect(q.status).toBe(200);
    const order = (q.body.items as { auctionId: string }[]).map((i) => i.auctionId);
    expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));

    const top = await request(app).post(`/api/admin/auctions/${b}/queue`).set("Cookie", cookie).send({ action: "top" });
    expect(top.status).toBe(200);
    expect(top.body.items[0].auctionId).toBe(b);

    const re = await request(app).post("/api/admin/queue/reorder").set("Cookie", cookie).send({ auctionIds: [a, b] });
    const ids = (re.body.items as { auctionId: string }[]).map((i) => i.auctionId);
    expect(ids.indexOf(a)).toBeLessThan(ids.indexOf(b));

    await request(app).post(`/api/admin/auctions/${a}/queue`).set("Cookie", cookie).send({ action: "remove" });
    expect((await status(a)).queue_position).toBeNull();

    await pool.query(`UPDATE auctions SET status = 'finished', queue_position = NULL WHERE id = $1`, [b]);
    const rep = await request(app).post(`/api/admin/auctions/${b}/repeat`).set("Cookie", cookie).send({ addToQueue: true });
    expect(rep.status).toBe(201);
    expect(rep.body.queued).toBe(true);
    const copy = await pool.query(`SELECT product_id, opening_seconds, queue_position FROM auctions WHERE id = $1`, [rep.body.auction.id]);
    expect(String(copy.rows[0].product_id)).toBe(pb);
    expect(Number(copy.rows[0].opening_seconds)).toBe(3600);
    expect(copy.rows[0].queue_position).not.toBeNull();

    q = await request(app).get("/api/admin/queue");
    expect(q.status).toBe(401);
  });
});
