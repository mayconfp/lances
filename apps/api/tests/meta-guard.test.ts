import crypto from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool.js";
import {
  AuctionError,
  finalizeExpiredAuctions,
  finishAuctionNow,
  placeBid,
} from "../src/services/auction-engine.service.js";
import {
  getAuctionRealRevenueCents,
  getEffectiveTargetRevenueCents,
} from "../src/services/auction-meta.js";
import {
  resetExpiredUnfundedAuctions,
  tryExtendAuctionTimer,
} from "../src/services/auction-timer.service.js";
import { hashPassword } from "../src/services/auth.service.js";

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
 * REGRA ABSOLUTA: cliente real nunca arremata abaixo da meta — nem com atraso do servidor,
 * reinício da API (encerramento atrasado), trava pausada pelo admin ou encerramento forçado.
 */
describe("Meta da disputa: cliente nunca arremata abaixo da meta", () => {
  const userIds: string[] = [];
  const productIds: string[] = [];
  const auctionIds: string[] = [];

  async function user(paid = 50) {
    const suffix = crypto.randomBytes(5).toString("hex");
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role,
                          paid_tokens, cpf_verified, referral_code)
       VALUES ($1,$2,$3,'11999990000',$4,'SP',$5,'user',$6,TRUE,$2) RETURNING id`,
      [`Meta ${suffix}`, `mt_${suffix}`, `mt_${suffix}@test.local`, testCpf(), await hashPassword("Test@12345"), paid]
    );
    const id = String(r.rows[0].id);
    userIds.push(id);
    return id;
  }

  async function product(opts: { retail?: number; stock?: number; alwaysOn?: boolean } = {}) {
    const suffix = crypto.randomBytes(5).toString("hex");
    const r = await pool.query(
      `INSERT INTO products (name, slug, description, retail_price_cents, stock, always_on)
       VALUES ($1, $2, 'teste', $3, $4, $5) RETURNING id`,
      [`Meta ${suffix}`, `meta-${suffix}`, opts.retail ?? 300000, opts.stock ?? 1, opts.alwaysOn ?? false]
    );
    const id = String(r.rows[0].id);
    productIds.push(id);
    return id;
  }

  async function liveAuction(productId: string, extra: { target?: number; guardSeconds?: number } = {}) {
    const r = await pool.query(
      `INSERT INTO auctions (product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
                             timer_seconds, time_tbd, starts_at, ends_at, auto_extend_enabled,
                             target_revenue_cents, guard_extension_seconds)
       VALUES ($1, 'live', 0, 1, 1, 15, FALSE, NOW() - INTERVAL '5 minutes', NOW() + INTERVAL '60 seconds', TRUE, $2, $3)
       RETURNING id`,
      [productId, extra.target ?? 0, extra.guardSeconds ?? 600]
    );
    const id = String(r.rows[0].id);
    auctionIds.push(id);
    return id;
  }

  async function bid(auctionId: string, userId: string) {
    await placeBid({ auctionId, userId, idempotencyKey: crypto.randomUUID(), source: "manual" });
  }

  async function expire(auctionId: string) {
    await pool.query(`UPDATE auctions SET ends_at = NOW() - INTERVAL '30 seconds' WHERE id = $1`, [auctionId]);
  }

  async function auction(id: string) {
    const r = await pool.query(
      `SELECT status, winner_id, auto_extend_enabled, (ends_at > NOW()) AS ends_in_future FROM auctions WHERE id = $1`,
      [id]
    );
    return r.rows[0];
  }

  afterAll(async () => {
    if (auctionIds.length || productIds.length) {
      const all = await pool.query(`SELECT id FROM auctions WHERE product_id = ANY($1::uuid[])`, [productIds]);
      const ids = [...new Set([...auctionIds, ...all.rows.map((r) => String(r.id))])];
      await pool.query(`DELETE FROM shipments WHERE auction_id = ANY($1::uuid[])`, [ids]);
      await pool.query(`DELETE FROM bids WHERE auction_id = ANY($1::uuid[])`, [ids]);
      await pool.query(`DELETE FROM bids_archive WHERE auction_id = ANY($1::uuid[])`, [ids]);
      await pool.query(`DELETE FROM autobids WHERE auction_id = ANY($1::uuid[])`, [ids]);
      await pool.query(`DELETE FROM auctions WHERE id = ANY($1::uuid[])`, [ids]);
    }
    await pool.query(`DELETE FROM products WHERE id = ANY($1::uuid[])`, [productIds]);
    await pool.query(`DELETE FROM rebuy_ledger WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
    await pool.end();
  });

  it("encerramento atrasado (ex.: API reiniciou) NÃO entrega o produto: segura a disputa e religa a trava", async () => {
    const a = await liveAuction(await product()); // meta = R$ 3.000 x 5
    const u = await user();
    await bid(a, u);
    await expire(a); // relógio zerou há 30s e ninguém cobriu

    await finalizeExpiredAuctions(a);

    const s = await auction(a);
    expect(s.status).toBe("live");
    expect(s.winner_id).toBeNull();
    expect(s.auto_extend_enabled).toBe(true);
    expect(s.ends_in_future).toBe(true); // devolveu segundos ao relógio para a trava cobrir
    const ship = await pool.query(`SELECT 1 FROM shipments WHERE auction_id = $1`, [a]);
    expect(ship.rowCount).toBe(0);
  });

  it("trava pausada pelo admin também não libera: o encerramento religa a trava", async () => {
    const a = await liveAuction(await product());
    const u = await user();
    await bid(a, u);
    await pool.query(`UPDATE auctions SET auto_extend_enabled = FALSE WHERE id = $1`, [a]);
    await expire(a);

    await finalizeExpiredAuctions(a);

    const s = await auction(a);
    expect(s.status).toBe("live");
    expect(s.winner_id).toBeNull();
    expect(s.auto_extend_enabled).toBe(true);
  });

  it("encerrar agora (admin) é recusado abaixo da meta", async () => {
    const a = await liveAuction(await product());
    const u = await user();
    await bid(a, u);

    await expect(finishAuctionNow(a)).rejects.toBeInstanceOf(AuctionError);
    await expect(finishAuctionNow(a)).rejects.toMatchObject({ statusCode: 409, code: "TARGET_NOT_REACHED" });
    expect((await auction(a)).status).toBe("live");
  });

  it("com a meta batida o cliente arremata normalmente", async () => {
    const a = await liveAuction(await product({ retail: 200 }), { target: 200 }); // meta R$ 2
    const u1 = await user();
    const u2 = await user();
    await bid(a, u1);
    await bid(a, u2); // 2 lances pagos = R$ 2: meta batida
    await expire(a);

    await finalizeExpiredAuctions(a);

    const s = await auction(a);
    expect(s.status).toBe("finished");
    expect(String(s.winner_id)).toBe(u2);
  });

  it("a trava cobre cliente real liderando mesmo depois da janela extra acabar", async () => {
    const a = await liveAuction(await product(), { guardSeconds: 0 }); // janela extra 0
    const u = await user();
    await bid(a, u);
    const endsAt = new Date(Date.now() + 1500);
    await pool.query(`UPDATE auctions SET ends_at = $2 WHERE id = $1`, [a, endsAt.toISOString()]);
    // o lance do cliente "ficou velho" em relação à janela 0
    await pool.query(`UPDATE bids SET created_at = NOW() - INTERVAL '20 seconds' WHERE auction_id = $1`, [a]);

    const covered = await tryExtendAuctionTimer(a, endsAt.getTime());
    expect(covered).toBe(true);
    const leader = await pool.query(
      `SELECT u.email FROM auctions a JOIN users u ON u.id = a.last_bidder_id WHERE a.id = $1`,
      [a]
    );
    expect(String(leader.rows[0].email)).toMatch(/@sys\.internal$/);
  });

  it("multiplicador 0 nunca vira meta zero (vale 5x) e o banco recusa multiplicador 0", async () => {
    expect(getEffectiveTargetRevenueCents({ revenue_multiplier: 0, retail_price_cents: 10000 })).toBe(50000);
    expect(getEffectiveTargetRevenueCents({ revenue_multiplier: "0.00", retail_price_cents: 10000 })).toBe(50000);
    expect(getEffectiveTargetRevenueCents({ revenue_multiplier: null, retail_price_cents: 10000 })).toBe(50000);
    expect(getEffectiveTargetRevenueCents({ revenue_multiplier: 2, retail_price_cents: 10000 })).toBe(20000);
    expect(getEffectiveTargetRevenueCents({ target_revenue_cents: 777, revenue_multiplier: 0, retail_price_cents: 500 })).toBe(777);
    // Piso: meta nunca abaixo do preço de loja (meta manual menor ou multiplicador < 1x)
    expect(getEffectiveTargetRevenueCents({ target_revenue_cents: 777, revenue_multiplier: 0, retail_price_cents: 10000 })).toBe(10000);
    expect(getEffectiveTargetRevenueCents({ revenue_multiplier: 0.5, retail_price_cents: 10000 })).toBe(10000);

    const p = await product();
    await expect(
      pool.query(
        `INSERT INTO auctions (product_id, status, revenue_multiplier) VALUES ($1, 'scheduled', 0)`,
        [p]
      )
    ).rejects.toThrow();
  });

  it("lances de conta bloqueada (MED) não contam para a meta", async () => {
    const a = await liveAuction(await product({ retail: 100 }), { target: 100 });
    const u = await user();
    await bid(a, u);
    const client = await pool.connect();
    try {
      expect(await getAuctionRealRevenueCents(client, a, 1)).toBe(100);
      await pool.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [u]);
      expect(await getAuctionRealRevenueCents(client, a, 1)).toBe(0);
    } finally {
      client.release();
    }
  });

  it("rodada reiniciada guarda os lances no arquivo (prova para MED)", async () => {
    const a = await liveAuction(await product());
    const u = await user();
    await bid(a, u);
    await bid(a, await user());
    await pool.query(
      `UPDATE auctions SET auto_reset_on_fail = TRUE, deadline_at = NOW() - INTERVAL '1 second' WHERE id = $1`,
      [a]
    );

    await resetExpiredUnfundedAuctions();

    expect((await auction(a)).status).toBe("scheduled");
    const live = await pool.query(`SELECT 1 FROM bids WHERE auction_id = $1`, [a]);
    expect(live.rowCount).toBe(0);
    const arch = await pool.query(
      `SELECT user_id, reason FROM bids_archive WHERE auction_id = $1`,
      [a]
    );
    expect(arch.rowCount).toBe(2);
    expect(arch.rows.every((r) => r.reason === "round_reset")).toBe(true);
  });

  it("influenciador com prêmio real liberado também não arremata abaixo da meta", async () => {
    const a = await liveAuction(await product({ retail: 100000 })); // meta R$ 1.000 x 5
    const inf = await user();
    await pool.query(`UPDATE users SET is_influencer = TRUE, allow_real_prize = TRUE WHERE id = $1`, [inf]);
    await bid(a, inf);
    await expire(a);

    await finalizeExpiredAuctions(a);

    const st = await auction(a);
    expect(st.status).toBe("live");
    expect(st.winner_id).toBeNull();
    expect(st.ends_in_future).toBe(true);
    const ship = await pool.query(`SELECT 1 FROM shipments WHERE auction_id = $1`, [a]);
    expect(ship.rowCount).toBe(0);
  });

  it("rodada nova de produto 'sempre no ar' nasce com a trava ligada", async () => {
    const p = await product({ retail: 100, stock: 3, alwaysOn: true });
    const a = await liveAuction(p, { target: 100 });
    await bid(a, await user()); // meta batida: a trava desliga nesta rodada
    expect((await auction(a)).auto_extend_enabled).toBe(false);
    await expire(a);

    await finalizeExpiredAuctions(a);

    expect((await auction(a)).status).toBe("finished");
    const next = await pool.query(
      `SELECT auto_extend_enabled FROM auctions WHERE product_id = $1 AND id <> $2 ORDER BY created_at DESC LIMIT 1`,
      [p, a]
    );
    expect(next.rowCount).toBe(1);
    expect(next.rows[0].auto_extend_enabled).toBe(true);
  });
});
