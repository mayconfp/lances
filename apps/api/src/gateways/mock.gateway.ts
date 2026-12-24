import crypto from "node:crypto";
import QRCode from "qrcode";
import {
  type ChargeStatus,
  type ChargeStatusOutput,
  type CreatePixChargeInput,
  type CreatePixChargeOutput,
  type ParsedWebhookEvent,
  type PaymentGatewayAdapter,
  type SendPixPayoutInput,
  type SendPixPayoutOutput,
  WebhookSignatureError,
} from "./gateway.interface.js";

function buildMockEmvPayload(txId: string, amountCents: number): string {
  const amount = (amountCents / 100).toFixed(2);
  const merchant = "LANCEPLAY DEMO";
  const city = "SAO PAULO";
  const cleanTx = txId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 20).toUpperCase();
  return (
    `00020126580014BR.GOV.BCB.PIX0136mock-${cleanTx.toLowerCase()}@lanceplay.local` +
    `520400005303986540${amount.length.toString().padStart(2, "0")}${amount}` +
    `5802BR59${merchant.length.toString().padStart(2, "0")}${merchant}` +
    `60${city.length.toString().padStart(2, "0")}${city}` +
    `62${(cleanTx.length + 4).toString().padStart(2, "0")}05${cleanTx.length.toString().padStart(2, "0")}${cleanTx}6304ABCD`
  );
}

/** Assinatura do webhook mock: hex(HMAC-SHA256(HMAC_SECRET, corpo bruto)). */
export function signMockWebhook(rawBody: string | Buffer, secret: string): string {
  return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

/**
 * Simulador local de PIX. Só é registrado com DEV_PAYMENTS=true (nunca em produção).
 * O webhook exige `X-Mock-Signature` assinado com HMAC_SECRET.
 */
export class MockPixGateway implements PaymentGatewayAdapter {
  readonly name = "mock";
  readonly label = "Mock Local (Simulador PIX)";
  readonly isSimulated = true;
  readonly confirmsViaStatusQuery = false;

  constructor(private readonly webhookSecret: string) {}

  async createPixCharge(input: CreatePixChargeInput): Promise<CreatePixChargeOutput> {
    const externalId = `mock_pix_${crypto.randomBytes(8).toString("hex")}`;
    const pixCopyPaste = buildMockEmvPayload(externalId, input.amountCents);
    const pixQrCode = await QRCode.toDataURL(pixCopyPaste, {
      width: 240,
      margin: 2,
      color: {
        dark: "#06132e",
        light: "#ffffff",
      },
    });
    const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000);

    return {
      provider: this.name,
      externalId,
      pixQrCode,
      pixCopyPaste,
      expiresAt,
      simulated: true,
    };
  }

  async verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer | undefined,
    body: unknown
  ): Promise<ParsedWebhookEvent> {
    const sigHeader = headers["x-mock-signature"];
    const given = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
    const expected =
      rawBody && this.webhookSecret ? signMockWebhook(rawBody, this.webhookSecret) : "";
    const ok =
      Boolean(given && expected) &&
      given!.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(given!), Buffer.from(expected));
    if (!ok) throw new WebhookSignatureError("Assinatura mock ausente ou inválida");

    const payload = (body || {}) as Record<string, unknown>;
    const externalId = String(payload.externalId || "");
    if (!externalId) return { kind: "ignored", reason: "sem externalId", rawPayload: body };
    const rawStatus = String(payload.status || "paid").toLowerCase();
    const allowed: ChargeStatus[] = [
      "pending",
      "paid",
      "expired",
      "canceled",
      "contested",
      "chargedback",
      "refunded",
    ];
    return {
      kind: "cashin",
      externalId,
      status: (allowed as string[]).includes(rawStatus) ? (rawStatus as ChargeStatus) : "unknown",
      rawStatus,
      amountCents: typeof payload.amountCents === "number" ? payload.amountCents : undefined,
      signatureVerified: true,
      rawPayload: body,
    };
  }

  async getChargeStatus(externalId: string): Promise<ChargeStatusOutput> {
    return { externalId, status: "pending", rawStatus: "pending" };
  }

  async sendPixPayout(input: SendPixPayoutInput): Promise<SendPixPayoutOutput> {
    return {
      externalId: `mock_wd_${crypto.createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 16)}`,
      status: "completed",
      feeCents: 0,
      replayed: false,
    };
  }
}
