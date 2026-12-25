import { Router } from "express";
import { config } from "../config.js";
import {
  createRateLimitMiddleware,
  type SlidingWindowRateLimiter,
} from "../core/rate-limit.js";
import {
  type ParsedWebhookEvent,
  type PaymentGatewayAdapter,
  WebhookSignatureError,
} from "../gateways/gateway.interface.js";
import { gatewayRegistry } from "../gateways/gateway.registry.js";
import { pool } from "../db/pool.js";
import { isVerifiedAdmin, requireAuth } from "../middleware/auth.js";
import { toCustomerPayment } from "../services/mappers.js";
import {
  PaymentError,
  applyPayoutStatus,
  confirmPaymentPaid,
  createPackagePixPayment,
  getPaymentById,
  syncChargeFromProvider,
} from "../services/payment.service.js";

/** Novas tentativas quando o processamento falha (ex.: banco fora por instantes). Tudo é idempotente. */
const WEBHOOK_RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 120_000];

/**
 * Aviso de PIX PAGO de uma cobrança que não existe no nosso banco: guarda para conferência (a
 * conferência automática avisa o admin). Só registra o que foi provado: assinatura conferida ou
 * consulta direta na gateway — um aviso falso não enche a tabela nem o Telegram.
 */
async function recordUnknownCharge(
  adapter: PaymentGatewayAdapter,
  event: Extract<ParsedWebhookEvent, { kind: "cashin" }>
): Promise<void> {
  let status = event.status;
  let amountCents: number | null = event.amountCents ?? null;
  if (!event.signatureVerified) {
    if (!adapter.confirmsViaStatusQuery) return;
    try {
      const s = await adapter.getChargeStatus(event.externalId);
      status = s.status;
      amountCents = s.amountCents ?? amountCents;
    } catch {
      return;
    }
  }
  if (status !== "paid") return;
  await pool.query(
    `INSERT INTO gateway_unknown_events (provider, external_id, raw_status, status, amount_cents, payload)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (provider, external_id, raw_status) DO NOTHING`,
    [
      adapter.name,
      event.externalId,
      event.rawStatus || status,
      status,
      amountCents,
      event.rawPayload === undefined ? null : JSON.stringify(event.rawPayload),
    ]
  );
}

/** Processa o evento já autenticado. Nunca lança: o provedor já recebeu 200. */

async function processWebhookEvent(
  adapter: PaymentGatewayAdapter,
  event: ParsedWebhookEvent,
  attempt = 0
): Promise<void> {
  try {
    if (event.kind === "ignored") {
      console.warn(`[webhook:${adapter.name}] ignorado: ${event.reason}`);
      return;
    }

    if (event.kind === "cashin") {
      const result = await syncChargeFromProvider(
        adapter,
        event.externalId,
        {
          status: event.status,
          rawStatus: event.rawStatus,
          amountCents: event.amountCents,
          feeCents: event.feeCents,
          raw: event.rawPayload,
        },
        {
          // Chave de registro = cobrança + status (o suporte reenvia com Event-Id novo).
          webhookEventId: `cashin:${event.externalId}:${event.rawStatus}`,
          eventType: `${adapter.name}.cashin.${event.rawStatus}`,
        }
      );
      if (!result) {
        console.warn(`[webhook:${adapter.name}] cobrança desconhecida: ${event.externalId}`);
        await recordUnknownCharge(adapter, event);
      }
      return;
    }

    // Cash Out não tem rota de consulta: só a assinatura prova a origem.
    if (!event.signatureVerified) {
      console.warn(
        `[webhook:${adapter.name}] cashout ${event.externalId} sem assinatura conferida (configure o segredo do webhook) — ignorado`
      );
      return;
    }
    const target = await applyPayoutStatus(adapter.name, event.externalId, event.status, event.feeCents);
    if (target === "not_found") {
      console.warn(`[webhook:${adapter.name}] saque desconhecido: ${event.externalId}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const delay = WEBHOOK_RETRY_DELAYS_MS[attempt];
    if (delay !== undefined) {
      console.error(
        `[webhook:${adapter.name}] erro ao processar evento (tentativa ${attempt + 1}), nova tentativa em ${delay / 1000}s:`,
        msg
      );
      const t = setTimeout(() => void processWebhookEvent(adapter, event, attempt + 1), delay);
      t.unref?.();
      return;
    }
    // Sem mais tentativas: a varredura periódica (reconcileOpenCharges) consulta a Veno de novo.
    console.error(`[webhook:${adapter.name}] erro ao processar evento (desistindo):`, msg);
  }
}

export function createPaymentRouter(limiter: SlidingWindowRateLimiter) {
  const router = Router();

  const createPixLimiter = createRateLimitMiddleware(limiter, {
    bucket: "payments:create:user",
    limit: 15,
    windowMs: 60_000,
    keyFn: (req) => `u:${req.user?.id || req.ip}`,
  });

  const webhookLimiter = createRateLimitMiddleware(limiter, {
    bucket: "webhooks:ip",
    limit: 600,
    windowMs: 60_000,
  });

  router.post(
    "/payments/packages/:id",
    requireAuth,
    createPixLimiter,
    async (req, res) => {
      try {
        const payment = await createPackagePixPayment(
          req.user!.id,
          String(req.params.id)
        );
        res.status(201).json({ payment: toCustomerPayment(payment) });
      } catch (err) {
        if (err instanceof PaymentError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.get("/payments/:id", requireAuth, async (req, res) => {
    try {
      const payment = await getPaymentById(
        String(req.params.id),
        req.user!.id,
        isVerifiedAdmin(req.user)
      );
      if (!payment) {
        res.status(404).json({ error: "Pagamento não encontrado" });
        return;
      }
      res.json({ payment: isVerifiedAdmin(req.user) ? payment : toCustomerPayment(payment) });
    } catch (err) {
      if (err instanceof PaymentError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post("/dev/payments/:id/pay", requireAuth, async (req, res) => {
    if (!config.devPayments || config.isProduction) {
      res.status(403).json({ error: "Simulação de pagamento desativada" });
      return;
    }

    try {
      const payment = await getPaymentById(
        String(req.params.id),
        req.user!.id,
        isVerifiedAdmin(req.user)
      );
      if (!payment) {
        res.status(404).json({ error: "Pagamento não encontrado" });
        return;
      }
      if (!payment.simulated) {
        res.status(403).json({ error: "Apenas cobranças mock podem ser simuladas" });
        return;
      }
      const updated = await confirmPaymentPaid(
        payment.id,
        {
          simulated: true,
          confirmedBy: req.user!.id,
          confirmedAt: new Date().toISOString(),
        },
        {
          webhookEventId: `dev:${payment.id}:paid`,
          eventType: "dev.payment.paid",
          actorUserId: req.user!.id,
          requestId: req.requestId,
        }
      );
      res.json({ payment: updated ? toCustomerPayment(updated) : updated });
    } catch (err) {
      if (err instanceof PaymentError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  /**
   * Webhook dos provedores. Regras (docs-gateway.md):
   * - assinatura ausente/errada → 401 e nada é processado;
   * - qualquer outro caso → 200 rápido (timeout do provedor é 10s), e o
   *   processamento segue em segundo plano; erro nosso não vira 500.
   */
  router.post("/webhooks/payments/:provider", webhookLimiter, async (req, res) => {
    const providerName = String(req.params.provider);
    const adapter = gatewayRegistry.getByName(providerName);
    if (!adapter) {
      // Mesma resposta de uma assinatura errada: ninguém descobre por aqui qual intermediário está ativo.
      res.status(401).json({ error: "Assinatura inválida" });
      return;
    }

    let event: ParsedWebhookEvent;
    try {
      event = await adapter.verifyAndParseWebhook(req.headers, req.rawBody, req.body);
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        console.warn(`[webhook:${providerName}] assinatura rejeitada (request ${req.requestId})`);
        res.status(401).json({ error: "Assinatura inválida" });
        return;
      }
      console.error(`[webhook:${providerName}] payload inválido:`, err);
      res.status(200).json({ received: false });
      return;
    }

    res.status(200).json({ received: true });
    setImmediate(() => {
      void processWebhookEvent(adapter, event);
    });
  });

  return router;
}
