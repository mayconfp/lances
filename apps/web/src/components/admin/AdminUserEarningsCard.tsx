"use client";

import { formatBrlFromCents } from "@lances/shared";
import { Loader2, Wallet } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface EarningsType {
  key: string;
  label: string;
  count: number;
  earnedCents: number;
  holdingCents: number;
  releasedCents: number;
  revokedCents: number;
}

interface Earnings {
  summary: {
    earnedCents: number;
    holdingCents: number;
    releasedCents: number;
    revokedCents: number;
    paidPixCents: number;
    requestedCents: number;
    convertedToTokensCents: number;
    rejectedCents: number;
    availableCents: number;
    rawBalanceCents: number;
    prizePaidCents: number;
    prizePendingCents: number;
  };
  byType: EarningsType[];
  referralRewards: {
    friendsRewarded: number;
    revokedFriends: number;
    bonusTokens: number;
    rebuyPoints: number;
    items: {
      id: string;
      referredUserId: string;
      referredName: string;
      packageName: string;
      rechargeCents: number | null;
      bonusTokens: number;
      rebuyPoints: number;
      status: string;
      createdAt: string | null;
    }[];
  };
  referred: {
    total: number;
    items: {
      userId: string;
      name: string;
      signupAt: string | null;
      firstPaidAt: string | null;
      recharges: number;
      rechargedCents: number;
      medCount: number;
      commissionCents: number;
    }[];
  };
  commissions: {
    id: string;
    type: string;
    typeLabel: string;
    referredName: string;
    baseCents: number | null;
    paymentStatus: string | null;
    rateBps: number;
    amountCents: number;
    limitedBy: string | null;
    status: string;
    releasesAt: string | null;
    createdAt: string | null;
  }[];
  payouts: {
    id: string;
    kind: string;
    mode: string;
    amountCents: number;
    tokensCredited: number;
    status: string;
    paidManually: boolean;
    hasReceipt: boolean;
    failureReason: string | null;
    createdAt: string | null;
    processedAt: string | null;
  }[];
}

const fmtDate = (iso: string | null, withTime = false) =>
  iso
    ? new Date(iso).toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
      })
    : "—";

const COMMISSION_STATUS: Record<string, { t: string; c: string }> = {
  holding: { t: "Retida", c: "text-amber-700" },
  available: { t: "Liberada", c: "text-success" },
  paid: { t: "Liberada", c: "text-success" },
  revoked: { t: "Revogada (MED/estorno)", c: "text-danger" },
};

const PAYOUT_STATUS: Record<string, { t: string; c: string }> = {
  pending: { t: "Aguardando PIX", c: "text-amber-700" },
  processing: { t: "Em envio", c: "text-amber-700" },
  completed: { t: "Pago", c: "text-success" },
  rejected: { t: "Recusado", c: "text-danger" },
  failed: { t: "Falhou", c: "text-danger" },
};

const REWARD_STATUS: Record<string, { t: string; c: string }> = {
  released: { t: "Creditado", c: "text-success" },
  holding: { t: "Aguardando", c: "text-amber-700" },
  revoked: { t: "Retirado (MED/estorno)", c: "text-danger" },
};

const LIMITED_BY: Record<string, string> = {
  min_purchase: "recarga abaixo do mínimo",
  max_pct: "limitada pelo teto % da recarga",
};

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl bg-ice px-3 py-2">
      <p className="text-[10px] font-bold uppercase text-muted">{label}</p>
      <p className={`font-display font-bold tabular-nums ${tone ?? "text-ink"}`}>{value}</p>
    </div>
  );
}

/**
 * Extrato de ganhos na ficha do usuário: o que ganhou por CPA, % de recarga, revshare e
 * Indique e Ganhe; o que está retido, liberado, revogado, sacado; e cada indicado.
 */
export function AdminUserEarningsCard({ userId }: { userId: string }) {
  const [data, setData] = useState<Earnings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"commissions" | "referred" | "rewards" | "payouts">("commissions");

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await apiFetch<Earnings>(`/api/admin/users/${userId}/earnings`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao carregar ganhos");
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  const s = data?.summary;
  const hasMoney =
    !!data && (data.byType.length > 0 || data.payouts.length > 0 || data.referralRewards.items.length > 0);

  return (
    <section className="space-y-2">
      <h4 className="font-display font-bold text-ink flex items-center gap-2">
        <Wallet className="w-4 h-4 text-royal" />
        Extrato de ganhos
      </h4>
      <div className="card p-4 space-y-4 text-sm">
        {error && <p className="text-xs text-danger">{error}</p>}
        {!data && !error && (
          <p className="text-xs text-muted flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Carregando…
          </p>
        )}
        {data && s && (
          <>
            <p className="text-xs text-muted">
              Só há ganho depois que o indicado faz uma recarga <strong>paga</strong>. Cadastro sozinho não gera
              nada. Comissão fica <strong>retida</strong> pelo prazo da Config e depois é <strong>liberada</strong>{" "}
              para saque; se a recarga sofrer MED/estorno, ela é <strong>revogada</strong>.
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <Stat label="Total ganho (R$)" value={formatBrlFromCents(s.earnedCents)} />
              <Stat label="Retido" value={formatBrlFromCents(s.holdingCents)} tone="text-amber-700" />
              <Stat label="Disponível p/ saque" value={formatBrlFromCents(s.availableCents)} tone="text-success" />
              <Stat label="Revogado (MED)" value={formatBrlFromCents(s.revokedCents)} tone="text-danger" />
              <Stat label="Saques pagos (PIX)" value={formatBrlFromCents(s.paidPixCents)} />
              <Stat label="Saques aguardando" value={formatBrlFromCents(s.requestedCents)} tone="text-amber-700" />
              <Stat label="Trocado por lances" value={formatBrlFromCents(s.convertedToTokensCents)} />
              <Stat
                label="Prêmio em dinheiro"
                value={`${formatBrlFromCents(s.prizePaidCents)}${s.prizePendingCents > 0 ? ` (+${formatBrlFromCents(s.prizePendingCents)} pend.)` : ""}`}
              />
            </div>

            {s.rawBalanceCents < 0 && (
              <p className="rounded-xl bg-danger-50 px-3 py-2 text-xs font-bold text-danger">
                Saldo negativo de {formatBrlFromCents(-s.rawBalanceCents)}: ele sacou comissão que depois foi
                revogada por MED/estorno. Novos saques ficam bloqueados até o saldo voltar a ficar positivo.
              </p>
            )}

            {/* Por tipo de ganho */}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-ice text-left uppercase text-muted">
                  <tr>
                    <th className="px-3 py-2 font-bold">Como ganhou</th>
                    <th className="px-3 py-2 font-bold text-right">Qtd.</th>
                    <th className="px-3 py-2 font-bold text-right">Ganho</th>
                    <th className="px-3 py-2 font-bold text-right">Retido</th>
                    <th className="px-3 py-2 font-bold text-right">Liberado</th>
                    <th className="px-3 py-2 font-bold text-right">Revogado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.byType.map((t) => (
                    <tr key={t.key}>
                      <td className="px-3 py-2 font-bold text-ink">{t.label}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{t.count}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-bold">{formatBrlFromCents(t.earnedCents)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-amber-700">{formatBrlFromCents(t.holdingCents)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-success">{formatBrlFromCents(t.releasedCents)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-danger">{formatBrlFromCents(t.revokedCents)}</td>
                    </tr>
                  ))}
                  <tr className="bg-ice/50">
                    <td className="px-3 py-2 font-bold text-ink">Indique e Ganhe (prêmio por amigo)</td>
                    <td className="px-3 py-2 text-right tabular-nums">{data.referralRewards.friendsRewarded}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-bold" colSpan={4}>
                      {data.referralRewards.bonusTokens} lances bônus + {data.referralRewards.rebuyPoints} pontos
                      {data.referralRewards.revokedFriends > 0 && (
                        <span className="text-danger"> · {data.referralRewards.revokedFriends} retirado(s) por MED</span>
                      )}
                    </td>
                  </tr>
                  {data.byType.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-3 py-3 text-center text-muted">
                        Nenhuma comissão em dinheiro ainda.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {(hasMoney || data.referred.total > 0) && (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ["commissions", `Comissões (${data.commissions.length})`],
                      ["referred", `Indicados (${data.referred.total})`],
                      ["rewards", `Indique e Ganhe (${data.referralRewards.items.length})`],
                      ["payouts", `Saques (${data.payouts.length})`],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setTab(k)}
                      className={`rounded-full px-3 py-1 text-xs font-bold ${
                        tab === k ? "bg-royal text-white" : "bg-ice text-muted hover:text-ink"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="overflow-x-auto">
                  {tab === "commissions" && (
                    <table className="w-full text-xs">
                      <thead className="bg-ice text-left uppercase text-muted">
                        <tr>
                          <th className="px-3 py-2 font-bold">Data</th>
                          <th className="px-3 py-2 font-bold">Indicado</th>
                          <th className="px-3 py-2 font-bold">Tipo</th>
                          <th className="px-3 py-2 font-bold text-right">Base</th>
                          <th className="px-3 py-2 font-bold text-right">Taxa</th>
                          <th className="px-3 py-2 font-bold text-right">Comissão</th>
                          <th className="px-3 py-2 font-bold">Situação</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {data.commissions.map((c) => {
                          const st = COMMISSION_STATUS[c.status] ?? { t: c.status, c: "" };
                          return (
                            <tr key={c.id}>
                              <td className="px-3 py-2 whitespace-nowrap text-muted">{fmtDate(c.createdAt, true)}</td>
                              <td className="px-3 py-2 font-bold text-ink">{c.referredName}</td>
                              <td className="px-3 py-2">
                                {c.typeLabel}
                                {c.limitedBy && LIMITED_BY[c.limitedBy] && (
                                  <span className="block text-[10px] text-muted">{LIMITED_BY[c.limitedBy]}</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {c.baseCents === null ? "—" : formatBrlFromCents(c.baseCents)}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {c.type === "cpa" ? "fixo" : `${(c.rateBps / 100).toFixed(1)}%`}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums font-bold">{formatBrlFromCents(c.amountCents)}</td>
                              <td className={`px-3 py-2 font-bold ${st.c}`}>
                                {st.t}
                                {c.status === "holding" && c.releasesAt && (
                                  <span className="block text-[10px] font-normal text-muted">libera {fmtDate(c.releasesAt)}</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {data.commissions.length === 0 && (
                          <tr>
                            <td colSpan={7} className="px-3 py-4 text-center text-muted">Nenhuma comissão.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}

                  {tab === "referred" && (
                    <table className="w-full text-xs">
                      <thead className="bg-ice text-left uppercase text-muted">
                        <tr>
                          <th className="px-3 py-2 font-bold">Indicado</th>
                          <th className="px-3 py-2 font-bold">Cadastro</th>
                          <th className="px-3 py-2 font-bold">1ª recarga</th>
                          <th className="px-3 py-2 font-bold text-right">Recargas</th>
                          <th className="px-3 py-2 font-bold text-right">Total recarregado</th>
                          <th className="px-3 py-2 font-bold text-right">Gerou de comissão</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {data.referred.items.map((r) => (
                          <tr key={r.userId}>
                            <td className="px-3 py-2 font-bold text-ink">
                              {r.name}
                              {r.medCount > 0 && (
                                <span className="ml-1.5 rounded-full bg-danger-50 px-1.5 py-0.5 text-[9px] font-bold text-danger">
                                  MED/estorno
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap text-muted">{fmtDate(r.signupAt)}</td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {r.firstPaidAt ? fmtDate(r.firstPaidAt) : <span className="text-muted">ainda não recarregou</span>}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">{r.recharges}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{formatBrlFromCents(r.rechargedCents)}</td>
                            <td className="px-3 py-2 text-right tabular-nums font-bold">{formatBrlFromCents(r.commissionCents)}</td>
                          </tr>
                        ))}
                        {data.referred.items.length === 0 && (
                          <tr>
                            <td colSpan={6} className="px-3 py-4 text-center text-muted">Ninguém indicado ainda.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}

                  {tab === "rewards" && (
                    <table className="w-full text-xs">
                      <thead className="bg-ice text-left uppercase text-muted">
                        <tr>
                          <th className="px-3 py-2 font-bold">Data</th>
                          <th className="px-3 py-2 font-bold">Amigo</th>
                          <th className="px-3 py-2 font-bold">Pacote da 1ª recarga</th>
                          <th className="px-3 py-2 font-bold text-right">Lances bônus</th>
                          <th className="px-3 py-2 font-bold text-right">Pontos</th>
                          <th className="px-3 py-2 font-bold">Situação</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {data.referralRewards.items.map((g) => {
                          const st = REWARD_STATUS[g.status] ?? { t: g.status, c: "" };
                          return (
                            <tr key={g.id}>
                              <td className="px-3 py-2 whitespace-nowrap text-muted">{fmtDate(g.createdAt, true)}</td>
                              <td className="px-3 py-2 font-bold text-ink">{g.referredName}</td>
                              <td className="px-3 py-2">
                                {g.packageName || "—"}
                                {g.rechargeCents !== null && (
                                  <span className="text-muted"> · {formatBrlFromCents(g.rechargeCents)}</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">{g.bonusTokens}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{g.rebuyPoints}</td>
                              <td className={`px-3 py-2 font-bold ${st.c}`}>{st.t}</td>
                            </tr>
                          );
                        })}
                        {data.referralRewards.items.length === 0 && (
                          <tr>
                            <td colSpan={6} className="px-3 py-4 text-center text-muted">
                              Nenhum prêmio do Indique e Ganhe ainda (só entra quando o amigo paga a 1ª recarga).
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}

                  {tab === "payouts" && (
                    <table className="w-full text-xs">
                      <thead className="bg-ice text-left uppercase text-muted">
                        <tr>
                          <th className="px-3 py-2 font-bold">Pedido</th>
                          <th className="px-3 py-2 font-bold">O quê</th>
                          <th className="px-3 py-2 font-bold text-right">Valor</th>
                          <th className="px-3 py-2 font-bold">Situação</th>
                          <th className="px-3 py-2 font-bold">Comprovante</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {data.payouts.map((p) => {
                          const st = PAYOUT_STATUS[p.status] ?? { t: p.status, c: "" };
                          return (
                            <tr key={p.id}>
                              <td className="px-3 py-2 whitespace-nowrap text-muted">{fmtDate(p.createdAt, true)}</td>
                              <td className="px-3 py-2">
                                {p.kind === "prize"
                                  ? "Prêmio em dinheiro (arremate)"
                                  : p.mode === "tokens"
                                    ? `Comissão trocada por ${p.tokensCredited} lances`
                                    : "Saque de comissão (PIX)"}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums font-bold">{formatBrlFromCents(p.amountCents)}</td>
                              <td className={`px-3 py-2 font-bold ${st.c}`}>
                                {st.t}
                                {p.processedAt && (
                                  <span className="block text-[10px] font-normal text-muted">{fmtDate(p.processedAt, true)}</span>
                                )}
                                {p.failureReason && (
                                  <span className="block text-[10px] font-normal text-danger">{p.failureReason}</span>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                {p.mode === "tokens" ? "—" : p.hasReceipt ? "Anexado" : p.status === "completed" ? <span className="text-danger">Falta anexar</span> : "—"}
                              </td>
                            </tr>
                          );
                        })}
                        {data.payouts.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-3 py-4 text-center text-muted">Nenhum saque pedido.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
