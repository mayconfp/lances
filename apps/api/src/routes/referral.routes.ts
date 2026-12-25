import {
  affiliatePayoutSchema,
  affiliateTeamMemberSchema,
  classifyCashoutPixKey,
  formatBrlFromCents,
  formatShortName,
  redeemReferralSchema,
  type InvitedUserDto,
} from "@lances/shared";
import { Router } from "express";
import { config } from "../config.js";
import { writeAuditLog } from "../core/audit.js";
import {
  findIdempotencyRecord,
  saveIdempotencyRecord,
} from "../core/idempotency.js";
import { isPgUniqueViolation } from "../core/errors.js";
import { pool, withTransaction } from "../db/pool.js";
import { requireAuth } from "../middleware/auth.js";
import {
  AFFILIATE_FIRST_PURCHASE_CPA_CENTS,
  computePurchaseCommission,
} from "../services/commission-rules.js";
import { getCommissionBalanceCents } from "../services/commission.service.js";
import { signedViewUrl } from "../services/media.service.js";
import { getPlatformSettings } from "../services/settings.service.js";

const LEVELS = [
  { key: "bronze", name: "Bronze", min: 0, bps: 1000 },
  { key: "prata", name: "Prata", min: 50, bps: 1200 },
  { key: "ouro", name: "Ouro", min: 200, bps: 1500 },
  { key: "diamante", name: "Diamante", min: 1000, bps: 2000 },
];

async function fetchInvitedUsers(
  beneficiaryUserId: string,
  purchaseKinds: string[],
  allKinds: string[]
): Promise<InvitedUserDto[]> {
  const res = await pool.query(
    `SELECT
       u.id,
       u.name,
       u.state,
       COALESCE(u.referred_at, u.created_at) AS joined_at,
       COALESCE(p_agg.paid_cnt, 0)::int AS paid_cnt,
       p_agg.last_paid_at,
       COALESCE(c_agg.purchase_cents, 0)::bigint AS purchase_cents,
       COALESCE(c_agg.revshare_cents, 0)::bigint AS revshare_cents,
       COALESCE(c_agg.holding_cents, 0)::bigint AS holding_cents,
       COALESCE(c_agg.released_cents, 0)::bigint AS released_cents,
       COALESCE(rrg.bonus_tokens, 0)::int AS reward_bonus_tokens,
       COALESCE(rrg.rebuy_points, 0)::int AS reward_rebuy_points
     FROM users u
     LEFT JOIN referral_reward_grants rrg
       ON rrg.referred_user_id = u.id
      AND rrg.beneficiary_user_id = $1
      AND rrg.revoked_at IS NULL
     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)::int AS paid_cnt,
         MAX(COALESCE(p.paid_at, p.created_at)) AS last_paid_at
       FROM payments p
       WHERE p.user_id = u.id
         AND p.kind = 'token_package'
         AND p.status = 'paid'
         AND (u.referred_at IS NULL OR p.created_at >= u.referred_at)
     ) p_agg ON TRUE
     LEFT JOIN LATERAL (
       SELECT
         COALESCE(SUM(rc.amount_cents) FILTER (WHERE rc.kind = ANY($2::text[]) AND rc.status <> 'revoked'), 0)::bigint AS purchase_cents,
         COALESCE(SUM(rc.amount_cents) FILTER (WHERE rc.kind = 'revshare' AND rc.status <> 'revoked'), 0)::bigint AS revshare_cents,
         COALESCE(SUM(rc.amount_cents) FILTER (WHERE rc.status = 'holding' AND rc.kind = ANY($3::text[])), 0)::bigint AS holding_cents,
         COALESCE(SUM(rc.amount_cents) FILTER (WHERE rc.status IN ('available', 'paid') AND rc.kind = ANY($3::text[])), 0)::bigint AS released_cents
       FROM referral_commissions rc
       WHERE rc.beneficiary_user_id = $1
         AND rc.referred_user_id = u.id
     ) c_agg ON TRUE
     WHERE u.referred_by_user_id = $1
       AND u.email NOT LIKE '%@sys.internal'
     ORDER BY COALESCE(u.referred_at, u.created_at) DESC
     LIMIT 200`,
    [beneficiaryUserId, purchaseKinds, allKinds]
  );

  return res.rows.map((r) => {
    const paidCnt = Number(r.paid_cnt || 0);
    const stage: InvitedUserDto["stage"] =
      paidCnt === 0 ? "registered" : paidCnt === 1 ? "first_purchase" : "recurring";
    return {
      id: String(r.id),
      shortName: formatShortName(String(r.name)),
      state: String(r.state || "SP").trim(),
      joinedAt: new Date(r.joined_at as string | Date).toISOString(),
      paidPurchasesCount: paidCnt,
      lastPurchaseAt: r.last_paid_at
        ? new Date(r.last_paid_at as string | Date).toISOString()
        : null,
      stage,
      purchaseCommissionCents: Number(r.purchase_cents || 0),
      revshareCommissionCents: Number(r.revshare_cents || 0),
      holdingCommissionCents: Number(r.holding_cents || 0),
      availableCommissionCents: Number(r.released_cents || 0),
      rewardBonusTokens: Number(r.reward_bonus_tokens || 0),
      rewardRebuyPoints: Number(r.reward_rebuy_points || 0),
    };
  });
}

export const referralRouter = Router();

referralRouter.use(requireAuth);

referralRouter.get("/me/referral", async (req, res) => {
  const userId = req.user!.id;
  const [signupsRes, paidFriendsRes, balRes, recentRes, redRes, wallet, settings, invitedUsers, pkgRewardsRes, rewardStatsRes, rewardGrantsRes] =
    await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS cnt FROM users WHERE referred_by_user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT COUNT(DISTINCT u.id)::int AS cnt
         FROM users u
         JOIN payments p ON p.user_id = u.id
         WHERE u.referred_by_user_id = $1 AND p.kind = 'token_package' AND p.status = 'paid'`,
        [userId]
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(amount_cents) FILTER (WHERE status = 'holding'), 0)::bigint AS holding,
           COALESCE(SUM(amount_cents) FILTER (WHERE status = 'available'), 0)::bigint AS available,
           COALESCE(SUM(amount_cents) FILTER (WHERE status IN ('available', 'paid', 'holding')), 0)::bigint AS earned
         FROM referral_commissions
         WHERE beneficiary_user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT rc.*, u.name AS referred_name
         FROM referral_commissions rc
         JOIN users u ON u.id = rc.referred_user_id
         WHERE rc.beneficiary_user_id = $1
         ORDER BY rc.created_at DESC
         LIMIT 20`,
        [userId]
      ),
      pool.query(
        `SELECT * FROM referral_redemptions
         WHERE user_id = $1 AND kind <> 'prize'
         ORDER BY created_at DESC
         LIMIT 20`,
        [userId]
      ),
      getCommissionBalanceCents(pool, userId),
      getPlatformSettings(),
      fetchInvitedUsers(userId, ["referral", "affiliate"], ["referral", "affiliate", "revshare"]),
      pool.query(
        `SELECT id, name, price_cents, referral_bonus_tokens, referral_rebuy_points
         FROM bid_packages
         WHERE active = TRUE AND archived_at IS NULL
         ORDER BY price_cents ASC, sort_order ASC`
      ),
      pool.query(
        `SELECT
           COUNT(*)::int AS total_friends,
           COALESCE(SUM(bonus_tokens), 0)::bigint AS total_bonus,
           COALESCE(SUM(rebuy_points), 0)::bigint AS total_rebuy
         FROM referral_reward_grants
         WHERE beneficiary_user_id = $1 AND revoked_at IS NULL`,
        [userId]
      ),
      pool.query(
        `SELECT rrg.*, u.name AS referred_name
         FROM referral_reward_grants rrg
         JOIN users u ON u.id = rrg.referred_user_id
         WHERE rrg.beneficiary_user_id = $1 AND rrg.revoked_at IS NULL
         ORDER BY rrg.created_at DESC
         LIMIT 20`,
        [userId]
      ),
    ]);

  const paidFriends = Number(paidFriendsRes.rows[0]?.cnt || 0);
  let idx = 0;
  for (let i = 0; i < LEVELS.length; i++) {
    if (paidFriends >= LEVELS[i].min) idx = i;
  }
  const current = LEVELS[idx];
  const next = LEVELS[idx + 1]
    ? {
        name: LEVELS[idx + 1].name,
        min: LEVELS[idx + 1].min,
        bps: LEVELS[idx + 1].bps,
        missing: Math.max(0, LEVELS[idx + 1].min - paidFriends),
      }
    : null;

  const requestedCents = wallet.requestedCents;
  const rawAvailable = wallet.availableCents;

  res.json({
    code: req.user!.referralCode,
    active: true,
    level: { ...current, index: idx, next },
    levels: LEVELS,
    stats: {
      signups: Number(signupsRes.rows[0]?.cnt || 0),
      paidFriends,
    },
    balance: {
      holdingCents: Number(balRes.rows[0]?.holding || 0),
      availableCents: rawAvailable,
      requestedCents,
      earnedCents: Number(balRes.rows[0]?.earned || 0),
    },
    recent: recentRes.rows.map((r) => ({
      id: String(r.id),
      referredName: formatShortName(String(r.referred_name)),
      amountCents: Number(r.amount_cents),
      rateBps: Number(r.rate_bps),
      kind: String(r.kind),
      status: String(r.status),
      releasesAt: new Date(String(r.releases_at)).toISOString(),
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
    redemptions: redRes.rows.map((r) => ({
      id: String(r.id),
      mode: String(r.mode),
      amountCents: Number(r.amount_cents),
      tokensCredited: Number(r.tokens_credited || 0),
      status: String(r.status),
      hasReceipt: Boolean(r.receipt_upload_id),
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
    invitedUsers,
    packageRewards: pkgRewardsRes.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      priceCents: Number(r.price_cents),
      bonusTokens: Number(r.referral_bonus_tokens || 0),
      rebuyPoints: Number(r.referral_rebuy_points || 0),
    })),
    rewards: {
      totalFriendsRewarded: Number(rewardStatsRes.rows[0]?.total_friends || 0),
      totalBonusTokens: Number(rewardStatsRes.rows[0]?.total_bonus || 0),
      totalRebuyPoints: Number(rewardStatsRes.rows[0]?.total_rebuy || 0),
      recentGrants: rewardGrantsRes.rows.map((r) => ({
        id: String(r.id),
        referredName: formatShortName(String(r.referred_name)),
        packageName: String(r.package_name || ""),
        bonusTokens: Number(r.bonus_tokens || 0),
        rebuyPoints: Number(r.rebuy_points || 0),
        createdAt: new Date(String(r.created_at)).toISOString(),
      })),
    },
    rules: {
      holdDays: settings.commission_hold_days,
      payoutMinCents: settings.payout_min_cents,
      months: config.referralWindowMonths,
      centsPerToken: 100,
    },
  });
});

referralRouter.post("/me/referral/redeem", async (req, res) => {
  const parsed = redeemReferralSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || "Dados inválidos",
    });
    return;
  }

  const { mode, pixKey, idempotencyKey } = parsed.data;
  let destination: { pixKey: string; pixType: string; document: string } | null = null;
  if (mode === "pix") {
    const classified = classifyCashoutPixKey(pixKey || "", req.user!.cpf);
    if (!classified.ok) {
      res.status(400).json({ error: classified.error });
      return;
    }
    destination = classified;
  }

  const out = await withTransaction(async (client) => {
    const replay = await findIdempotencyRecord(
      client,
      idempotencyKey,
      req.user!.id,
      "referral_redeem"
    );
    if (replay) return replay;

    await client.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [
      req.user!.id,
    ]);

    const { availableCents } = await getCommissionBalanceCents(client, req.user!.id);

    if (mode === "tokens") {
      const tokensToCredit = Math.floor(availableCents / 100);
      if (tokensToCredit <= 0) {
        return {
          status: 400,
          body: { error: "Você precisa de pelo menos R$ 1,00 disponível para converter." },
        };
      }
      const spentCents = tokensToCredit * 100;
      await client.query(
        `UPDATE users SET bonus_tokens = bonus_tokens + $1 WHERE id = $2`,
        [tokensToCredit, req.user!.id]
      );
      await client.query(
        `INSERT INTO referral_redemptions (user_id, kind, mode, amount_cents, tokens_credited, status, processed_at)
         VALUES ($1, 'referral', 'tokens', $2, $3, 'completed', NOW())`,
        [req.user!.id, spentCents, tokensToCredit]
      );
      const body = { ok: true, mode: "tokens", tokensCredited: tokensToCredit };
      await saveIdempotencyRecord(
        client,
        idempotencyKey,
        req.user!.id,
        "referral_redeem",
        200,
        body
      );
      return { status: 200, body };
    }

    const { payout_min_cents: payoutMinCents } = await getPlatformSettings(client);
    if (availableCents < payoutMinCents) {
      return {
        status: 400,
        body: { error: `Saque mínimo via PIX é ${formatBrlFromCents(payoutMinCents)}.` },
      };
    }

    const ins = await client.query(
      `INSERT INTO referral_redemptions (user_id, kind, mode, amount_cents, tokens_credited, pix_key, pix_type, pix_document, status)
       VALUES ($1, 'referral', 'pix', $2, 0, $3, $4, $5, 'pending')
       RETURNING id`,
      [req.user!.id, availableCents, destination!.pixKey, destination!.pixType, destination!.document]
    );

    await writeAuditLog(
      {
        actorUserId: req.user!.id,
        action: "referral.payout_requested",
        targetType: "referral_redemption",
        targetId: String(ins.rows[0].id),
        metadata: { amountCents: availableCents },
        requestId: req.requestId,
      },
      client
    );

    const body = { ok: true, mode: "pix", amountCents: availableCents };
    await saveIdempotencyRecord(
      client,
      idempotencyKey,
      req.user!.id,
      "referral_redeem",
      200,
      body
    );
    return { status: 200, body };
  });

  res.status(out.status).json(out.body);
});

referralRouter.get("/affiliate/me", async (req, res) => {
  const affRes = await pool.query(
    `SELECT * FROM affiliates WHERE user_id = $1 AND active = TRUE LIMIT 1`,
    [req.user!.id]
  );
  if (affRes.rowCount === 0) {
    res.json({ affiliate: null });
    return;
  }
  const aff = affRes.rows[0];
  const [signupsRes, salesRes, balRes, wallet, teamRes, revRes, payoutsRes, settings, pkgRes, invitedUsers] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS cnt FROM users WHERE referred_by_user_id = $1`,
      [req.user!.id]
    ),
    pool.query(
      `SELECT COUNT(DISTINCT p.user_id)::int AS buyers, COALESCE(SUM(p.amount_cents), 0)::bigint AS gross
       FROM payments p
       JOIN users u ON u.id = p.user_id
       WHERE u.referred_by_user_id = $1 AND p.kind = 'token_package' AND p.status = 'paid'`,
      [req.user!.id]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(amount_cents) FILTER (WHERE status = 'holding'), 0)::bigint AS holding,
         COALESCE(SUM(amount_cents) FILTER (WHERE status = 'available'), 0)::bigint AS available
       FROM referral_commissions
       WHERE beneficiary_user_id = $1 AND kind IN ('affiliate', 'revshare')`,
      [req.user!.id]
    ),
    getCommissionBalanceCents(pool, req.user!.id),
    aff.is_manager
      ? pool.query(
          `SELECT a.*, u.email, u.name
           FROM affiliates a
           JOIN users u ON u.id = a.user_id
           WHERE a.parent_affiliate_id = $1
           ORDER BY a.created_at DESC`,
          [aff.id]
        )
      : Promise.resolve({ rows: [] }),
    pool.query(
      `SELECT
         COALESCE(SUM((details->>'netLossCents')::bigint), 0)::bigint AS base,
         COALESCE(SUM(amount_cents) FILTER (WHERE status <> 'revoked'), 0)::bigint AS earned
       FROM referral_commissions
       WHERE beneficiary_user_id = $1 AND kind = 'revshare'`,
      [req.user!.id]
    ),
    pool.query(
      `SELECT id, amount_cents, pix_key, status, created_at, processed_at, receipt_upload_id
       FROM referral_redemptions
       WHERE user_id = $1 AND mode = 'pix' AND kind <> 'prize'
       ORDER BY created_at DESC
       LIMIT 20`,
      [req.user!.id]
    ),
    getPlatformSettings(),
    pool.query(
      `SELECT name, price_cents FROM bid_packages
       WHERE active = TRUE ORDER BY sort_order ASC, price_cents ASC`
    ),
    fetchInvitedUsers(req.user!.id, ["affiliate"], ["affiliate", "revshare"]),
  ]);

  const purchaseMode = String(aff.purchase_mode || "percent") as "percent" | "cpa" | "none";
  // CPA = valor fixo que o admin definiu para este afiliado, só na 1ª recarga do indicado.
  const cpaCents =
    aff.cpa_cents === null || aff.cpa_cents === undefined
      ? AFFILIATE_FIRST_PURCHASE_CPA_CENTS
      : Math.max(0, Number(aff.cpa_cents));
  // Revshare efetivo: nunca passa do teto que o admin definiu em Configurações.
  const revshareCapBps = Math.max(0, Math.min(8000, Math.floor(Number(settings.revshare_max_pct ?? 30) * 100)));
  const effectiveRevshareBps = Math.min(Number(aff.revshare_bps || 0), revshareCapBps);
  // Quanto o afiliado ganha em cada pacote (CPA só na 1ª recarga).
  const packageEarnings = pkgRes.rows.map((p) => {
    const priceCents = Number(p.price_cents);
    const calc = (rateBps: number, isFirstPurchase: boolean) =>
      computePurchaseCommission({
        amountCents: priceCents,
        mode: purchaseMode,
        rateBps,
        cpaCents,
        isFirstPurchase,
        minPurchaseCents: settings.commission_min_purchase_cents,
        maxPctOfPurchase: settings.commission_max_pct_of_purchase,
      }).amountCents;
    return {
      name: String(p.name),
      priceCents,
      firstPurchaseCents: calc(Number(aff.first_purchase_bps), true),
      repeatPurchaseCents: calc(Number(aff.commission_bps), false),
    };
  });

  const requested = wallet.requestedCents;
  const paidOut = wallet.paidOutCents;
  const available = wallet.availableCents;

  res.json({
    affiliate: {
      id: String(aff.id),
      code: String(aff.code),
      kind: String(aff.kind || "affiliate"),
      commissionBps: Number(aff.commission_bps),
      firstPurchaseBps: Number(aff.first_purchase_bps),
      purchaseMode,
      cpaCents,
      packageEarnings,
      commissionMinPurchaseCents: settings.commission_min_purchase_cents,
      commissionMaxPctOfPurchase: settings.commission_max_pct_of_purchase,
      revshareBps: effectiveRevshareBps,
      revshareBaseCents: Number(revRes.rows[0]?.base || 0),
      revshareEarnedCents: Number(revRes.rows[0]?.earned || 0),
      payoutMinCents: settings.payout_min_cents,
      holdDays: settings.commission_hold_days,
      payouts: payoutsRes.rows.map((p) => ({
        id: String(p.id),
        amountCents: Number(p.amount_cents),
        pixKey: String(p.pix_key || ""),
        status: String(p.status),
        createdAt: new Date(String(p.created_at)).toISOString(),
        processedAt: p.processed_at ? new Date(String(p.processed_at)).toISOString() : null,
        hasReceipt: Boolean(p.receipt_upload_id),
      })),
      isManager: Boolean(aff.is_manager),
      clicks: Number(aff.clicks || 0),
      active: Boolean(aff.active),
      signups: Number(signupsRes.rows[0]?.cnt || 0),
      paidCustomers: Number(salesRes.rows[0]?.buyers || 0),
      grossSalesCents: Number(salesRes.rows[0]?.gross || 0),
      holdingCents: Number(balRes.rows[0]?.holding || 0),
      availableCents: available,
      requestedCents: requested,
      paidOutCents: paidOut,
      team: teamRes.rows.map((t) => ({
        id: String(t.id),
        email: String(t.email),
        name: String(t.name),
        code: String(t.code),
        commissionBps: Number(t.commission_bps),
        firstPurchaseBps: Number(t.first_purchase_bps),
        active: Boolean(t.active),
      })),
      invitedUsers,
    },
  });
});

referralRouter.post("/affiliate/payout", async (req, res) => {
  const parsed = affiliatePayoutSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }

  const affRes = await pool.query(
    `SELECT * FROM affiliates WHERE user_id = $1 AND active = TRUE`,
    [req.user!.id]
  );
  if (affRes.rowCount === 0) {
    res.status(403).json({ error: "Conta não é de afiliado parceiro" });
    return;
  }

  const destination = classifyCashoutPixKey(parsed.data.pixKey, req.user!.cpf);
  if (!destination.ok) {
    res.status(400).json({ error: destination.error });
    return;
  }

  const out = await withTransaction(async (client) => {
    const replay = await findIdempotencyRecord(
      client,
      parsed.data.idempotencyKey,
      req.user!.id,
      "affiliate_payout"
    );
    if (replay) return replay;

    // Mesma trava e mesma carteira do /me/referral/redeem: dois pedidos
    // simultâneos (ou um em cada rota) nunca sacam a mesma comissão.
    await client.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [req.user!.id]);
    const { availableCents } = await getCommissionBalanceCents(client, req.user!.id);
    const { payout_min_cents: payoutMinCents } = await getPlatformSettings(client);
    if (availableCents < payoutMinCents) {
      return {
        status: 400,
        body: { error: `Saldo mínimo para saque é ${formatBrlFromCents(payoutMinCents)}.` },
      };
    }

    const ins = await client.query(
      `INSERT INTO referral_redemptions (user_id, kind, mode, amount_cents, pix_key, pix_type, pix_document, status)
       VALUES ($1, 'affiliate', 'pix', $2, $3, $4, $5, 'pending')
       RETURNING id`,
      [req.user!.id, availableCents, destination.pixKey, destination.pixType, destination.document]
    );
    await writeAuditLog(
      {
        actorUserId: req.user!.id,
        action: "affiliate.payout_requested",
        targetType: "referral_redemption",
        targetId: String(ins.rows[0].id),
        metadata: { amountCents: availableCents },
        requestId: req.requestId,
      },
      client
    );
    const body = { ok: true, amountCents: availableCents };
    await saveIdempotencyRecord(
      client,
      parsed.data.idempotencyKey,
      req.user!.id,
      "affiliate_payout",
      200,
      body
    );
    return { status: 200, body };
  });

  res.status(out.status).json(out.body);
});

/** Comprovante do PIX de um saque do próprio usuário (URL temporária do R2). */
referralRouter.get("/me/payouts/:id/receipt", async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) {
    res.status(404).json({ error: "Comprovante não disponível" });
    return;
  }
  const r = await pool.query(
    `SELECT receipt_upload_id FROM referral_redemptions WHERE id = $1 AND user_id = $2`,
    [String(req.params.id), req.user!.id]
  );
  const uploadId = r.rows[0]?.receipt_upload_id;
  if (!uploadId) {
    res.status(404).json({ error: "Comprovante não disponível" });
    return;
  }
  const url = await signedViewUrl(String(uploadId), 15 * 60);
  if (!url) {
    res.status(503).json({ error: "Armazenamento de arquivos indisponível no momento" });
    return;
  }
  res.json({ url });
});

referralRouter.post("/affiliate/team", async (req, res) => {
  const affRes = await pool.query(
    `SELECT * FROM affiliates WHERE user_id = $1 AND active = TRUE AND is_manager = TRUE`,
    [req.user!.id]
  );
  if (affRes.rowCount === 0) {
    res.status(403).json({ error: "Apenas gerentes podem adicionar subafiliados" });
    return;
  }
  const manager = affRes.rows[0];
  const parsed = affiliateTeamMemberSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const d = parsed.data;

  const targetUser = await pool.query(`SELECT id FROM users WHERE email = $1`, [
    d.email,
  ]);
  if (targetUser.rowCount === 0) {
    res.status(404).json({ error: "Usuário não encontrado com este e-mail" });
    return;
  }
  if (String(targetUser.rows[0].id) === req.user!.id) {
    res.status(400).json({ error: "Você não pode se adicionar como subafiliado." });
    return;
  }

  // Só cria um subafiliado novo ou edita um que já é DESTE gerente: nunca
  // "puxa" afiliado de outro gerente, um parceiro de topo ou outro gerente.
  let upsert;
  try {
    upsert = await pool.query(
      // Gerente só cadastra o subafiliado; quanto ele ganha é o admin quem define.
      // Novo membro nasce sem comissão (purchase_mode none, revshare 0) até o admin configurar.
      `INSERT INTO affiliates (user_id, code, commission_bps, first_purchase_bps, purchase_mode,
                              revshare_bps, parent_affiliate_id, active)
       VALUES ($1, $2, 0, 0, 'none', 0, $3, TRUE)
       ON CONFLICT (user_id) DO UPDATE SET
         code = EXCLUDED.code
       WHERE affiliates.parent_affiliate_id = EXCLUDED.parent_affiliate_id
         AND affiliates.is_manager = FALSE
         -- Desativado pelo admin continua desativado: só o admin reativa.
         AND affiliates.active = TRUE
       RETURNING id`,
      [targetUser.rows[0].id, d.code.toLowerCase(), manager.id]
    );
  } catch (err) {
    if (isPgUniqueViolation(err).isUnique) {
      res.status(409).json({ error: "Este código de afiliado já está em uso." });
      return;
    }
    throw err;
  }
  if (!upsert.rowCount) {
    const inactive = await pool.query(
      `SELECT 1 FROM affiliates WHERE user_id = $1 AND parent_affiliate_id = $2 AND active = FALSE`,
      [targetUser.rows[0].id, manager.id]
    );
    res.status(409).json({
      error: inactive.rowCount
        ? "Este subafiliado foi desativado pela administração. Só o admin pode reativar."
        : "Este usuário já é afiliado de outra equipe ou parceiro direto da plataforma.",
    });
    return;
  }

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: "affiliate.team_member_upserted",
    targetType: "affiliate",
    targetId: String(upsert.rows[0].id),
    metadata: { code: d.code.toLowerCase() },
    requestId: req.requestId,
  });

  res.status(201).json({ ok: true });
});
