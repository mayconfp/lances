"use client";

import {
  formatBrlFromCents,
  type AdminPackageDto,
  type AdminReferralProgramDto,
} from "@lances/shared";
import { CheckCircle2, Coins, Gift, Loader2, Save, Sparkles, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

export function AdminAffiliatesProgramCard({
  packages,
  onSaved,
}: {
  packages: AdminPackageDto[];
  onSaved: () => void;
}) {
  const [drafts, setDrafts] = useState<
    Record<string, { bonusTokens: string; rebuyPoints: string }>
  >({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);
  const [program, setProgram] = useState<AdminReferralProgramDto | null>(null);

  useEffect(() => {
    setDrafts((prev) => {
      const next: Record<string, { bonusTokens: string; rebuyPoints: string }> = {};
      for (const p of packages) {
        next[p.id] = prev[p.id] ?? {
          bonusTokens: String(p.referralBonusTokens ?? 0),
          rebuyPoints: String(p.referralRebuyPoints ?? 0),
        };
      }
      return next;
    });
  }, [packages]);

  const loadProgram = useCallback(async () => {
    try {
      const data = await apiFetch<AdminReferralProgramDto>("/api/admin/referral-program");
      setProgram(data);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadProgram();
  }, [loadProgram]);

  const handleSave = async (pkg: AdminPackageDto) => {
    const d = drafts[pkg.id];
    if (!d) return;
    const bonusTokens = Math.max(0, Math.floor(Number(d.bonusTokens) || 0));
    const rebuyPoints = Math.max(0, Math.floor(Number(d.rebuyPoints) || 0));
    setSavingId(pkg.id);
    setMsg(null);
    try {
      await apiFetch(`/api/admin/packages/${pkg.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          referralBonusTokens: bonusTokens,
          referralRebuyPoints: rebuyPoints,
        }),
      });
      setMsg({
        type: "ok",
        text: `Prêmio do plano "${pkg.name}" atualizado: +${bonusTokens} lances bônus e +${rebuyPoints} pontos.`,
      });
      onSaved();
      await loadProgram();
    } catch (err) {
      setMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao salvar prêmio do plano",
      });
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="card p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h3 className="font-display font-bold text-lg text-ink flex items-center gap-2">
              <Gift className="w-5 h-5 text-royal" />
              Regras de Afiliados (Indique e Ganhe — Lances & Pontos)
            </h3>
            <p className="text-xs text-muted mt-0.5">
              Todo usuário comum ganha <strong>lances bônus + pontos de recompra</strong>{" "}
              <strong>1 única vez por amigo indicado</strong>, na 1ª recarga paga do amigo, conforme o plano escolhido abaixo.
              Influenciadores (com dinheiro / CPA R$ 10 + Revshare) ficam na aba <strong>Influenciadores</strong>.
            </p>
          </div>
        </div>

        {program && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl bg-ice p-3.5">
              <p className="text-[11px] font-bold uppercase text-muted">Indicações premiadas</p>
              <p className="font-mono font-extrabold text-2xl text-ink mt-0.5">
                {program.stats.totalGrants}
              </p>
            </div>
            <div className="rounded-xl bg-ice p-3.5">
              <p className="text-[11px] font-bold uppercase text-muted flex items-center gap-1">
                <Coins className="w-3.5 h-3.5 text-royal" /> Lances bônus concedidos
              </p>
              <p className="font-mono font-extrabold text-2xl text-royal mt-0.5">
                {program.stats.totalBonusTokens.toLocaleString("pt-BR")}
              </p>
            </div>
            <div className="rounded-xl bg-ice p-3.5">
              <p className="text-[11px] font-bold uppercase text-muted flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5 text-success" /> Pontos concedidos
              </p>
              <p className="font-mono font-extrabold text-2xl text-success mt-0.5">
                {program.stats.totalRebuyPoints.toLocaleString("pt-BR")}
              </p>
            </div>
          </div>
        )}

        {msg && (
          <div
            className={`rounded-xl px-4 py-2.5 text-xs font-bold flex items-center gap-2 ${
              msg.type === "ok"
                ? "bg-success-50 text-success border border-success/30"
                : "bg-danger-50 text-danger border border-danger/30"
            }`}
          >
            {msg.type === "ok" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <XCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{msg.text}</span>
          </div>
        )}

        <div className="overflow-x-auto border border-line rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-ice text-left uppercase text-muted">
              <tr>
                <th className="px-4 py-2.5 font-bold">Plano / Pacote</th>
                <th className="px-4 py-2.5 font-bold">Valor</th>
                <th className="px-4 py-2.5 font-bold">Lances bônus (1ª recarga)</th>
                <th className="px-4 py-2.5 font-bold">Pontos de recompra</th>
                <th className="px-4 py-2.5 text-right font-bold">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {packages.map((pkg) => {
                const d = drafts[pkg.id] ?? {
                  bonusTokens: String(pkg.referralBonusTokens ?? 0),
                  rebuyPoints: String(pkg.referralRebuyPoints ?? 0),
                };
                return (
                  <tr key={pkg.id} className={!pkg.active ? "opacity-60" : ""}>
                    <td className="px-4 py-2.5">
                      <p className="font-bold text-ink">{pkg.name}</p>
                      <p className="text-[11px] text-muted">
                        {pkg.active ? "Ativo na loja" : "Fora da loja"}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 font-mono font-bold text-ink">
                      {formatBrlFromCents(pkg.priceCents)}
                    </td>
                    <td className="px-4 py-2.5">
                      <input
                        type="number"
                        min={0}
                        max={10000}
                        value={d.bonusTokens}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [pkg.id]: { ...d, bonusTokens: e.target.value },
                          }))
                        }
                        className="input-field !py-1.5 !w-28 font-mono text-xs"
                      />
                    </td>
                    <td className="px-4 py-2.5">
                      <input
                        type="number"
                        min={0}
                        max={100000}
                        value={d.rebuyPoints}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [pkg.id]: { ...d, rebuyPoints: e.target.value },
                          }))
                        }
                        className="input-field !py-1.5 !w-28 font-mono text-xs"
                      />
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        disabled={savingId === pkg.id}
                        onClick={() => handleSave(pkg)}
                        className="btn-primary text-xs !py-1.5 !px-3 cursor-pointer"
                      >
                        {savingId === pkg.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <>
                            <Save className="w-3.5 h-3.5" /> Salvar
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {packages.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-muted">
                    Nenhum pacote cadastrado. Crie pacotes em Config &amp; Aparência.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <p className="text-[11px] text-muted">
          Para criar um novo plano ou mudar preço/bônus da loja, use <strong>Config &amp; Aparência → Pacotes</strong>; o novo plano aparece aqui automaticamente.
        </p>
      </div>

      {program && program.recentGrants.length > 0 && (
        <div className="card p-5 space-y-3">
          <h4 className="font-display font-bold text-base text-ink">
            Últimas premiações de indicação ({program.recentGrants.length})
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-ice text-left uppercase text-muted">
                <tr>
                  <th className="px-3 py-2 font-bold">Indicador</th>
                  <th className="px-3 py-2 font-bold">Amigo indicado</th>
                  <th className="px-3 py-2 font-bold">Plano</th>
                  <th className="px-3 py-2 font-bold text-right">Prêmio</th>
                  <th className="px-3 py-2 font-bold text-right">Data</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {program.recentGrants.map((g) => (
                  <tr key={g.id}>
                    <td className="px-3 py-2">
                      <p className="font-bold text-ink">{g.beneficiaryName}</p>
                      <p className="text-muted text-[11px]">{g.beneficiaryEmail}</p>
                    </td>
                    <td className="px-3 py-2 text-ink">{g.referredName}</td>
                    <td className="px-3 py-2 text-muted">{g.packageName}</td>
                    <td className="px-3 py-2 text-right font-mono font-bold">
                      <span className="text-royal">+{g.bonusTokens} lances</span>
                      {g.rebuyPoints > 0 && (
                        <span className="text-success ml-1.5">+{g.rebuyPoints} pts</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right text-muted whitespace-nowrap">
                      {new Date(g.createdAt).toLocaleDateString("pt-BR")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
