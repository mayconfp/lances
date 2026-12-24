"use client";

import {
  formatBrlFromCents,
  type ReferralDashboardDto,
} from "@lances/shared";
import {
  Check,
  Coins,
  Copy,
  Gift,
  Loader2,
  QrCode,
  Sparkles,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

const MEDALS = ["🥉", "🥈", "🥇", "💎"];

export function AccountReferralsTab() {
  const { refreshUser } = useAuth();
  const [data, setData] = useState<ReferralDashboardDto | null>(null);
  const [copied, setCopied] = useState(false);
  const [pixKey, setPixKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<ReferralDashboardDto>("/api/me/referral");
    setData(res);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (!data) {
    return (
      <div className="py-12 text-center text-muted flex items-center justify-center gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        Carregando programa…
      </div>
    );
  }

  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/cadastro?ref=${data.code}`
      : `https://lancepro.local/cadastro?ref=${data.code}`;

  const handleCopy = () => {
    navigator.clipboard?.writeText(shareUrl).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleRedeem = async (mode: "tokens" | "pix") => {
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch("/api/me/referral/redeem", {
        method: "POST",
        body: JSON.stringify({
          mode,
          ...(mode === "pix" ? { pixKey } : {}),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setMsg({
        type: "ok",
        text:
          mode === "tokens"
            ? "Saldo convertido em lances bônus na hora!"
            : "Solicitação de saque PIX enviada!",
      });
      setPixKey("");
      await Promise.all([load(), refreshUser()]);
    } catch (err) {
      setMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao resgatar",
      });
    } finally {
      setBusy(false);
    }
  };

  const hasLegacyCash =
    data.balance.availableCents > 0 ||
    data.balance.holdingCents > 0 ||
    data.balance.requestedCents > 0;
  const rewardStats = data.rewards ?? {
    totalFriendsRewarded: 0,
    totalBonusTokens: 0,
    totalRebuyPoints: 0,
    recentGrants: [],
  };
  const packageRewards = data.packageRewards ?? [];

  return (
    <div className="space-y-6">
      <div className="bg-midnight text-white rounded-3xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-warning">
              <Gift className="w-4 h-4" />
              Indique e Ganhe · Lances e Pontos
            </span>
            <h2 className="font-display font-bold text-2xl mt-1">
              Convide amigos e ganhe lances bônus + pontos na 1ª recarga deles
            </h2>
            <p className="text-xs text-white/75 mt-1">
              Você ganha <strong>1 única vez por amigo diferente</strong> que se cadastrar pelo seu link e fizer a primeira recarga paga, conforme o plano escolhido.
            </p>
          </div>
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            readOnly
            value={shareUrl}
            className="flex-1 rounded-xl bg-white/10 border border-white/20 px-3 py-2 text-xs font-mono text-white"
          />
          <button
            type="button"
            onClick={handleCopy}
            className="btn-primary !py-2 !px-4 text-xs shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-4 h-4" />
                Copiado
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" />
                Copiar link
              </>
            )}
          </button>
        </div>
      </div>

      {/* Prêmios por plano na 1ª recarga do amigo */}
      {packageRewards.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-display font-bold text-sm text-ink">
            Quanto você ganha na 1ª recarga de cada amigo
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {packageRewards.map((pkg) => (
              <div key={pkg.id} className="card p-4 text-center space-y-1">
                <p className="font-display font-bold text-sm text-ink">{pkg.name}</p>
                <p className="text-[11px] text-muted">{formatBrlFromCents(pkg.priceCents)}</p>
                <p className="font-mono font-extrabold text-lg text-royal pt-1">
                  +{pkg.bonusTokens} lances
                </p>
                <p className={`text-xs font-bold ${pkg.rebuyPoints > 0 ? "text-success" : "text-muted"}`}>
                  {pkg.rebuyPoints > 0 ? `+${pkg.rebuyPoints} pontos` : "sem pontos extras"}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Resumo */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="card p-4">
          <p className="text-[11px] font-bold text-muted uppercase">Cadastros</p>
          <p className="font-mono font-extrabold text-xl text-ink mt-1">
            {data.stats.signups}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-[11px] font-bold text-muted uppercase">Amigos que recarregaram</p>
          <p className="font-mono font-extrabold text-xl text-ink mt-1">
            {data.stats.paidFriends}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-[11px] font-bold text-muted uppercase">Lances bônus ganhos</p>
          <p className="font-mono font-extrabold text-xl text-royal mt-1">
            +{rewardStats.totalBonusTokens.toLocaleString("pt-BR")}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-[11px] font-bold text-muted uppercase">Pontos ganhos</p>
          <p className="font-mono font-extrabold text-xl text-success mt-1">
            +{rewardStats.totalRebuyPoints.toLocaleString("pt-BR")}
          </p>
        </div>
      </div>

      {msg && (
        <p
          className={`text-xs font-semibold rounded-xl px-4 py-3 ${
            msg.type === "ok"
              ? "bg-success-50 text-success"
              : "bg-danger-50 text-danger"
          }`}
        >
          {msg.text}
        </p>
      )}

      {/* Resgate legado em dinheiro (exibido apenas para quem possui saldo anterior) */}
      {hasLegacyCash && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="card p-5 space-y-3">
            <div className="flex items-center gap-2 font-display font-bold text-ink">
              <Coins className="w-5 h-5 text-royal" />
              Saldo legado em R$: {formatBrlFromCents(data.balance.availableCents)}
            </div>
            <p className="text-xs text-muted">
              Você ainda possui saldo de comissão anterior. Converta em lances bônus agora (R$ 1 = 1 lance).
            </p>
            <button
              type="button"
              disabled={busy || data.balance.availableCents < 100}
              onClick={() => handleRedeem("tokens")}
              className="btn-primary w-full text-xs"
            >
              <Sparkles className="w-4 h-4" />
              Converter em {Math.floor(data.balance.availableCents / 100)} lances
            </button>
          </div>

          <div className="card p-5 space-y-3">
            <div className="flex items-center gap-2 font-display font-bold text-ink">
              <QrCode className="w-5 h-5 text-success" />
              Sacar no PIX (mín. {formatBrlFromCents(data.rules.payoutMinCents)})
            </div>
            <input
              type="text"
              value={pixKey}
              onChange={(e) => setPixKey(e.target.value)}
              placeholder="Sua chave PIX (CPF, e-mail ou aleatória)"
              className="input-field !text-xs"
            />
            <button
              type="button"
              disabled={busy || data.balance.availableCents < data.rules.payoutMinCents}
              onClick={() => handleRedeem("pix")}
              className="btn-secondary w-full text-xs"
            >
              Solicitar saque PIX
            </button>
          </div>
        </div>
      )}

      {/* Lista de amigos convidados */}
      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b border-line flex items-center justify-between gap-2">
          <h3 className="font-display font-bold text-base text-ink flex items-center gap-2">
            <Users className="w-4 h-4 text-royal" />
            Amigos convidados ({data.invitedUsers?.length || 0})
          </h3>
          <span className="text-[11px] text-muted">Nomes abreviados (LGPD)</span>
        </div>
        {!data.invitedUsers || data.invitedUsers.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted">
            Nenhum amigo cadastrado pelo seu link ainda. Copie seu link acima e compartilhe!
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-ice text-left uppercase text-muted">
                <tr>
                  <th className="px-4 py-2.5">Amigo</th>
                  <th className="px-4 py-2.5">Cadastro</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Prêmio recebido</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.invitedUsers.map((u) => {
                  const bonus = u.rewardBonusTokens ?? 0;
                  const pts = u.rewardRebuyPoints ?? 0;
                  return (
                    <tr key={u.id}>
                      <td className="px-4 py-2.5 font-bold text-ink">
                        {u.shortName} <span className="text-muted font-normal">· {u.state}</span>
                      </td>
                      <td className="px-4 py-2.5 text-muted">
                        {new Date(u.joinedAt).toLocaleDateString("pt-BR")}
                      </td>
                      <td className="px-4 py-2.5">
                        {u.paidPurchasesCount > 0 ? (
                          <span className="rounded-full bg-success-50 text-success px-2 py-0.5 font-extrabold">
                            {u.paidPurchasesCount} recarga(s)
                          </span>
                        ) : (
                          <span className="rounded-full bg-ice text-muted px-2 py-0.5 font-bold">
                            Só cadastrou
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums">
                        {bonus > 0 || pts > 0 ? (
                          <>
                            <span className="text-royal">+{bonus} lances</span>
                            {pts > 0 && <span className="text-success ml-1.5">+{pts} pts</span>}
                          </>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
