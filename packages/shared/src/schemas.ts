import { z } from "zod";
import { cleanDigits, isValidCpf } from "./cpf.js";

export const themeIdSchema = z.enum([
  "emerald-stone",
  "obsidian-mint",
  "terracotta-sand",
  "titanium-cobalt",
  "ivory-olive",
]);

export const registerSchema = z
  .object({
    name: z.string().trim().min(3, "Informe seu nome completo").max(120),
    email: z
      .string()
      .trim()
      .email("Informe um e-mail válido")
      .max(160)
      .toLowerCase(),
    phone: z
      .string()
      .transform(cleanDigits)
      .refine((v) => v.length === 10 || v.length === 11, "Informe um telefone com DDD"),
    cpf: z
      .string()
      .transform(cleanDigits)
      .refine(isValidCpf, "CPF inválido"),
    password: z
      .string()
      .min(8, "A senha deve ter pelo menos 8 caracteres")
      .max(128),
    acceptTerms: z.literal(true, {
      errorMap: () => ({ message: "Você precisa aceitar os termos de uso" }),
    }),
    referralCode: z.string().trim().max(40).optional(),
    turnstileToken: z.string().max(4096).optional(),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().trim().email("Informe um e-mail válido").toLowerCase(),
    password: z.string().min(1, "Informe sua senha").max(128),
    totpCode: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Código do autenticador deve ter 6 dígitos")
      .optional(),
    turnstileToken: z.string().max(4096).optional(),
  })
  .strict();

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Informe sua senha atual").max(128),
    newPassword: z
      .string()
      .min(8, "A nova senha deve ter pelo menos 8 caracteres")
      .max(128),
  })
  .strict()
  .refine((v) => v.currentPassword !== v.newPassword, {
    message: "A nova senha precisa ser diferente da atual",
    path: ["newPassword"],
  });

export const adminTotpConfirmSchema = z
  .object({
    password: z.string().min(1, "Informe sua senha atual").max(128),
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Informe o código de 6 dígitos do autenticador"),
  })
  .strict();

export const updateThemeSchema = z
  .object({
    theme: themeIdSchema,
  })
  .strict();

export const addressSchema = z
  .object({
    cep: z
      .string()
      .transform(cleanDigits)
      .refine((v) => v.length === 8, "CEP inválido"),
    street: z.string().trim().min(2, "Informe a rua").max(160),
    number: z.string().trim().min(1, "Informe o número").max(30),
    complement: z.string().trim().max(80).optional().default(""),
    district: z.string().trim().min(2, "Informe o bairro").max(100),
    city: z.string().trim().min(2, "Informe a cidade").max(100),
    state: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => v.length === 2, "UF inválida"),
  })
  .strict();

export const createProductSchema = z
  .object({
    name: z.string().trim().min(3, "Informe o nome do produto").max(160),
    description: z.string().trim().min(3, "Informe a descrição").max(2000),
    images: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(600)
          // Só caminho do próprio site (/products/...) ou link https; bloqueia javascript:, data:, http: etc.
          .refine((u) => /^\/[^/\\]/.test(u) || /^https:\/\/[^\s"'<>]+$/i.test(u), "Imagem precisa ser um link https:// ou um arquivo do site (/...)")
      )
      .min(1, "Adicione pelo menos uma imagem")
      .max(10),
    retailPriceCents: z
      .number()
      .int()
      .positive("Preço de loja deve ser maior que zero")
      .max(100_000_000),
    costCents: z.number().int().min(0).max(100_000_000).default(0),
    stock: z.number().int().min(0).max(100_000).default(0),
    rebuyPricePoints: z.number().int().positive().max(100_000_000).nullable().optional(),
    active: z.boolean().default(true),
    alwaysOn: z.boolean().default(false),
  })
  .strict();

export const updateProductSchema = createProductSchema.partial().strict();

export const createAuctionSchema = z
  .object({
    productId: z.string().uuid("Produto inválido"),
    timerSeconds: z.number().int().min(5).max(120).default(15),
    bidIncrementCents: z.number().int().min(1).max(100).default(1),
    bidCostTokens: z.number().int().min(1).max(10).default(1),
    timeTbd: z.boolean().default(true),
    scheduledFor: z.string().datetime().nullable().optional(),
    startImmediately: z.boolean().default(false),
    autoExtendEnabled: z.boolean().default(true),
    // Mínimo 1x: meta zero desligaria a trava no primeiro lance pago.
    revenueMultiplier: z.number().min(1, "O multiplicador mínimo é 1x").max(100).default(5),
    targetRevenueCents: z.number().int().min(0).max(100_000_000).default(0),
    maxDurationSeconds: z.number().int().min(60).max(604_800).nullable().optional(),
    openingSeconds: z.number().int().min(60).max(604_800).nullable().optional(),
    guardExtensionSeconds: z.number().int().min(0).max(604_800).default(600),
    autoResetOnFail: z.boolean().default(true),
    /** Coloca na fila automática em vez de iniciar/agendar manualmente. */
    addToQueue: z.boolean().default(false),
    /** Se não bater a meta (ou ninguém arrematar), volta para o fim da fila. */
    autoRequeue: z.boolean().default(false),
  })
  .strict();

export const queueReorderSchema = z
  .object({ auctionIds: z.array(z.string().uuid()).min(1).max(200) })
  .strict();

export const repeatAuctionSchema = z
  .object({ addToQueue: z.boolean().default(true) })
  .strict();

export const autobidSchema = z
  .object({
    maxBids: z
      .number()
      .int()
      .min(1, "Mínimo 1 lance")
      .max(1000, "Máximo 1000 lances"),
  })
  .strict();

export const placeBidSchema = z
  .object({
    idempotencyKey: z.string().trim().min(6).max(100),
  })
  .strict();

export const grantCourtesySchema = z
  .object({
    amount: z.number().int().min(1).max(10000),
    reason: z.string().trim().min(3, "Informe o motivo").max(250),
  })
  .strict();

export const updateShipmentSchema = z
  .object({
    // cash_pending/cash_paid são controlados pelo sistema (pagamento do prêmio), não pelo admin.
    status: z.enum([
      "awaiting_payment",
      "awaiting_address",
      "preparing",
      "shipped",
      "delivered",
      "canceled",
    ]),
    carrier: z.string().trim().max(80).optional().default(""),
    trackingCode: z.string().trim().max(80).optional().default(""),
  })
  .strict();

export const redeemRebuyPackageSchema = z
  .object({
    idempotencyKey: z.string().trim().min(6).max(100),
  })
  .strict();

export const redeemRebuyProductSchema = z
  .object({
    idempotencyKey: z.string().trim().min(6).max(100),
  })
  .strict();

export const redeemReferralSchema = z
  .object({
    mode: z.enum(["tokens", "pix"]),
    pixKey: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().trim().min(6).max(100),
  })
  .strict();

/** Ganhador escolhe como quer receber o arremate antes de gerar o PIX. */
export const auctionWinPaySchema = z
  .object({ choice: z.enum(["product", "cash"]).default("product") })
  .strict();

/** Ganhador que escolheu dinheiro informa a chave PIX (precisa ser do próprio CPF). */
export const prizeCashPayoutSchema = z
  .object({
    pixKey: z.string().trim().min(3, "Informe sua chave PIX").max(500),
  })
  .strict();

export const affiliatePayoutSchema = z
  .object({
    pixKey: z.string().trim().min(3, "Informe sua chave PIX").max(500),
    idempotencyKey: z.string().trim().min(6).max(100),
  })
  .strict();

export const affiliateTeamMemberSchema = z
  .object({
    email: z.string().trim().email("E-mail inválido").toLowerCase(),
    code: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .regex(/^[a-zA-Z0-9_-]+$/, "Código inválido"),
  })
  .strict();

export const updateLimitsSchema = z
  .object({
    monthlyLimitCents: z
      .number()
      .int()
      .min(2000, "Limite mínimo é R$ 20,00")
      .max(10_000_000)
      .nullable(),
  })
  .strict();

export const selfExclusionSchema = z
  .object({
    days: z.union([
      z.literal(30),
      z.literal(90),
      z.literal(180),
      z.literal(365),
    ]),
  })
  .strict();

export const createReviewSchema = z
  .object({
    shipmentId: z.string().uuid("Entrega inválida"),
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().min(5, "Escreva pelo menos 5 caracteres").max(600),
  })
  .strict();

export const submitDeliveryVideoSchema = z
  .object({
    /** Arquivo já enviado ao R2 via /api/uploads (preferencial). */
    uploadId: z.string().uuid("Envio de vídeo inválido").optional(),
    /** Link externo (YouTube, Drive...), mantido como alternativa. */
    videoUrl: z
      .string()
      .trim()
      .url("Informe uma URL válida para o vídeo")
      .max(500)
      .refine((u) => u.startsWith("https://"), "O link precisa usar https")
      .optional(),
    consentMarketing: z.boolean(),
  })
  .strict()
  .refine((d) => Boolean(d.uploadId) !== Boolean(d.videoUrl), {
    message: "Envie o arquivo do vídeo ou informe um link (apenas um dos dois)",
  });

export const MEDIA_UPLOAD_PURPOSES = [
  "product_image",
  "auction_proof_video",
  "delivery_video",
  "payout_receipt",
] as const;

export const presignUploadSchema = z
  .object({
    purpose: z.enum(MEDIA_UPLOAD_PURPOSES),
    contentType: z.string().trim().toLowerCase().min(3).max(100),
    sizeBytes: z.number().int().positive().max(2_000_000_000),
    /** Entrega (delivery_video), leilão (auction_proof_video) ou saque (payout_receipt). */
    refId: z.string().uuid().optional(),
  })
  .strict();

export const setAuctionProofVideoSchema = z
  .object({
    uploadId: z.string().uuid().nullable(),
  })
  .strict();

export const supportTicketSchema = z
  .object({
    name: z.string().trim().min(2, "Informe seu nome").max(100),
    email: z.string().trim().email("Informe um e-mail válido").max(160),
    message: z.string().trim().min(10, "Descreva sua dúvida").max(1500),
    website: z.string().max(200).optional().default(""),
    page: z.string().max(200).default("/"),
  })
  .strict();

export const SITE_THEME_IDS = [
  "emerald-stone",
  "obsidian-mint",
  "terracotta-sand",
  "titanium-cobalt",
  "ivory-olive",
] as const;

export const AFFILIATE_PURCHASE_MODES = ["percent", "cpa", "none"] as const;

export const adminCreateAffiliateSchema = z
  .object({
    email: z.string().trim().email("E-mail inválido").toLowerCase(),
    code: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .regex(/^[a-zA-Z0-9_-]+$/, "Use apenas letras, números, - ou _"),
    /**
     * Por recarga: percent = % do valor pago; cpa = valor fixo (cpaCents) na 1ª recarga do
     * indicado; none = nada. Revshare (% da perda líquida) é independente: 0 = desligado.
     */
    purchaseMode: z.enum(AFFILIATE_PURCHASE_MODES).default("percent"),
    commissionBps: z.number().int().min(0).max(5000).default(1000),
    firstPurchaseBps: z.number().int().min(0).max(5000).default(1500),
    /** Valor fixo do CPA (1ª recarga do indicado), em centavos. O admin define. */
    cpaCents: z.number().int().min(0).max(100_000).default(1000),
    revshareBps: z.number().int().min(0).max(8000).default(0),
    isManager: z.boolean().default(false),
  })
  .strict()
  .refine((d) => d.purchaseMode !== "none" || d.revshareBps > 0, {
    message: "Sem comissão por recarga e sem revshare o afiliado não ganha nada",
  });

/** Admin define (ou remove, com null) qual afiliado trouxe o usuário. */
export const adminSetReferrerSchema = z
  .object({
    referrerUserId: z.string().uuid().nullable(),
  })
  .strict();

/** Avaliação enviada pelo cliente por fora (ex.: WhatsApp) e registrada pelo atendimento. */
export const adminCreateReviewSchema = z
  .object({
    shipmentId: z.string().uuid("Entrega inválida"),
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().min(5, "Escreva pelo menos 5 caracteres").max(600),
    /** O admin confirma que o texto veio do próprio cliente e que ele autorizou publicar. */
    customerConsent: z.literal(true, {
      errorMap: () => ({ message: "Confirme que o cliente enviou e autorizou esta avaliação" }),
    }),
  })
  .strict();

export const adminModerateContentSchema = z
  .object({
    action: z.enum(["approve", "reject"]),
  })
  .strict();

export const adminProcessPayoutSchema = z
  .object({
    /**
     * complete = envia o PIX pelo gateway; mark_paid = admin já pagou por fora
     * (exige comprovante); attach_receipt = anexa comprovante a um saque concluído.
     */
    action: z.enum(["complete", "reject", "mark_paid", "attach_receipt"]),
    receiptUploadId: z.string().uuid().optional(),
  })
  .strict()
  .refine((d) => !["mark_paid", "attach_receipt"].includes(d.action) || Boolean(d.receiptUploadId), {
    message: "Anexe o comprovante do PIX",
  });

export const adminCreatePackageSchema = z
  .object({
    name: z.string().trim().min(2, "Informe o nome do pacote").max(60),
    // Veno recusa PIX abaixo de R$ 3,00.
    priceCents: z
      .number()
      .int()
      .min(300, "A Veno exige no mínimo R$ 3,00 por PIX")
      .max(10_000_000, "Valor máximo por pacote é R$ 100.000,00"),
    paidTokens: z.number().int().min(1, "Informe ao menos 1 lance pago").max(100_000),
    bonusTokens: z.number().int().min(0).max(100_000).default(0),
    highlight: z.boolean().default(false),
    active: z.boolean().default(true),
    /** Lances bônus creditados ao afiliado comum na 1ª recarga paga do amigo neste pacote. */
    referralBonusTokens: z.number().int().min(0).max(10_000).default(0),
    /** Pontos de recompra creditados ao afiliado comum na 1ª recarga paga do amigo neste pacote. */
    referralRebuyPoints: z.number().int().min(0).max(100_000).default(0),
  })
  .strict()
  .refine((d) => d.paidTokens * 100 <= d.priceCents, {
    message:
      "Lances pagos não podem exceder o valor em R$ do pacote (coloque extras em Lances bônus)",
  });

export const adminUpdatePackageSchema = z
  .object({
    name: z.string().trim().min(2, "Informe o nome do pacote").max(60).optional(),
    // Veno recusa PIX abaixo de R$ 3,00.
    priceCents: z
      .number()
      .int()
      .min(300, "A Veno exige no mínimo R$ 3,00 por PIX")
      .max(10_000_000, "Valor máximo por pacote é R$ 100.000,00")
      .optional(),
    paidTokens: z.number().int().min(1, "Informe ao menos 1 lance pago").max(100_000).optional(),
    bonusTokens: z.number().int().min(0).max(100_000).optional(),
    highlight: z.boolean().optional(),
    active: z.boolean().optional(),
    /** Valor fixo pago ao afiliado em modo CPA quando o indicado compra este pacote. */
    /** Lances bônus creditados ao afiliado comum na 1ª recarga paga do amigo neste pacote. */
    referralBonusTokens: z.number().int().min(0).max(10_000).optional(),
    /** Pontos de recompra creditados ao afiliado comum na 1ª recarga paga do amigo neste pacote. */
    referralRebuyPoints: z.number().int().min(0).max(100_000).optional(),
  })
  .strict();

export const adminUpdateSettingsSchema = z
  .object({
    demo_mode: z.boolean().optional(),
    require_pix_verified_for_live_bid: z.boolean().optional(),
    winner_payment_hours: z.number().int().min(1).max(168).optional(),
    bid_consumption_order: z.enum(["paid_first", "bonus_first"]).optional(),
    brl_reserve_pct: z.number().int().min(0).max(100).optional(),
    payout_min_cents: z.number().int().min(100).max(10_000_000).optional(),
    commission_hold_days: z.number().int().min(0).max(90).optional(),
    commission_min_purchase_cents: z.number().int().min(0).max(10_000_000).optional(),
    commission_max_pct_of_purchase: z.number().int().min(0).max(80).optional(),
    revshare_max_pct: z.number().int().min(0).max(80).optional(),
    site_theme: z.enum(SITE_THEME_IDS).optional(),
    company_legal_name: z.string().trim().max(160).optional(),
    /** CNPJ com ou sem pontuação; vazio = não exibir. */
    company_cnpj: z
      .string()
      .trim()
      .regex(/^$|^\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}$/, "CNPJ inválido")
      .optional(),
    /** Taxa fixa de entrega cobrada junto com o arremate (centavos). */
    shipping_fee_cents: z.number().int().min(0).max(1_000_000).optional(),
    prize_cash_fee_pct: z.number().int().min(0).max(90).optional(),
    queue_enabled: z.boolean().optional(),
    max_live_auctions: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const adminAuctionControlSchema = z
  .object({
    autoExtendEnabled: z.boolean().optional(),
    demoWinnerUserId: z.string().uuid("Influenciador inválido").nullable().optional(),
    demoWinnerMinBids: z.number().int().min(0).max(100_000).optional(),
  })
  .strict();

export const adminCreateInfluencerSchema = z
  .object({
    name: z.string().trim().min(3, "Informe o nome completo").max(120),
    email: z
      .string()
      .trim()
      .email("Informe um e-mail válido")
      .max(160)
      .toLowerCase(),
    password: z
      .string()
      .min(8, "A senha inicial deve ter pelo menos 8 caracteres")
      .max(128),
    state: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => v.length === 2, "UF inválida")
      .default("SP"),
    phone: z
      .string()
      .optional()
      .transform((v) => (v ? cleanDigits(v) : ""))
      .refine(
        (v) => v === "" || v.length === 10 || v.length === 11,
        "Telefone deve ter 10 ou 11 dígitos"
      ),
    cpf: z
      .string()
      .optional()
      .transform((v) => (v ? cleanDigits(v) : ""))
      .refine((v) => v === "" || isValidCpf(v), "CPF inválido"),
    code: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v ? v.toLowerCase() : ""))
      .refine(
        (v) => v === "" || (/^[a-z0-9_-]{3,32}$/.test(v)),
        "Código deve ter 3 a 32 caracteres (letras, números, - ou _)"
      ),
    paidTokens: z.number().int().min(0).max(1_000_000).default(0),
    bonusTokens: z.number().int().min(0).max(1_000_000).default(0),
    courtesyTokens: z.number().int().min(0).max(1_000_000).default(0),
    rebuyPoints: z.number().int().min(0).max(10_000_000).default(0),
    commissionBps: z.number().int().min(0).max(5000).default(0),
    /** Valor fixo do CPA (1ª recarga do indicado), em centavos. */
    cpaCents: z.number().int().min(0).max(100_000).default(1000),
    revshareBps: z.number().int().min(0).max(8000).default(0),
  })
  .strict();

export const adminUpdateInfluencerSchema = z
  .object({
    commissionBps: z.number().int().min(0).max(5000).optional(),
    cpaCents: z.number().int().min(0).max(100_000).optional(),
    revshareBps: z.number().int().min(0).max(8000).optional(),
    active: z.boolean().optional(),
    code: z
      .string()
      .trim()
      .min(3, "Código deve ter ao menos 3 caracteres")
      .max(32)
      .regex(/^[a-zA-Z0-9_-]+$/, "Use apenas letras, números, - ou _")
      .transform((v) => v.toLowerCase())
      .optional(),
  })
  .strict();

export const adminAdjustRebuyPointsSchema = z
  .object({
    delta: z
      .number()
      .int()
      .min(-1_000_000)
      .max(1_000_000)
      .refine((v) => v !== 0, "Informe um ajuste diferente de zero"),
    description: z
      .string()
      .trim()
      .min(3, "Informe o motivo do ajuste (mínimo 3 caracteres)")
      .max(250),
    mode: z.enum(["adjustment", "redemption"]).default("adjustment"),
  })
  .strict()
  .refine((d) => d.mode !== "redemption" || d.delta < 0, {
    message: "No resgate manual o delta de pontos deve ser negativo",
  });

export const adminCreateManualWinSchema = z
  .object({
    productId: z.string().uuid("Produto inválido").optional(),
    customProduct: z
      .object({
        name: z.string().trim().min(2, "Informe o nome do produto").max(160),
        retailPriceCents: z
          .number()
          .int()
          .min(100, "Informe o valor de loja (mín. R$ 1,00)")
          .max(100_000_000),
        imageUrl: z.string().trim().max(500).optional().default(""),
      })
      .strict()
      .optional(),
    source: z.enum(["auction_win", "rebuy_store"]),
    finalPriceCents: z
      .number()
      .int()
      .min(0)
      .max(100_000_000)
      .nullable()
      .optional(),
    bidsUsed: z.number().int().min(0).max(1_000_000).nullable().optional(),
    pointsSpent: z.number().int().min(0).max(10_000_000).nullable().optional(),
    deductPoints: z.boolean().default(false),
    wonAt: z
      .string()
      .trim()
      .nullable()
      .optional()
      .refine(
        (v) => !v || Number.isFinite(Date.parse(v)),
        "Data inválida"
      ),
    status: z
      .enum(["awaiting_address", "preparing", "shipped", "delivered"])
      .default("delivered"),
    reason: z.string().trim().max(500).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((d) => Boolean(d.productId) !== Boolean(d.customProduct), {
    message: "Escolha um produto existente ou preencha os dados do produto avulso",
  })
  .refine(
    (d) => (d.reason?.length ?? 0) >= 3 || (d.notes?.length ?? 0) >= 3,
    {
      message: "Informe o motivo/observação para auditoria (mínimo 3 caracteres)",
    }
  );

