export type UserRole = "user" | "admin";

export type ThemeId =
  | "emerald-stone"
  | "obsidian-mint"
  | "terracotta-sand"
  | "titanium-cobalt"
  | "ivory-olive";

export interface TokenBalances {
  total: number;
  paid: number;
  bonus: number;
  courtesy: number;
  rebuy: number;
}

export interface UserPublic {
  id: string;
  name: string;
  username: string;
  email: string;
  phone: string;
  cpf: string;
  state: string;
  role: UserRole;
  cpfVerified: boolean;
  pixVerified: boolean;
  allowCourtesy: boolean;
  isBlocked: boolean;
  isInfluencer?: boolean;
  referralCode: string;
  /** Código anônimo usado nas disputas públicas para saber "sou eu" (lastBidderId/winnerId/bid.username). */
  bidderKey: string;
  uiTheme: ThemeId;
  selfExcludedUntil: string | null;
  tokens: TokenBalances;
  createdAt: string;
  /** Só vem nas contas de admin: se a verificação em duas etapas já está ligada. */
  twoFactorEnabled?: boolean;
}

export interface AddressDto {
  cep: string;
  street: string;
  number: string;
  complement: string;
  district: string;
  city: string;
  state: string;
  updatedAt?: string;
}

export interface ProductDto {
  id: string;
  name: string;
  slug: string;
  description: string;
  images: string[];
  retailPriceCents: number;
  costCents?: number;
  stock: number;
  rebuyPricePoints: number | null;
  active: boolean;
  alwaysOn: boolean;
  createdAt: string;
}

export type AuctionStatus = "scheduled" | "live" | "finished" | "canceled";

export interface AuctionDto {
  id: string;
  status: AuctionStatus;
  priceCents: number;
  bidIncrementCents: number;
  bidCostTokens: number;
  timerSeconds: number;
  timeTbd: boolean;
  scheduledFor: string | null;
  startsAt: string | null;
  endsAt: string | null;
  finishedAt: string | null;
  bidCount: number;
  lastBidder: string | null;
  lastBidderName: string | null;
  lastBidderPlace: string | null;
  lastBidderId: string | null;
  winner: string | null;
  winnerName: string | null;
  winnerPlace: string | null;
  winnerId: string | null;
  proofVideoUrl: string | null;
  product: {
    id: string;
    name: string;
    slug: string;
    description: string;
    images: string[];
    retailPriceCents: number;
  };
  /** Presente apenas em rotas administrativas (/api/admin/auctions), nunca exposto na API pública. */
  adminReserve?: {
    autoExtendEnabled: boolean;
    targetRevenueCents: number;
    revenueMultiplier: number;
    effectiveTargetCents: number;
    realRevenueCents: number;
    maxDurationSeconds: number | null;
    deadlineAt: string | null;
    /** Posição na fila automática (null = fora da fila). */
    queuePosition?: number | null;
    /** Volta para o fim da fila se não bater a meta / ninguém arrematar. */
    autoRequeue?: boolean;
    guardExtensionSeconds: number;
    /** Vitória programada de influenciador (para gravação). Nunca altera arrecadação real. */
    demoWinnerUserId?: string | null;
    demoWinnerName?: string | null;
    demoWinnerMinBids?: number;
    demoWinnerBidsCount?: number;
  };
}

export interface BidDto {
  id: number;
  auctionId: string;
  priceCents: number;
  /** Só no admin: o público não vê se o lance foi manual ou automático. */
  source?: "manual" | "auto";
  tokenBucket?: "paid" | "bonus" | "courtesy";
  createdAt: string;
  username: string;
  name: string;
  place: string;
  userId?: string;
}

export interface AutobidDto {
  auctionId: string;
  maxBids: number;
  usedBids: number;
  active: boolean;
  updatedAt: string;
}

export interface WsAuctionMessage {
  type: "auction";
  serverTime: string;
  auction: AuctionDto;
  bid?: BidDto;
  viewersCount?: number;
}

export interface WsPresenceMessage {
  type: "presence";
  auctionId: string;
  viewersCount: number;
}

export interface NextAuctionSummaryDto {
  id: string;
  status: AuctionStatus;
  priceCents: number;
  endsAt: string | null;
  scheduledFor: string | null;
  timeTbd: boolean;
  productName: string;
  productImage: string;
  retailPriceCents: number;
}

export interface PackageDto {
  id: string;
  name: string;
  priceCents: number;
  paidTokens: number;
  bonusTokens: number;
  totalTokens: number;
  highlight: boolean;
  active: boolean;
  sortOrder: number;
}

/** Pacote visto pelo admin: inclui o prêmio de indicação. Nunca vai para a loja pública. */
export interface AdminPackageDto extends PackageDto {
  referralBonusTokens: number;
  referralRebuyPoints: number;
}

export type PaymentKind = "token_package" | "auction_win";
export type PaymentStatus =
  | "pending"
  | "paid"
  | "expired"
  | "refunded"
  | "failed"
  | "contested"
  | "chargedback";

export interface PaymentDto {
  id: string;
  userId: string;
  kind: PaymentKind;
  packageId: string | null;
  packageName?: string | null;
  auctionId: string | null;
  auctionProductName?: string | null;
  /** Parte do valor que é taxa de entrega (só no pagamento de arremate). */
  shippingFeeCents?: number;
  /** Só o admin recebe: o cliente nunca vê qual intermediário de pagamento é usado. */
  provider?: string;
  externalId?: string;
  status: PaymentStatus;
  amountCents: number;
  paidTokens: number;
  bonusTokens: number;
  paidTokensRemaining: number;
  bonusTokensRemaining: number;
  refundedCents: number;
  refundStatus: string | null;
  manualNoticeAt: string | null;
  pixQrCode: string;
  pixCopyPaste: string;
  expiresAt: string;
  paidAt: string | null;
  simulated: boolean;
  createdAt: string;
  userName?: string;
  userEmail?: string;
}

export type ShipmentStatus =
  | "awaiting_payment"
  | "awaiting_address"
  | "preparing"
  | "shipped"
  | "delivered"
  | "canceled"
  /** Ganhador escolheu receber em dinheiro; arremate pago, falta enviar/pagar o PIX do prêmio. */
  | "cash_pending"
  /** Prêmio em dinheiro pago ao ganhador. */
  | "cash_paid";

export interface PrizeCashPayoutDto {
  id: string;
  status: "pending" | "processing" | "completed" | "rejected" | "failed";
  amountCents: number;
  feePct: number | null;
  pixKey: string;
  createdAt: string;
  processedAt: string | null;
}

export interface ShipmentDto {
  id: string;
  auctionId: string | null;
  source: "auction_win" | "rebuy_store";
  userId: string;
  status: ShipmentStatus;
  carrier: string;
  trackingCode: string;
  addressSnapshot: AddressDto | null;
  updatedAt: string;
  productName: string;
  productImage: string;
  retailPriceCents: number;
  finalPriceCents: number;
  winnerName?: string;
  winnerEmail?: string;
  winnerPlace?: string;
  reviewId?: string | null;
  deliveryVideoStatus?: string | null;
  /** O que o ganhador escolheu: receber o produto ou o valor em dinheiro. */
  deliveryChoice?: "product" | "cash";
  /** Último pedido de pagamento do prêmio em dinheiro (se houver). */
  cashPayout?: PrizeCashPayoutDto | null;
  /** Registro manual de recuperação de conta/histórico. */
  isManual?: boolean;
  manualBidsUsed?: number | null;
  manualPointsSpent?: number | null;
  /** Observação interna de auditoria (retornada apenas em rotas admin). */
  manualNotes?: string | null;
  wonAt?: string | null;
}

export interface ProviderHealthDto {
  provider: string;
  label: string;
  priority: number;
  status: "active" | "tripped";
  lastError: string | null;
  trippedAt: string | null;
  totalCharges: number;
  isPrimary: boolean;
  configured: boolean;
  isSimulated: boolean;
}

export interface ProviderBalanceDto {
  provider: string;
  availableCents: number;
  blockedCents: number;
  totalCents: number;
  pendingReleaseCents: number;
  currency: string;
  updatedAt: string;
}

export interface RebuyPackageDto {
  id: string;
  name: string;
  pointsCost: number;
  lancesGranted: number;
  sortOrder: number;
}

export interface RebuyStoreItemDto extends ProductDto {
  available: boolean;
  pricePoints: number;
}

export interface RebuyStoreDto {
  balance: number | null;
  packages: RebuyPackageDto[];
  items: RebuyStoreItemDto[];
}

export interface RebuyHistoryItemDto {
  id: string;
  kind:
    | "rebuy_credit"
    | "rebuy_spend"
    | "refund"
    | "manual_adjustment"
    | "manual_redemption";
  pointsDelta: number;
  balanceAfter: number;
  description: string;
  createdAt: string;
}

export interface ReferralLevelDto {
  key: string;
  name: string;
  min: number;
  bps: number;
}

export interface InvitedUserDto {
  id: string;
  /** Nome abreviado (LGPD), ex.: "Carlos F." */
  shortName: string;
  /** UF do indicado, ex.: "MG" */
  state: string;
  /** Data do cadastro ou vínculo da indicação */
  joinedAt: string;
  /** Quantidade de recargas confirmadas (kind = 'token_package' AND status = 'paid') */
  paidPurchasesCount: number;
  /** Data da última recarga paga (se houver) */
  lastPurchaseAt: string | null;
  /** Estágio no funil: apenas cadastrou | 1ª recarga paga | cliente recorrente (2+) */
  stage: "registered" | "first_purchase" | "recurring";
  /** Comissão gerada por recarga (CPA ou %) não revogada, em centavos */
  purchaseCommissionCents: number;
  /** Comissão gerada via Revshare não revogada, em centavos */
  revshareCommissionCents: number;
  /** Parte da comissão deste indicado ainda em retenção anti-MED */
  holdingCommissionCents: number;
  /** Parte da comissão deste indicado já liberada */
  availableCommissionCents: number;
  /** Lances bônus ganhos pela 1ª recarga deste amigo (programa Indique e ganhe) */
  rewardBonusTokens?: number;
  /** Pontos de recompra ganhos pela 1ª recarga deste amigo (programa Indique e ganhe) */
  rewardRebuyPoints?: number;
}

export interface ReferralDashboardDto {
  code: string;
  active: boolean;
  level: ReferralLevelDto & {
    index: number;
    next: { name: string; min: number; bps: number; missing: number } | null;
  };
  levels: ReferralLevelDto[];
  stats: { signups: number; paidFriends: number };
  balance: {
    holdingCents: number;
    availableCents: number;
    requestedCents: number;
    earnedCents: number;
  };
  recent: {
    id: string;
    referredName: string;
    amountCents: number;
    rateBps: number;
    status: string;
    releasesAt: string;
    createdAt: string;
  }[];
  redemptions: {
    id: string;
    mode: string;
    amountCents: number;
    tokensCredited: number;
    status: string;
    createdAt: string;
  }[];
  invitedUsers: InvitedUserDto[];
  packageRewards?: {
    id: string;
    name: string;
    priceCents: number;
    bonusTokens: number;
    rebuyPoints: number;
  }[];
  rewards?: {
    totalFriendsRewarded: number;
    totalBonusTokens: number;
    totalRebuyPoints: number;
    recentGrants: {
      id: string;
      referredName: string;
      packageName: string;
      bonusTokens: number;
      rebuyPoints: number;
      createdAt: string;
    }[];
  };
  rules: {
    holdDays: number;
    payoutMinCents: number;
    months: number;
    centsPerToken: number;
  };
}

export interface UserLimitsDto {
  monthlyLimitCents: number | null;
  pendingLimitCents: number | null;
  pendingLimitEffectiveAt: string | null;
  spentThisMonthCents: number;
  selfExcludedUntil: string | null;
  exclusionDays: number[];
}

export interface ReviewDto {
  id: string;
  userId: string;
  userName: string;
  userPlace: string;
  shipmentId: string;
  productName: string;
  rating: number;
  comment: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  /** customer = o próprio cliente avaliou; support = atendimento registrou a pedido dele. Só no admin. */
  source?: "customer" | "support";
}

export interface DeliveryVideoDto {
  id: string;
  userId: string;
  userName: string;
  shipmentId: string;
  productName: string;
  /** Link externo ou URL pública (após aprovado). Nulo para arquivo ainda privado. */
  videoUrl: string | null;
  /** URL temporária (1 h) para o admin assistir arquivo privado no R2. */
  previewUrl: string | null;
  isUpload: boolean;
  consentMarketing: boolean;
  status: "pending" | "approved" | "rejected";
  bonusGranted: boolean;
  createdAt: string;
}

export interface AffiliateDashboardDto {
  affiliate: null | {
    id: string;
    code: string;
    kind?: AffiliateKind;
    commissionBps: number;
    firstPurchaseBps: number;
    purchaseMode: AffiliatePurchaseMode;
    /** Valor fixo do CPA (1ª recarga do indicado), em centavos. */
    cpaCents: number;
    /** Quanto o afiliado ganha em cada pacote ativo, já com mínimo e teto aplicados. */
    packageEarnings: {
      name: string;
      priceCents: number;
      firstPurchaseCents: number;
      repeatPurchaseCents: number;
    }[];
    commissionMinPurchaseCents: number;
    commissionMaxPctOfPurchase: number;
    revshareBps: number;
    /** Perda líquida apurada dos indicados (base do revshare), em centavos. */
    revshareBaseCents: number;
    revshareEarnedCents: number;
    payoutMinCents: number;
    holdDays: number;
    payouts: {
      id: string;
      amountCents: number;
      pixKey: string;
      status: string;
      createdAt: string;
      processedAt: string | null;
      hasReceipt: boolean;
    }[];
    isManager: boolean;
    clicks: number;
    active: boolean;
    signups: number;
    paidCustomers: number;
    grossSalesCents: number;
    holdingCents: number;
    availableCents: number;
    requestedCents: number;
    paidOutCents: number;
    team: {
      id: string;
      email: string;
      name: string;
      code: string;
      commissionBps: number;
      firstPurchaseBps: number;
      active: boolean;
    }[];
    invitedUsers: InvitedUserDto[];
  };
}

export interface PlatformSettingsDto {
  demo_mode: boolean;
  require_pix_verified_for_live_bid: boolean;
  winner_payment_hours: number;
  bid_consumption_order: "paid_first" | "bonus_first";
  brl_reserve_pct: number;
  /** Saque mínimo de comissão (indicação/afiliado) em centavos. */
  payout_min_cents: number;
  /** Dias que uma comissão fica retida antes de liberar para saque (janela de MED/estorno). */
  commission_hold_days: number;
  /** Recarga abaixo deste valor (centavos) não gera comissão por recarga (% ou CPA). */
  commission_min_purchase_cents: number;
  /** Teto da comissão por recarga, em % do valor pago (não vale para o CPA fixo). */
  commission_max_pct_of_purchase: number;
  /** Teto do revshare (% da perda líquida do indicado) que o admin permite dar a alguém. */
  revshare_max_pct: number;
  /** Tema visual do site inteiro, escolhido pelo admin (vale para todos os visitantes). */
  site_theme: ThemeId;
  /** Razão social exibida no rodapé (vazio = não exibe). */
  company_legal_name: string;
  /** CNPJ exibido no rodapé (vazio = não exibe). */
  company_cnpj: string;
  /** Taxa fixa de entrega cobrada junto com o arremate, em centavos. */
  shipping_fee_cents: number;
  /** % descontado do preço de loja quando o ganhador escolhe receber o valor em dinheiro. */
  prize_cash_fee_pct: number;
  /** Fila automática ligada: o sistema coloca disputas no ar sozinho. */
  queue_enabled: boolean;
  /** Quantas disputas ao vivo ao mesmo tempo a fila mantém. */
  max_live_auctions: number;
}

export interface AdminFinancialHealthDto {
  buckets: {
    paidInCirculation: number;
    bonusInCirculation: number;
    courtesyInCirculation: number;
    rebuyPointsInCirculation: number;
  };
  revenue: {
    grossPaidCents: number;
    refundedCents: number;
    netCents: number;
    pendingPaymentsCount: number;
  };
  commissions: {
    holdingCents: number;
    availableCents: number;
    requestedCents: number;
    paidOutCents: number;
  };
  automationAlerts: {
    userId: string;
    name: string;
    email: string;
    totalBids: number;
    autoBids: number;
    autoPct: number;
    bidsLastHour: number;
    score: number;
  }[];
}

export interface AuditLogDto {
  id: number;
  actorUserId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: Record<string, unknown>;
  requestId: string | null;
  createdAt: string;
}

export type MediaUploadPurpose =
  | "product_image"
  | "auction_proof_video"
  | "delivery_video"
  | "payout_receipt";

export interface PresignedUploadDto {
  uploadId: string;
  /** Envie o arquivo com PUT nesta URL, com os headers abaixo. */
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresAt: string;
  maxBytes: number;
}

export interface CompletedUploadDto {
  uploadId: string;
  /** Preenchida só para arquivos públicos (fotos e vídeos de envio). */
  publicUrl: string | null;
}

/** Como o afiliado ganha por recarga do indicado: % do valor, valor fixo do pacote (CPA) ou nada. */
export type AffiliatePurchaseMode = "percent" | "cpa" | "none";

export type AffiliateKind = "affiliate" | "influencer";

export interface AdminInfluencerRow {
  userId: string;
  affiliateId: string;
  name: string;
  username: string;
  email: string;
  state: string;
  code: string;
  purchaseMode: AffiliatePurchaseMode;
  commissionBps: number;
  cpaCents: number;
  revshareBps: number;
  active: boolean;
  isBlocked: boolean;
  tokens: TokenBalances;
  signups: number;
  grossSalesCents: number;
  earnedCents: number;
  manualWinsCount: number;
  createdAt: string;
}

export interface AdminReferralProgramDto {
  stats: {
    totalGrants: number;
    totalBonusTokens: number;
    totalRebuyPoints: number;
  };
  recentGrants: {
    id: string;
    beneficiaryName: string;
    beneficiaryEmail: string;
    referredName: string;
    packageName: string;
    bonusTokens: number;
    rebuyPoints: number;
    createdAt: string;
  }[];
}
