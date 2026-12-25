import crypto from "node:crypto";
import { type PaymentDto, classifyCashoutPixKey } from "@lances/shared";
import type pg from "pg";
import { config } from "../config.js";
import { cpfFingerprint } from "../core/public-id.js";
import { writeAuditLog } from "../core/audit.js";
import { isPgUniqueViolation } from "../core/errors.js";
import { pool, withTransaction } from "../db/pool.js";
import {
  type ChargeStatus,
  GatewayError,
  type PaymentGatewayAdapter,
  type PayoutStatus,
  type PixKeyType,
} from "../gateways/gateway.interface.js";
import { gatewayRegistry } from "../gateways/gateway.registry.js";
import { mapPaymentRow } from "./mappers.js";
import {
  AFFILIATE_FIRST_PURCHASE_CPA_CENTS,
  computePurchaseCommission,
} from "./commission-rules.js";
import { getPlatformSettings } from "./settings.service.js";

export class PaymentError extends Error {
  constructor(
    public statusCode: number,
    message: string
  ) {
    super(message);
  }
}

const CDC_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function getReferralBps(paidFriends: number): number {
  if (paidFriends >= 1000) return 2000;
  if (paidFriends >= 200) return 1500;
  if (paidFriends >= 50) return 1200;
  return 1000;
}

async function fetchPaymentDtoById(paymentId: string): Promise<PaymentDto | null> {
  const res = await pool.query(
    `SELECT
       pay.*,
       pkg.name AS package_name,
       p.name AS auction_product_name,
       u.name AS user_name,
       u.email AS user_email
     FROM payments pay
     LEFT JOIN bid_packages pkg ON pkg.id = pay.package_id
     LEFT JOIN auctions a ON a.id = pay.auction_id
     LEFT JOIN products p ON p.id = a.product_id
     LEFT JOIN users u ON u.id = pay.user_id
     WHERE pay.id = $1`,
    [paymentId]
  );
  if (res.rowCount === 0) return null;
  return mapPaymentRow(res.rows[0]);
}

async function requirePaymentDto(paymentId: string): Promise<PaymentDto> {
  const dto = await fetchPaymentDtoById(paymentId);
  if (!dto) throw new PaymentError(500, "Erro ao recuperar pagamento");
  return dto;
}

export async function getPaymentById(
  paymentId: string,
  requesterId?: string,
  isAdmin = false
): Promise<PaymentDto | null> {
  const dto = await fetchPaymentDtoById(paymentId);
  if (!dto) return null;
  if (!isAdmin && requesterId && dto.userId !== requesterId) {
    throw new PaymentError(403, "Pagamento não pertence à sua conta");
  }
  return dto;
}

/**
 * Converte falha do provedor em erro para o usuário.
 * Só falhas técnicas (timeout, 5xx, credencial/permissão) derrubam o provedor
 * no circuit breaker; recusas de validação (ex.: "Valor máximo para PIX é de
 * R$ ...") são repassadas ao usuário sem derrubar nada.
 */
function chargeErrorToPaymentError(gateway: PaymentGatewayAdapter, err: unknown): PaymentError {
  if (err instanceof GatewayError) {
    if (err.perRequest) {
      // Recusa desta cobrança: não derruba o gateway para os demais clientes.
      console.warn(`[payments] ${gateway.name} recusou a cobrança (${err.code}): ${err.message}`);
      return new PaymentError(
        502,
        "Não foi possível gerar o PIX. Confira se o CPF, o e-mail e o celular do seu cadastro estão corretos e tente novamente."
      );
    }
    const isTechnical = err.transient || err.code === 401 || err.code === 403 || err.code === 502;
    if (isTechnical) {
      gatewayRegistry.tripProvider(gateway.name, `${err.code}: ${err.message}`);
      return new PaymentError(502, "Pagamento PIX indisponível no momento. Tente novamente em instantes.");
    }
    // A mensagem do intermediário fica só no log: o cliente nunca vê o nome nem o texto dele.
    console.warn(`[payments] ${gateway.name} recusou a cobrança (${err.code}): ${err.message}`);
    return new PaymentError(
      400,
      "Não foi possível gerar o PIX. Confira se o CPF, o e-mail e o celular do seu cadastro estão corretos e tente novamente."
    );
  }
  const message = err instanceof Error ? err.message : "Erro ao gerar cobrança PIX";
  gatewayRegistry.tripProvider(gateway.name, message);
  return new PaymentError(502, "Pagamento PIX indisponível no momento. Tente novamente em instantes.");
}

async function enforcePurchaseGuards(
  client: pg.PoolClient,
  userId: string,
  amountCents: number
) {
  // Expire stale pending payments first (pattern from seatify-events)
  await client.query(
    `UPDATE payments SET status = 'expired'
     WHERE user_id = $1 AND status = 'pending' AND expires_at < NOW()`,
    [userId]
  );

  const userRes = await client.query(
    `SELECT self_excluded_until, monthly_limit_cents, is_blocked
     FROM users WHERE id = $1`,
    [userId]
  );
  if (userRes.rowCount === 0) throw new PaymentError(404, "Usuário não encontrado");
  const u = userRes.rows[0];
  if (u.is_blocked) throw new PaymentError(403, "Sua conta está temporariamente suspensa");
  if (
    u.self_excluded_until &&
    new Date(String(u.self_excluded_until)).getTime() > Date.now()
  ) {
    throw new PaymentError(403, "Sua conta está em pausa de participação responsável.");
  }

  // Anti-hoarding limit on pending PIX charges
  const pendingRes = await client.query(
    `SELECT COUNT(*)::int AS cnt FROM payments WHERE user_id = $1 AND status = 'pending'`,
    [userId]
  );
  if (Number(pendingRes.rows[0]?.cnt || 0) >= config.maxPendingPaymentsPerUser) {
    throw new PaymentError(
      429,
      `Você atingiu o limite de ${config.maxPendingPaymentsPerUser} cobranças PIX pendentes simultâneas.`
    );
  }

  // Responsible participation monthly cap. Cobranças pendentes ainda válidas
  // contam: senão bastaria abrir várias antes de pagar a primeira.
  if (u.monthly_limit_cents !== null && u.monthly_limit_cents !== undefined) {
    const spentRes = await client.query(
      `SELECT COALESCE(SUM(
         CASE WHEN status = 'pending' THEN amount_cents ELSE amount_cents - refunded_cents END
       ), 0)::bigint AS spent
       FROM payments
       WHERE user_id = $1
         AND kind = 'token_package'
         AND (
           (status IN ('paid', 'contested') AND paid_at >= date_trunc('month', NOW()))
           OR (status = 'pending' AND expires_at > NOW())
         )`,
      [userId]
    );
    const spent = Number(spentRes.rows[0]?.spent || 0);
    if (spent + amountCents > Number(u.monthly_limit_cents)) {
      throw new PaymentError(
        403,
        "Esta compra ultrapassa seu limite mensal definido em Participação Responsável (cobranças PIX em aberto também contam)."
      );
    }
  }
}

export async function createPackagePixPayment(
  userId: string,
  packageId: string
): Promise<PaymentDto> {
  const paymentId = crypto.randomUUID();

  await withTransaction(async (client) => {
    // Serializa compras do MESMO usuário (sem travar a linha users, que os lances usam).
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`purchase:${userId}`]);

    const [userRes, pkgRes] = await Promise.all([
      client.query("SELECT * FROM users WHERE id = $1", [userId]),
      client.query("SELECT * FROM bid_packages WHERE id = $1 AND active = TRUE", [packageId]),
    ]);
    if (userRes.rowCount === 0) throw new PaymentError(404, "Usuário não encontrado");
    if (pkgRes.rowCount === 0) throw new PaymentError(404, "Pacote não encontrado");

    const user = userRes.rows[0];
    const pkg = pkgRes.rows[0];
    const amountCents = Number(pkg.price_cents);

    await enforcePurchaseGuards(client, userId, amountCents);

    let gateway: PaymentGatewayAdapter;
    try {
      gateway = gatewayRegistry.getActivePaymentGateway();
    } catch {
      throw new PaymentError(503, "Pagamento PIX indisponível no momento. Tente novamente em instantes.");
    }

    let charge;
    try {
      charge = await gateway.createPixCharge({
        paymentId,
        amountCents,
        description: `Pacote ${pkg.name} - ${Number(pkg.paid_tokens) + Number(pkg.bonus_tokens)} lances`,
        expiresInSeconds: 15 * 60,
        customer: {
          id: String(user.id),
          name: String(user.name),
          email: String(user.email),
          cpf: String(user.cpf),
          phone: String(user.phone),
        },
      });
      gatewayRegistry.recordCharge(gateway.name);
    } catch (err) {
      throw chargeErrorToPaymentError(gateway, err);
    }

    await client.query(
      `INSERT INTO payments (
         id, user_id, kind, package_id, provider, external_id, provider_tx_id, status,
         amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at
       ) VALUES ($1, $2, 'token_package', $3, $4, $5, $6, 'pending', $7, $8, $9, $10, $11, $12)`,
      [
        paymentId,
        userId,
        packageId,
        charge.provider,
        charge.externalId,
        charge.providerTxId || null,
        amountCents,
        Number(pkg.paid_tokens),
        Number(pkg.bonus_tokens),
        charge.pixQrCode,
        charge.pixCopyPaste,
        charge.expiresAt,
      ]
    );
  });

  return requirePaymentDto(paymentId);
}

/**
 * PIX do arremate. Serializado por disputa (trava no banco): dois cliques ou duas abas
 * nunca geram dois PIX válidos para o mesmo arremate.
 */
export async function createAuctionWinPixPayment(
  userId: string,
  auctionId: string,
  choice: "product" | "cash" = "product"
): Promise<PaymentDto> {
  const lockKey = `auction_win:${auctionId}`;
  const lockClient = await pool.connect();
  try {
    await lockClient.query(`SELECT pg_advisory_lock(hashtext($1))`, [lockKey]);
    return await createAuctionWinPixPaymentLocked(userId, auctionId, choice);
  } finally {
    await lockClient.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey]).catch(() => {});
    lockClient.release();
  }
}

async function createAuctionWinPixPaymentLocked(
  userId: string,
  auctionId: string,
  choice: "product" | "cash"
): Promise<PaymentDto> {
  const auctionRes = await pool.query(
    `SELECT a.*, p.name AS product_name
     FROM auctions a
     JOIN products p ON p.id = a.product_id
     WHERE a.id = $1`,
    [auctionId]
  );
  if (auctionRes.rowCount === 0) {
    throw new PaymentError(404, "Disputa não encontrada");
  }
  const auction = auctionRes.rows[0];
  if (auction.status !== "finished" || auction.winner_id !== userId) {
    throw new PaymentError(403, "Apenas o vencedor pode pagar este arremate");
  }

  const userRes = await pool.query("SELECT * FROM users WHERE id = $1", [userId]);
  if (userRes.rowCount === 0) throw new PaymentError(404, "Usuário não encontrado");
  const user = userRes.rows[0];

  if (choice === "cash" && Boolean(user.is_influencer)) {
    throw new PaymentError(
      403,
      "Contas de influenciador não podem escolher prêmio em dinheiro. Fale com a administração."
    );
  }

  // Enquanto o arremate não foi pago, o ganhador pode trocar a escolha (produto ou dinheiro).
  // O valor do PIX é o mesmo nos dois casos: arremate + taxa fixa.
  await pool.query(
    `UPDATE shipments SET delivery_choice = $3, updated_at = NOW()
     WHERE auction_id = $1 AND user_id = $2 AND status = 'awaiting_payment'`,
    [auctionId, userId, choice]
  );

  // Reaproveita a cobrança paga ou ainda válida; PIX vencido gera um novo.
  const existing = await pool.query(
    `SELECT id FROM payments
     WHERE auction_id = $1 AND user_id = $2 AND kind = 'auction_win'
       AND (status IN ('paid', 'contested') OR (status = 'pending' AND expires_at > NOW()))
     ORDER BY created_at DESC LIMIT 1`,
    [auctionId, userId]
  );
  if (existing.rowCount && existing.rowCount > 0) {
    const dto = await fetchPaymentDtoById(String(existing.rows[0].id));
    if (dto) return dto;
  }

  // Só gera PIX novo para arremate que ainda aguarda pagamento e dentro do prazo do painel.
  const shipRes = await pool.query(
    `SELECT status FROM shipments WHERE auction_id = $1 AND user_id = $2`,
    [auctionId, userId]
  );
  if (shipRes.rows[0]?.status !== "awaiting_payment") {
    throw new PaymentError(409, "Este arremate não está mais aguardando pagamento.");
  }
  const settingsNow = await getPlatformSettings();
  const payHours = Math.max(1, Number(settingsNow.winner_payment_hours || 48));
  const finishedAtMs = auction.finished_at ? new Date(auction.finished_at).getTime() : Date.now();
  const remainingSec = Math.floor((finishedAtMs + payHours * 3600_000 - Date.now()) / 1000);
  if (remainingSec <= 0) {
    throw new PaymentError(
      409,
      `O prazo de ${payHours} horas para pagar este arremate terminou.`
    );
  }
  // O PIX vence junto com o prazo do arremate (mínimo de 10 min para dar tempo de pagar).
  const pixExpiresInSeconds = Math.max(600, Math.min(48 * 60 * 60, remainingSec));

  const paymentId = crypto.randomUUID();
  // Arremate + taxa fixa de entrega (Config do admin). Mínimo de R$ 3,00 exigido pela Veno.
  const shippingFeeCents = Math.max(0, Number((await getPlatformSettings()).shipping_fee_cents) || 0);
  const amountCents = Math.max(300, Number(auction.price_cents) + shippingFeeCents);
  let gateway: PaymentGatewayAdapter;
  try {
    gateway = gatewayRegistry.getActivePaymentGateway();
  } catch {
    throw new PaymentError(503, "Pagamento PIX indisponível no momento. Tente novamente em instantes.");
  }

  let charge;
  try {
    charge = await gateway.createPixCharge({
      paymentId,
      amountCents,
      description: shippingFeeCents > 0
        ? `Arremate + taxa: ${auction.product_name}`
        : `Arremate: ${auction.product_name}`,
      expiresInSeconds: pixExpiresInSeconds,
      customer: {
        id: String(user.id),
        name: String(user.name),
        email: String(user.email),
        cpf: String(user.cpf),
        phone: String(user.phone),
      },
    });
    gatewayRegistry.recordCharge(gateway.name);
  } catch (err) {
    throw chargeErrorToPaymentError(gateway, err);
  }

  await pool.query(
    `INSERT INTO payments (
       id, user_id, kind, auction_id, provider, external_id, provider_tx_id, status,
       amount_cents, paid_tokens, bonus_tokens, pix_qr_code, pix_copy_paste, expires_at,
       shipping_fee_cents
     ) VALUES ($1, $2, 'auction_win', $3, $4, $5, $6, 'pending', $7, 0, 0, $8, $9, $10, $11)`,
    [
      paymentId,
      userId,
      auctionId,
      charge.provider,
      charge.externalId,
      charge.providerTxId || null,
      amountCents,
      charge.pixQrCode,
      charge.pixCopyPaste,
      charge.expiresAt,
      shippingFeeCents,
    ]
  );

  return requirePaymentDto(paymentId);
}

// ---------------------------------------------------------------------------
// Máquina de estados da cobrança (Cash In)
// ---------------------------------------------------------------------------

export interface ChargeStatusUpdate {
  status: ChargeStatus;
  rawStatus?: string;
  /** Valor que o provedor diz ter sido pago — comparado com o da cobrança. */
  amountCents?: number;
  feeCents?: number;
  e2e?: string;
  providerTxId?: string;
  raw?: unknown;
}

export interface ChargeStatusOptions {
  webhookEventId?: string;
  eventType?: string;
  actorUserId?: string | null;
  requestId?: string | null;
}

/**
 * Comissão por recarga de um usuário indicado. Regras (só o admin configura):
 *  - afiliado `cpa`: R$ 10,00 fixos garantidos (1000 centavos) APENAS na 1ª recarga paga
 *    do indicado, independentemente do pacote (sem corte por `commission_max_pct_of_purchase`);
 *    da 2ª recarga paga em diante não credita CPA (fica apenas o revshare);
 *  - afiliado `percent`: % da recarga (1ª compra usa `first_purchase_bps`), com travas globais;
 *  - afiliado `none`: nada por recarga (só revshare);
 *  - indicado comum ("indique e ganhe"): % por nível, com travas globais;
 *  - só conta compra criada DEPOIS da indicação e dentro da janela de indicação;
 *  - nasce retida pelo prazo de MED/estorno.
 */
async function creditPurchaseCommissionInTx(client: pg.PoolClient, pay: Record<string, any>) {
  const paymentId = String(pay.id);
  const buyerRes = await client.query(
    `SELECT referred_by_user_id, referred_at, cpf FROM users WHERE id = $1`,
    [pay.user_id]
  );
  const buyer = buyerRes.rows[0];
  if (!buyer?.referred_by_user_id) return;

  // Quem apagou a conta e voltou com o mesmo CPF nunca conta como 1ª compra de novo.
  const fp = cpfFingerprint(buyer.cpf);
  const returningCpf = fp
    ? Boolean((await client.query(`SELECT 1 FROM former_account_cpfs WHERE cpf_hash = $1`, [fp])).rowCount)
    : false;
  // Compra anterior = qualquer recarga que chegou a ser paga, inclusive se depois foi contestada/estornada.
  const countPriorPurchases = async () => {
    const r = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM payments
       WHERE user_id = $1 AND kind = 'token_package'
         AND status IN ('paid', 'contested', 'chargedback', 'refunded') AND id <> $2`,
      [pay.user_id, paymentId]
    );
    return Number(r.rows[0]?.cnt || 0) + (returningCpf ? 1 : 0);
  };
  const benId = String(buyer.referred_by_user_id);
  if (benId === String(pay.user_id)) return;

  // pg devolve Date: não passar por String(), que perde os milissegundos.
  const asDate = (v: unknown) => (v instanceof Date ? v : new Date(String(v)));
  const refAt = buyer.referred_at ? asDate(buyer.referred_at) : null;
  const payCreatedAt = pay.created_at ? asDate(pay.created_at) : new Date();
  if (refAt) {
    // Compra iniciada antes de o admin vincular o afiliado não é dele.
    if (payCreatedAt.getTime() < refAt.getTime()) return;
    if (Date.now() - refAt.getTime() > config.referralWindowMonths * 31 * 24 * 60 * 60 * 1000) return;
  }

  const settings = await getPlatformSettings(client);
  const affRes = await client.query(
    `SELECT commission_bps, first_purchase_bps, purchase_mode, cpa_cents
     FROM affiliates WHERE user_id = $1 AND active = TRUE`,
    [benId]
  );
  const aff = affRes.rows[0];

  let kind: "referral" | "affiliate" = "referral";
  let mode = "percent" as "percent" | "cpa" | "none";
  let rateBps = 0;
  let cpaCents = 0;
  let isFirstPurchase = true;
  if (aff) {
    kind = "affiliate";
    mode = String(aff.purchase_mode || "percent") as "percent" | "cpa" | "none";
    isFirstPurchase = (await countPriorPurchases()) === 0;

    if (mode === "percent") {
      rateBps = isFirstPurchase ? Number(aff.first_purchase_bps) : Number(aff.commission_bps);
    } else if (mode === "cpa") {
      if (isFirstPurchase) {
        // Valor que o admin definiu para este afiliado/influenciador (0 = sem CPA).
        cpaCents =
          aff.cpa_cents === null || aff.cpa_cents === undefined
            ? AFFILIATE_FIRST_PURCHASE_CPA_CENTS
            : Math.max(0, Number(aff.cpa_cents));
      } else {
        rateBps = Number(aff.commission_bps || 0);
      }
    }
  } else {
    // Programa Afiliados / "Indique e Ganhe" (usuários comuns fora de `affiliates`):
    // NÃO gera comissão em dinheiro. Na 1ª recarga paga do amigo indicado, credita
    // lances bônus + pontos de recompra conforme o plano escolhido (1x por amigo).
    if ((await countPriorPurchases()) > 0) return;
    if (!pay.package_id) return;

    const pkgRes = await client.query(
      `SELECT name, referral_bonus_tokens, referral_rebuy_points
       FROM bid_packages WHERE id = $1`,
      [pay.package_id]
    );
    const pkg = pkgRes.rows[0];
    if (!pkg) return;

    const bonusTokens = Math.max(0, Number(pkg.referral_bonus_tokens || 0));
    const rebuyPoints = Math.max(0, Number(pkg.referral_rebuy_points || 0));
    if (bonusTokens === 0 && rebuyPoints === 0) return;

    const packageName = String(pkg.name || "");
    // Lances bônus e pontos de recompra entram NA HORA em que a recarga do amigo é paga
    // (decisão do negócio). Se essa recarga sofrer MED/estorno, reversePaymentInTx tira de
    // volta o que ainda estiver no saldo. ON CONFLICT: 1x por amigo, mesmo com webhook repetido.
    const grantRes = await client.query(
      `INSERT INTO referral_reward_grants (
         beneficiary_user_id, referred_user_id, payment_id, package_id,
         package_name, bonus_tokens, rebuy_points, points_status, points_release_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'released', NULL)
       ON CONFLICT (referred_user_id) DO NOTHING
       RETURNING id`,
      [benId, pay.user_id, paymentId, pay.package_id, packageName, bonusTokens, rebuyPoints]
    );
    if (!grantRes.rowCount) return;

    const uUpd = await client.query(
      `UPDATE users
       SET bonus_tokens = bonus_tokens + $1,
           rebuy_points = rebuy_points + $2
       WHERE id = $3
       RETURNING rebuy_points`,
      [bonusTokens, rebuyPoints, benId]
    );
    if (rebuyPoints > 0 && uUpd.rowCount) {
      await client.query(
        `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, reference_id, description)
         VALUES ($1, 'rebuy_credit', $2, $3, $4, $5)`,
        [
          benId,
          rebuyPoints,
          Number(uUpd.rows[0]?.rebuy_points || 0),
          paymentId,
          `Bônus de indicação (1ª recarga de amigo — ${packageName})`,
        ]
      );
    }

    await writeAuditLog(
      {
        actorUserId: null,
        action: "referral.reward_granted",
        targetType: "user",
        targetId: benId,
        metadata: {
          referredUserId: String(pay.user_id),
          paymentId,
          packageId: String(pay.package_id),
          packageName,
          bonusTokens,
          rebuyPoints,
        },
      },
      client
    );
    return;
  }

  const result = computePurchaseCommission({
    amountCents: Number(pay.amount_cents),
    mode,
    rateBps,
    cpaCents,
    isFirstPurchase,
    minPurchaseCents: Number(settings.commission_min_purchase_cents),
    maxPctOfPurchase: Number(settings.commission_max_pct_of_purchase),
  });
  if (result.amountCents <= 0) return;

  await client.query(
    `INSERT INTO referral_commissions (
       beneficiary_user_id, referred_user_id, payment_id, kind,
       rate_bps, amount_cents, status, releases_at, details
     ) VALUES ($1, $2, $3, $4, $5, $6, 'holding', NOW() + make_interval(days => $7), $8)
     ON CONFLICT (payment_id) DO NOTHING`,
    [
      benId,
      pay.user_id,
      paymentId,
      kind,
      result.rateBps,
      result.amountCents,
      Number(settings.commission_hold_days),
      JSON.stringify({
        mode,
        isFirstPurchase,
        configuredBps:
          mode === "percent" || (mode === "cpa" && !isFirstPurchase) ? rateBps : undefined,
        cpaCents: mode === "cpa" && isFirstPurchase ? cpaCents : undefined,
        uncappedCents: result.uncappedCents,
        limitedBy: result.limitedBy,
      }),
    ]
  );
}

/** Credita lances/comissão (pacote) ou libera a entrega (arremate). */
async function creditPaymentInTx(
  client: pg.PoolClient,
  pay: Record<string, any>,
  raw: unknown
) {
  const paymentId = String(pay.id);
  await client.query(
    `UPDATE payments
     SET status = 'paid',
         paid_at = COALESCE(paid_at, NOW()),
         tokens_credited = TRUE,
         paid_tokens_remaining = paid_tokens,
         bonus_tokens_remaining = bonus_tokens,
         raw_webhook = COALESCE($1::jsonb, raw_webhook)
     WHERE id = $2`,
    [raw ? JSON.stringify(raw) : null, paymentId]
  );

  if (pay.kind === "token_package") {
    await client.query(
      `UPDATE users
       SET paid_tokens = paid_tokens + $1,
           bonus_tokens = bonus_tokens + $2,
           cpf_verified = TRUE
       WHERE id = $3`,
      [Number(pay.paid_tokens), Number(pay.bonus_tokens), pay.user_id]
    );

    await creditPurchaseCommissionInTx(client, pay);
  } else if (pay.kind === "auction_win" && pay.auction_id) {
    // PIX do arremate confirmado depois que o prazo venceu e a varredura já tinha cancelado a
    // entrega (ex.: confirmação da gateway atrasada): o cliente pagou, então a entrega volta a
    // valer. Só reabre o que a própria varredura cancelou; cancelamento feito pelo admin fica
    // como está e a conferência automática avisa.
    const expiredShip = await client.query(
      `SELECT s.id, s.product_id,
              COALESCE((al.metadata->>'stockReturned')::boolean, FALSE) AS stock_returned
       FROM shipments s
       JOIN LATERAL (
         SELECT metadata FROM audit_logs
         WHERE action = 'shipment.expired_unpaid' AND target_type = 'shipment' AND target_id = s.id::text
         ORDER BY created_at DESC
         LIMIT 1
       ) al ON TRUE
       WHERE s.auction_id = $1 AND s.user_id = $2 AND s.source = 'auction_win' AND s.status = 'canceled'
       FOR UPDATE OF s`,
      [pay.auction_id, pay.user_id]
    );
    for (const s of expiredShip.rows) {
      // A unidade tinha voltado ao estoque: segura de novo se ainda houver (sem estoque, compra depois).
      let reserved = false;
      if (s.stock_returned && s.product_id) {
        const st = await client.query(
          `UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0 RETURNING id`,
          [s.product_id]
        );
        reserved = Boolean(st.rowCount);
      }
      await client.query(
        `UPDATE shipments SET status = 'awaiting_payment', stock_reserved = $2, updated_at = NOW()
         WHERE id = $1`,
        [s.id, reserved]
      );
      await writeAuditLog(
        {
          actorUserId: null,
          action: "shipment.reopened_late_payment",
          targetType: "shipment",
          targetId: String(s.id),
          metadata: {
            auctionId: String(pay.auction_id),
            userId: String(pay.user_id),
            paymentId,
            stockReserved: reserved,
          },
        },
        client
      );
    }

    // Quem escolheu dinheiro não precisa de endereço: vai informar a chave PIX do prêmio.
    await client.query(
      `UPDATE shipments SET status = 'cash_pending', updated_at = NOW()
       WHERE auction_id = $1 AND user_id = $2 AND status = 'awaiting_payment'
         AND delivery_choice = 'cash'`,
      [pay.auction_id, pay.user_id]
    );
    const addrRes = await client.query(
      `SELECT cep, street, number, complement, district, city, state
       FROM user_addresses WHERE user_id = $1`,
      [pay.user_id]
    );
    const hasAddress = Boolean(addrRes.rowCount && addrRes.rowCount > 0);
    await client.query(
      `UPDATE shipments
       SET status = $1,
           address_snapshot = COALESCE($2, address_snapshot),
           updated_at = NOW()
       WHERE auction_id = $3 AND user_id = $4 AND status = 'awaiting_payment'`,
      [
        hasAddress ? "preparing" : "awaiting_address",
        hasAddress ? JSON.stringify(addrRes.rows[0]) : null,
        pay.auction_id,
        pay.user_id,
      ]
    );
  }
}

/**
 * Pagamento confirmado que voltou atrás (chargeback/estorno pelo provedor):
 * retira os lances ainda não usados daquela compra, revoga comissões e, em
 * chargeback, bloqueia a conta para análise.
 */
async function reversePaymentInTx(
  client: pg.PoolClient,
  pay: Record<string, any>,
  user: Record<string, any>,
  finalStatus: "chargedback" | "refunded"
) {
  // Reembolso CDC nosso já retirou os lances desta compra.
  const alreadyRevoked = pay.refund_status !== null && pay.refund_status !== undefined;
  const paidRevoke = alreadyRevoked
    ? 0
    : Math.min(Number(pay.paid_tokens_remaining), Number(user.paid_tokens));
  const bonusRevoke = alreadyRevoked
    ? 0
    : Math.min(Number(pay.bonus_tokens_remaining), Number(user.bonus_tokens));

  if (paidRevoke > 0 || bonusRevoke > 0) {
    await client.query(
      `UPDATE users SET paid_tokens = paid_tokens - $1, bonus_tokens = bonus_tokens - $2 WHERE id = $3`,
      [paidRevoke, bonusRevoke, pay.user_id]
    );
  }

  await client.query(
    `UPDATE payments
     SET status = $1,
         dispute_status = $1,
         disputed_at = COALESCE(disputed_at, NOW()),
         paid_tokens_remaining = 0,
         bonus_tokens_remaining = 0
     WHERE id = $2`,
    [finalStatus, pay.id]
  );

  await client.query(
    `UPDATE referral_commissions SET status = 'revoked'
     WHERE status IN ('holding', 'available')
       AND (payment_id = $1
            OR id IN (SELECT commission_id FROM revshare_payments WHERE payment_id = $1))`,
    [pay.id]
  );

  // Revoga prêmio do "Indique e ganhe" (lances bônus + pontos) se a 1ª recarga do amigo foi estornada/contestada.
  const grantRes = await client.query(
    `SELECT id, beneficiary_user_id, referred_user_id, package_name, bonus_tokens, rebuy_points, points_status
     FROM referral_reward_grants
     WHERE payment_id = $1 AND revoked_at IS NULL
     FOR UPDATE`,
    [pay.id]
  );
  if (grantRes.rowCount && grantRes.rowCount > 0) {
    const grant = grantRes.rows[0];
    const benId = String(grant.beneficiary_user_id);
    const benRes = await client.query(
      `SELECT bonus_tokens, rebuy_points FROM users WHERE id = $1 FOR UPDATE`,
      [benId]
    );
    const ben = benRes.rows[0];
    const bonusRevoke = ben
      ? Math.min(Number(grant.bonus_tokens || 0), Number(ben.bonus_tokens || 0))
      : 0;
    // Pontos "holding" (grants antigos, antes da 026) nunca entraram no saldo: só cancela a liberação.
    const rebuyRevoke =
      ben && grant.points_status !== "holding"
        ? Math.min(Number(grant.rebuy_points || 0), Number(ben.rebuy_points || 0))
        : 0;

    if (ben && (bonusRevoke > 0 || rebuyRevoke > 0)) {
      const upd = await client.query(
        `UPDATE users
         SET bonus_tokens = bonus_tokens - $1,
             rebuy_points = rebuy_points - $2
         WHERE id = $3
         RETURNING rebuy_points`,
        [bonusRevoke, rebuyRevoke, benId]
      );
      if (rebuyRevoke > 0) {
        await client.query(
          `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, reference_id, description)
           VALUES ($1, 'refund', $2, $3, $4, $5)`,
          [
            benId,
            -rebuyRevoke,
            Number(upd.rows[0]?.rebuy_points || 0),
            pay.id,
            `Estorno bônus de indicação (${String(grant.package_name || "")})`,
          ]
        );
      }
    }

    await client.query(
      `UPDATE referral_reward_grants SET revoked_at = NOW(), points_status = 'revoked' WHERE id = $1`,
      [grant.id]
    );
    await writeAuditLog(
      {
        actorUserId: null,
        action: "referral.reward_revoked",
        targetType: "user",
        targetId: benId,
        metadata: {
          paymentId: String(pay.id),
          referredUserId: String(grant.referred_user_id),
          bonusRevoke,
          rebuyRevoke,
          reason: finalStatus,
        },
      },
      client
    );
  }

  if (finalStatus === "chargedback") {
    await client.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [pay.user_id]);
    await client.query(
      `UPDATE autobids SET active = FALSE, updated_at = NOW() WHERE user_id = $1`,
      [pay.user_id]
    );
  }

  if (pay.kind === "auction_win" && pay.auction_id) {
    // Só volta a "aguardando pagamento" se não houver outro PIX do mesmo arremate ainda pago.
    await client.query(
      `UPDATE shipments SET status = 'awaiting_payment', updated_at = NOW()
       WHERE auction_id = $1 AND status IN ('awaiting_address', 'preparing', 'cash_pending')
         AND NOT EXISTS (
           SELECT 1 FROM payments op
           WHERE op.auction_id = $1 AND op.kind = 'auction_win' AND op.status = 'paid' AND op.id <> $2
         )`,
      [pay.auction_id, pay.id]
    );
  }

  return { paidRevoke, bonusRevoke };
}

/**
 * Aplica um status de cobrança vindo do provedor, do admin ou do simulador.
 * Idempotente: repetir o mesmo status não credita nem estorna duas vezes.
 * Ordem de locks: users → payments (a mesma dos lances), evitando deadlock.
 */
export async function applyChargeStatus(
  paymentId: string,
  update: ChargeStatusUpdate,
  options: ChargeStatusOptions = {}
): Promise<PaymentDto> {
  const owner = await pool.query(`SELECT user_id, provider FROM payments WHERE id = $1`, [paymentId]);
  if (owner.rowCount === 0) throw new PaymentError(404, "Pagamento não encontrado");
  const provider = String(owner.rows[0].provider);

  try {
    await withTransaction(async (client) => {
      const userRes = await client.query(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [
        owner.rows[0].user_id,
      ]);
      const payRes = await client.query(`SELECT * FROM payments WHERE id = $1 FOR UPDATE`, [
        paymentId,
      ]);
      const user = userRes.rows[0];
      const pay = payRes.rows[0];
      if (!pay || !user) throw new PaymentError(404, "Pagamento não encontrado");

      if (options.webhookEventId) {
        await client.query(
          `INSERT INTO processed_webhook_events (provider, external_event_id, event_type)
           VALUES ($1, $2, $3)
           ON CONFLICT (provider, external_event_id) DO NOTHING`,
          [provider, options.webhookEventId, options.eventType || `charge.${update.status}`]
        );
      }

      await client.query(
        `UPDATE payments
         SET gateway_status = COALESCE($1, gateway_status),
             provider_e2e = COALESCE($2, provider_e2e),
             provider_tx_id = COALESCE($3, provider_tx_id),
             fee_cents = COALESCE($4, fee_cents)
         WHERE id = $5`,
        [
          update.rawStatus || update.status,
          update.e2e || null,
          update.providerTxId || null,
          update.feeCents ?? null,
          paymentId,
        ]
      );

      const audit = (action: string, metadata: Record<string, unknown> = {}) =>
        writeAuditLog(
          {
            actorUserId: options.actorUserId ?? null,
            action,
            targetType: "payment",
            targetId: paymentId,
            metadata: {
              kind: pay.kind,
              provider,
              amountCents: Number(pay.amount_cents),
              fromStatus: pay.status,
              gatewayStatus: update.rawStatus || update.status,
              ...metadata,
            },
            requestId: options.requestId ?? null,
          },
          client
        );

      switch (update.status) {
        case "paid": {
          if (
            update.amountCents !== undefined &&
            update.amountCents !== Number(pay.amount_cents)
          ) {
            await audit("payment.amount_mismatch", { paidCents: update.amountCents });
            console.error(
              `[payment] valor divergente em ${paymentId}: esperado ${pay.amount_cents}, recebido ${update.amountCents}`
            );
            return;
          }
          if (pay.status === "contested") {
            // Disputa resolvida a nosso favor: volta a valer (a conta segue bloqueada até o admin revisar).
            await client.query(
              `UPDATE payments SET status = 'paid', dispute_status = 'resolved' WHERE id = $1`,
              [paymentId]
            );
            await client.query(
              `UPDATE referral_commissions rc
               SET status = 'holding', releases_at = GREATEST(rc.releases_at, NOW())
               WHERE rc.status = 'revoked'
                 AND (rc.payment_id = $1
                      OR (rc.id IN (SELECT commission_id FROM revshare_payments WHERE payment_id = $1)
                          -- revshare só volta se nenhuma outra compra da apuração seguir em disputa/estorno
                          AND NOT EXISTS (
                            SELECT 1 FROM revshare_payments rp
                            JOIN payments op ON op.id = rp.payment_id
                            WHERE rp.commission_id = rc.id AND op.id <> $1
                              AND (op.status IN ('contested', 'chargedback', 'refunded')
                                   OR op.refund_status IS NOT NULL))))`,
              [paymentId]
            );
            await audit("payment.dispute_resolved");
            return;
          }
          if (pay.tokens_credited || pay.status === "paid") return;
          if (!["pending", "expired", "failed"].includes(String(pay.status))) {
            // Reembolsado/estornado: nunca volta a creditar.
            await audit("payment.paid_ignored");
            return;
          }
          await creditPaymentInTx(client, pay, update.raw ?? null);
          await audit("payment.confirmed");
          return;
        }

        case "expired": {
          if (pay.status === "pending") {
            await client.query(`UPDATE payments SET status = 'expired' WHERE id = $1`, [paymentId]);
          }
          return;
        }

        case "canceled": {
          if (pay.status === "pending" || pay.status === "expired") {
            await client.query(`UPDATE payments SET status = 'failed' WHERE id = $1`, [paymentId]);
            return;
          }
          if (pay.tokens_credited && (pay.status === "paid" || pay.status === "contested")) {
            // Alguns adquirentes gravam a reversão de uma cobrança paga como canceled.
            const r = await reversePaymentInTx(client, pay, user, "chargedback");
            await audit("payment.reversed", r);
          }
          return;
        }

        case "contested": {
          if (pay.status !== "paid") return;
          await client.query(
            `UPDATE payments
             SET status = 'contested', dispute_status = 'contested', disputed_at = NOW()
             WHERE id = $1`,
            [paymentId]
          );
          await client.query(
            `UPDATE referral_commissions SET status = 'revoked'
             WHERE status IN ('holding', 'available')
               AND (payment_id = $1
                    OR id IN (SELECT commission_id FROM revshare_payments WHERE payment_id = $1))`,
            [paymentId]
          );
          // MED aberto: congela a conta (lances e compras) até o admin analisar.
          await client.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [pay.user_id]);
          await client.query(
            `UPDATE autobids SET active = FALSE, updated_at = NOW() WHERE user_id = $1`,
            [pay.user_id]
          );
          await audit("payment.contested");
          return;
        }

        case "chargedback":
        case "refunded": {
          if (pay.status !== "paid" && pay.status !== "contested") return;
          const r = await reversePaymentInTx(client, pay, user, update.status);
          await audit(`payment.${update.status}`, r);
          return;
        }

        default:
          // pending / unknown: nada a fazer além de registrar o status bruto.
          return;
      }
    });
  } catch (err) {
    if (!isPgUniqueViolation(err).isUnique) throw err;
  }

  return requirePaymentDto(paymentId);
}

/** Confirmação manual (admin) ou pelo simulador local. */
export async function confirmPaymentPaid(
  paymentId: string,
  rawWebhook: unknown = null,
  options?: ChargeStatusOptions
): Promise<PaymentDto> {
  return applyChargeStatus(paymentId, { status: "paid", raw: rawWebhook }, options);
}

export async function confirmPaymentByExternalId(
  provider: string,
  externalId: string,
  rawWebhook: unknown,
  webhookEventId?: string,
  eventType?: string
): Promise<PaymentDto | null> {
  const res = await pool.query(
    `SELECT id FROM payments WHERE provider = $1 AND external_id = $2 LIMIT 1`,
    [provider, externalId]
  );
  if (res.rowCount === 0) return null;
  return applyChargeStatus(
    String(res.rows[0].id),
    { status: "paid", raw: rawWebhook },
    {
      webhookEventId: webhookEventId || `${provider}:${externalId}:paid`,
      eventType: eventType || "payment.paid",
    }
  );
}

/**
 * Recebe um aviso de mudança de cobrança (webhook ou varredura) e aplica o
 * status. Para provedores reais o corpo do webhook é só o gatilho: o status
 * e o valor vêm da consulta ao provedor.
 */
export async function syncChargeFromProvider(
  adapter: PaymentGatewayAdapter,
  externalId: string,
  hint?: ChargeStatusUpdate,
  options: ChargeStatusOptions = {}
): Promise<PaymentDto | null> {
  const res = await pool.query(
    `SELECT id FROM payments WHERE provider = $1 AND external_id = $2 LIMIT 1`,
    [adapter.name, externalId]
  );
  if (res.rowCount === 0) return null;
  const paymentId = String(res.rows[0].id);

  let update: ChargeStatusUpdate;
  if (adapter.confirmsViaStatusQuery || !hint) {
    const truth = await adapter.getChargeStatus(externalId);
    update = {
      status: truth.status,
      rawStatus: truth.rawStatus,
      amountCents: truth.amountCents,
      feeCents: truth.feeCents,
      e2e: truth.e2e,
      providerTxId: truth.providerTxId,
      raw: hint?.raw ?? truth,
    };
  } else {
    update = hint;
  }

  await pool.query(`UPDATE payments SET last_status_check_at = NOW() WHERE id = $1`, [paymentId]);
  return applyChargeStatus(paymentId, update, options);
}

/** Janela em que um PIX ainda pode sofrer MED (regra do Banco Central: até 80 dias) + folga. */
export const MED_WINDOW_DAYS = 85;

/**
 * Varredura de segurança para webhooks perdidos (ou ambiente local sem URL
 * pública): consulta cobranças reais em aberto, espaçando as consultas.
 * Também reconsulta, a cada 6h, cobranças já pagas/contestadas dentro da janela de MED:
 * se o aviso de contestação/estorno da Veno se perder, a conta é bloqueada do mesmo jeito.
 */
export async function reconcileOpenCharges(limit = 10, settledLimit = 3): Promise<number> {
  const adapters = gatewayRegistry.listAdapters().filter((a) => a.confirmsViaStatusQuery);
  let checked = 0;
  for (const adapter of adapters) {
    const open = await pool.query(
      `SELECT external_id FROM payments
       WHERE provider = $1
         AND status IN ('pending', 'expired')
         AND created_at > NOW() - INTERVAL '3 hours'
         AND (last_status_check_at IS NULL OR last_status_check_at < NOW() - INTERVAL '15 seconds')
       ORDER BY last_status_check_at ASC NULLS FIRST
       LIMIT $2`,
      [adapter.name, limit]
    );
    const settled = await pool.query(
      `SELECT external_id FROM payments
       WHERE provider = $1
         AND status IN ('paid', 'contested')
         AND external_id IS NOT NULL
         AND created_at > NOW() - make_interval(days => $3)
         AND (last_status_check_at IS NULL OR last_status_check_at < NOW() - INTERVAL '6 hours')
       ORDER BY last_status_check_at ASC NULLS FIRST
       LIMIT $2`,
      [adapter.name, settledLimit, MED_WINDOW_DAYS]
    );
    for (const row of [...open.rows, ...settled.rows]) {
      try {
        await syncChargeFromProvider(adapter, String(row.external_id));
        checked += 1;
      } catch (err) {
        await pool.query(
          `UPDATE payments SET last_status_check_at = NOW() WHERE provider = $1 AND external_id = $2`,
          [adapter.name, row.external_id]
        );
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[reconcile:${adapter.name}] ${row.external_id}: ${msg}`);
      }
    }
  }
  return checked;
}

// ---------------------------------------------------------------------------
// Reembolso: não há desistência pelo cliente. Mantém só a finalização de
// devoluções antigas que ainda cheguem por webhook de Cash Out.
// ---------------------------------------------------------------------------

function resolvePixDestination(
  pixKey: string | null | undefined,
  holderCpf: string
): { pixKey: string; pixType: PixKeyType; document: string } {
  const key = (pixKey || "").trim() || holderCpf;
  const classified = classifyCashoutPixKey(key, holderCpf);
  if (!classified.ok) throw new PaymentError(400, classified.error);
  return { pixKey: classified.pixKey, pixType: classified.pixType, document: classified.document };
}

/**
 * Fase 1 (transação): retira os lances não usados da compra, revoga a comissão
 * e marca o reembolso como 'processing'.
 * Fase 2 (fora da transação): envia o PIX de devolução por Cash Out.
 * Assim nunca sai dinheiro com o banco dizendo que a compra segue paga.
 */
async function finalizeRefund(paymentId: string, note: string) {
  const res = await pool.query(
    `UPDATE payments
     SET status = 'refunded', refund_status = 'refunded', refunded_at = NOW(), refund_failure_reason = NULL
     WHERE id = $1 AND refund_status = 'processing'
     RETURNING id`,
    [paymentId]
  );
  if (res.rowCount) {
    await writeAuditLog({
      actorUserId: null,
      action: "payment.refunded",
      targetType: "payment",
      targetId: paymentId,
      metadata: { note },
    });
  }
}

// ---------------------------------------------------------------------------
// Saques de comissão (indicação/afiliado) por Cash Out
// ---------------------------------------------------------------------------

/**
 * Envia o PIX de um resgate já marcado como 'processing'. Falha definitiva
 * (dados inválidos, limite) vira 'failed' e o valor volta ao saldo do usuário.
 */
export async function dispatchRedemptionPayout(redemptionId: string): Promise<void> {
  const res = await pool.query(
    `SELECT rr.*, u.name AS user_name, u.cpf AS user_cpf
     FROM referral_redemptions rr JOIN users u ON u.id = rr.user_id
     WHERE rr.id = $1`,
    [redemptionId]
  );
  const r = res.rows[0];
  if (!r || r.status !== "processing" || r.external_id) return;

  const fail = async (reason: string, definitive: boolean) => {
    await pool.query(
      `UPDATE referral_redemptions
       SET failure_reason = $1,
           status = CASE WHEN $2 THEN 'failed' ELSE status END,
           processed_at = CASE WHEN $2 THEN NOW() ELSE processed_at END
       WHERE id = $3`,
      [reason.slice(0, 500), definitive, redemptionId]
    );
    console.error(`[payout] ${redemptionId}: ${reason}`);
  };

  const adapter = gatewayRegistry.getByName(String(r.provider));
  if (!adapter) {
    await fail(`Provedor "${r.provider}" não está configurado`, true);
    return;
  }

  let destination;
  try {
    destination = resolvePixDestination(String(r.pix_key || ""), String(r.user_cpf));
  } catch (err) {
    await fail(err instanceof Error ? err.message : "Chave PIX inválida", true);
    return;
  }

  try {
    const out = await adapter.sendPixPayout({
      idempotencyKey: `payout-${redemptionId}-${Number(r.payout_attempts) || 1}`,
      amountCents: Number(r.amount_cents),
      name: String(r.user_name),
      document: destination.document,
      pixKey: destination.pixKey,
      pixType: destination.pixType,
      description: r.kind === "affiliate" ? "Comissão de afiliado" : "Indique e ganhe",
    });
    await pool.query(
      `UPDATE referral_redemptions SET external_id = $1, fee_cents = $2, failure_reason = NULL WHERE id = $3`,
      [out.externalId, out.feeCents, redemptionId]
    );
    if (out.status === "completed") {
      await pool.query(
        `UPDATE referral_redemptions SET status = 'completed', processed_at = NOW()
         WHERE id = $1 AND status = 'processing'`,
        [redemptionId]
      );
    }
    if (out.status === "canceled") await fail("Saque cancelado pelo provedor", true);
  } catch (err) {
    if (err instanceof GatewayError) {
      await fail(`${err.code}: ${err.message}`, !err.transient);
      return;
    }
    await fail(err instanceof Error ? err.message : "Erro ao enviar saque", false);
  }
}

/** Aplica o webhook de Cash Out (saque de comissão ou devolução CDC). */
export async function applyPayoutStatus(
  provider: string,
  externalId: string,
  status: PayoutStatus,
  feeCents?: number
): Promise<"redemption" | "refund" | "not_found"> {
  if (status === "completed") {
    const red = await pool.query(
      `UPDATE referral_redemptions
       SET status = 'completed', processed_at = NOW(), fee_cents = COALESCE($3, fee_cents)
       WHERE provider = $1 AND external_id = $2 AND status = 'processing'
       RETURNING id`,
      [provider, externalId, feeCents ?? null]
    );
    if (red.rowCount) return "redemption";
  } else if (status === "canceled") {
    const red = await pool.query(
      `UPDATE referral_redemptions
       SET status = 'failed', processed_at = NOW(), failure_reason = 'Saque cancelado/estornado pelo provedor'
       WHERE provider = $1 AND external_id = $2 AND status IN ('processing', 'completed')
       RETURNING id`,
      [provider, externalId]
    );
    if (red.rowCount) return "redemption";
  }

  const pay = await pool.query(
    `SELECT id FROM payments WHERE provider = $1 AND refund_external_id = $2`,
    [provider, externalId]
  );
  if (pay.rowCount) {
    const paymentId = String(pay.rows[0].id);
    if (status === "completed") {
      await finalizeRefund(paymentId, "payout webhook completed");
    } else if (status === "canceled") {
      await pool.query(
        `UPDATE payments
         SET refund_status = 'failed', refund_failure_reason = 'Saque de reembolso cancelado pelo provedor'
         WHERE id = $1 AND refund_status IN ('processing', 'refunded')`,
        [paymentId]
      );
    }
    return "refund";
  }

  const known = await pool.query(
    `SELECT 1 FROM referral_redemptions WHERE provider = $1 AND external_id = $2`,
    [provider, externalId]
  );
  return known.rowCount ? "redemption" : "not_found";
}

/**
 * Pontos do Indique e Ganhe agora entram na hora. Esta rotina só libera grants antigos que
 * ficaram "retidos" na versão anterior (a migração 026 antecipa o prazo deles). Só libera se a
 * recarga do amigo segue paga; contestada espera; estornada cancela.
 */
export async function releaseReferralRewardPoints(limit = 50): Promise<number> {
  return withTransaction(async (client) => {
    const due = await client.query(
      `SELECT g.id, g.beneficiary_user_id, g.rebuy_points, g.package_name, g.payment_id,
              p.status AS pay_status
       FROM referral_reward_grants g
       JOIN payments p ON p.id = g.payment_id
       WHERE g.points_status = 'holding'
         AND g.revoked_at IS NULL
         AND g.points_release_at <= NOW()
       ORDER BY g.points_release_at
       LIMIT $1
       FOR UPDATE OF g SKIP LOCKED`,
      [limit]
    );
    let released = 0;
    for (const g of due.rows) {
      const payStatus = String(g.pay_status);
      if (payStatus === "contested") continue;
      if (payStatus !== "paid") {
        await client.query(
          `UPDATE referral_reward_grants SET points_status = 'revoked', revoked_at = COALESCE(revoked_at, NOW())
           WHERE id = $1`,
          [g.id]
        );
        continue;
      }
      const points = Math.max(0, Number(g.rebuy_points || 0));
      const upd = await client.query(
        `UPDATE users SET rebuy_points = rebuy_points + $1 WHERE id = $2 RETURNING rebuy_points`,
        [points, g.beneficiary_user_id]
      );
      if (points > 0 && upd.rowCount) {
        await client.query(
          `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, reference_id, description)
           VALUES ($1, 'rebuy_credit', $2, $3, $4, $5)`,
          [
            g.beneficiary_user_id,
            points,
            Number(upd.rows[0].rebuy_points || 0),
            g.payment_id,
            `Bônus de indicação (1ª recarga de amigo — ${String(g.package_name || "")})`,
          ]
        );
      }
      await client.query(`UPDATE referral_reward_grants SET points_status = 'released' WHERE id = $1`, [g.id]);
      released += 1;
    }
    return released;
  });
}

/**
 * Arremate não pago no prazo do painel (winner_payment_hours): a entrega é cancelada e, se o
 * estoque tinha sido baixado por ela, a unidade volta. Nunca mexe em arremate com PIX pago,
 * contestado ou ainda válido.
 */
export async function expireUnpaidAuctionWins(limit = 50): Promise<number> {
  const settings = await getPlatformSettings();
  const hours = Math.max(1, Number(settings.winner_payment_hours || 48));
  return withTransaction(async (client) => {
    const due = await client.query(
      `SELECT s.id, s.auction_id, s.product_id, s.user_id, s.stock_reserved
       FROM shipments s
       JOIN auctions a ON a.id = s.auction_id
       WHERE s.source = 'auction_win'
         AND s.status = 'awaiting_payment'
         AND s.is_manual = FALSE
         AND a.finished_at IS NOT NULL
         AND a.finished_at + make_interval(hours => $1) < NOW()
         AND NOT EXISTS (
           SELECT 1 FROM payments p
           WHERE p.auction_id = s.auction_id AND p.kind = 'auction_win'
             AND (p.status IN ('paid', 'contested') OR (p.status = 'pending' AND p.expires_at > NOW()))
         )
       ORDER BY a.finished_at
       LIMIT $2
       FOR UPDATE OF s SKIP LOCKED`,
      [hours, limit]
    );
    for (const s of due.rows) {
      await client.query(
        `UPDATE shipments SET status = 'canceled', stock_reserved = FALSE, updated_at = NOW() WHERE id = $1`,
        [s.id]
      );
      if (s.stock_reserved && s.product_id) {
        await client.query(`UPDATE products SET stock = stock + 1 WHERE id = $1`, [s.product_id]);
      }
      await writeAuditLog(
        {
          actorUserId: null,
          action: "shipment.expired_unpaid",
          targetType: "shipment",
          targetId: String(s.id),
          metadata: {
            auctionId: String(s.auction_id),
            userId: String(s.user_id),
            hours,
            stockReturned: Boolean(s.stock_reserved),
          },
        },
        client
      );
    }
    return due.rowCount || 0;
  });
}
