import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool } from "../src/db/pool.js";
import { finalizeExpiredAuctions, placeBid } from "../src/services/auction-engine.service.js";
import { hashPassword } from "../src/services/auth.service.js";
import {
  confirmPaymentByExternalId,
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

describe("Lance Pro — Concurrency, Idempotency & Security Hardening", () => {
  const container = createDefaultContainer();
  const app = createApp(container);
  let testProductId = "";
  let testPkgId = "";
  const createdUserIds: string[] = [];
  const createdAuctionIds: string[] = [];

  async function createVerifiedUser(paidTokens = 50): Promise<string> {
    const suffix = crypto.randomBytes(4).toString("hex");
    const hash = await hashPassword("Test@12345");
    const res = await pool.query(
      `INSERT INTO users (
         name, username, email, phone, cpf, state, password_hash, role,
         paid_tokens, cpf_verified, referral_code
       ) VALUES ($1,$2,$3,'11999990000',$4,'SP',$5,'user',$6,TRUE,$2)
       RETURNING id`,
      [
        `Teste ${suffix}`,
        `tst_${suffix}`,
        `tst_${suffix}@test.local`,
        generateTestCpf(),
        hash,
        paidTokens,
      ]
    );
    const id = String(res.rows[0].id);
    createdUserIds.push(id);
    return id;
  }

  async function createLiveAuction(endsOffsetSec = 60): Promise<string> {
    const res = await pool.query(
      `INSERT INTO auctions (
         product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
         timer_seconds, time_tbd, starts_at, ends_at
       ) VALUES ($1, 'live', 0, 1, 1, 15, FALSE, NOW(), NOW() + make_interval(secs => $2))
       RETURNING id`,
      [testProductId, endsOffsetSec]
    );
    const id = String(res.rows[0].id);
    createdAuctionIds.push(id);
    return id;
  }

  beforeAll(async () => {
    // Produto próprio do teste: não depende do catálogo (que o admin pode zerar).
    const slug = `sec-test-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const prod = await pool.query(
      `INSERT INTO products (name, slug, description, images, retail_price_cents, cost_cents, stock, active)
       VALUES ($1, $1, 'produto de teste', '[]', 100, 50, 5, FALSE) RETURNING id`,
      [slug]
    );
    testProductId = String(prod.rows[0].id);
    const pkg = await pool.query(
      "SELECT id FROM bid_packages WHERE active = TRUE AND archived_at IS NULL ORDER BY sort_order ASC LIMIT 1"
    );
    testPkgId = String(pkg.rows[0].id);
  });

  beforeEach(() => {
    container.rateLimiter.reset();
  });

  afterAll(async () => {
    if (createdAuctionIds.length > 0) {
      await pool.query("DELETE FROM auctions WHERE id = ANY($1::uuid[])", [
        createdAuctionIds,
      ]);
    }
    if (createdUserIds.length > 0) {
      await pool.query("DELETE FROM payments WHERE user_id = ANY($1::uuid[])", [
        createdUserIds,
      ]);
      await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
        createdUserIds,
      ]);
    }
    if (testProductId) {
      await pool.query("DELETE FROM shipments WHERE product_id = $1 OR auction_id IN (SELECT id FROM auctions WHERE product_id = $1)", [testProductId]);
      await pool.query("DELETE FROM auctions WHERE product_id = $1", [testProductId]);
      await pool.query("DELETE FROM products WHERE id = $1", [testProductId]);
    }
    await pool.end();
  });

  it("1) blocks 25 concurrent bids cleanly via FOR UPDATE + UNIQUE(auction_id, price_cents) with zero gaps or duplicates", async () => {
    // 25 distinct users all racing for the next cent simultaneously
    const users = await Promise.all(
      Array.from({ length: 25 }, () => createVerifiedUser(5))
    );
    const auctionId = await createLiveAuction(60);

    const results = await Promise.allSettled(
      users.map((userId, idx) =>
        placeBid({
          auctionId,
          userId,
          idempotencyKey: `race-${auctionId}-${idx}`,
          source: "manual",
        })
      )
    );

    const succeeded = results.filter((r) => r.status === "fulfilled");
    expect(succeeded.length).toBe(25);

    const bidsRes = await pool.query(
      "SELECT price_cents FROM bids WHERE auction_id = $1 ORDER BY price_cents ASC",
      [auctionId]
    );
    const prices = bidsRes.rows.map((r) => Number(r.price_cents));
    expect(prices).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));

    const aucRes = await pool.query(
      "SELECT price_cents, bid_count FROM auctions WHERE id = $1",
      [auctionId]
    );
    expect(Number(aucRes.rows[0].price_cents)).toBe(25);
    expect(Number(aucRes.rows[0].bid_count)).toBe(25);
  });

  it("2) enforces Layer-1 idempotency: 5 concurrent bids with the same idempotencyKey charge only 1 token", async () => {
    const userId = await createVerifiedUser(10);
    const auctionId = await createLiveAuction(60);
    const idemKey = `idem-bid-${crypto.randomUUID()}`;

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        placeBid({ auctionId, userId, idempotencyKey: idemKey, source: "manual" })
      )
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);

    const bidsCount = await pool.query(
      "SELECT COUNT(*)::int AS cnt FROM bids WHERE auction_id = $1",
      [auctionId]
    );
    expect(Number(bidsCount.rows[0].cnt)).toBe(1);

    const userRes = await pool.query(
      "SELECT paid_tokens FROM users WHERE id = $1",
      [userId]
    );
    expect(Number(userRes.rows[0].paid_tokens)).toBe(9);
  });

  it("3) enforces Layer-2 webhook idempotency: 10 concurrent duplicate webhooks credit package tokens exactly ONCE", async () => {
    const userId = await createVerifiedUser(0);
    const payment = await createPackagePixPayment(userId, testPkgId);
    const webhookEventId = `evt_race_${crypto.randomUUID()}`;

    await Promise.all(
      Array.from({ length: 10 }, () =>
        confirmPaymentByExternalId(
          payment.provider,
          payment.externalId,
          { test: true },
          webhookEventId,
          "mock.payment.paid"
        )
      )
    );

    const userRes = await pool.query(
      "SELECT paid_tokens, bonus_tokens, cpf_verified FROM users WHERE id = $1",
      [userId]
    );
    expect(Number(userRes.rows[0].paid_tokens)).toBe(payment.paidTokens);
    expect(Number(userRes.rows[0].bonus_tokens)).toBe(payment.bonusTokens);
    expect(Boolean(userRes.rows[0].cpf_verified)).toBe(true);

    const evtRes = await pool.query(
      "SELECT COUNT(*)::int AS cnt FROM processed_webhook_events WHERE provider = $1 AND external_event_id = $2",
      [payment.provider, webhookEventId]
    );
    expect(Number(evtRes.rows[0].cnt)).toBe(1);
  });

  it("4) finalizes expired auction atomically, creates winner shipment, and gives NO rebuy points to losers", async () => {
    const loser = await createVerifiedUser(5);
    const winner = await createVerifiedUser(5);
    const auctionId = await createLiveAuction(60);
    // Meta baixa (R$ 1): dois lances pagos batem a meta, então o encerramento com vencedor é permitido.
    await pool.query("UPDATE auctions SET target_revenue_cents = 100 WHERE id = $1", [auctionId]);

    await placeBid({
      auctionId,
      userId: loser,
      idempotencyKey: `fin-l-${crypto.randomUUID()}`,
      source: "manual",
    });
    await placeBid({
      auctionId,
      userId: winner,
      idempotencyKey: `fin-w-${crypto.randomUUID()}`,
      source: "manual",
    });

    // Move ends_at past the 3s grace window
    await pool.query(
      "UPDATE auctions SET ends_at = NOW() - INTERVAL '10 seconds' WHERE id = $1",
      [auctionId]
    );

    await finalizeExpiredAuctions(auctionId);

    const aucRes = await pool.query(
      "SELECT status, winner_id FROM auctions WHERE id = $1",
      [auctionId]
    );
    expect(aucRes.rows[0].status).toBe("finished");
    expect(String(aucRes.rows[0].winner_id)).toBe(winner);

    const loserRes = await pool.query(
      "SELECT rebuy_points FROM users WHERE id = $1",
      [loser]
    );
    expect(Number(loserRes.rows[0].rebuy_points)).toBe(0);

    const ledgerRes = await pool.query(
      "SELECT kind, points_delta FROM rebuy_ledger WHERE user_id = $1 AND reference_id = $2",
      [loser, auctionId]
    );
    expect(ledgerRes.rowCount).toBe(0);

    const shipRes = await pool.query(
      "SELECT user_id, status FROM shipments WHERE auction_id = $1",
      [auctionId]
    );
    expect(shipRes.rowCount).toBe(1);
    expect(String(shipRes.rows[0].user_id)).toBe(winner);
  });

  it("5) enforces OWASP headers, hides X-Powered-By, blocks cross-site mutations (403) and rejects mass-assignment role='admin' (400)", async () => {
    const health = await request(app).get("/api/health");
    expect(health.status).toBe(200);
    expect(health.headers["x-powered-by"]).toBeUndefined();
    expect(health.headers["x-content-type-options"]).toBe("nosniff");
    expect(health.headers["x-frame-options"]).toBe("DENY");
    expect(health.headers["x-request-id"]).toBeTruthy();

    // Anti-CSRF OriginCheck
    const csrf = await request(app)
      .post("/api/auth/login")
      .set("Sec-Fetch-Site", "cross-site")
      .send({ email: "a@b.com", password: "secret" });
    expect(csrf.status).toBe(403);

    // Anti-mass-assignment Zod .strict() blocks role injection on register
    const massAssign = await request(app)
      .post("/api/auth/register")
      .send({
        name: "Evil Hacker",
        email: `evil_${Date.now()}@test.local`,
        phone: "11999998888",
        cpf: generateTestCpf(),
        password: "StrongPassword123",
        acceptTerms: true,
        role: "admin",
      });
    expect(massAssign.status).toBe(400);

    // PostgreSQL trigger makes audit_logs strictly append-only
    await pool.query(
      `INSERT INTO audit_logs (action, target_type, metadata) VALUES ('test.immutable', 'test', '{}'::jsonb)`
    );
    await expect(
      pool.query("DELETE FROM audit_logs WHERE action = 'test.immutable'")
    ).rejects.toThrow(/append-only|permission denied/);
  });
});
