import type { AffiliatePurchaseMode } from "@lances/shared";

/**
 * CPA padrão (R$ 10,00) para afiliados antigos. O valor de verdade é o que o admin define em
 * cada afiliado/influenciador (`affiliates.cpa_cents`); 0 = sem CPA.
 */
export const AFFILIATE_FIRST_PURCHASE_CPA_CENTS = 1000;

/**
 * Comissão POR RECARGA de um indicado (afiliado ou "indique e ganhe").
 *
 * Regras:
 *  - Modo `cpa`: paga o valor fixo definido pelo admin no afiliado (`cpaCents`) APENAS na
 *    1ª recarga paga do indicado, desde que a compra alcance o valor mínimo do painel
 *    (`minPurchaseCents`); não sofre o teto `maxPctOfPurchase`. Da 2ª recarga em diante retorna R$ 0,00
 *    (`limitedBy: "cpa_repeat"`), passando o afiliado a ganhar somente via Revshare.
 *  - Modo `percent` (afiliado % ou "indique e ganhe"): respeita as travas globais definidas
 *    pelo admin em Configurações (`minPurchaseCents` e teto `maxPctOfPurchase`% do valor pago).
 */
export interface PurchaseCommissionInput {
  amountCents: number;
  mode: AffiliatePurchaseMode;
  /** % (em bps) para o modo `percent`. */
  rateBps: number;
  /** Valor fixo do CPA definido pelo admin (sem valor = R$ 10,00; 0 = sem CPA). */
  cpaCents?: number;
  /** Se esta é a 1ª recarga paga (`kind = 'token_package' AND status = 'paid'`) do indicado. */
  isFirstPurchase?: boolean;
  minPurchaseCents: number;
  maxPctOfPurchase: number;
}

export type PurchaseCommissionLimit =
  | "mode_none"
  | "min_purchase"
  | "max_pct"
  | "cpa_repeat"
  | null;

export interface PurchaseCommissionResult {
  amountCents: number;
  /** Taxa efetiva em bps (limitada a 8000 bps da constraint do banco). */
  rateBps: number;
  /** Valor antes do teto, para auditoria. */
  uncappedCents: number;
  limitedBy: PurchaseCommissionLimit;
}

const MAX_RATE_BPS = 8000;

export function computePurchaseCommission(i: PurchaseCommissionInput): PurchaseCommissionResult {
  const amount = Math.max(0, Math.floor(i.amountCents));
  if (i.mode === "none" || amount === 0) {
    return { amountCents: 0, rateBps: 0, uncappedCents: 0, limitedBy: "mode_none" };
  }

  if (i.mode === "cpa") {
    const isFirst = i.isFirstPurchase ?? true;
    if (isFirst) {
      // O CPA fixo só vale a partir do valor mínimo de compra do painel: sem isso, uma conta
      // falsa pagando o pacote mínimo (R$ 3) renderia R$ 10 ao afiliado.
      if (amount < Math.max(0, Math.floor(i.minPurchaseCents ?? 0))) {
        return { amountCents: 0, rateBps: 0, uncappedCents: 0, limitedBy: "min_purchase" };
      }
      const fixedCpa =
        i.cpaCents !== undefined && Number.isFinite(i.cpaCents)
          ? Math.max(0, Math.floor(i.cpaCents))
          : AFFILIATE_FIRST_PURCHASE_CPA_CENTS;
      if (fixedCpa === 0) {
        return { amountCents: 0, rateBps: 0, uncappedCents: 0, limitedBy: "mode_none" };
      }
      return {
        amountCents: fixedCpa,
        rateBps: Math.min(MAX_RATE_BPS, Math.floor((fixedCpa * 10000) / amount)),
        uncappedCents: fixedCpa,
        limitedBy: null,
      };
    }
    if (i.rateBps <= 0) {
      return { amountCents: 0, rateBps: 0, uncappedCents: 0, limitedBy: "cpa_repeat" };
    }
    // 2ª recarga em diante com % configurável: cai no cálculo percentual abaixo
    // respeitando `minPurchaseCents` e `maxPctOfPurchase`.
  }

  const raw = Math.floor((amount * Math.max(0, i.rateBps)) / 10000);
  if (amount < Math.max(0, i.minPurchaseCents)) {
    return { amountCents: 0, rateBps: 0, uncappedCents: raw, limitedBy: "min_purchase" };
  }
  const capPct = Math.min(Math.max(0, i.maxPctOfPurchase), MAX_RATE_BPS / 100);
  const cap = Math.floor((amount * capPct) / 100);
  const value = Math.min(raw, cap);
  return {
    amountCents: value,
    rateBps: Math.min(MAX_RATE_BPS, Math.floor((value * 10000) / amount)),
    uncappedCents: raw,
    limitedBy: raw > cap ? "max_pct" : null,
  };
}

/**
 * Revshare sobre a perda líquida, DESCONTANDO o que o afiliado já ganhou por recarga
 * nas mesmas compras apuradas: assim % + revshare nunca pagam duas vezes pelo mesmo dinheiro.
 * O teto do admin (`revshare_max_pct`) já vem aplicado em `revshareBps` (revshare.service).
 */
export function computeRevshareCommission(input: {
  netLossCents: number;
  revshareBps: number;
  alreadyEarnedCents: number;
}): { grossCents: number; amountCents: number } {
  const bps = Math.min(MAX_RATE_BPS, Math.max(0, input.revshareBps));
  const gross = Math.floor((Math.max(0, input.netLossCents) * bps) / 10000);
  return {
    grossCents: gross,
    amountCents: Math.max(0, gross - Math.max(0, input.alreadyEarnedCents)),
  };
}
