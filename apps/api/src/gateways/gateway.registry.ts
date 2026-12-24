import type { ProviderHealthDto } from "@lances/shared";
import { config, isVenoConfigured } from "../config.js";
import type { PaymentGatewayAdapter } from "./gateway.interface.js";
import { MockPixGateway } from "./mock.gateway.js";
import { VenoPixGateway } from "./veno.gateway.js";

interface ProviderEntry {
  adapter: PaymentGatewayAdapter;
  priority: number;
  status: "active" | "tripped";
  lastError: string | null;
  trippedAt: string | null;
  totalCharges: number;
}

/** Depois deste tempo um provedor derrubado volta a ser tentado (half-open). */
const CIRCUIT_HALF_OPEN_MS = 5 * 60_000;

export class GatewayRegistry {
  private providers = new Map<string, ProviderEntry>();
  private preferredPrimary: string | null = null;

  constructor() {
    if (isVenoConfigured()) {
      this.register(new VenoPixGateway(config.veno), config.paymentProvider === "veno" ? 1 : 2);
    }
    // O simulador nunca é registrado fora de DEV_PAYMENTS=true: sem ele, a rota
    // /api/webhooks/payments/mock responde 404 e não existe "PIX de graça".
    if (config.devPayments && !config.isProduction) {
      this.register(new MockPixGateway(config.hmacSecret), config.paymentProvider === "mock" ? 1 : 9);
    }
  }

  register(adapter: PaymentGatewayAdapter, priority: number) {
    this.providers.set(adapter.name, {
      adapter,
      priority,
      status: "active",
      lastError: null,
      trippedAt: null,
      totalCharges: 0,
    });
  }

  getByName(name: string): PaymentGatewayAdapter | null {
    return this.providers.get(name)?.adapter || null;
  }

  listAdapters(): PaymentGatewayAdapter[] {
    return Array.from(this.providers.values()).map((e) => e.adapter);
  }

  private isUsable(entry: ProviderEntry): boolean {
    if (entry.status === "active") return true;
    const trippedAt = entry.trippedAt ? new Date(entry.trippedAt).getTime() : 0;
    return Date.now() - trippedAt > CIRCUIT_HALF_OPEN_MS;
  }

  setPrimaryProvider(name: string): boolean {
    const entry = this.providers.get(name);
    if (!entry) return false;
    if (config.isProduction && entry.adapter.isSimulated) return false;
    this.preferredPrimary = name;
    entry.status = "active";
    entry.lastError = null;
    entry.trippedAt = null;
    return true;
  }

  getActivePaymentGateway(): PaymentGatewayAdapter {
    const preferred = this.providers.get(this.preferredPrimary || config.paymentProvider);
    if (preferred && this.isUsable(preferred)) {
      return preferred.adapter;
    }

    // Failover só entre provedores reais: uma gateway real fora do ar nunca
    // desvia cobranças para o simulador.
    const sorted = Array.from(this.providers.values())
      .filter((p) => p !== preferred)
      .filter((p) => !p.adapter.isSimulated || preferred?.adapter.isSimulated)
      .sort((a, b) => a.priority - b.priority);
    const activeFallback = sorted.find((p) => this.isUsable(p));
    if (activeFallback) return activeFallback.adapter;

    throw new Error("Nenhum gateway de pagamento ativo no momento");
  }

  recordCharge(name: string) {
    const entry = this.providers.get(name);
    if (entry) {
      entry.totalCharges += 1;
      if (entry.status === "tripped") {
        entry.status = "active";
        entry.lastError = null;
        entry.trippedAt = null;
      }
    }
  }

  tripProvider(name: string, errorMessage: string) {
    const entry = this.providers.get(name);
    if (entry) {
      entry.status = "tripped";
      entry.lastError = errorMessage;
      entry.trippedAt = new Date().toISOString();
      console.error(`[gateway] circuit breaker tripped for "${name}": ${errorMessage}`);
    }
  }

  resetProvider(name: string): boolean {
    const entry = this.providers.get(name);
    if (!entry) return false;
    entry.status = "active";
    entry.lastError = null;
    entry.trippedAt = null;
    return true;
  }

  getProvidersHealth(): ProviderHealthDto[] {
    const active = this.getSafeActiveName();
    return Array.from(this.providers.values())
      .sort((a, b) => a.priority - b.priority)
      .map((entry) => ({
        provider: entry.adapter.name,
        label: entry.adapter.label,
        priority: entry.priority,
        status: entry.status,
        lastError: entry.lastError,
        trippedAt: entry.trippedAt,
        totalCharges: entry.totalCharges,
        isPrimary: entry.adapter.name === active,
        configured: true,
        isSimulated: entry.adapter.isSimulated,
      }));
  }

  private getSafeActiveName(): string | null {
    try {
      return this.getActivePaymentGateway().name;
    } catch {
      return null;
    }
  }
}

export const gatewayRegistry = new GatewayRegistry();
