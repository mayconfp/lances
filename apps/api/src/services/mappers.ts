import {
  formatShortName,
  type AuctionDto,
  type BidDto,
  type PackageDto,
  type PaymentDto,
  type ProductDto,
  type ShipmentDto,
} from "@lances/shared";
import { publicUserKey } from "../core/public-id.js";
import { getEffectiveTargetRevenueCents } from "./auction-meta.js";

export function mapProductRow(
  row: Record<string, unknown>,
  includeInternal = false
): ProductDto {
  const images = Array.isArray(row.images) ? (row.images as string[]) : [];
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    description: String(row.description),
    images,
    retailPriceCents: Number(row.retail_price_cents),
    ...(includeInternal ? { costCents: Number(row.cost_cents || 0) } : {}),
    stock: Number(row.stock || 0),
    rebuyPricePoints:
      row.rebuy_price_points === null || row.rebuy_price_points === undefined
        ? null
        : Number(row.rebuy_price_points),
    active: Boolean(row.active),
    alwaysOn: Boolean(row.always_on),
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

export function mapAuctionRow(row: Record<string, unknown>): AuctionDto {
  const images = Array.isArray(row.product_images)
    ? (row.product_images as string[])
    : [];
  const retailPriceCents = Number(row.product_retail_price_cents);

  return {
    id: String(row.id),
    status: row.status as AuctionDto["status"],
    priceCents: Number(row.price_cents),
    bidIncrementCents: Number(row.bid_increment_cents),
    bidCostTokens: Number(row.bid_cost_tokens),
    timerSeconds: Number(row.timer_seconds),
    timeTbd: Boolean(row.time_tbd),
    scheduledFor: row.scheduled_for
      ? new Date(String(row.scheduled_for)).toISOString()
      : null,
    startsAt: row.starts_at
      ? new Date(String(row.starts_at)).toISOString()
      : null,
    endsAt: row.ends_at ? new Date(String(row.ends_at)).toISOString() : null,
    finishedAt: row.finished_at
      ? new Date(String(row.finished_at)).toISOString()
      : null,
    bidCount: Number(row.bid_count || 0),
    // Público: código anônimo no lugar do ID real; username (= código de indicação) nunca sai.
    lastBidderId: publicUserKey(row.last_bidder_id ? String(row.last_bidder_id) : null),
    lastBidder: null,
    lastBidderName: row.last_bidder_name
      ? formatShortName(String(row.last_bidder_name))
      : null,
    lastBidderPlace: row.last_bidder_state
      ? String(row.last_bidder_state).trim()
      : null,
    winnerId: publicUserKey(row.winner_id ? String(row.winner_id) : null),
    winner: null,
    winnerName: row.winner_name
      ? formatShortName(String(row.winner_name))
      : null,
    winnerPlace: row.winner_state ? String(row.winner_state).trim() : null,
    proofVideoUrl: row.proof_video_url ? String(row.proof_video_url) : null,
    product: {
      id: String(row.product_id),
      name: String(row.product_name),
      slug: String(row.product_slug),
      description: String(row.product_description),
      images,
      retailPriceCents,
    },
  };
}

export function mapAdminAuctionRow(row: Record<string, unknown>): AuctionDto {
  const base = {
    ...mapAuctionRow(row),
    // O admin vê os IDs e usernames reais.
    lastBidderId: row.last_bidder_id ? String(row.last_bidder_id) : null,
    lastBidder: row.last_bidder_username ? String(row.last_bidder_username) : null,
    winnerId: row.winner_id ? String(row.winner_id) : null,
    winner: row.winner_username ? String(row.winner_username) : null,
  };
  const targetRevenueCents = Number(row.target_revenue_cents || 0);
  const revenueMultiplier = Number(row.revenue_multiplier ?? 5);
  // Mesmo cálculo que decide o arremate (piso no preço de loja, multiplicador inválido = 5x).
  const effectiveTargetCents = getEffectiveTargetRevenueCents({
    ...row,
    retail_price_cents: base.product.retailPriceCents,
  });
  const paidTokensSpent =
    row.paid_tokens_spent !== undefined && row.paid_tokens_spent !== null
      ? Number(row.paid_tokens_spent)
      : Number(row.real_manual_bids || 0) * base.bidCostTokens;

  return {
    ...base,
    adminReserve: {
      autoExtendEnabled: Boolean(row.auto_extend_enabled),
      targetRevenueCents,
      revenueMultiplier,
      effectiveTargetCents,
      realRevenueCents: paidTokensSpent * 100,
      maxDurationSeconds:
        row.max_duration_seconds !== null && row.max_duration_seconds !== undefined
          ? Number(row.max_duration_seconds)
          : null,
      deadlineAt: row.deadline_at
        ? new Date(String(row.deadline_at)).toISOString()
        : null,
      queuePosition:
        row.queue_position !== null && row.queue_position !== undefined ? Number(row.queue_position) : null,
      autoRequeue: Boolean(row.auto_requeue),
      guardExtensionSeconds:
        row.guard_extension_seconds !== null &&
        row.guard_extension_seconds !== undefined
          ? Number(row.guard_extension_seconds)
          : 600,
      demoWinnerUserId: row.demo_winner_user_id ? String(row.demo_winner_user_id) : null,
      demoWinnerName: row.demo_winner_name ? String(row.demo_winner_name) : null,
      demoWinnerMinBids: Number(row.demo_winner_min_bids || 0),
      demoWinnerBidsCount: Number(row.demo_winner_bids_count || 0),
    },
  };
}

export function mapBidRow(
  row: Record<string, unknown>,
  includeAdmin = false
): BidDto {
  return {
    id: Number(row.id),
    auctionId: String(row.auction_id),
    priceCents: Number(row.price_cents),
    ...(includeAdmin
      ? {
          source: row.source === "auto" ? "auto" : "manual",
          tokenBucket: row.token_bucket as BidDto["tokenBucket"],
          userId: String(row.user_id),
        }
      : {}),
    createdAt: new Date(String(row.created_at)).toISOString(),
    username: includeAdmin ? String(row.username) : String(publicUserKey(String(row.user_id))),
    name: formatShortName(String(row.name)),
    place: String(row.state).trim(),
  };
}

export function mapPackageRow(row: Record<string, unknown>): PackageDto {
  const paidTokens = Number(row.paid_tokens);
  const bonusTokens = Number(row.bonus_tokens);
  return {
    id: String(row.id),
    name: String(row.name),
    priceCents: Number(row.price_cents),
    paidTokens,
    bonusTokens,
    totalTokens: paidTokens + bonusTokens,
    highlight: Boolean(row.highlight),
    active: Boolean(row.active),
    sortOrder: Number(row.sort_order),
  };
}

/**
 * Versão do pagamento que vai para o cliente: sem o nome do intermediário, sem o código da
 * cobrança nele e sem dados de cadastro (que só o admin usa).
 */
export function toCustomerPayment(dto: PaymentDto): PaymentDto {
  const { provider: _p, externalId: _e, userName: _n, userEmail: _m, ...rest } = dto;
  return rest;
}

export function mapCustomerPaymentRow(row: Record<string, unknown>): PaymentDto {
  return toCustomerPayment(mapPaymentRow(row));
}

export function mapPaymentRow(row: Record<string, unknown>): PaymentDto {
  const paidTokensRemaining = Number(row.paid_tokens_remaining || 0);
  const status = row.status as PaymentDto["status"];
  const kind = row.kind as PaymentDto["kind"];

  return {
    id: String(row.id),
    userId: String(row.user_id),
    kind,
    packageId: row.package_id ? String(row.package_id) : null,
    packageName: row.package_name ? String(row.package_name) : null,
    auctionId: row.auction_id ? String(row.auction_id) : null,
    shippingFeeCents: Number(row.shipping_fee_cents || 0),
    auctionProductName: row.auction_product_name
      ? String(row.auction_product_name)
      : null,
    provider: String(row.provider),
    externalId: String(row.external_id),
    status,
    amountCents: Number(row.amount_cents),
    paidTokens: Number(row.paid_tokens || 0),
    bonusTokens: Number(row.bonus_tokens || 0),
    paidTokensRemaining,
    bonusTokensRemaining: Number(row.bonus_tokens_remaining || 0),
    refundedCents: Number(row.refunded_cents || 0),
    refundStatus: row.refund_status ? String(row.refund_status) : null,
    manualNoticeAt: row.manual_notice_at
      ? new Date(String(row.manual_notice_at)).toISOString()
      : null,
    pixQrCode: String(row.pix_qr_code),
    pixCopyPaste: String(row.pix_copy_paste),
    expiresAt: new Date(String(row.expires_at)).toISOString(),
    paidAt: row.paid_at ? new Date(String(row.paid_at)).toISOString() : null,
    simulated: String(row.provider) === "mock",
    createdAt: new Date(String(row.created_at)).toISOString(),
    ...(row.user_name ? { userName: String(row.user_name) } : {}),
    ...(row.user_email ? { userEmail: String(row.user_email) } : {}),
  };
}

export function mapShipmentRow(
  row: Record<string, unknown>,
  includeAdmin = false
): ShipmentDto {
  const images = Array.isArray(row.product_images)
    ? (row.product_images as string[])
    : [];
  return {
    id: String(row.id),
    auctionId: row.auction_id ? String(row.auction_id) : null,
    source: row.source === "rebuy_store" ? "rebuy_store" : "auction_win",
    userId: String(row.user_id),
    status: row.status as ShipmentDto["status"],
    carrier: String(row.carrier || ""),
    trackingCode: String(row.tracking_code || ""),
    addressSnapshot: (row.address_snapshot || null) as ShipmentDto["addressSnapshot"],
    updatedAt: new Date(String(row.updated_at)).toISOString(),
    productName: String(row.product_name),
    productImage: images[0] || "",
    retailPriceCents: Number(row.product_retail_price_cents),
    finalPriceCents: Number(row.final_price_cents || 0),
    ...(row.winner_name ? { winnerName: String(row.winner_name) } : {}),
    ...(row.winner_email ? { winnerEmail: String(row.winner_email) } : {}),
    ...(row.winner_state ? { winnerPlace: String(row.winner_state).trim() } : {}),
    reviewId: row.review_id ? String(row.review_id) : null,
    deliveryVideoStatus: row.delivery_video_status
      ? String(row.delivery_video_status)
      : null,
    deliveryChoice: row.delivery_choice === "cash" ? "cash" : "product",
    cashPayout: row.cp_id
      ? {
          id: String(row.cp_id),
          status: row.cp_status as NonNullable<ShipmentDto["cashPayout"]>["status"],
          amountCents: Number(row.cp_amount_cents),
          feePct: row.cp_fee_pct === null || row.cp_fee_pct === undefined ? null : Number(row.cp_fee_pct),
          pixKey: String(row.cp_pix_key || ""),
          createdAt: new Date(String(row.cp_created_at)).toISOString(),
          processedAt: row.cp_processed_at ? new Date(String(row.cp_processed_at)).toISOString() : null,
        }
      : null,
    isManual: Boolean(row.is_manual),
    manualBidsUsed:
      row.manual_bids_used === null || row.manual_bids_used === undefined
        ? null
        : Number(row.manual_bids_used),
    manualPointsSpent:
      row.manual_points_spent === null || row.manual_points_spent === undefined
        ? null
        : Number(row.manual_points_spent),
    ...(includeAdmin
      ? { manualNotes: row.manual_notes ? String(row.manual_notes) : null }
      : {}),
    wonAt: row.won_at ? new Date(String(row.won_at)).toISOString() : null,
  };
}

export const AUCTION_SELECT_SQL = `
  SELECT
    a.*,
    p.name AS product_name,
    p.slug AS product_slug,
    p.description AS product_description,
    p.images AS product_images,
    p.retail_price_cents AS product_retail_price_cents,
    lb.username AS last_bidder_username,
    lb.name AS last_bidder_name,
    lb.state AS last_bidder_state,
    w.username AS winner_username,
    w.name AS winner_name,
    w.state AS winner_state
  FROM auctions a
  JOIN products p ON p.id = a.product_id
  LEFT JOIN users lb ON lb.id = a.last_bidder_id
  LEFT JOIN users w ON w.id = a.winner_id
`;
