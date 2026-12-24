"use client";

import { formatBrlFromCents, type PaymentDto } from "@lances/shared";
import { Banknote, Loader2, Package, QrCode } from "lucide-react";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface PrizeConfig {
  shippingFeeCents: number;
  prizeCashFeePct: number;
}

let cachedConfig: Promise<PrizeConfig> | null = null;
function loadConfig(): Promise<PrizeConfig> {
  cachedConfig ??= apiFetch<Partial<PrizeConfig>>("/api/public-config").then((r) => ({
    shippingFeeCents: Number(r.shippingFeeCents) || 0,
    prizeCashFeePct: Number(r.prizeCashFeePct) || 0,
  }));
  return cachedConfig;
}

/**
 * Ganhador escolhe como quer receber: o produto em casa ou o valor em dinheiro
 * (preço de loja − taxa %). Nos dois casos paga arremate + taxa fixa por PIX.
 */
export function WinChoiceCard({
  auctionId,
  priceCents,
  retailPriceCents,
  initialChoice = "product",
  onPayment,
  compact = false,
}: {
  auctionId: string;
  priceCents: number;
  retailPriceCents: number;
  initialChoice?: "product" | "cash";
  onPayment: (payment: PaymentDto) => void;
  compact?: boolean;
}) {
  const [cfg, setCfg] = useState<PrizeConfig | null>(null);
  const [choice, setChoice] = useState<"product" | "cash">(initialChoice);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadConfig().then(setCfg).catch(() => setCfg({ shippingFeeCents: 0, prizeCashFeePct: 0 }));
  }, []);

  const fee = cfg?.shippingFeeCents ?? 0;
  const pct = cfg?.prizeCashFeePct ?? 0;
  const total = Math.max(300, priceCents + fee);
  const cashCents = Math.floor((retailPriceCents * (100 - pct)) / 100);

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ payment: PaymentDto }>(`/api/auctions/${auctionId}/pay`, {
        method: "POST",
        body: JSON.stringify({ choice }),
      });
      onPayment(r.payment);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao gerar o PIX");
    } finally {
      setBusy(false);
    }
  };

  const option = (key: "product" | "cash", icon: React.ReactNode, title: string, desc: string) => (
    <button
      type="button"
      onClick={() => setChoice(key)}
      aria-pressed={choice === key}
      className={`flex-1 text-left rounded-xl border-2 p-3 transition cursor-pointer ${
        choice === key ? "border-royal bg-royal-50" : "border-line bg-surface hover:border-royal/40"
      }`}
    >
      <span className="flex items-center gap-2 font-bold text-ink text-sm">
        {icon}
        {title}
      </span>
      <span className="block text-xs text-muted mt-1">{desc}</span>
    </button>
  );

  return (
    <div className="space-y-3">
      <p className="text-xs font-bold text-ink">Como você quer receber?</p>
      <div className={`flex gap-2 ${compact ? "flex-col sm:flex-row" : "flex-col sm:flex-row"}`}>
        {option("product", <Package className="w-4 h-4 text-royal" />, "Receber o produto", "Enviamos para o seu endereço.")}
        {option(
          "cash",
          <Banknote className="w-4 h-4 text-success" />,
          `Receber ${cfg ? formatBrlFromCents(cashCents) : "…"}`,
          `Valor de loja ${formatBrlFromCents(retailPriceCents)} menos ${pct}%, por PIX na sua chave.`
        )}
      </div>

      <div className="rounded-xl bg-ice p-3 text-sm space-y-1">
        <div className="flex justify-between">
          <span className="text-muted">Valor do arremate</span>
          <span className="font-mono font-bold text-ink">{formatBrlFromCents(priceCents)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">Taxa fixa</span>
          <span className="font-mono font-bold text-ink">{cfg ? formatBrlFromCents(fee) : "…"}</span>
        </div>
        <div className="flex justify-between border-t border-line pt-1">
          <span className="font-bold text-ink">Você paga agora</span>
          <span className="font-mono font-extrabold text-ink">{cfg ? formatBrlFromCents(total) : "…"}</span>
        </div>
        {choice === "cash" && cfg && (
          <div className="flex justify-between text-success">
            <span className="font-bold">Você recebe depois</span>
            <span className="font-mono font-extrabold">{formatBrlFromCents(cashCents)}</span>
          </div>
        )}
      </div>
      {choice === "cash" && (
        <p className="text-[11px] text-muted">
          Depois que o pagamento for confirmado, você informa sua chave PIX (no seu CPF) em Meus produtos. O valor é
          enviado após a conferência da nossa equipe.
        </p>
      )}

      {error && <p className="text-xs font-semibold text-danger">{error}</p>}
      <button type="button" disabled={busy || !cfg} onClick={pay} className="btn-primary w-full">
        {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <QrCode className="w-5 h-5" />}
        Pagar com PIX
      </button>
    </div>
  );
}
