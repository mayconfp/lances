"use client";

import { formatBrlFromCents, type RebuyHistoryItemDto, type ShipmentDto, type UserPublic } from "@lances/shared";
import {
  Ban,
  Gift,
  Loader2,
  MessageCircle,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { ModalPortal } from "./ModalPortal";
import { AdminUserAffiliateCard, type UserAffiliateInfo } from "./AdminUserAffiliateCard";
import { AdminUserEarningsCard } from "./AdminUserEarningsCard";
import { AdminUserRecoveryCard } from "./AdminUserRecoveryCard";

export interface AdminReferrer {
  userId: string;
  name: string;
  email: string;
  affiliateCode: string | null;
  referredAt: string | null;
}

interface UserDetail {
  user: UserPublic & {
    referredBy: AdminReferrer | null;
    lockedUntil: string | null;
    monthlyLimitCents: number | null;
  };
  address: {
    cep: string;
    street: string;
    number: string;
    complement: string;
    district: string;
    city: string;
    state: string;
    updatedAt: string | null;
  } | null;
  totals: {
    rechargedCents: number;
    recharges: number;
    boughtPaidTokens: number;
    boughtBonusTokens: number;
    winsPaidCents: number;
    firstPaidAt: string | null;
    lastPaidAt: string | null;
    bids: number;
    auctionsPlayed: number;
    paidSpent: number;
    bonusSpent: number;
    courtesySpent: number;
    lastBidAt: string | null;
    auctionsWon: number;
    courtesyGranted: number;
    courtesyGrants: number;
    referredUsers: number;
  };
  affiliate: UserAffiliateInfo | null;
  auctions: {
    auctionId: string;
    status: string;
    priceCents: number;
    won: boolean;
    finishedAt: string | null;
    productId: string;
    productName: string;
    productActive: boolean;
    productArchived: boolean;
    bids: number;
    paidSpent: number;
    bonusSpent: number;
    courtesySpent: number;
    lastBidAt: string | null;
  }[];
  payments: {
    id: string;
    kind: string;
    status: string;
    amountCents: number;
    paidTokens: number;
    bonusTokens: number;
    provider: string;
    createdAt: string | null;
    paidAt: string | null;
    packageName: string | null;
    productName: string | null;
  }[];
  shipments: ShipmentDto[];
  rebuyHistory?: RebuyHistoryItemDto[];
}

const AUCTION_STATUS: Record<string, string> = {
  live: "Ao vivo",
  scheduled: "Agendada",
  finished: "Encerrada",
  canceled: "Cancelada",
};
const PAYMENT_STATUS: Record<string, { t: string; c: string }> = {
  paid: { t: "Pago", c: "text-success" },
  pending: { t: "Aguardando", c: "text-amber-700" },
  expired: { t: "Vencido", c: "text-muted" },
  failed: { t: "Falhou", c: "text-danger" },
  refunded: { t: "Estornado", c: "text-muted" },
  contested: { t: "Contestado", c: "text-danger" },
  chargedback: { t: "Contestado", c: "text-danger" },
};
export const SHIPMENT_STATUS_LABEL: Record<ShipmentDto["status"], string> = {
  awaiting_payment: "Aguard. pagamento",
  awaiting_address: "Falta endereço",
  preparing: "Preparando",
  shipped: "Enviado",
  delivered: "Entregue",
  canceled: "Cancelado",
  cash_pending: "Dinheiro: aguardando PIX",
  cash_paid: "Pago em dinheiro",
};

const fmtDate = (iso: string | null, withTime = false) =>
  iso
    ? new Date(iso).toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
      })
    : "—";

function formatCpf(cpf: string) {
  const d = cpf.replace(/\D/g, "");
  return d.length === 11 ? d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4") : cpf;
}

function whatsappUrl(phone: string) {
  let d = phone.replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return d.length >= 12 ? `https://wa.me/${d}` : null;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl bg-ice p-3">
      <p className="font-mono font-extrabold text-lg text-ink tabular-nums">{value}</p>
      <p className="text-[11px] font-bold text-muted">{label}</p>
      {sub && <p className="text-[10px] text-muted mt-0.5">{sub}</p>}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10px] font-bold uppercase text-muted">{label}</p>
      <div className="text-sm text-ink font-semibold break-words">{children}</div>
    </div>
  );
}

/** Ficha completa do usuário (abre por cima da lista). */
export function AdminUserDetail({
  userId,
  affiliates,
  onClose,
  onChanged,
}: {
  userId: string;
  affiliates: { userId: string; name: string; code: string }[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [data, setData] = useState<UserDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      setData(await apiFetch<UserDetail>(`/api/admin/users/${userId}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao carregar usuário");
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
      onChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro");
    } finally {
      setBusy(false);
    }
  };

  const u = data?.user;

  const handleCourtesy = () => {
    if (!u) return;
    const qtyRaw = prompt(`Quantos lances de cortesia conceder para ${u.name}?`, "20");
    if (!qtyRaw) return;
    const amount = Number(qtyRaw);
    if (!Number.isFinite(amount) || amount < 1) return;
    const reason =
      prompt("Motivo (fica no registro):", "Cortesia administrativa") || "Cortesia administrativa";
    run(() =>
      apiFetch(`/api/admin/users/${u.id}/tokens`, {
        method: "POST",
        body: JSON.stringify({ amount, reason }),
      })
    );
  };

  const handleReferrer = (referrerUserId: string) => {
    if (!u) return;
    const next = referrerUserId || null;
    if ((u.referredBy?.userId || null) === next) return;
    const aff = affiliates.find((a) => a.userId === next);
    const msg = next
      ? `Vincular ${u.name} ao afiliado ${aff?.name ?? ""} (${aff?.code ?? ""})?\n\nVale só daqui para frente: compras anteriores não geram comissão para ele.`
      : `Remover o afiliado de ${u.name}? Novas compras deixam de gerar comissão.`;
    if (!confirm(msg)) return;
    run(() =>
      apiFetch(`/api/admin/users/${u.id}/referrer`, {
        method: "PATCH",
        body: JSON.stringify({ referrerUserId: next }),
      })
    );
  };

  const handleDelete = async () => {
    if (!u || !data) return;
    const hasHistory =
      data.payments.length > 0 || data.totals.bids > 0 || data.shipments.length > 0 || data.totals.courtesyGrants > 0;
    const msg = hasHistory
      ? `Excluir a conta de ${u.name}?\n\n` +
        `• Nome, e-mail, telefone, CPF e endereço são apagados e a pessoa não consegue mais entrar.\n` +
        `• O saldo atual (${u.tokens.total} lances) é zerado.\n` +
        `• Pagamentos, lances e entregas continuam no histórico como "Conta excluída".\n\n` +
        `Não dá para desfazer.`
      : `Excluir a conta de ${u.name}? Ela não tem compras nem lances e será apagada de vez. Não dá para desfazer.`;
    if (!confirm(msg)) return;
    setBusy(true);
    try {
      await apiFetch(`/api/admin/users/${u.id}`, { method: "DELETE" });
      onChanged();
      onClose();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao excluir usuário");
    } finally {
      setBusy(false);
    }
  };

  const t = data?.totals;
  const spentTotal = t ? t.paidSpent + t.bonusSpent + t.courtesySpent : 0;
  const wa = u ? whatsappUrl(u.phone) : null;

  return (
    <ModalPortal onClose={onClose} align="right">
      <div className="h-full w-full max-w-4xl overflow-y-auto bg-surface shadow-2xl">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-surface px-5 py-4">
          <div>
            <h3 className="font-display font-bold text-xl text-ink">{u?.name ?? "Carregando…"}</h3>
            {u && (
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted">@{u.username}</span>
                <span className="text-muted">· desde {fmtDate(u.createdAt)}</span>
                {u.role === "admin" && (
                  <span className="rounded-full bg-midnight text-white px-2 py-0.5 text-[10px] font-bold">Admin</span>
                )}
                {u.isInfluencer && (
                  <span className="rounded-full bg-royal-50 text-royal px-2 py-0.5 text-[10px] font-bold">Influenciador</span>
                )}
                {u.isBlocked && (
                  <span className="rounded-full bg-danger-50 text-danger px-2 py-0.5 text-[10px] font-bold">Bloqueado</span>
                )}
                {u.pixVerified && (
                  <span className="rounded-full bg-success-50 text-success px-2 py-0.5 text-[10px] font-bold">PIX verificado</span>
                )}
                {u.allowCourtesy && (
                  <span className="rounded-full bg-warning-50 text-amber-700 px-2 py-0.5 text-[10px] font-bold">Cortesia liberada</span>
                )}
                {data?.affiliate && (
                  <span className="rounded-full bg-royal-50 text-royal px-2 py-0.5 text-[10px] font-bold">
                    Afiliado {data.affiliate.code}
                    {!data.affiliate.active && " (inativo)"}
                  </span>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-muted hover:bg-ice hover:text-ink cursor-pointer"
            aria-label="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && <p className="p-5 text-sm text-danger">{error}</p>}
        {!data && !error && (
          <div className="p-10 flex items-center justify-center gap-2 text-muted text-sm">
            <Loader2 className="w-4 h-4 animate-spin" /> Carregando ficha…
          </div>
        )}

        {data && u && t && (
          <div className="p-5 space-y-6">
            {/* Ações */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleCourtesy}
                className="inline-flex items-center gap-1 rounded-lg bg-royal-50 text-royal px-3 py-2 text-xs font-bold hover:bg-royal-100 cursor-pointer"
              >
                <Gift className="w-3.5 h-3.5" /> + Cortesia
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => apiFetch(`/api/admin/users/${u.id}/allow-courtesy`, { method: "POST" }))}
                className="inline-flex items-center gap-1 rounded-lg bg-ice text-ink px-3 py-2 text-xs font-bold hover:bg-royal-50 cursor-pointer"
                title="Permitir usar lances de cortesia sem PIX verificado"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {u.allowCourtesy ? "Revogar cortesia" : "Liberar cortesia"}
              </button>
              {u.role !== "admin" && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => run(() => apiFetch(`/api/admin/users/${u.id}/block`, { method: "POST" }))}
                    className="inline-flex items-center gap-1 rounded-lg bg-warning-50 text-amber-700 px-3 py-2 text-xs font-bold hover:bg-warning/20 cursor-pointer"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    {u.isBlocked ? "Desbloquear" : "Bloquear"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleDelete}
                    className="inline-flex items-center gap-1 rounded-lg bg-danger-50 text-danger px-3 py-2 text-xs font-bold hover:bg-danger/20 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Excluir usuário
                  </button>
                </>
              )}
              {wa && (
                <a
                  href={wa}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-success-50 text-success px-3 py-2 text-xs font-bold hover:bg-success/20"
                >
                  <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                </a>
              )}
            </div>

            {/* Resumo financeiro */}
            <section className="space-y-2">
              <h4 className="font-display font-bold text-ink">Resumo</h4>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <Stat
                  label="Total recarregado"
                  value={formatBrlFromCents(t.rechargedCents)}
                  sub={`${t.recharges} recarga(s)${t.lastPaidAt ? ` · última ${fmtDate(t.lastPaidAt)}` : ""}`}
                />
                <Stat
                  label="Lances comprados"
                  value={String(t.boughtPaidTokens + t.boughtBonusTokens)}
                  sub={`${t.boughtPaidTokens} pagos + ${t.boughtBonusTokens} bônus`}
                />
                <Stat
                  label="Lances gastos"
                  value={String(spentTotal)}
                  sub={`${t.paidSpent} pagos · ${t.bonusSpent} bônus · ${t.courtesySpent} cortesia`}
                />
                <Stat
                  label="Saldo atual"
                  value={String(u.tokens.total)}
                  sub={`${u.tokens.paid} pagos · ${u.tokens.bonus} bônus · ${u.tokens.courtesy} cortesia`}
                />
                <Stat
                  label="Disputas jogadas"
                  value={String(t.auctionsPlayed)}
                  sub={t.lastBidAt ? `último lance ${fmtDate(t.lastBidAt, true)}` : "nenhum lance"}
                />
                <Stat label="Arremates" value={String(t.auctionsWon)} sub={`pago em arremates: ${formatBrlFromCents(t.winsPaidCents)}`} />
                <Stat label="Cortesias recebidas" value={String(t.courtesyGranted)} sub={`${t.courtesyGrants} concessão(ões)`} />
                <Stat label="Pontos de fidelidade" value={String(u.tokens.rebuy)} sub={`${t.referredUsers} pessoa(s) indicada(s)`} />
              </div>
            </section>

            {/* Dados cadastrais */}
            <section className="space-y-2">
              <h4 className="font-display font-bold text-ink">Dados</h4>
              <div className="card p-4 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                <Field label="Nome completo">{u.name}</Field>
                <Field label="E-mail">
                  <a href={`mailto:${u.email}`} className="hover:text-royal">{u.email}</a>
                </Field>
                <Field label="Telefone">
                  {u.phone ? (
                    wa ? (
                      <a href={wa} target="_blank" rel="noopener noreferrer" className="hover:text-royal">
                        {u.phone}
                      </a>
                    ) : (
                      u.phone
                    )
                  ) : (
                    "—"
                  )}
                </Field>
                <Field label="CPF">{formatCpf(u.cpf)}</Field>
                <Field label="Cidade / UF">
                  {data.address?.city ? `${data.address.city} / ${data.address.state}` : `— / ${u.state}`}
                </Field>
                <Field label="Endereço">
                  {data.address
                    ? `${data.address.street}, ${data.address.number}${data.address.complement ? ` (${data.address.complement})` : ""} — ${data.address.district} · CEP ${data.address.cep}`
                    : "Ainda não cadastrou endereço"}
                </Field>
                <Field label="Afiliado que trouxe">
                  <select
                    value={u.referredBy?.userId || ""}
                    disabled={busy}
                    onChange={(e) => handleReferrer(e.target.value)}
                    className="input-field !py-1.5 !text-xs mt-0.5"
                  >
                    <option value="">— sem afiliado —</option>
                    {u.referredBy && !affiliates.some((a) => a.userId === u.referredBy!.userId) && (
                      <option value={u.referredBy.userId}>{u.referredBy.name} (indicação comum)</option>
                    )}
                    {affiliates
                      .filter((a) => a.userId !== u.id)
                      .map((a) => (
                        <option key={a.userId} value={a.userId}>
                          {a.name} · {a.code}
                        </option>
                      ))}
                  </select>
                  {u.referredBy?.referredAt && (
                    <p className="text-[10px] text-muted font-normal">desde {fmtDate(u.referredBy.referredAt)}</p>
                  )}
                </Field>
                <Field label="Código de indicação">{u.referralCode}</Field>
                <Field label="Limite mensal de recarga">
                  {u.monthlyLimitCents ? formatBrlFromCents(u.monthlyLimitCents) : "Sem limite definido"}
                  {u.selfExcludedUntil && (
                    <p className="text-[10px] text-danger">Pausa voluntária até {fmtDate(u.selfExcludedUntil)}</p>
                  )}
                </Field>
              </div>
            </section>

            <AdminUserAffiliateCard
              key={data.affiliate ? `${data.affiliate.code}-${data.affiliate.purchaseMode}` : "none"}
              email={u.email}
              username={u.username}
              affiliate={data.affiliate}
              onSaved={() => {
                load();
                onChanged();
              }}
            />

            <AdminUserEarningsCard key={`earn-${u.id}`} userId={u.id} />

            <AdminUserRecoveryCard
              userId={u.id}
              currentRebuyPoints={u.tokens.rebuy}
              rebuyHistory={data.rebuyHistory ?? []}
              onSaved={() => {
                load();
                onChanged();
              }}
            />

            {/* Lances por disputa */}
            <section className="space-y-2">
              <h4 className="font-display font-bold text-ink">
                Lances por disputa ({data.auctions.length}
                {data.auctions.length === 100 ? "+" : ""})
              </h4>
              <div className="card overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-ice text-left uppercase text-muted">
                    <tr>
                      <th className="px-3 py-2 font-bold">Produto</th>
                      <th className="px-3 py-2 font-bold">Disputa</th>
                      <th className="px-3 py-2 font-bold text-right">Lances</th>
                      <th className="px-3 py-2 font-bold">Gasto (pagos/bônus/cortesia)</th>
                      <th className="px-3 py-2 font-bold">Resultado</th>
                      <th className="px-3 py-2 font-bold">Último lance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.auctions.map((a) => (
                      <tr key={a.auctionId}>
                        <td className="px-3 py-2">
                          <Link href={`/leilao/${a.auctionId}`} className="font-bold text-ink hover:text-royal">
                            {a.productName}
                          </Link>
                          <span
                            className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold ${
                              a.productArchived
                                ? "bg-ice text-muted"
                                : a.productActive
                                  ? "bg-success-50 text-success"
                                  : "bg-warning-50 text-amber-700"
                            }`}
                          >
                            {a.productArchived ? "produto excluído" : a.productActive ? "produto ativo" : "produto inativo"}
                          </span>
                        </td>
                        <td className="px-3 py-2">{AUCTION_STATUS[a.status] ?? a.status}</td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums">{a.bids}</td>
                        <td className="px-3 py-2 tabular-nums">
                          {a.paidSpent} / {a.bonusSpent} / {a.courtesySpent}
                        </td>
                        <td className="px-3 py-2">
                          {a.won ? (
                            <span className="font-bold text-success">Arrematou por {formatBrlFromCents(a.priceCents)}</span>
                          ) : a.status === "live" ? (
                            "Em andamento"
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2 text-muted whitespace-nowrap">{fmtDate(a.lastBidAt, true)}</td>
                      </tr>
                    ))}
                    {data.auctions.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-3 py-6 text-center text-muted">Ainda não deu lances.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Pagamentos */}
            <section className="space-y-2">
              <h4 className="font-display font-bold text-ink">Pagamentos (últimos {data.payments.length})</h4>
              <div className="card overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-ice text-left uppercase text-muted">
                    <tr>
                      <th className="px-3 py-2 font-bold">Data</th>
                      <th className="px-3 py-2 font-bold">O quê</th>
                      <th className="px-3 py-2 font-bold text-right">Valor</th>
                      <th className="px-3 py-2 font-bold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.payments.map((p) => {
                      const st = PAYMENT_STATUS[p.status] ?? { t: p.status, c: "text-muted" };
                      return (
                        <tr key={p.id}>
                          <td className="px-3 py-2 whitespace-nowrap text-muted">{fmtDate(p.paidAt || p.createdAt, true)}</td>
                          <td className="px-3 py-2">
                            {p.kind === "token_package"
                              ? `Pacote ${p.packageName ?? ""} · ${p.paidTokens + p.bonusTokens} lances`
                              : `Arremate${p.productName ? ` · ${p.productName}` : ""}`}
                          </td>
                          <td className="px-3 py-2 text-right font-bold tabular-nums">{formatBrlFromCents(p.amountCents)}</td>
                          <td className={`px-3 py-2 font-bold ${st.c}`}>{st.t}</td>
                        </tr>
                      );
                    })}
                    {data.payments.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-3 py-6 text-center text-muted">Nenhum pagamento.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Entregas */}
            <section className="space-y-2">
              <h4 className="font-display font-bold text-ink">Entregas ({data.shipments.length})</h4>
              <div className="card divide-y divide-line">
                {data.shipments.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                    <div>
                      <p className="font-bold text-ink flex flex-wrap items-center gap-1.5">
                        {s.productName}
                        {s.isManual && (
                          <span className="rounded-full bg-royal-50 text-royal px-1.5 py-0.5 text-[10px] font-bold">
                            Registro manual
                          </span>
                        )}
                      </p>
                      <p className="text-muted">
                        {s.source === "rebuy_store" ? "Troca de pontos" : `Arremate ${formatBrlFromCents(s.finalPriceCents)}`}
                        {s.deliveryChoice === "cash" && " · escolheu receber em dinheiro"}
                        {s.manualBidsUsed ? ` · ${s.manualBidsUsed} lances` : ""}
                        {s.manualPointsSpent ? ` · ${s.manualPointsSpent} pts` : ""}
                        {s.wonAt ? ` · ${fmtDate(s.wonAt)}` : ""}
                        {s.trackingCode && ` · ${s.carrier} ${s.trackingCode}`}
                      </p>
                      {s.isManual && s.manualNotes && (
                        <p className="text-[11px] text-royal mt-0.5">Auditoria: {s.manualNotes}</p>
                      )}
                    </div>
                    <span className="rounded-full bg-ice px-2.5 py-0.5 font-bold text-ink">
                      {SHIPMENT_STATUS_LABEL[s.status]}
                    </span>
                  </div>
                ))}
                {data.shipments.length === 0 && (
                  <p className="px-4 py-6 text-center text-xs text-muted">Nenhuma entrega.</p>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </ModalPortal>
  );
}
