"use client";

import {
  formatBrlFromCents,
  type PackageDto,
  type PaymentDto,
} from "@lances/shared";
import { CheckCircle2, Coins, Loader2, QrCode, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PixPaymentModal } from "@/components/PixPaymentModal";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

export default function BuyBidsPage() {
  const router = useRouter();
  const { user, refreshUser } = useAuth();
  const [packages, setPackages] = useState<PackageDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [activePayment, setActivePayment] = useState<PaymentDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ packages: PackageDto[] }>("/api/packages")
      .then((res) => setPackages(res.packages))
      .finally(() => setLoading(false));
  }, []);

  const handleBuy = async (pkgId: string) => {
    if (!user) {
      router.push("/entrar?next=/fichas");
      return;
    }
    setCreatingId(pkgId);
    setError(null);
    try {
      const res = await apiFetch<{ payment: PaymentDto }>(
        `/api/payments/packages/${pkgId}`,
        { method: "POST" }
      );
      setActivePayment(res.payment);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Erro ao gerar cobrança PIX"
      );
    } finally {
      setCreatingId(null);
    }
  };

  return (
    <div className="py-10 space-y-8 animate-reveal">
      <div className="text-center max-w-2xl mx-auto space-y-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-royal-50 text-royal px-3 py-1 text-xs font-extrabold uppercase tracking-wide">
          <Sparkles className="w-3.5 h-3.5" />
          Recarga instantânea via PIX
        </span>
        <h1 className="font-display font-bold text-3xl sm:text-4xl text-ink">
          Escolha seu pacote de lances
        </h1>
        <p className="text-sm sm:text-base text-muted">
          Quanto maior o pacote, menor o custo efetivo por lance e mais bônus
          você recebe.
        </p>
      </div>

      {/* Logged-in balance bar */}
      {user && (
        <div className="card border-gradient max-w-xl mx-auto px-5 py-3.5 flex items-center justify-between gap-4 text-sm">
          <span className="inline-flex items-center gap-2 font-bold text-ink">
            <Coins className="w-4 h-4 text-royal" />
            Seu saldo: <strong className="font-mono text-royal">{user.tokens.total}</strong> lances
          </span>
          <Link
            href="/loja-recompra"
            className="inline-flex items-center gap-1.5 font-bold text-success hover:underline text-xs"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {user.tokens.rebuy} pontos de recompra
          </Link>
        </div>
      )}

      {error && (
        <div className="max-w-xl mx-auto rounded-xl bg-danger-50 text-danger border border-danger/30 px-4 py-3 text-sm font-semibold text-center">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="card h-72 animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 items-stretch">
          {packages.map((pkg) => (
            <div
              key={pkg.id}
              className={`card border-gradient card-hover relative flex flex-col p-6 ${
                pkg.highlight ? "ring-2 ring-royal shadow-lift" : ""
              }`}
            >
              {pkg.highlight && (
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-royal text-white px-3.5 py-1 text-[10px] font-extrabold uppercase tracking-wider shadow-sm whitespace-nowrap">
                  Mais escolhido
                </span>
              )}

              <h2 className="font-display font-bold text-lg text-ink">
                {pkg.name}
              </h2>
              <p className="font-mono font-extrabold text-3xl text-ink mt-2 tabular-nums">
                {formatBrlFromCents(pkg.priceCents)}
              </p>
              <p
                className={`text-xs mt-1 ${
                  pkg.bonusTokens > 0
                    ? "font-bold text-success"
                    : "font-semibold text-muted"
                }`}
              >
                {pkg.bonusTokens > 0
                  ? `+${pkg.bonusTokens} lances extras`
                  : "sem lances extras"}
              </p>

              <div className="my-5 py-4 border-y border-line space-y-2 text-sm">
                <div className="flex items-center gap-2 font-semibold text-ink">
                  <CheckCircle2 className="w-4 h-4 text-royal shrink-0" />
                  <span>{pkg.paidTokens} lances pagos</span>
                </div>
                {pkg.bonusTokens > 0 ? (
                  <div className="flex items-center gap-2 font-bold text-success">
                    <Sparkles className="w-4 h-4 shrink-0" />
                    <span>+{pkg.bonusTokens} lances extras</span>
                  </div>
                ) : (
                  <div className="text-xs text-muted pl-6">
                    Ideal para testar a plataforma
                  </div>
                )}
                <div className="pt-2 text-xs font-bold text-ink">
                  Total creditado:{" "}
                  <span className="text-royal font-mono text-sm">
                    {pkg.totalTokens} lances
                  </span>
                </div>
              </div>

              <button
                type="button"
                disabled={creatingId === pkg.id}
                onClick={() => handleBuy(pkg.id)}
                className="btn-primary w-full mt-auto text-sm"
              >
                {creatingId === pkg.id ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Gerando PIX…
                  </>
                ) : (
                  <>
                    <QrCode className="w-4 h-4" />
                    Pagar com Pix
                  </>
                )}
              </button>
            </div>
          ))}
        </div>
      )}

      <PixPaymentModal
        payment={activePayment}
        onClose={() => setActivePayment(null)}
        onPaid={() => refreshUser()}
      />
    </div>
  );
}
