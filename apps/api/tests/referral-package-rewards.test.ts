import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { createDefaultContainer } from "../src/core/container.js";
import { pool } from "../src/db/pool.js";
import { createSession, hashPassword } from "../src/services/auth.service.js";
import { confirmPaymentPaid, releaseReferralRewardPoints } from "../src/services/payment.service.js";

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

describe("Afiliados (Indique e Ganhe): lances e pontos configuráveis por plano na 1ª recarga", () => {
  const container = createDefaultContainer();
  const app = createApp(container);
  const tag = crypto.randomBytes(4).toString("hex");
  const userIds: string[] = [];
  const packageIds: string[] = [];

  /** A rotina de liberação não pode dar os pontos 2x (eles já entraram na hora). */
  async function releaseNow(beneficiaryId: string) {
    await pool.query(
      `UPDATE referral_reward_grants SET points_release_at = NOW() - INTERVAL '1 second'
       WHERE beneficiary_user_id = $1 AND points_status = 'holding'`,
      [beneficiaryId]
    );
    await releaseReferralRewardPoints();
  }

  async function createUser(role: "user" | "admin" = "user", name = "Teste") {
    const s = crypto.randomBytes(5).toString("hex");
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role,
                          paid_tokens, cpf_verified, referral_code)
       VALUES ($1, $2, $3, '11988887777', $4, 'SP', $5, $6, 0, TRUE, $2)
       RETURNING id`,
      [
        `${name} ${tag} ${s}`,
        `ref_${s}`,
        `ref_${s}@test.local`,
        testCpf(),
        await hashPassword("Test@12345"),
        role,
      ]
    );
    const id = String(r.rows[0].id);
    userIds.push(id);
    return { id, cookie: `${config.sessionCookieName}=${await createSession(id)}` };
  }

  beforeEach(() => container.rateLimiter.reset());

  afterAll(async () => {
    if (userIds.length) {
      await pool.query(
        `DELETE FROM referral_reward_grants WHERE beneficiary_user_id = ANY($1::uuid[]) OR referred_user_id = ANY($1::uuid[])`,
        [userIds]
      );
      await pool.query(
        `DELETE FROM referral_commissions WHERE beneficiary_user_id = ANY($1::uuid[]) OR referred_user_id = ANY($1::uuid[])`,
        [userIds]
      );
      await pool.query(`DELETE FROM rebuy_ledger WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM payments WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM affiliates WHERE user_id = ANY($1::uuid[])`, [userIds]);
      await pool.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [userIds]);
    }
    if (packageIds.length) {
      await pool.query(`DELETE FROM bid_packages WHERE id = ANY($1::uuid[])`, [packageIds]);
    }
    if (userIds.length) {
      await pool.query(
        `UPDATE users SET referred_by_user_id = NULL WHERE referred_by_user_id = ANY($1::uuid[])`,
        [userIds]
      );
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
    }
  });

  it("permite admin criar/editar prêmios por plano, premia 1x por amigo com lances + pontos e bloqueia 2ª recarga", async () => {
    const admin = await createUser("admin");
    const referrer = await createUser("user", "Afiliado");
    const friendA = await createUser("user", "AmigoA");
    const friendB = await createUser("user", "AmigoB");

    // Bloqueia acesso de usuário comum ao resumo admin
    const denyRes = await request(app)
      .get("/api/admin/referral-program")
      .set("Cookie", referrer.cookie);
    expect(denyRes.status).toBe(403);

    // Admin cria plano médio (editado logo em seguida) e plano máximo
    const medRes = await request(app)
      .post("/api/admin/packages")
      .set("Cookie", admin.cookie)
      .send({
        name: `Plano Med ${tag}`,
        priceCents: 5000,
        paidTokens: 50,
        bonusTokens: 10,
        referralBonusTokens: 8,
        referralRebuyPoints: 2,
      });
    expect(medRes.status).toBe(201);
    const medId = String(medRes.body.package.id);
    packageIds.push(medId);

    // Admin edita para 10 lances + 3 pontos
    const medPatch = await request(app)
      .patch(`/api/admin/packages/${medId}`)
      .set("Cookie", admin.cookie)
      .send({ referralBonusTokens: 10, referralRebuyPoints: 3 });
    expect(medPatch.status).toBe(200);
    expect(medPatch.body.package.referralBonusTokens).toBe(10);
    expect(medPatch.body.package.referralRebuyPoints).toBe(3);

    const maxRes = await request(app)
      .post("/api/admin/packages")
      .set("Cookie", admin.cookie)
      .send({
        name: `Plano Max ${tag}`,
        priceCents: 20000,
        paidTokens: 200,
        bonusTokens: 80,
        referralBonusTokens: 15,
        referralRebuyPoints: 6,
      });
    expect(maxRes.status).toBe(201);
    const maxId = String(maxRes.body.package.id);
    packageIds.push(maxId);

    await pool.query(
      `UPDATE users SET referred_by_user_id = $1, referred_at = NOW() - INTERVAL '1 minute' WHERE id = ANY($2::uuid[])`,
      [referrer.id, [friendA.id, friendB.id]]
    );

    // Amigo A: 1ª recarga no Plano Médio -> +10 bonus_tokens e +3 rebuy_points, 0 comissão em dinheiro
    const pA1 = await pool.query(
      `INSERT INTO payments (user_id, kind, package_id, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', $2, 'mock', $3, 'pending', 5000, 50, 10, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [friendA.id, medId, `a1-${crypto.randomUUID()}`]
    );
    await confirmPaymentPaid(
      String(pA1.rows[0].id),
      { manualByAdmin: admin.id, confirmedAt: new Date().toISOString() },
      { actorUserId: admin.id, requestId: "t-a1" }
    );

    // Lances bônus e pontos entram NA HORA em que a recarga do amigo é paga.
    let refRow = (
      await pool.query(`SELECT bonus_tokens, rebuy_points FROM users WHERE id = $1`, [referrer.id])
    ).rows[0];
    expect(Number(refRow.bonus_tokens)).toBe(10);
    expect(Number(refRow.rebuy_points)).toBe(3);
    const grantA = await pool.query(
      `SELECT points_status FROM referral_reward_grants WHERE referred_user_id = $1`,
      [friendA.id]
    );
    expect(grantA.rows[0].points_status).toBe("released");
    const ledgerA = await pool.query(
      `SELECT points_delta FROM rebuy_ledger WHERE user_id = $1 AND kind = 'rebuy_credit'`,
      [referrer.id]
    );
    expect(ledgerA.rows.map((r) => Number(r.points_delta))).toEqual([3]);
    // A rotina antiga de liberação não credita de novo
    await releaseNow(referrer.id);
    refRow = (
      await pool.query(`SELECT bonus_tokens, rebuy_points FROM users WHERE id = $1`, [referrer.id])
    ).rows[0];
    expect(Number(refRow.rebuy_points)).toBe(3);

    const commA1 = await pool.query(
      `SELECT 1 FROM referral_commissions WHERE beneficiary_user_id = $1`,
      [referrer.id]
    );
    expect(commA1.rowCount).toBe(0);

    // Amigo A: 2ª recarga no Plano Máximo -> NÃO ganha mais nada (1x por pessoa indicada)
    const pA2 = await pool.query(
      `INSERT INTO payments (user_id, kind, package_id, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', $2, 'mock', $3, 'pending', 20000, 200, 80, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [friendA.id, maxId, `a2-${crypto.randomUUID()}`]
    );
    await confirmPaymentPaid(
      String(pA2.rows[0].id),
      { manualByAdmin: admin.id, confirmedAt: new Date().toISOString() },
      { actorUserId: admin.id, requestId: "t-a2" }
    );

    refRow = (
      await pool.query(`SELECT bonus_tokens, rebuy_points FROM users WHERE id = $1`, [referrer.id])
    ).rows[0];
    expect(Number(refRow.bonus_tokens)).toBe(10);
    expect(Number(refRow.rebuy_points)).toBe(3);

    // Amigo B: 1ª recarga no Plano Máximo -> +15 bonus_tokens e +6 rebuy_points (total: 25 e 9)
    const pB1 = await pool.query(
      `INSERT INTO payments (user_id, kind, package_id, provider, external_id, status, amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at)
       VALUES ($1, 'token_package', $2, 'mock', $3, 'pending', 20000, 200, 80, 'q', 'c', NOW() + INTERVAL '30 minutes')
       RETURNING id`,
      [friendB.id, maxId, `b1-${crypto.randomUUID()}`]
    );
    await confirmPaymentPaid(
      String(pB1.rows[0].id),
      { manualByAdmin: admin.id, confirmedAt: new Date().toISOString() },
      { actorUserId: admin.id, requestId: "t-b1" }
    );
    await releaseNow(referrer.id);

    refRow = (
      await pool.query(`SELECT bonus_tokens, rebuy_points FROM users WHERE id = $1`, [referrer.id])
    ).rows[0];
    expect(Number(refRow.bonus_tokens)).toBe(25);
    expect(Number(refRow.rebuy_points)).toBe(9);

    // Extrato em /api/me/referral
    const meRef = await request(app).get("/api/me/referral").set("Cookie", referrer.cookie);
    expect(meRef.status).toBe(200);
    expect(meRef.body.rewards.totalFriendsRewarded).toBe(2);
    expect(meRef.body.rewards.totalBonusTokens).toBe(25);
    expect(meRef.body.rewards.totalRebuyPoints).toBe(9);
    expect(meRef.body.packageRewards.some((p: { id: string }) => p.id === maxId)).toBe(true);
    const invA = meRef.body.invitedUsers.find((u: { id: string }) => u.id === friendA.id);
    expect(invA.rewardBonusTokens).toBe(10);
    expect(invA.rewardRebuyPoints).toBe(3);

    // Resumo admin em /api/admin/referral-program
    const admProg = await request(app)
      .get("/api/admin/referral-program")
      .set("Cookie", admin.cookie);
    expect(admProg.status).toBe(200);
    expect(admProg.body.stats.totalGrants).toBeGreaterThanOrEqual(2);
    expect(
      admProg.body.recentGrants.some(
        (g: { beneficiaryName: string }) => g.beneficiaryName.includes(tag)
      )
    ).toBe(true);
  });
});
