"use client";

import {
  formatBrlFromCents,
  type RebuyHistoryItemDto,
  type RebuyStoreDto,
  type TokenBalances,
} from "@lances/shared";
import { CheckCircle2, History, Loader2, Package, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

export default function RebuyStorePage() {
  const router = useRouter();
  const { user, updateTokens } = useAuth();
  const [store, setStore] = useState<RebuyStoreDto | null>(null);
  const [history, setHistory] = useState<RebuyHistoryItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await apiFetch<RebuyStoreDto>("/api/rebuy/store");
      setStore(s);
      if (user) {
        const h = await apiFetch<{ history: RebuyHistoryItemDto[] }>(
          "/api/rebuy/history"
        );
        setHistory(h.history);
      }
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    load();
  }, [load]);

  const handleRedeemPackage = async (pkgId: string) => {
    if (!user) {
      router.push("/entrar?next=/loja-recompra");
      return;
    }
    setBusyId(pkgId);
    setMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; tokens: TokenBalances }>(
        `/api/rebuy/packages/${pkgId}`,
        {
          method: "POST",
          body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
        }
      );
      updateTokens(res.tokens);
      setMsg({ type: "ok", text: "Lances bônus creditados no seu saldo!" });
      load();
    } catch (err) {
      setMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao resgatar pacote",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRedeemProduct = async (productId: string) => {
    if (!user) {
      router.push("/entrar?next=/loja-recompra");
      return;
    }
    setBusyId(productId);
    setMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; tokens: TokenBalances }>(
        `/api/rebuy/store/${productId}`,
        {
          method: "POST",
          body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
        }
      );
      updateTokens(res.tokens);
      setMsg({
        type: "ok",
        text: "Produto resgatado! Acompanhe o envio em Minha Conta → Meus produtos.",
      });
      load();
    } catch (err) {
      setMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao resgatar produto",
      });
    } finally {
      setBusyId(null);
    }
  };

  const balance = user?.tokens.rebuy ?? store?.balance ?? 0;

  return (
    <div className="py-8 space-y-10 animate-reveal">
      <div className="bg-midnight text-white rounded-3xl p-6 md:p-8 flex flex-col md:flex-row md:items-center justify-between gap-6 border border-white/10">
        <div className="space-y-2 max-w-xl">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-success/20 text-emerald-300 border border-success/40 px-3 py-1 text-xs font-extrabold uppercase tracking-wider">
            <Sparkles className="w-3.5 h-3.5" />
            Programa de Fidelidade
          </span>
          <h1 className="font-display font-bold text-3xl sm:text-4xl">
            Loja de Recompra
          </h1>
          <p className="text-sm text-white/75 leading-relaxed">
            Quando uma disputa encerra sem vencedor, cada{" "}
            <strong>10 lances pagos</strong> usados nela viram{" "}
            <strong>1 ponto</strong> para trocar por mais lances ou produtos
            físicos lacrados. Disputas arrematadas não geram pontos.
          </p>
        </div>

        <div className="rounded-2xl bg-white/10 border border-white/15 px-6 py-4 text-center shrink-0">
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/70">
            Seus pontos
          </p>
          <p className="font-mono font-extrabold text-4xl text-emerald-300 tabular-nums mt-1">
            {user ? balance.toLocaleString("pt-BR") : "—"}
          </p>
          {!user && (
            <Link
              href="/entrar?next=/loja-recompra"
              className="text-xs font-bold text-cyan underline mt-1 inline-block"
            >
              Entrar para ver saldo
            </Link>
          )}
        </div>
      </div>

      {msg && (
        <div
          className={`rounded-2xl px-4 py-3 text-sm font-bold flex items-center gap-2 ${
            msg.type === "ok"
              ? "bg-success-50 text-success border border-success/30"
              : "bg-danger-50 text-danger border border-danger/30"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{msg.text}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted gap-2">
          <Loader2 className="w-5 h-5 animate-spin" />
          Carregando loja…
        </div>
      ) : (
        <>
          {/* Exchange for Lances */}
          <section className="space-y-4">
            <div>
              <h2 className="font-display font-bold text-2xl text-ink">
                Troque por lances
              </h2>
              <p className="text-sm text-muted">
                Converta seus pontos em lances bônus com progressão automática.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {store?.packages.map((pkg) => {
                const missing = Math.max(0, pkg.pointsCost - balance);
                const canRedeem = Boolean(user) && missing === 0;
                return (
                  <div
                    key={pkg.id}
                    className="card border-gradient p-5 flex flex-col gap-3"
                  >
                    <p className="text-xs font-extrabold uppercase tracking-wider text-royal">
                      {pkg.name}
                    </p>
                    <p className="font-display font-bold text-2xl text-ink">
                      {pkg.lancesGranted} lances
                    </p>
                    <p className="font-mono text-sm font-bold text-muted">
                      {pkg.pointsCost.toLocaleString("pt-BR")} pts
                    </p>
                    <button
                      type="button"
                      disabled={busyId === pkg.id || (Boolean(user) && !canRedeem)}
                      onClick={() => handleRedeemPackage(pkg.id)}
                      className={
                        !user || canRedeem
                          ? "btn-primary w-full mt-auto text-xs"
                          : "btn-secondary w-full mt-auto text-xs opacity-70"
                      }
                    >
                      {busyId === pkg.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : !user ? (
                        "Entrar para resgatar"
                      ) : canRedeem ? (
                        "Trocar agora"
                      ) : (
                        `Faltam ${missing.toLocaleString("pt-BR")} pts`
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Exchange for Physical Products */}
          <section className="space-y-4">
            <div>
              <h2 className="font-display font-bold text-2xl text-ink flex items-center gap-2">
                <Package className="w-6 h-6 text-success" />
                Troque por produtos
              </h2>
              <p className="text-sm text-muted">
                Produtos com estoque ativo podem ser resgatados diretamente (10
                pontos = R$ 1,00 de valor de mercado).
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {store?.items.map((item) => {
                const missing = Math.max(0, item.pricePoints - balance);
                const canRedeem =
                  Boolean(user) && item.available && missing === 0;
                return (
                  <div
                    key={item.id}
                    className="card border-gradient p-4 flex flex-col gap-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase ${
                          item.available
                            ? "bg-success-50 text-success"
                            : "bg-ice text-muted border border-line"
                        }`}
                      >
                        {item.available
                          ? `Em estoque (${item.stock})`
                          : "Sem estoque"}
                      </span>
                      <span className="text-[11px] font-mono text-muted">
                        {formatBrlFromCents(item.retailPriceCents)}
                      </span>
                    </div>
                    <div className="aspect-[4/3] rounded-xl bg-ice p-3 flex items-center justify-center">
                      <img
                        src={item.images[0] || "/products/iphone-17-pro-max.svg"}
                        alt={item.name}
                        className={`w-full h-full object-contain ${
                          item.available ? "" : "opacity-50 grayscale"
                        }`}
                      />
                    </div>
                    <h3 className="font-display font-bold text-sm text-ink line-clamp-2 min-h-[2.5rem]">
                      {item.name}
                    </h3>
                    <p className="font-mono font-extrabold text-lg text-success">
                      {item.pricePoints.toLocaleString("pt-BR")} pontos
                    </p>
                    <button
                      type="button"
                      disabled={
                        !item.available ||
                        busyId === item.id ||
                        (Boolean(user) && !canRedeem)
                      }
                      onClick={() => handleRedeemProduct(item.id)}
                      className={
                        item.available && (!user || canRedeem)
                          ? "btn-primary w-full mt-auto text-xs"
                          : "btn-secondary w-full mt-auto text-xs opacity-65"
                      }
                    >
                      {!item.available
                        ? "Indisponível"
                        : !user
                          ? "Entrar para resgatar"
                          : canRedeem
                            ? "Resgatar produto"
                            : `Faltam ${missing.toLocaleString("pt-BR")} pts`}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Points Ledger */}
          {user && (
            <section className="space-y-3">
              <h2 className="font-display font-bold text-xl text-ink flex items-center gap-2">
                <History className="w-5 h-5 text-royal" />
                Extrato de pontos
              </h2>
              {history.length === 0 ? (
                <div className="card p-6 text-sm text-muted text-center">
                  Nenhuma movimentação de pontos registrada ainda.
                </div>
              ) : (
                <div className="card overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-ice text-left text-xs uppercase text-muted">
                      <tr>
                        <th className="px-4 py-3 font-bold">Descrição</th>
                        <th className="px-4 py-3 font-bold">Pontos</th>
                        <th className="px-4 py-3 font-bold">Saldo após</th>
                        <th className="px-4 py-3 font-bold">Data</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {history.map((h) => (
                        <tr key={h.id}>
                          <td className="px-4 py-3 font-semibold text-ink">
                            {h.description}
                          </td>
                          <td
                            className={`px-4 py-3 font-mono font-extrabold ${
                              h.pointsDelta >= 0 ? "text-success" : "text-danger"
                            }`}
                          >
                            {h.pointsDelta >= 0 ? `+${h.pointsDelta}` : h.pointsDelta}
                          </td>
                          <td className="px-4 py-3 font-mono text-muted">
                            {h.balanceAfter}
                          </td>
                          <td className="px-4 py-3 text-xs text-muted">
                            {new Date(h.createdAt).toLocaleString("pt-BR")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
