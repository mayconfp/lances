/**
 * Contrato plugável para gateways PIX (PSP).
 *
 * Para trocar/adicionar uma gateway, crie `<provedor>.gateway.ts` implementando
 * esta interface e registre em `gateway.registry.ts`.
 */

export interface CreatePixChargeInput {
  paymentId: string;
  amountCents: number;
  description: string;
  expiresInSeconds: number;
  customer: {
    id: string;
    name: string;
    email: string;
    cpf: string;
    phone: string;
  };
}

export interface CreatePixChargeOutput {
  provider: string;
  externalId: string;
  providerTxId?: string;
  pixQrCode: string;     // Data URL (data:image/png;base64,...) ou URL do QR Code
  pixCopyPaste: string;  // Payload EMV PIX Copia e Cola
  expiresAt: Date;
  simulated: boolean;
}

/**
 * Status normalizado de uma cobrança (Cash In).
 * - paid: dinheiro recebido (Veno: confirmed)
 * - canceled: não resultou em crédito, ou reversão reportada pelo adquirente
 * - contested: MED/bloqueio cautelar — pago, mas em disputa
 * - chargedback / refunded: pago e devolvido ao pagador (sai do nosso saldo)
 * - unknown: qualquer status novo — tratado como NÃO pago
 */
export type ChargeStatus =
  | "pending"
  | "paid"
  | "expired"
  | "canceled"
  | "contested"
  | "chargedback"
  | "refunded"
  | "unknown";

export interface ChargeStatusOutput {
  externalId: string;
  status: ChargeStatus;
  rawStatus: string;
  amountCents?: number;
  feeCents?: number;
  e2e?: string;
  providerTxId?: string;
}

/** Status normalizado de um saque (Cash Out). */
export type PayoutStatus = "pending" | "completed" | "canceled" | "unknown";

export type ParsedWebhookEvent =
  | {
      kind: "cashin";
      externalId: string;
      status: ChargeStatus;
      rawStatus: string;
      amountCents?: number;
      feeCents?: number;
      eventId?: string;
      /** true quando a assinatura HMAC do provedor foi conferida. */
      signatureVerified: boolean;
      rawPayload: unknown;
    }
  | {
      kind: "cashout";
      externalId: string;
      status: PayoutStatus;
      rawStatus: string;
      feeCents?: number;
      eventId?: string;
      signatureVerified: boolean;
      rawPayload: unknown;
    }
  | { kind: "ignored"; reason: string; rawPayload: unknown };

export type PixKeyType = "CPF" | "CNPJ" | "EMAIL" | "EVP" | "QRCODE";

export interface SendPixPayoutInput {
  /** Igual no retry do MESMO pedido; diferente para cada pedido novo. */
  idempotencyKey: string;
  amountCents: number;
  name: string;
  document: string;
  pixKey: string;
  pixType: PixKeyType;
  description: string;
}

export interface SendPixPayoutOutput {
  externalId: string;
  status: PayoutStatus;
  feeCents: number;
  /** O provedor devolveu um saque já existente em vez de criar outro. */
  replayed: boolean;
}

/** Erro de chamada ao provedor. `transient` = pode repetir com a mesma chave. */
export class GatewayError extends Error {
  constructor(
    message: string,
    public code: number,
    public transient: boolean,
    /**
     * O provedor respondeu, mas recusou processar ESTA cobrança (ex.: Veno
     * "Falha ao gerar PIX" com CPF/e-mail que o processador não aceita).
     * Não é queda do gateway: não deve bloquear o PIX dos outros clientes.
     */
    public perRequest = false
  ) {
    super(message);
  }
}

/** Assinatura de webhook ausente ou inválida: responder 401 e não processar. */
export class WebhookSignatureError extends Error {}

export interface GatewayBalanceOutput {
  availableCents: number;
  blockedCents: number;
  totalCents: number;
  pendingReleaseCents: number;
  currency: string;
  updatedAt: string;
}

export interface PaymentGatewayAdapter {
  readonly name: string;
  readonly label: string;
  readonly isSimulated: boolean;
  /**
   * true = o corpo do webhook não é prova de pagamento: antes de creditar,
   * a confirmação é feita consultando o status no provedor.
   */
  readonly confirmsViaStatusQuery: boolean;

  createPixCharge(input: CreatePixChargeInput): Promise<CreatePixChargeOutput>;
  verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer | undefined,
    body: unknown
  ): Promise<ParsedWebhookEvent>;
  getChargeStatus(externalId: string): Promise<ChargeStatusOutput>;
  sendPixPayout(input: SendPixPayoutInput): Promise<SendPixPayoutOutput>;
  /** Saldo na conta do provedor (Veno exige a permissão `balance` ligada na chave). */
  getBalance?(): Promise<GatewayBalanceOutput>;
}
