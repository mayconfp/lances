import crypto from "node:crypto";
import {
  type ChargeStatus,
  type ChargeStatusOutput,
  type CreatePixChargeInput,
  type CreatePixChargeOutput,
  type GatewayBalanceOutput,
  GatewayError,
  type ParsedWebhookEvent,
  type PaymentGatewayAdapter,
  type PayoutStatus,
  type SendPixPayoutInput,
  type SendPixPayoutOutput,
  WebhookSignatureError,
} from "./gateway.interface.js";

/**
 * Integração Veno Payments (https://venopagments.com) — ver docs-gateway.md.
 *
 * Regras da API que este adaptador respeita:
 * - Sucesso/falha é decidido SÓ pelo campo `ok` do corpo (HTTP é sempre 200,
 *   exceto o 429). O código do erro vem em `X-App-Error-Code`.
 * - Não existe sandbox: toda chamada movimenta dinheiro real.
 * - O webhook é gatilho, não verdade: o Cash In é sempre confirmado pela
 *   rota `consult-transaction` antes de liberar lances.
 * - `confirmed` não é final (pode virar contested/chargedback/refunded) e
 *   `expired` pode virar `confirmed`.
 * - Não existe rota de estorno: devoluções são feitas por Cash Out.
 * - Cash Out sempre com Idempotency-Key.
 */

export interface VenoConfig {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  webhookUrl: string;
  timeoutMs: number;
}

type VenoBody = Record<string, unknown>;

const SIGNATURE_TOLERANCE_SECONDS = 300;

function toReais(cents: number): number {
  return Math.round(cents) / 100;
}

function toCents(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return undefined;
  return Math.round(n * 100);
}

function str(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

export function mapVenoChargeStatus(raw: string): ChargeStatus {
  switch (raw.trim().toLowerCase()) {
    case "pending":
      return "pending";
    case "confirmed":
      return "paid";
    case "expired":
      return "expired";
    case "canceled":
    case "cancelled":
      return "canceled";
    case "contested":
      return "contested";
    case "chargedback":
      return "chargedback";
    case "refunded":
      return "refunded";
    default:
      // Status desconhecido é NÃO pago (a lista da Veno pode crescer).
      return "unknown";
  }
}

export function mapVenoPayoutStatus(raw: string): PayoutStatus {
  switch (raw.trim().toLowerCase()) {
    case "pending":
      return "pending";
    case "completed":
      return "completed";
    case "canceled":
    case "cancelled":
      return "canceled";
    default:
      return "unknown";
  }
}

/**
 * Confere `X-Veno-Signature: t=<unix>,v1=<hex>` = HMAC-SHA256(segredo, "<t>.<corpo bruto>").
 */
export function isValidVenoSignature(
  header: string | undefined,
  rawBody: Buffer,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  if (!header || !secret) return false;
  let timestamp = "";
  const candidates: string[] = [];
  for (const part of header.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === "t") timestamp = value;
    if (key === "v1") candidates.push(value);
  }
  if (!/^\d+$/.test(timestamp) || candidates.length === 0) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]))
    .digest();

  return candidates.some((candidate) => {
    if (!/^[0-9a-fA-F]+$/.test(candidate)) return false;
    const given = Buffer.from(candidate, "hex");
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

export class VenoPixGateway implements PaymentGatewayAdapter {
  readonly name = "veno";
  readonly label = "Veno Payments (PIX)";
  readonly isSimulated = false;
  readonly confirmsViaStatusQuery = true;

  constructor(private readonly cfg: VenoConfig) {}

  private async call(
    method: "GET" | "POST",
    path: string,
    options: { query?: Record<string, string>; body?: VenoBody; idempotencyKey?: string } = {}
  ): Promise<VenoBody> {
    const url = new URL(`${this.cfg.baseUrl}${path}`);
    for (const [k, v] of Object.entries(options.query || {})) {
      url.searchParams.set(k, v);
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Client-Id": this.cfg.clientId,
      "X-Client-Secret": this.cfg.clientSecret,
    };
    if (options.body) headers["Content-Type"] = "application/json";
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
      });
    } catch (err) {
      // Timeout/rede: a operação pode ter sido processada — repetir com a mesma chave.
      const reason = err instanceof Error ? err.name : "erro de rede";
      throw new GatewayError(`Veno indisponível (${reason})`, 0, true);
    }

    let data: VenoBody | null = null;
    try {
      data = (await res.json()) as VenoBody;
    } catch {
      data = null;
    }

    if (!data || data.ok !== true) {
      const code = Number(res.headers.get("x-app-error-code")) || res.status || 0;
      const message = str(data?.error) || `Falha na Veno (HTTP ${res.status})`;
      const transient = code === 0 || code === 429 || code === 409 || code >= 500;
      // A Veno responde HTTP 200 mesmo em erro. 502 no X-App-Error-Code com HTTP 200
      // é "falha no processamento" desta cobrança (documento recusado, por exemplo),
      // não queda da API: a queda de verdade vem como erro de rede ou HTTP 5xx.
      const perRequest = res.status < 500 && code === 502;
      throw new GatewayError(message, code, transient, perRequest);
    }
    return data;
  }

  async createPixCharge(input: CreatePixChargeInput): Promise<CreatePixChargeOutput> {
    const body: VenoBody = {
      amount: toReais(input.amountCents),
      name: input.customer.name,
      document: input.customer.cpf.replace(/\D/g, ""),
      email: input.customer.email,
      phone: input.customer.phone.replace(/\D/g, ""),
      description: input.description.slice(0, 140),
    };
    if (this.cfg.webhookUrl) body.webhook_url = this.cfg.webhookUrl;

    const data = await this.call("POST", "/api/cashin", { body });

    const requestNumber = str(data.request_number);
    const copyPaste = str(data.copyPaste) || str(data.copy_paste) || str(data.pix_code);
    if (!requestNumber || !copyPaste) {
      throw new GatewayError("Resposta da Veno sem request_number/copia-e-cola", 502, true);
    }
    const qrImg = str(data.qr_img) || str(data.pix_qr_base64);
    const pixQrCode = qrImg ? `data:image/png;base64,${qrImg}` : str(data.qr_url);
    const expireMinutes = Number(data.expire_minutes) > 0 ? Number(data.expire_minutes) : 30;

    return {
      provider: this.name,
      externalId: requestNumber,
      providerTxId: str(data.transaction_id) || undefined,
      pixQrCode,
      pixCopyPaste: copyPaste,
      expiresAt: new Date(Date.now() + expireMinutes * 60_000),
      simulated: false,
    };
  }

  async getChargeStatus(externalId: string): Promise<ChargeStatusOutput> {
    const data = await this.call("GET", "/api/consult-transaction", {
      query: { request_number: externalId },
    });
    const rawStatus = str(data.status);
    return {
      externalId,
      status: mapVenoChargeStatus(rawStatus),
      rawStatus,
      amountCents: toCents(data.amount),
      feeCents: toCents(data.fee),
      e2e: str(data.e2e) || undefined,
      providerTxId: str(data.transaction_id) || undefined,
    };
  }

  async sendPixPayout(input: SendPixPayoutInput): Promise<SendPixPayoutOutput> {
    const body: VenoBody = {
      amount: toReais(input.amountCents),
      name: input.name,
      document: input.document,
      pix_key: input.pixKey,
      pix_type: input.pixType,
      auto: true,
      idempotency_key: input.idempotencyKey,
    };
    if (this.cfg.webhookUrl) body.webhook_url = this.cfg.webhookUrl;

    const data = await this.call("POST", "/api/cashout", {
      body,
      idempotencyKey: input.idempotencyKey,
    });
    const e2e = str(data.e2e);
    if (!e2e) {
      throw new GatewayError("Resposta da Veno sem e2e do saque", 409, true);
    }
    return {
      externalId: e2e,
      status: mapVenoPayoutStatus(str(data.status) || "pending"),
      feeCents: toCents(data.fee) || 0,
      replayed: data.idempotent === true || data.deduplicated === true,
    };
  }

  async getBalance(): Promise<GatewayBalanceOutput> {
    const data = await this.call("GET", "/api/balance");
    const b = (data.balance || {}) as VenoBody;
    return {
      availableCents: toCents(b.available) || 0,
      blockedCents: toCents(b.blocked) || 0,
      totalCents: toCents(b.total) || 0,
      pendingReleaseCents: toCents(b.pending_release) || 0,
      currency: str(b.currency) || "BRL",
      updatedAt: str(data.updated_at),
    };
  }

  async verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer | undefined,
    body: unknown
  ): Promise<ParsedWebhookEvent> {
    let signatureVerified = false;
    if (this.cfg.webhookSecret) {
      const ok =
        rawBody !== undefined &&
        isValidVenoSignature(
          headerValue(headers, "x-veno-signature"),
          rawBody,
          this.cfg.webhookSecret
        );
      if (!ok) throw new WebhookSignatureError("Assinatura Veno ausente ou inválida");
      signatureVerified = true;
    }

    const payload = (body || {}) as VenoBody;
    const type = str(payload.type).toLowerCase();
    const rawStatus = str(payload.status);
    const eventId = headerValue(headers, "x-veno-event-id");

    if (type === "cashin") {
      const externalId = str(payload.request_number);
      if (!externalId) return { kind: "ignored", reason: "cashin sem request_number", rawPayload: body };
      return {
        kind: "cashin",
        externalId,
        status: mapVenoChargeStatus(rawStatus),
        rawStatus,
        amountCents: toCents(payload.amount),
        feeCents: toCents(payload.fee),
        eventId,
        signatureVerified,
        rawPayload: body,
      };
    }

    if (type === "cashout") {
      const externalId = str(payload.e2e);
      if (!externalId) return { kind: "ignored", reason: "cashout sem e2e", rawPayload: body };
      return {
        kind: "cashout",
        externalId,
        status: mapVenoPayoutStatus(rawStatus),
        rawStatus,
        feeCents: toCents(payload.fee),
        eventId,
        signatureVerified,
        rawPayload: body,
      };
    }

    return { kind: "ignored", reason: `tipo de evento não tratado: ${type || "vazio"}`, rawPayload: body };
  }
}
