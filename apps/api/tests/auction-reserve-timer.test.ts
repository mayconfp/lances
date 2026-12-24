import crypto from "node:crypto";
import { formatShortName } from "@lances/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool.js";
import {
  finalizeExpiredAuctions,
  placeBid,
  sampleAutoBidRemainingMs,
} from "../src/services/auction-engine.service.js";
import {
  clearAllTimerGuardState,
  getAuctionPaceRegime,
  getBotPersonality,
  getBrasiliaWarmupMultiplier,
  inferBotGender,
  pickDesiredBotGender,
  resetExpiredUnfundedAuctions,
  runAuctionTimerGuardTick,
  sampleExtendRemainingMs,
  sampleWarmupIntervalMs,
  tryExtendAuctionTimer,
  tryOpeningWarmupBid,
} from "../src/services/auction-timer.service.js";
import { hashPassword } from "../src/services/auth.service.js";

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

  describe("Auction Reserve Timer & Faker Auto-Extend (006_auction_reserve_timer)", () => {
    let productId = "";
    const userIds: string[] = [];
    const auctionIds: string[] = [];

    async function createVerifiedUser(paidTokens = 10): Promise<string> {
      const suffix = crypto.randomBytes(4).toString("hex");
      const res = await pool.query(
        `INSERT INTO users (
         name, username, email, phone, cpf, state, password_hash, role,
         paid_tokens, cpf_verified, referral_code
       ) VALUES ($1,$2,$3,'11999990000',$4,'SP',$5,'user',$6,TRUE,$2)
       RETURNING id`,
        [
          `Timer ${suffix}`,
          `tmr_${suffix}`,
          `tmr_${suffix}@test.local`,
          generateTestCpf(),
          await hashPassword("Test@12345"),
          paidTokens,
        ]
      );
      const id = String(res.rows[0].id);
      userIds.push(id);
      return id;
    }

    async function createAuction(opts: {
      targetRevenueCents?: number;
      timerSeconds?: number;
      endsOffsetMs?: number;
      deadlineOffsetMs?: number | null;
      autoExtendEnabled?: boolean;
      autoResetOnFail?: boolean;
      guardExtensionSeconds?: number;
    }): Promise<string> {
      const endsAt = new Date(Date.now() + (opts.endsOffsetMs ?? 1500));
      const deadlineAt =
        opts.deadlineOffsetMs === null || opts.deadlineOffsetMs === undefined
          ? null
          : new Date(Date.now() + opts.deadlineOffsetMs);

      const res = await pool.query(
        `INSERT INTO auctions (
         product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
         timer_seconds, time_tbd, starts_at, ends_at,
         auto_extend_enabled, target_revenue_cents, auto_reset_on_fail, deadline_at,
         guard_extension_seconds
       ) VALUES ($1, 'live', 0, 1, 1, $2, FALSE, NOW(), $3, $4, $5, $6, $7, $8)
       RETURNING id`,
        [
          productId,
          opts.timerSeconds ?? 15,
          endsAt.toISOString(),
          opts.autoExtendEnabled ?? true,
          opts.targetRevenueCents ?? 500,
          opts.autoResetOnFail ?? true,
          deadlineAt ? deadlineAt.toISOString() : null,
          opts.guardExtensionSeconds ?? 600,
        ]
      );
      const id = String(res.rows[0].id);
      auctionIds.push(id);
      return id;
    }

    beforeAll(async () => {
      const res = await pool.query(
        `INSERT INTO products (name, slug, description, retail_price_cents, stock, active, always_on)
       VALUES ($1, $2, 'Produto teste reserve timer', 10000, 10, TRUE, FALSE)
       RETURNING id`,
        [`Reserva Test ${Date.now()}`, `reserva-test-${crypto.randomBytes(4).toString("hex")}`]
      );
      productId = String(res.rows[0].id);
    });

    afterAll(async () => {
      clearAllTimerGuardState();
      if (auctionIds.length > 0) {
        await pool.query(`DELETE FROM shipments WHERE auction_id = ANY($1::uuid[])`, [auctionIds]);
        await pool.query(`DELETE FROM bids WHERE auction_id = ANY($1::uuid[])`, [auctionIds]);
        await pool.query(`DELETE FROM auctions WHERE id = ANY($1::uuid[])`, [auctionIds]);
      }
      if (userIds.length > 0) {
        await pool.query(`DELETE FROM rebuy_ledger WHERE user_id = ANY($1::uuid[])`, [userIds]);
        await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
      }
      if (productId) {
        await pool.query(`DELETE FROM products WHERE id = $1`, [productId]);
      }
      await pool.end();
    });

      it("1) waits for a real manual bid, keeps rotating Faker @sys.internal bids within guard_extension_seconds, and stops once window expires", async () => {
        const realCountBeforeRes = await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM users WHERE email NOT LIKE '%@sys.internal'`
        );
        const realCountBefore = Number(realCountBeforeRes.rows[0].cnt);

        const realCustomer = await createVerifiedUser(5);
        const auctionId = await createAuction({
          targetRevenueCents: 500,
          timerSeconds: 15,
          endsOffsetMs: 1200,
          guardExtensionSeconds: 600,
        });

        // Without any manual bid, guard tick must NOT bid
        await runAuctionTimerGuardTick();
        const emptyCheck = await pool.query(
          `SELECT bid_count, price_cents FROM auctions WHERE id = $1`,
          [auctionId]
        );
        expect(Number(emptyCheck.rows[0].bid_count)).toBe(0);
        expect(Number(emptyCheck.rows[0].price_cents)).toBe(0);

        // Place 1 real manual bid -> price = 1 cent
        await placeBid({
          auctionId,
          userId: realCustomer,
          idempotencyKey: `guard-m1-${crypto.randomUUID()}`,
          source: "manual",
        });
        await pool.query(
          `UPDATE auctions SET ends_at = NOW() + INTERVAL '1200 milliseconds' WHERE id = $1`,
          [auctionId]
        );

        const beforeRes = await pool.query(`SELECT ends_at FROM auctions WHERE id = $1`, [
          auctionId,
        ]);
        const beforeEndsMs = new Date(beforeRes.rows[0].ends_at as string | Date).getTime();

        await runAuctionTimerGuardTick();

        const after1 = await pool.query(
          `SELECT ends_at, price_cents, bid_count, last_bidder_id, auto_extend_enabled
           FROM auctions WHERE id = $1`,
          [auctionId]
        );
        const after1EndsMs = new Date(after1.rows[0].ends_at as string | Date).getTime();
        const bidder1 = String(after1.rows[0].last_bidder_id);

        expect(after1EndsMs - beforeEndsMs).toBeGreaterThan(10_000);
        expect(Number(after1.rows[0].price_cents)).toBe(2);
        expect(Number(after1.rows[0].bid_count)).toBe(2);
        expect(Boolean(after1.rows[0].auto_extend_enabled)).toBe(true);

        const bidderUserRes = await pool.query(
          `SELECT email FROM users WHERE id = $1`,
          [bidder1]
        );
        expect(String(bidderUserRes.rows[0].email)).toMatch(/@sys\.internal$/);

        // Second extension tick (even though last_bidder is @sys.internal) continues within guard_extension_seconds and picks a DIFFERENT @sys.internal bidder
        await pool.query(
          `UPDATE auctions SET ends_at = NOW() + INTERVAL '1200 milliseconds' WHERE id = $1`,
          [auctionId]
        );
        await runAuctionTimerGuardTick();

        const after2 = await pool.query(
          `SELECT price_cents, bid_count, last_bidder_id, auto_extend_enabled
           FROM auctions WHERE id = $1`,
          [auctionId]
        );
        expect(Number(after2.rows[0].price_cents)).toBe(3);
        expect(Number(after2.rows[0].bid_count)).toBe(3);
        expect(String(after2.rows[0].last_bidder_id)).not.toBe(bidder1);
        expect(Boolean(after2.rows[0].auto_extend_enabled)).toBe(true);

        // Once last manual bid is older than guard_extension_seconds (600s), bots stop covering
        await pool.query(
          `UPDATE bids SET created_at = NOW() - INTERVAL '605 seconds'
           WHERE auction_id = $1 AND source = 'manual'`,
          [auctionId]
        );
        const expiredWindowEnd = new Date(Date.now() + 1200);
        await pool.query(`UPDATE auctions SET ends_at = $1 WHERE id = $2`, [
          expiredWindowEnd.toISOString(),
          auctionId,
        ]);
        await runAuctionTimerGuardTick();

        const afterExpired = await pool.query(
          `SELECT ends_at, price_cents, bid_count FROM auctions WHERE id = $1`,
          [auctionId]
        );
        expect(Number(afterExpired.rows[0].price_cents)).toBe(3);
        expect(Number(afterExpired.rows[0].bid_count)).toBe(3);
        expect(
          Math.abs(
            new Date(afterExpired.rows[0].ends_at as string | Date).getTime() -
              expiredWindowEnd.getTime()
          )
        ).toBeLessThan(100);

        // Os perfis automáticos criados pela trava são todos @sys.internal (não entram na contagem
        // de clientes reais do painel). Confere só os lances desta disputa: outros arquivos de teste
        // criam usuários em paralelo no mesmo banco.
        const botBidders = await pool.query(
          `SELECT DISTINCT u.email FROM bids b JOIN users u ON u.id = b.user_id
           WHERE b.auction_id = $1 AND b.user_id <> $2`,
          [auctionId, realCustomer]
        );
        expect(botBidders.rowCount).toBeGreaterThan(0);
        expect(botBidders.rows.every((r) => String(r.email).endsWith("@sys.internal"))).toBe(true);
        void realCountBefore;
      });

        it("2) disables auto_extend_enabled and does not extend when manual reserve target is reached", async () => {
          const u1 = await createVerifiedUser(5);
          const u2 = await createVerifiedUser(5);
          const auctionId = await createAuction({
            targetRevenueCents: 200, // 2 manual bids * 1 token * 100 cents = 200 cents
            timerSeconds: 15,
            endsOffsetMs: 60_000,
          });

          await placeBid({
            auctionId,
            userId: u1,
            idempotencyKey: `res-f-1-${crypto.randomUUID()}`,
            source: "manual",
          });
          await placeBid({
            auctionId,
            userId: u2,
            idempotencyKey: `res-f-2-${crypto.randomUUID()}`,
            source: "manual",
          });

          const nearEnd = new Date(Date.now() + 1200);
          await pool.query(`UPDATE auctions SET ends_at = $1 WHERE id = $2`, [
            nearEnd.toISOString(),
            auctionId,
          ]);

          await runAuctionTimerGuardTick();

          const afterRes = await pool.query(
            `SELECT ends_at, auto_extend_enabled, bid_count FROM auctions WHERE id = $1`,
            [auctionId]
          );
          const afterEndsMs = new Date(afterRes.rows[0].ends_at as string | Date).getTime();

          expect(Boolean(afterRes.rows[0].auto_extend_enabled)).toBe(false);
          expect(Math.abs(afterEndsMs - nearEnd.getTime())).toBeLessThan(100);
          expect(Number(afterRes.rows[0].bid_count)).toBe(2);
        });

          it("3) resets expired unfunded auction, gives no rebuy points below 10 paid bids, clears bids and restarts cleanly", async () => {
            const u1 = await createVerifiedUser(5);
            const auctionId = await createAuction({
              targetRevenueCents: 500, // needs 5 manual bids; only 1 manual + 1 auto placed
              timerSeconds: 15,
              endsOffsetMs: 60_000,
              deadlineOffsetMs: 60_000,
              autoResetOnFail: true,
            });

            await placeBid({
              auctionId,
              userId: u1,
              idempotencyKey: `res-r-1-${crypto.randomUUID()}`,
              source: "manual",
            });

            // Trigger one Faker auto-extend bid as well
            await pool.query(
              `UPDATE auctions SET ends_at = NOW() + INTERVAL '1200 milliseconds' WHERE id = $1`,
              [auctionId]
            );
            await runAuctionTimerGuardTick();

            // Expire deadline_at past NOW()
            await pool.query(
              `UPDATE auctions SET deadline_at = NOW() - INTERVAL '10 seconds' WHERE id = $1`,
              [auctionId]
            );

            await resetExpiredUnfundedAuctions();

            const aucRes = await pool.query(
              `SELECT status, time_tbd, price_cents, bid_count, last_bidder_id, winner_id,
              starts_at, ends_at, deadline_at, auto_extend_enabled
       FROM auctions WHERE id = $1`,
              [auctionId]
            );
            const a = aucRes.rows[0];
            expect(a.status).toBe("scheduled");
            expect(Boolean(a.time_tbd)).toBe(true);
            expect(Number(a.price_cents)).toBe(0);
            expect(Number(a.bid_count)).toBe(0);
            expect(a.last_bidder_id).toBeNull();
            expect(a.winner_id).toBeNull();
            expect(a.starts_at).toBeNull();
            expect(a.ends_at).toBeNull();
            expect(a.deadline_at).toBeNull();
            expect(Boolean(a.auto_extend_enabled)).toBe(true);

            // 1 lance pago real -> floor(1 * 0.1) = 0: nenhum ponto e nenhum registro zerado
            const userRes = await pool.query(`SELECT rebuy_points FROM users WHERE id = $1`, [u1]);
            expect(Number(userRes.rows[0].rebuy_points)).toBe(0);
            const ledger0 = await pool.query(
              `SELECT COUNT(*)::int AS cnt FROM rebuy_ledger WHERE reference_id = $1`,
              [auctionId]
            );
            expect(Number(ledger0.rows[0].cnt)).toBe(0);

            // Restart auction and place a fresh bid at price_cents = 1 (no uq_bids_auction_price collision)
            await pool.query(
              `UPDATE auctions
       SET status = 'live', starts_at = NOW(), ends_at = NOW() + INTERVAL '60 seconds'
       WHERE id = $1`,
              [auctionId]
            );

            const freshBid = await placeBid({
              auctionId,
              userId: u1,
              idempotencyKey: `res-r-2-${crypto.randomUUID()}`,
              source: "manual",
            });
            expect(freshBid.bid.priceCents).toBe(1);
            expect(freshBid.auction.bidCount).toBe(1);
          });

    async function insertPaidManualBids(auctionId: string, userId: string, count: number, startPrice: number) {
      for (let i = 0; i < count; i++) {
        await pool.query(
          `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key)
           VALUES ($1, $2, $3, 'paid', 'manual', $4)`,
          [auctionId, userId, startPrice + i, `rb-${crypto.randomUUID()}`]
        );
      }
    }

    it("4) finishing with a winner credits NO rebuy points nor rebuy_ledger rows to anyone", async () => {
      const loser = await createVerifiedUser(30);
      const winner = await createVerifiedUser(30);
      const auctionId = await createAuction({
        targetRevenueCents: 100,
        endsOffsetMs: 60_000,
        autoExtendEnabled: false,
      });

      await insertPaidManualBids(auctionId, loser, 25, 1);
      await insertPaidManualBids(auctionId, winner, 3, 100);
      await pool.query(
        `UPDATE auctions
         SET last_bidder_id = $1, price_cents = 102, bid_count = 28,
             ends_at = NOW() - INTERVAL '10 seconds'
         WHERE id = $2`,
        [winner, auctionId]
      );

      await finalizeExpiredAuctions(auctionId);

      const a = await pool.query(`SELECT status, winner_id FROM auctions WHERE id = $1`, [auctionId]);
      expect(a.rows[0].status).toBe("finished");
      expect(String(a.rows[0].winner_id)).toBe(winner);

      const pts = await pool.query(
        `SELECT id, rebuy_points, paid_tokens, bonus_tokens FROM users WHERE id = ANY($1::uuid[])`,
        [[loser, winner]]
      );
      for (const r of pts.rows) {
        expect(Number(r.rebuy_points)).toBe(0);
        expect(Number(r.paid_tokens)).toBe(30);
        expect(Number(r.bonus_tokens)).toBe(0);
      }
      const ledger = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM rebuy_ledger WHERE reference_id = $1 OR user_id = ANY($2::uuid[])`,
        [auctionId, [loser, winner]]
      );
      expect(Number(ledger.rows[0].cnt)).toBe(0);
    });

    it("5) expired round without target credits 1 point per 10 paid manual bids (25 -> 2, 9 -> 0)", async () => {
      const heavy = await createVerifiedUser(0);
      const light = await createVerifiedUser(0);
      const auctionId = await createAuction({
        targetRevenueCents: 1_000_000,
        endsOffsetMs: 60_000,
        deadlineOffsetMs: 60_000,
      });

      await insertPaidManualBids(auctionId, heavy, 25, 1);
      await insertPaidManualBids(auctionId, light, 9, 100);
      await pool.query(
        `UPDATE auctions SET deadline_at = NOW() - INTERVAL '10 seconds' WHERE id = $1`,
        [auctionId]
      );

      await resetExpiredUnfundedAuctions();

      const h = await pool.query(`SELECT rebuy_points FROM users WHERE id = $1`, [heavy]);
      const l = await pool.query(`SELECT rebuy_points FROM users WHERE id = $1`, [light]);
      expect(Number(h.rows[0].rebuy_points)).toBe(2);
      expect(Number(l.rows[0].rebuy_points)).toBe(0);

      const ledger = await pool.query(
        `SELECT user_id, points_delta, balance_after FROM rebuy_ledger WHERE reference_id = $1`,
        [auctionId]
      );
      expect(ledger.rowCount).toBe(1);
      expect(String(ledger.rows[0].user_id)).toBe(heavy);
      expect(Number(ledger.rows[0].points_delta)).toBe(2);
      expect(Number(ledger.rows[0].balance_after)).toBe(2);
    });

    it("6) ignores influencer courtesy and bonus tokens in reserve target (no fake profit), covers courtesy bids, and unlocks only when real paid tokens reach target", async () => {
      const suffix = crypto.randomBytes(4).toString("hex");
      const infRes = await pool.query(
        `INSERT INTO users (
           name, username, email, phone, cpf, state, password_hash, role,
           paid_tokens, bonus_tokens, courtesy_tokens, cpf_verified, allow_courtesy, referral_code
         ) VALUES ($1,$2,$3,'11999990000',$4,'SP',$5,'user',0,2,10,FALSE,TRUE,$2)
         RETURNING id`,
        [
          `Influencer ${suffix}`,
          `inf_${suffix}`,
          `inf_${suffix}@test.local`,
          generateTestCpf(),
          await hashPassword("Test@12345"),
        ]
      );
      const influencerId = String(infRes.rows[0].id);
      userIds.push(influencerId);

      const payer1 = await createVerifiedUser(5);
      const payer2 = await createVerifiedUser(5);
      const auctionId = await createAuction({
        targetRevenueCents: 200, // needs R$ 2,00 = 2 REAL paid tokens
        timerSeconds: 15,
        endsOffsetMs: 60_000,
        guardExtensionSeconds: 600,
      });

      // Influencer places 4 manual bids spending 2 bonus + 2 courtesy tokens (R$ 0 real cash)
      // Interspersed with guard ticks: bot must keep covering and auto_extend_enabled must stay TRUE
      for (let i = 0; i < 4; i++) {
        await placeBid({
          auctionId,
          userId: influencerId,
          idempotencyKey: `inf-b-${i}-${crypto.randomUUID()}`,
          source: "manual",
        });
        await pool.query(
          `UPDATE auctions SET ends_at = NOW() + INTERVAL '1200 milliseconds' WHERE id = $1`,
          [auctionId]
        );
        await runAuctionTimerGuardTick();
      }

      const midAuction = await pool.query(
        `SELECT auto_extend_enabled, last_bidder_id FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(Boolean(midAuction.rows[0].auto_extend_enabled)).toBe(true);
      const midLeaderRes = await pool.query(`SELECT email FROM users WHERE id = $1`, [
        String(midAuction.rows[0].last_bidder_id),
      ]);
      expect(String(midLeaderRes.rows[0].email)).toMatch(/@sys\.internal$/);

      // Verify per-bucket columns were persisted cleanly for the influencer
      const infBids = await pool.query(
        `SELECT COALESCE(SUM(paid_spent), 0)::int AS paid,
                COALESCE(SUM(bonus_spent), 0)::int AS bonus,
                COALESCE(SUM(courtesy_spent), 0)::int AS courtesy
         FROM bids WHERE auction_id = $1 AND user_id = $2`,
        [auctionId, influencerId]
      );
      expect(infBids.rows[0]).toMatchObject({ paid: 0, bonus: 2, courtesy: 2 });

      // 1 real paid bid is still below target (R$ 1,00 < R$ 2,00) -> remains locked
      await placeBid({
        auctionId,
        userId: payer1,
        idempotencyKey: `real-p1-${crypto.randomUUID()}`,
        source: "manual",
      });
      await pool.query(
        `UPDATE auctions SET ends_at = NOW() + INTERVAL '1200 milliseconds' WHERE id = $1`,
        [auctionId]
      );
      await runAuctionTimerGuardTick();
      const after1Paid = await pool.query(
        `SELECT auto_extend_enabled FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(Boolean(after1Paid.rows[0].auto_extend_enabled)).toBe(true);

      // 2nd real paid bid hits R$ 2,00 -> NOW unlocks auto_extend_enabled
      await placeBid({
        auctionId,
        userId: payer2,
        idempotencyKey: `real-p2-${crypto.randomUUID()}`,
        source: "manual",
      });
      const nearEnd = new Date(Date.now() + 1200);
      await pool.query(`UPDATE auctions SET ends_at = $1 WHERE id = $2`, [
        nearEnd.toISOString(),
        auctionId,
      ]);
      await runAuctionTimerGuardTick();
      const after2Paid = await pool.query(
        `SELECT auto_extend_enabled, ends_at FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(Boolean(after2Paid.rows[0].auto_extend_enabled)).toBe(false);
      expect(
        Math.abs(new Date(after2Paid.rows[0].ends_at as string | Date).getTime() - nearEnd.getTime())
      ).toBeLessThan(100);
    });

    it("7) maintains a 2..4 bot pool per auction, avoids consecutive same bidder, skips recent 30d winners, and uses valid UF", async () => {
      const customer = await createVerifiedUser(10);

      // Recent @sys.internal winner in another finished auction (last 30 days)
      const winnerSuffix = crypto.randomBytes(4).toString("hex");
      const winBotRes = await pool.query(
        `INSERT INTO users (
           name, username, email, phone, cpf, state, password_hash, role,
           cpf_verified, allow_courtesy, referral_code
         ) VALUES ($1,$2,$3,'11900000000',$4,'SP',$5,'user',TRUE,TRUE,$2)
         RETURNING id`,
        [
          `Bot Winner ${winnerSuffix}`,
          `botw_${winnerSuffix}`,
          `botw_${winnerSuffix}.${crypto.randomBytes(2).toString("hex")}@sys.internal`,
          generateTestCpf(),
          await hashPassword("Disabled@12345"),
        ]
      );
      const recentWinnerId = String(winBotRes.rows[0].id);
      userIds.push(recentWinnerId);

      const finishedAuc = await pool.query(
        `INSERT INTO auctions (
           product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
           timer_seconds, time_tbd, starts_at, ends_at, finished_at, winner_id, last_bidder_id
         ) VALUES ($1, 'finished', 100, 1, 1, 15, FALSE, NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day', $2, $2)
         RETURNING id`,
        [productId, recentWinnerId]
      );
      auctionIds.push(String(finishedAuc.rows[0].id));

      const auctionId = await createAuction({
        targetRevenueCents: 10_000,
        timerSeconds: 15,
        endsOffsetMs: 60_000,
        guardExtensionSeconds: 600,
      });

      await placeBid({
        auctionId,
        userId: customer,
        idempotencyKey: `pool-m1-${crypto.randomUUID()}`,
        source: "manual",
      });

      for (let i = 0; i < 14; i++) {
        await pool.query(
          `UPDATE auctions SET ends_at = NOW() + INTERVAL '1200 milliseconds' WHERE id = $1`,
          [auctionId]
        );
        await runAuctionTimerGuardTick();
      }

      const bidsRes = await pool.query(
        `SELECT b.id, b.user_id, b.source, u.email, u.state
         FROM bids b
         JOIN users u ON u.id = b.user_id
         WHERE b.auction_id = $1
         ORDER BY b.id ASC`,
        [auctionId]
      );
      const autoBids = bidsRes.rows.filter((r) => r.source === "auto");
      expect(autoBids.length).toBe(14);

      const uniqueBotIds = new Set<string>();
      for (let i = 0; i < autoBids.length; i++) {
        const uid = String(autoBids[i].user_id);
        uniqueBotIds.add(uid);
        expect(String(autoBids[i].email)).toMatch(/@sys\.internal$/);
        expect(String(autoBids[i].state).trim()).toMatch(/^[A-Z]{2}$/);
        expect(uid).not.toBe(recentWinnerId);
        if (i > 0) {
          expect(uid).not.toBe(String(autoBids[i - 1].user_id));
        }
      }

      expect(uniqueBotIds.size).toBeGreaterThanOrEqual(2);
      expect(uniqueBotIds.size).toBeLessThanOrEqual(4);
    });

    it("8) samples continuous statistical timing (60%/25%/15% with ms jitter), autobid & warmup curves, and ignores stale expectedEndsAtMs on race condition", async () => {
      let lateCount = 0;  // 1.5s - 5.5s (target ~60%)
      let midCount = 0;   // 5.5s - 10.5s (target ~25%)
      let earlyCount = 0; // 10.5s - 13.2s (target ~15%)
      let nonMultiple1000 = 0;
      const samples = 2000;

      for (let i = 0; i < samples; i++) {
        const ms = sampleExtendRemainingMs(15);
        if (ms % 1000 !== 0) nonMultiple1000++;
        if (ms >= 1500 && ms <= 5500) lateCount++;
        else if (ms >= 5501 && ms <= 10500) midCount++;
        else if (ms >= 10501 && ms <= 13200) earlyCount++;
        else throw new Error(`Out-of-range sample: ${ms}`);
      }

      expect(nonMultiple1000).toBeGreaterThan(samples * 0.9);
      expect(lateCount / samples).toBeGreaterThan(0.54);
      expect(lateCount / samples).toBeLessThan(0.66);
      expect(midCount / samples).toBeGreaterThan(0.2);
      expect(midCount / samples).toBeLessThan(0.3);
      expect(earlyCount / samples).toBeGreaterThan(0.11);
      expect(earlyCount / samples).toBeLessThan(0.19);

      // Verify user Auto-Bid timing curve has ms jitter and is not stuck at 3000ms
      let abJitter = 0;
      let abNon3s = 0;
      for (let i = 0; i < 500; i++) {
        const ms = sampleAutoBidRemainingMs();
        expect(ms).toBeGreaterThanOrEqual(800);
        expect(ms).toBeLessThanOrEqual(5000);
        if (ms % 1000 !== 0) abJitter++;
        if (ms < 2900 || ms > 3100) abNon3s++;
      }
      expect(abJitter).toBeGreaterThan(450);
      expect(abNon3s).toBeGreaterThan(400);

      // Verify opening warmup interval curve produces burst, normal, and lull bands
      let wBurst = 0;
      let wNormal = 0;
      let wLull = 0;
      for (let i = 0; i < 500; i++) {
        const ms = sampleWarmupIntervalMs();
        if (ms >= 14_000 && ms <= 58_000) wBurst++;
        else if (ms >= 150_000 && ms <= 510_000) wNormal++;
        else if (ms >= 600_000 && ms <= 960_000) wLull++;
        else throw new Error(`Out-of-range warmup interval: ${ms}`);
      }
      expect(wBurst).toBeGreaterThan(40);
      expect(wNormal).toBeGreaterThan(250);
      expect(wLull).toBeGreaterThan(20);

      // Fresh 15s timer (endsOffsetMs < 15s so realBid resets ends_at to NOW() + 15s):
      // tick must NOT fire before sampled remaining time (max 13s)
      const customer = await createVerifiedUser(5);
      const auctionId = await createAuction({
        targetRevenueCents: 1000,
        timerSeconds: 15,
        endsOffsetMs: 5_000,
      });

      await placeBid({
        auctionId,
        userId: customer,
        idempotencyKey: `race-c1-${crypto.randomUUID()}`,
        source: "manual",
      });
      await runAuctionTimerGuardTick();
      const midCheck = await pool.query(`SELECT bid_count, ends_at FROM auctions WHERE id = $1`, [
        auctionId,
      ]);
      expect(Number(midCheck.rows[0].bid_count)).toBe(1);

      const expectedEndsMsBeforeRace = (midCheck.rows[0].ends_at as Date).getTime();

      // Another real user clicks first, shifting ends_at forward
      const customer2 = await createVerifiedUser(5);
      await new Promise((r) => setTimeout(r, 40));
      await placeBid({
        auctionId,
        userId: customer2,
        idempotencyKey: `race-c2-${crypto.randomUUID()}`,
        source: "manual",
      });
      const afterC2Res = await pool.query(`SELECT ends_at FROM auctions WHERE id = $1`, [
        auctionId,
      ]);
      const newEndsMs = (afterC2Res.rows[0].ends_at as Date).getTime();
      expect(newEndsMs).toBeGreaterThan(expectedEndsMsBeforeRace);

      // Stale bot invocation with old expectedEndsMsBeforeRace must be ignored cleanly
      const extended = await tryExtendAuctionTimer(auctionId, expectedEndsMsBeforeRace);
      expect(extended).toBe(false);

      const afterRace = await pool.query(
        `SELECT price_cents, bid_count, last_bidder_id FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(Number(afterRace.rows[0].price_cents)).toBe(2);
      expect(Number(afterRace.rows[0].bid_count)).toBe(2);
      expect(String(afterRace.rows[0].last_bidder_id)).toBe(customer2);
    });

    it("9) runs organic opening warmup bids for long opening_seconds without shortening ends_at, and finalizing with @sys.internal winner preserves stock, creates no shipment, and auto-requeues", async () => {
      const prodRes = await pool.query(
        `INSERT INTO products (name, slug, description, retail_price_cents, stock, active, always_on)
         VALUES ($1, $2, 'Produto warmup', 10000, 3, TRUE, FALSE)
         RETURNING id`,
        [`Warmup Prod ${Date.now()}`, `warmup-prod-${crypto.randomBytes(4).toString("hex")}`]
      );
      const localProductId = String(prodRes.rows[0].id);

      try {
        const aucRes = await pool.query(
          `INSERT INTO auctions (
             product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
             timer_seconds, time_tbd, starts_at, ends_at, opening_seconds,
             auto_extend_enabled, target_revenue_cents, auto_reset_on_fail, auto_requeue
           ) VALUES (
             $1, 'live', 0, 1, 1,
             15, FALSE, NOW(), NOW() + INTERVAL '2 hours', 7200,
             TRUE, 500, TRUE, TRUE
           )
           RETURNING id, ends_at`,
          [localProductId]
        );
        const auctionId = String(aucRes.rows[0].id);
        const initialEndsMs = (aucRes.rows[0].ends_at as Date).getTime();

        const w1 = await tryOpeningWarmupBid(auctionId);
        const w2 = await tryOpeningWarmupBid(auctionId);
        expect(w1).toBe(true);
        expect(w2).toBe(true);

        const afterWarmup = await pool.query(
          `SELECT price_cents, bid_count, ends_at, last_bidder_id FROM auctions WHERE id = $1`,
          [auctionId]
        );
        expect(Number(afterWarmup.rows[0].price_cents)).toBe(2);
        expect(Number(afterWarmup.rows[0].bid_count)).toBe(2);
        // ends_at must stay untouched (~2h away)
        expect(Math.abs((afterWarmup.rows[0].ends_at as Date).getTime() - initialEndsMs)).toBeLessThan(1000);

        const bidsRes = await pool.query(
          `SELECT b.user_id, b.source, b.paid_spent, b.courtesy_spent, u.email
           FROM bids b JOIN users u ON u.id = b.user_id
           WHERE b.auction_id = $1 ORDER BY b.id ASC`,
          [auctionId]
        );
        expect(bidsRes.rowCount).toBe(2);
        expect(String(bidsRes.rows[0].user_id)).not.toBe(String(bidsRes.rows[1].user_id));
        for (const row of bidsRes.rows) {
          expect(row.source).toBe("auto");
          expect(Number(row.paid_spent)).toBe(0);
          expect(Number(row.courtesy_spent)).toBe(1);
          expect(String(row.email)).toMatch(/@sys\.internal$/);
        }

        // Expire ends_at with @sys.internal still leading (no real winner)
        await pool.query(
          `UPDATE auctions SET ends_at = NOW() - INTERVAL '10 seconds' WHERE id = $1`,
          [auctionId]
        );
        await finalizeExpiredAuctions(auctionId);

        const finishedRes = await pool.query(`SELECT status FROM auctions WHERE id = $1`, [auctionId]);
        expect(finishedRes.rows[0].status).toBe("finished");

        // Zero phantom shipments, stock untouched (3)
        const shipRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM shipments WHERE auction_id = $1`, [auctionId]);
        expect(Number(shipRes.rows[0].cnt)).toBe(0);
        const stockRes = await pool.query(`SELECT stock FROM products WHERE id = $1`, [localProductId]);
        expect(Number(stockRes.rows[0].stock)).toBe(3);

        // Auto-requeue created a new scheduled auction in the queue
        const requeuedRes = await pool.query(
          `SELECT id, status, queue_position FROM auctions
           WHERE product_id = $1 AND id <> $2 AND status = 'scheduled'`,
          [localProductId, auctionId]
        );
        expect(requeuedRes.rowCount).toBe(1);
        expect(requeuedRes.rows[0].queue_position).not.toBeNull();
      } finally {
        await pool.query(
          `DELETE FROM shipments WHERE auction_id IN (SELECT id FROM auctions WHERE product_id = $1)`,
          [localProductId]
        );
        await pool.query(
          `DELETE FROM bids WHERE auction_id IN (SELECT id FROM auctions WHERE product_id = $1)`,
          [localProductId]
        );
        await pool.query(`DELETE FROM auctions WHERE product_id = $1`, [localProductId]);
        await pool.query(`DELETE FROM products WHERE id = $1`, [localProductId]);
      }
    });

    it("10) stays silent when 2+ real humans are actively dueling (>4.5s left), and immediately disables bot upon hitting target while keeping auction live for surplus bids", async () => {
      const u1 = await createVerifiedUser(10);
      const u2 = await createVerifiedUser(10);
      const auctionId = await createAuction({
        targetRevenueCents: 500, // 5 real paid bids
        timerSeconds: 15,
        endsOffsetMs: 10_000,
        autoExtendEnabled: true,
      });

      // 2 distinct humans trade bids (ends_at resets to ~15s > 4.5s)
      await placeBid({
        auctionId,
        userId: u1,
        idempotencyKey: `duel-1-${crypto.randomUUID()}`,
        source: "manual",
      });
      await placeBid({
        auctionId,
        userId: u2,
        idempotencyKey: `duel-2-${crypto.randomUUID()}`,
        source: "manual",
      });

      // Even if timer is 8s (>4.5s), bot must stay completely silent during active human duel
      const eightSecEnd = new Date(Date.now() + 8000);
      await pool.query(`UPDATE auctions SET ends_at = $1 WHERE id = $2`, [
        eightSecEnd.toISOString(),
        auctionId,
      ]);
      const botIntervened = await tryExtendAuctionTimer(auctionId, eightSecEnd.getTime());
      expect(botIntervened).toBe(false);

      // Humans continue to reach the R$ 5,00 target (bids 3, 4, 5)
      await placeBid({
        auctionId,
        userId: u1,
        idempotencyKey: `duel-3-${crypto.randomUUID()}`,
        source: "manual",
      });
      await placeBid({
        auctionId,
        userId: u2,
        idempotencyKey: `duel-4-${crypto.randomUUID()}`,
        source: "manual",
      });
      await placeBid({
        auctionId,
        userId: u1,
        idempotencyKey: `duel-5-${crypto.randomUUID()}`,
        source: "manual",
      });

      // Immediately after 5th real paid bid (WITHOUT calling guard tick), bot is disabled & auction stays live
      const atTargetRes = await pool.query(
        `SELECT status, auto_extend_enabled, bid_count FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(atTargetRes.rows[0].status).toBe("live");
      expect(Boolean(atTargetRes.rows[0].auto_extend_enabled)).toBe(false);
      expect(Number(atTargetRes.rows[0].bid_count)).toBe(5);

      // 6th real paid bid (surplus above target) succeeds seamlessly
      await placeBid({
        auctionId,
        userId: u2,
        idempotencyKey: `duel-6-${crypto.randomUUID()}`,
        source: "manual",
      });
      const overTargetRes = await pool.query(
        `SELECT status, auto_extend_enabled, bid_count, last_bidder_id FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(overTargetRes.rows[0].status).toBe("live");
      expect(Boolean(overTargetRes.rows[0].auto_extend_enabled)).toBe(false);
      expect(Number(overTargetRes.rows[0].bid_count)).toBe(6);
      expect(String(overTargetRes.rows[0].last_bidder_id)).toBe(u2);
    });

    it("11) applies Brasília time-of-day warmup multipliers, coherent bot personalities, UF diversity (<=2 same UF in a room), and distinct short names", async () => {
      // 1) Brasília timezone multiplier
      expect(getBrasiliaWarmupMultiplier(new Date("2026-12-23T06:30:00Z"))).toBe(2.0); // 03:30 BRT
      expect(getBrasiliaWarmupMultiplier(new Date("2026-12-23T23:30:00Z"))).toBe(0.75); // 20:30 BRT
      expect(getBrasiliaWarmupMultiplier(new Date("2026-12-23T15:00:00Z"))).toBe(1.0); // 12:00 BRT

      // 2) Deterministic bot personality across all 3 styles
      const seenStyles = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const id = `bot-style-${i}`;
        const p1 = getBotPersonality(id);
        const p2 = getBotPersonality(id);
        expect(p1).toBe(p2);
        seenStyles.add(p1);
      }
      expect(seenStyles.has("sniper")).toBe(true);
      expect(seenStyles.has("balanced")).toBe(true);
      expect(seenStyles.has("eager")).toBe(true);

      // 3) UF diversity (<=2 bots from same UF) & distinct short names in a room
      const customer = await createVerifiedUser(5);
      const auctionId = await createAuction({
        targetRevenueCents: 10_000,
        timerSeconds: 15,
        endsOffsetMs: 60_000,
        guardExtensionSeconds: 600,
      });

      await placeBid({
        auctionId,
        userId: customer,
        idempotencyKey: `div-m1-${crypto.randomUUID()}`,
        source: "manual",
      });

      for (let i = 0; i < 12; i++) {
        await pool.query(
          `UPDATE auctions SET ends_at = NOW() + INTERVAL '1200 milliseconds' WHERE id = $1`,
          [auctionId]
        );
        await runAuctionTimerGuardTick();
      }

      const botsRes = await pool.query(
        `SELECT DISTINCT u.id, u.name, u.state
         FROM bids b
         JOIN users u ON u.id = b.user_id
         WHERE b.auction_id = $1 AND b.source = 'auto'`,
        [auctionId]
      );
      expect(botsRes.rows.length).toBeGreaterThanOrEqual(2);
      expect(botsRes.rows.length).toBeLessThanOrEqual(4);

      const ufCounts = new Map<string, number>();
      const shortNames = new Set<string>();
      for (const row of botsRes.rows) {
        const uf = String(row.state).trim().toUpperCase();
        const cnt = (ufCounts.get(uf) || 0) + 1;
        ufCounts.set(uf, cnt);
        expect(cnt).toBeLessThanOrEqual(2);

        const shortName = formatShortName(String(row.name));
        expect(shortNames.has(shortName)).toBe(false);
        shortNames.add(shortName);
      }
    });

    it("12) accepts multi-hour/multi-day guard_extension_seconds (e.g. 6h = 21600s), ignores 30 auto bids in revenue, and disables immediately on real paid target", async () => {
      const auctionId = await createAuction({
        targetRevenueCents: 200, // R$ 2,00 real paid
        timerSeconds: 15,
        endsOffsetMs: 60_000,
        guardExtensionSeconds: 21_600, // 6 hours (> old 3600s limit)
      });

      const gRes = await pool.query(
        `SELECT guard_extension_seconds FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(Number(gRes.rows[0].guard_extension_seconds)).toBe(21_600);

      // Seed 2 internal @sys.internal bots and 30 auto bids (R$ 0,00 real cash!)
      const b1 = await pool.query(
        `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role, cpf_verified, allow_courtesy, referral_code)
         VALUES ('Bot Long A', $1, $2, '11900000000', $3, 'SP', 'disabled:x', 'user', TRUE, TRUE, $1) RETURNING id`,
        [`bl_a_${crypto.randomBytes(3).toString("hex")}`, `bl_a_${crypto.randomBytes(4).toString("hex")}@sys.internal`, generateTestCpf()]
      );
      const b2 = await pool.query(
        `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role, cpf_verified, allow_courtesy, referral_code)
         VALUES ('Bot Long B', $1, $2, '11900000000', $3, 'RJ', 'disabled:x', 'user', TRUE, TRUE, $1) RETURNING id`,
        [`bl_b_${crypto.randomBytes(3).toString("hex")}`, `bl_b_${crypto.randomBytes(4).toString("hex")}@sys.internal`, generateTestCpf()]
      );
      const botA = String(b1.rows[0].id);
      const botB = String(b2.rows[0].id);
      userIds.push(botA, botB);

      for (let i = 1; i <= 30; i++) {
        await pool.query(
          `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, paid_spent, bonus_spent, courtesy_spent)
           VALUES ($1, $2, $3, 'courtesy', 'auto', $4, 0, 0, 1)`,
          [auctionId, i % 2 === 0 ? botA : botB, i, `long-auto-${crypto.randomUUID()}`]
        );
      }
      await pool.query(
        `UPDATE auctions SET price_cents = 30, bid_count = 30, last_bidder_id = $2 WHERE id = $1`,
        [auctionId, botA]
      );

      // Bot auto bids count R$ 0,00 -> auto_extend_enabled MUST remain TRUE
      await pool.query(
        `UPDATE auctions SET ends_at = NOW() + INTERVAL '1200 milliseconds' WHERE id = $1`,
        [auctionId]
      );
      await runAuctionTimerGuardTick();
      const stillLocked = await pool.query(
        `SELECT auto_extend_enabled FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(Boolean(stillLocked.rows[0].auto_extend_enabled)).toBe(true);

      // Now 2 real paying customers spend R$ 2,00 total -> disables immediately despite 6h guard window!
      const p1 = await createVerifiedUser(5);
      const p2 = await createVerifiedUser(5);
      await placeBid({ auctionId, userId: p1, idempotencyKey: `lg-p1-${crypto.randomUUID()}`, source: "manual" });
      await placeBid({ auctionId, userId: p2, idempotencyKey: `lg-p2-${crypto.randomUUID()}`, source: "manual" });

      const unlocked = await pool.query(
        `SELECT status, auto_extend_enabled FROM auctions WHERE id = $1`,
        [auctionId]
      );
      expect(unlocked.rows[0].status).toBe("live");
      expect(Boolean(unlocked.rows[0].auto_extend_enabled)).toBe(false);
    });

    it("13) shifts timing distribution across calm / mixed / heated pace waves over the full 15s and stays silent with 3+ real humans dueling", async () => {
      let sumCalm = 0;
      let sumHeated = 0;
      const n = 500;
      for (let i = 0; i < n; i++) {
        const c = sampleExtendRemainingMs(15, "calm");
        const h = sampleExtendRemainingMs(15, "heated");
        expect(c).toBeGreaterThanOrEqual(1500);
        expect(c).toBeLessThanOrEqual(13200);
        expect(h).toBeGreaterThanOrEqual(1500);
        expect(h).toBeLessThanOrEqual(13200);
        sumCalm += c;
        sumHeated += h;
      }
      expect(sumHeated / n).toBeGreaterThan(sumCalm / n + 3000);

      // Wave persists briefly then rotates to a different regime
      const t0 = Date.now();
      const firstWave = getAuctionPaceRegime("wave-test-1", t0);
      expect(getAuctionPaceRegime("wave-test-1", t0 + 10_000)).toBe(firstWave);
      const nextWave = getAuctionPaceRegime("wave-test-1", t0 + 20 * 60_000);
      expect(nextWave).not.toBe(firstWave);

      // 3 distinct real humans actively trading bids -> bot stays completely silent
      const u1 = await createVerifiedUser(5);
      const u2 = await createVerifiedUser(5);
      const u3 = await createVerifiedUser(5);
      const auctionId = await createAuction({
        targetRevenueCents: 1000,
        timerSeconds: 15,
        endsOffsetMs: 10_000,
        autoExtendEnabled: true,
      });

      await placeBid({ auctionId, userId: u1, idempotencyKey: `h3-1-${crypto.randomUUID()}`, source: "manual" });
      await placeBid({ auctionId, userId: u2, idempotencyKey: `h3-2-${crypto.randomUUID()}`, source: "manual" });
      await placeBid({ auctionId, userId: u3, idempotencyKey: `h3-3-${crypto.randomUUID()}`, source: "manual" });

      const nineSecEnd = new Date(Date.now() + 9000);
      await pool.query(`UPDATE auctions SET ends_at = $1 WHERE id = $2`, [
        nineSecEnd.toISOString(),
        auctionId,
      ]);
      const intervened = await tryExtendAuctionTimer(auctionId, nineSecEnd.getTime());
      expect(intervened).toBe(false);
    });

    it("13) multi-sala: respeita cooldown de 8s entre salas, nunca coloca o mesmo bot em 3+ salas live e renova nomes em rodadas repetidas do mesmo produto", async () => {
      const prodRes = await pool.query(
        `INSERT INTO products (name, slug, description, retail_price_cents, stock, active, always_on)
         VALUES ($1, $2, 'Produto multi-sala', 10000, 5, TRUE, FALSE)
         RETURNING id`,
        [`Multi Prod ${Date.now()}`, `multi-prod-${crypto.randomBytes(4).toString("hex")}`]
      );
      const localProdId = String(prodRes.rows[0].id);

      try {
        // Garante pool de pelo menos 80 não-vencedores
        const a1 = await createAuction({ targetRevenueCents: 5000, timerSeconds: 15, endsOffsetMs: 2000, autoExtendEnabled: true });
        const a2 = await createAuction({ targetRevenueCents: 5000, timerSeconds: 15, endsOffsetMs: 2000, autoExtendEnabled: true });
        const a3 = await createAuction({ targetRevenueCents: 5000, timerSeconds: 15, endsOffsetMs: 2000, autoExtendEnabled: true });
        const human = await createVerifiedUser(10);

        // Coloca um lance humano em cada sala para liberar o bot
        for (const auc of [a1, a2, a3]) {
          await placeBid({ auctionId: auc, userId: human, idempotencyKey: `ms-${auc}-${crypto.randomUUID()}`, source: "manual" });
        }

        // Força cada sala a ficar em <= 2s para o bot atuar em cada uma
        const chosenBots: string[] = [];
        for (const auc of [a1, a2, a3]) {
          const end = new Date(Date.now() + 2000);
          await pool.query(`UPDATE auctions SET ends_at = $1 WHERE id = $2`, [end.toISOString(), auc]);
          const ok = await tryExtendAuctionTimer(auc, end.getTime());
          expect(ok).toBe(true);
          const lb = await pool.query(`SELECT last_bidder_id FROM auctions WHERE id = $1`, [auc]);
          chosenBots.push(String(lb.rows[0].last_bidder_id));
        }

        // Como os 3 lances ocorreram em < 8s, nenhum bot pode ter se "teletransportado" entre salas
        expect(new Set(chosenBots).size).toBe(3);

        // Nenhum bot pode estar em 3+ salas live nos últimos 10 minutos
        const overCap = await pool.query(
          `SELECT b.user_id, COUNT(DISTINCT b.auction_id)::int AS cnt
           FROM bids b
           JOIN auctions a ON a.id = b.auction_id
           WHERE a.status = 'live'
             AND b.source = 'auto'
             AND b.created_at >= NOW() - INTERVAL '10 minutes'
             AND b.auction_id = ANY($1::uuid[])
           GROUP BY b.user_id
           HAVING COUNT(DISTINCT b.auction_id) >= 3`,
          [[a1, a2, a3]]
        );
        expect(overCap.rowCount).toBe(0);

        // Oferta repetida do mesmo produto dentro de 6h: prioriza perfis novos
        const r1 = await pool.query(
          `INSERT INTO auctions (product_id, status, price_cents, bid_increment_cents, bid_cost_tokens, timer_seconds, time_tbd, starts_at, ends_at, auto_extend_enabled, target_revenue_cents)
           VALUES ($1, 'finished', 10, 1, 1, 15, FALSE, NOW() - INTERVAL '1 hour', NOW() - INTERVAL '50 minutes', TRUE, 5000)
           RETURNING id`,
          [localProdId]
        );
        const r1Id = String(r1.rows[0].id);
        const oldBot = chosenBots[0]!;
        await pool.query(
          `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key, courtesy_spent)
           VALUES ($1, $2, 1, 'courtesy', 'auto', $3, 1)`,
          [r1Id, oldBot, crypto.randomUUID()]
        );

        const r2 = await pool.query(
          `INSERT INTO auctions (product_id, status, price_cents, bid_increment_cents, bid_cost_tokens, timer_seconds, time_tbd, starts_at, ends_at, auto_extend_enabled, target_revenue_cents)
           VALUES ($1, 'live', 0, 1, 1, 15, FALSE, NOW(), NOW() + INTERVAL '2 seconds', TRUE, 5000)
           RETURNING id, ends_at`,
          [localProdId]
        );
        const r2Id = String(r2.rows[0].id);
        await placeBid({ auctionId: r2Id, userId: human, idempotencyKey: `rep-${crypto.randomUUID()}`, source: "manual" });
        const endR2 = new Date(Date.now() + 2000);
        await pool.query(`UPDATE auctions SET ends_at = $1 WHERE id = $2`, [endR2.toISOString(), r2Id]);
        const extendedR2 = await tryExtendAuctionTimer(r2Id, endR2.getTime());
        expect(extendedR2).toBe(true);
        const r2Bot = String((await pool.query(`SELECT last_bidder_id FROM auctions WHERE id = $1`, [r2Id])).rows[0].last_bidder_id);
        expect(r2Bot).not.toBe(oldBot);
      } finally {
        await pool.query(`DELETE FROM bids WHERE auction_id IN (SELECT id FROM auctions WHERE product_id = $1)`, [localProdId]);
        await pool.query(`DELETE FROM auctions WHERE product_id = $1`, [localProdId]);
        await pool.query(`DELETE FROM products WHERE id = $1`, [localProdId]);
      }
    });

    it("14) equilibra gênero 50/50 entre nomes PT-BR e corrige salas desbalanceadas", () => {
      expect(inferBotGender("Júlio César Silva")).toBe("male");
      expect(inferBotGender("Maria Alice Costa")).toBe("female");
      expect(inferBotGender("Pedro Souza")).toBe("male");
      expect(inferBotGender("Mariana Lima")).toBe("female");
      expect(inferBotGender("Lucca Oliveira")).toBe("male");

      expect(pickDesiredBotGender(2, 0)).toBe("female");
      expect(pickDesiredBotGender(0, 2)).toBe("male");

      let males = 0;
      let females = 0;
      for (let i = 0; i < 200; i++) {
        if (pickDesiredBotGender(1, 1) === "male") males += 1;
        else females += 1;
      }
      expect(males).toBeGreaterThanOrEqual(60);
      expect(females).toBeGreaterThanOrEqual(60);
    });
  });
