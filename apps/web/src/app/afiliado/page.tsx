"use client";

import {
  formatBrlFromCents,
  type AffiliateDashboardDto,
  type InvitedUserDto,
} from "@lances/shared";
import {
  Check,
  Copy,
  LayoutDashboard,
  Loader2,
  Search,
  UserCheck,
  Users,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

const PAYOUT_STATUS: Record<string, string> = {
  pending: "Em análise",
  processing: "Enviando PIX",
  completed: "Pago",
  rejected: "Recusado",
  failed: "Falhou (valor devolvido ao saldo)",
};

type AffiliateTab = "overview" | "invited";
type InvitedFilter = "all" | "paid" | "recurring" | "registered";

function getInitials(shortName: string): string {
  const parts = shortName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ""}${parts[1][0] || ""}`.toUpperCase();
}

function StageBadge({ user }: { user: InvitedUserDto }) {
  if (user.stage === "recurring") {
    return (
      <span className="inline-flex items-center rounded-full bg-royal-50 text-royal px-2.5 py-0.5 text-[11px] font-extrabold">
        Recorrente ({user.paidPurchasesCount} recargas)
      </span>
    );
  }
  if (user.stage === "first_purchase") {
    return (
      <span className="inline-flex items-center rounded-full bg-success-50 text-success px-2.5 py-0.5 text-[11px] font-extrabold">
        1ª recarga paga
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-ice text-muted px-2.5 py-0.5 text-[11px] font-bold">
      Só cadastrou
    </span>
  );
}

export default function AffiliatePage() {
  const { user, loading: authLoading } = useAuth();
  const [data, setData] = useState<AffiliateDashboardDto["affiliate"]>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<AffiliateTab>("overview");
  const [invitedFilter, setInvitedFilter] = useState<InvitedFilter>("all");
  const [search, setSearch] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);

  const [pixKey, setPixKey] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  const [subEmail, setSubEmail] = useState("");
  const [subCode, setSubCode] = useState("");

  const load = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    try {
      const res = await apiFetch<AffiliateDashboardDto>("/api/affiliate/me");
      setData(res.affiliate);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!authLoading) load();
  }, [authLoading, load]);

  const filteredInvited = useMemo(() => {
    const list = data?.invitedUsers || [];
    const q = search.trim().toLowerCase();
    return list.filter((u) => {
      if (invitedFilter === "paid" && u.paidPurchasesCount === 0) return false;
      if (invitedFilter === "recurring" && u.stage !== "recurring") return false;
      if (invitedFilter === "registered" && u.stage !== "registered") return false;
      if (q) {
        const hay = `${u.shortName} ${u.state}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data?.invitedUsers, invitedFilter, search]);

  const handleCopyInviteLink = () => {
    if (!data) return;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "https://lancepro.local";
    navigator.clipboard?.writeText(`${origin}/cadastro?ref=${data.code}`).catch(() => {});
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handlePayout = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetch("/api/affiliate/payout", {
        method: "POST",
        body: JSON.stringify({ pixKey, idempotencyKey: crypto.randomUUID() }),
      });
      setPixKey("");
      setMsg({ type: "ok", text: "Pedido de saque PIX registrado!" });
      load();
    } catch (err) {
      setMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao solicitar saque",
      });
    }
  };

  const openReceipt = async (id: string) => {
    try {
      const { url } = await apiFetch<{ url: string }>(`/api/me/payouts/${id}/receipt`);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setMsg({ type: "error", text: err instanceof Error ? err.message : "Comprovante indisponível" });
    }
  };

  const handleAddSub = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetch("/api/affiliate/team", {
        method: "POST",
        body: JSON.stringify({
          email: subEmail,
          code: subCode,
        }),
      });
      setSubEmail("");
      setSubCode("");
      setMsg({
        type: "ok",
        text: "Subafiliado adicionado! A comissão dele é definida pela administração da plataforma.",
      });
      load();
    } catch (err) {
      setMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao adicionar membro",
      });
    }
  };

  if (authLoading || loading) {
    return (
      <div className="py-16 text-center text-muted flex items-center justify-center gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        Carregando portal de afiliados…
      </div>
    );
  }

  if (!user) {
    return (
      <div className="py-16 max-w-lg mx-auto card p-8 text-center space-y-4">
        <h1 className="font-display font-bold text-2xl text-ink">
          Programa de Afiliados
        </h1>
        <p className="text-sm text-muted">
          Entre na sua conta para acessar seu painel de parceiro ou indicar
          amigos.
        </p>
        <Link href="/entrar?next=/afiliado" className="btn-primary">
          Entrar na conta
        </Link>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="py-16 max-w-lg mx-auto card p-8 text-center space-y-4">
        <Users className="w-12 h-12 text-royal mx-auto" />
        <h1 className="font-display font-bold text-2xl text-ink">
          Programa de afiliados
        </h1>
        <p className="text-sm text-muted leading-relaxed">
          Sua conta ainda não é de influenciador parceiro. Você já pode usar o{" "}
          <strong>Indique e Ganhe (lances e pontos na 1ª recarga de cada amigo)</strong> em Minha Conta ou falar
          com a equipe Lance Pro para ativar seu link de parceiro.
        </p>
        <Link href="/minha-conta?aba=indique" className="btn-primary">
          Ir para Indique e Ganhe
        </Link>
      </div>
    );
  }

  const invitedList = data.invitedUsers || [];
  const invitedPaidCount = invitedList.filter((u) => u.paidPurchasesCount > 0).length;
  const invitedRecurringCount = invitedList.filter((u) => u.stage === "recurring").length;
  const invitedRegisteredOnly = invitedList.filter((u) => u.stage === "registered").length;
  const conversionPct =
    invitedList.length > 0 ? Math.round((invitedPaidCount / invitedList.length) * 100) : 0;

  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/cadastro?ref=${data.code}`
      : `https://lancepro.local/cadastro?ref=${data.code}`;

  return (
    <div className="py-8 space-y-6 animate-reveal">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-3xl text-ink">
            {user.isInfluencer || data.kind === "influencer"
              ? "Painel do Influenciador"
              : "Portal do Afiliado"}
          </h1>
          <p className="text-sm text-muted">
            Seu código: <code className="font-mono font-bold text-royal">{data.code}</code>
            {data.purchaseMode === "percent" && (
              <>
                {" "}· Por recarga: <strong>{(data.commissionBps / 100).toFixed(1)}%</strong> · 1ª
                recarga: <strong>{(data.firstPurchaseBps / 100).toFixed(1)}%</strong>
              </>
            )}
            {data.purchaseMode === "cpa" && (
              <>
                {" "}· 1ª recarga: <strong>{formatBrlFromCents(data.cpaCents)} fixos (CPA)</strong> · 2ª em diante:{" "}
                <strong>
                  {data.commissionBps > 0
                    ? `${(data.commissionBps / 100).toFixed(1).replace(/\.0$/, "")}% por recarga`
                    : "apenas Revshare"}
                </strong>
              </>
            )}
            {data.revshareBps > 0 && (
              <>
                {" "}· Revshare: <strong>{(data.revshareBps / 100).toFixed(1)}%</strong> da perda líquida
              </>
            )}
          </p>
          {data.purchaseMode === "none" && data.revshareBps === 0 && (
            <p className="text-xs text-danger mt-1">
              Sua comissão ainda não foi configurada pela administração.
            </p>
          )}
          {data.revshareBps > 0 && (
            <p className="text-xs text-muted mt-1 max-w-2xl">
              Revshare: quando um indicado seu usa todos os lances, apuramos o que ele comprou menos o
              valor dos produtos que arrematou, e você recebe {(data.revshareBps / 100).toFixed(0)}% disso
              {data.purchaseMode === "percent" && ", descontado o que você já ganhou nas recargas dele"}
              {data.purchaseMode === "cpa" &&
                (data.commissionBps > 0
                  ? " sobre todas as compras a partir da 2ª recarga, descontando o que já foi pago por recarga"
                  : " sobre todas as compras a partir da 2ª recarga")}.
            </p>
          )}
          <p className="text-xs text-muted mt-1 max-w-2xl">
            {data.purchaseMode === "cpa" ? (
              <>
                No modelo CPA você recebe {formatBrlFromCents(data.cpaCents)} fixos na 1ª recarga paga de cada
                indicado, quando ela for de pelo menos {formatBrlFromCents(data.commissionMinPurchaseCents)}.
                Toda comissão fica retida {data.holdDays} dias antes de liberar para saque.
              </>
            ) : (
              <>
                Recargas abaixo de {formatBrlFromCents(data.commissionMinPurchaseCents)} não geram comissão por
                recarga, que é limitada a {data.commissionMaxPctOfPurchase}% do valor pago. Toda comissão fica
                retida {data.holdDays} dias antes de liberar para saque.
              </>
            )}
          </p>
        </div>

        {/* Link de convite com cópia em 1 clique */}
        <div className="card p-3 flex items-center gap-2 w-full lg:w-auto lg:min-w-[380px]">
          <input
            type="text"
            readOnly
            value={shareUrl}
            aria-label="Seu link de convite"
            className="input-field !py-1.5 !text-xs font-mono flex-1"
          />
          <button
            type="button"
            onClick={handleCopyInviteLink}
            className="btn-primary !py-1.5 !px-3 text-xs shrink-0"
          >
            {copiedLink ? (
              <>
                <Check className="w-3.5 h-3.5" />
                Copiado
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copiar link
              </>
            )}
          </button>
        </div>
      </div>

      {/* Navegação por abas */}
      <div className="flex flex-wrap gap-2 border-b border-line pb-3">
        <button
          type="button"
          onClick={() => setTab("overview")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            tab === "overview"
              ? "bg-royal text-white shadow-sm"
              : "bg-surface text-ink border border-line hover:bg-royal-50"
          }`}
        >
          <LayoutDashboard className="w-4 h-4" />
          Visão geral &amp; Saques
        </button>
        <button
          type="button"
          onClick={() => setTab("invited")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            tab === "invited"
              ? "bg-royal text-white shadow-sm"
              : "bg-surface text-ink border border-line hover:bg-royal-50"
          }`}
        >
          <UserCheck className="w-4 h-4" />
          Pessoas convidadas
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
              tab === "invited" ? "bg-white/20 text-white" : "bg-royal-50 text-royal"
            }`}
          >
            {invitedList.length}
          </span>
        </button>
      </div>

      {msg && (
        <div
          className={`rounded-xl px-4 py-3 text-sm font-semibold ${
            msg.type === "ok"
              ? "bg-success-50 text-success"
              : "bg-danger-50 text-danger"
          }`}
        >
          {msg.text}
        </div>
      )}

      {tab === "overview" && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: "Cliques", value: String(data.clicks) },
              { label: "Cadastros", value: String(data.signups) },
              { label: "Clientes pagos", value: String(data.paidCustomers) },
              { label: "Vendas geradas", value: formatBrlFromCents(data.grossSalesCents) },
              { label: "Disponível saque", value: formatBrlFromCents(data.availableCents) },
              { label: `Retido (${data.holdDays} dias)`, value: formatBrlFromCents(data.holdingCents) },
              { label: "Em saque", value: formatBrlFromCents(data.requestedCents) },
              { label: "Já recebido", value: formatBrlFromCents(data.paidOutCents) },
              ...(data.revshareBps > 0
                ? [
                    { label: "Perda líquida apurada", value: formatBrlFromCents(data.revshareBaseCents) },
                    { label: "Ganho com revshare", value: formatBrlFromCents(data.revshareEarnedCents) },
                  ]
                : []),
            ].map((k) => (
              <div key={k.label} className="card p-4">
                <p className="font-mono font-extrabold text-xl text-ink">{k.value}</p>
                <p className="text-xs text-muted mt-1">{k.label}</p>
              </div>
            ))}
          </div>

          {data.purchaseMode !== "none" && data.packageEarnings.length > 0 && (
            <div className="card p-5 space-y-2">
              <h2 className="font-display font-bold text-lg text-ink">
                Quanto você ganha por recarga
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-ice text-left text-xs uppercase text-muted">
                    <tr>
                      <th className="px-3 py-2">Pacote</th>
                      <th className="px-3 py-2">Preço</th>
                      <th className="px-3 py-2">1ª recarga</th>
                      <th className="px-3 py-2">2ª recarga em diante</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.packageEarnings.map((p) => (
                      <tr key={p.name}>
                        <td className="px-3 py-2 font-bold text-ink">{p.name}</td>
                        <td className="px-3 py-2 tabular-nums">{formatBrlFromCents(p.priceCents)}</td>
                        <td className="px-3 py-2 tabular-nums font-bold text-success">
                          {formatBrlFromCents(p.firstPurchaseCents)}
                        </td>
                        <td className="px-3 py-2 tabular-nums font-bold text-muted">
                          {data.purchaseMode === "cpa"
                            ? data.revshareBps > 0
                              ? `R$ 0,00 (Revshare ${(data.revshareBps / 100).toFixed(0)}%)`
                              : "R$ 0,00"
                            : formatBrlFromCents(p.repeatPurchaseCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <form onSubmit={handlePayout} className="card p-6 space-y-3 max-w-md">
            <h2 className="font-display font-bold text-lg text-ink flex items-center gap-2">
              <Wallet className="w-5 h-5 text-success" />
              Solicitar saque PIX
            </h2>
            <input
              type="text"
              required
              value={pixKey}
              onChange={(e) => setPixKey(e.target.value)}
              placeholder="Sua chave PIX"
              className="input-field"
            />
            <button
              type="submit"
              disabled={data.availableCents < data.payoutMinCents}
              className="btn-primary w-full text-sm"
            >
              Sacar {formatBrlFromCents(data.availableCents)}
            </button>
            <p className="text-[11px] text-muted">
              Saque mínimo: {formatBrlFromCents(data.payoutMinCents)}. A chave precisa ser do seu CPF
              (CPF, e-mail ou aleatória).
            </p>
          </form>

          {data.payouts.length > 0 && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-ice text-left text-xs uppercase text-muted">
                  <tr>
                    <th className="px-4 py-3">Pedido</th>
                    <th className="px-4 py-3">Valor</th>
                    <th className="px-4 py-3">Chave</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Comprovante</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.payouts.map((p) => (
                    <tr key={p.id}>
                      <td className="px-4 py-3 text-xs text-muted">
                        {new Date(p.createdAt).toLocaleDateString("pt-BR")}
                      </td>
                      <td className="px-4 py-3 font-mono font-bold">
                        {formatBrlFromCents(p.amountCents)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs break-all">{p.pixKey}</td>
                      <td className="px-4 py-3 text-xs font-bold">
                        {PAYOUT_STATUS[p.status] || p.status}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {p.hasReceipt ? (
                          <button
                            type="button"
                            onClick={() => openReceipt(p.id)}
                            className="text-xs font-bold text-royal hover:underline cursor-pointer"
                          >
                            Ver comprovante
                          </button>
                        ) : (
                          <span className="text-xs text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data.isManager && (
            <div className="card p-6 space-y-4">
              <h2 className="font-display font-bold text-lg text-ink">
                Equipe de subafiliados ({data.team.length})
              </h2>
              <p className="text-xs text-muted">
                Você cadastra os membros; quanto cada um ganha é definido pela administração.
              </p>
              <form onSubmit={handleAddSub} className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  type="email"
                  required
                  placeholder="E-mail do subafiliado"
                  value={subEmail}
                  onChange={(e) => setSubEmail(e.target.value)}
                  className="input-field"
                />
                <input
                  type="text"
                  required
                  placeholder="Código"
                  value={subCode}
                  onChange={(e) => setSubCode(e.target.value)}
                  className="input-field"
                />
                <button type="submit" className="btn-primary text-sm">
                  Adicionar
                </button>
              </form>
            </div>
          )}
        </>
      )}

      {tab === "invited" && (
        <div className="space-y-4">
          {/* Resumo do funil de convidados */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="card p-4">
              <p className="font-mono font-extrabold text-2xl text-ink tabular-nums">
                {invitedList.length}
              </p>
              <p className="text-xs text-muted mt-1">Pessoas cadastradas pelo seu link</p>
            </div>
            <div className="card p-4">
              <p className="font-mono font-extrabold text-2xl text-success tabular-nums">
                {invitedPaidCount}{" "}
                <span className="text-xs font-sans font-bold text-muted">({conversionPct}%)</span>
              </p>
              <p className="text-xs text-muted mt-1">Já fizeram pelo menos 1 recarga</p>
            </div>
            <div className="card p-4">
              <p className="font-mono font-extrabold text-2xl text-royal tabular-nums">
                {invitedRecurringCount}
              </p>
              <p className="text-xs text-muted mt-1">Clientes recorrentes (2+ recargas)</p>
            </div>
            <div className="card p-4">
              <p className="font-mono font-extrabold text-2xl text-warning tabular-nums">
                {invitedRegisteredOnly}
              </p>
              <p className="text-xs text-muted mt-1">Só cadastro (aguardando 1ª compra)</p>
            </div>
          </div>

          {/* Filtros e busca */}
          <div className="card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { key: "all", label: `Todos (${invitedList.length})` },
                  { key: "paid", label: `Já compraram (${invitedPaidCount})` },
                  { key: "recurring", label: `Recorrentes (${invitedRecurringCount})` },
                  { key: "registered", label: `Só cadastro (${invitedRegisteredOnly})` },
                ] as { key: InvitedFilter; label: string }[]
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setInvitedFilter(f.key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                    invitedFilter === f.key
                      ? "bg-royal text-white"
                      : "bg-ice text-ink hover:bg-royal-50"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por nome ou UF…"
                className="input-field !py-1.5 !pl-8 !text-xs"
              />
            </div>
          </div>

          {/* Tabela de convidados */}
          <div className="card overflow-x-auto">
            {filteredInvited.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <Users className="w-8 h-8 text-muted mx-auto" />
                <p className="font-display font-bold text-ink text-sm">
                  {invitedList.length === 0
                    ? "Nenhuma pessoa cadastrada pelo seu link ainda."
                    : "Nenhum convidado encontrado para este filtro."}
                </p>
                {invitedList.length === 0 && (
                  <p className="text-xs text-muted">
                    Copie seu link no topo da página e compartilhe para acompanhar cada cadastro e recarga aqui.
                  </p>
                )}
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-ice text-left text-xs uppercase text-muted">
                  <tr>
                    <th className="px-4 py-3">Convidado</th>
                    <th className="px-4 py-3">Cadastro</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Última compra</th>
                    <th className="px-4 py-3">CPA / Recarga</th>
                    <th className="px-4 py-3">Revshare</th>
                    <th className="px-4 py-3 text-right">Total gerado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredInvited.map((u) => {
                    const totalCents = u.purchaseCommissionCents + u.revshareCommissionCents;
                    return (
                      <tr key={u.id}>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <span className="h-8 w-8 rounded-full bg-royal-50 text-royal font-display font-extrabold text-xs flex items-center justify-center shrink-0">
                              {getInitials(u.shortName)}
                            </span>
                            <div>
                              <p className="font-bold text-ink">{u.shortName}</p>
                              <p className="text-[11px] text-muted">{u.state}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted whitespace-nowrap">
                          {new Date(u.joinedAt).toLocaleDateString("pt-BR")}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <StageBadge user={u} />
                        </td>
                        <td className="px-4 py-3 text-xs text-muted whitespace-nowrap">
                          {u.lastPurchaseAt
                            ? new Date(u.lastPurchaseAt).toLocaleDateString("pt-BR")
                            : "—"}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">
                          {u.purchaseCommissionCents > 0 ? (
                            <span className="font-bold text-success">
                              {formatBrlFromCents(u.purchaseCommissionCents)}
                            </span>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">
                          {u.revshareCommissionCents > 0 ? (
                            <span className="font-bold text-royal">
                              {formatBrlFromCents(u.revshareCommissionCents)}
                            </span>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <p className="font-mono font-extrabold text-ink tabular-nums">
                            {formatBrlFromCents(totalCents)}
                          </p>
                          {totalCents > 0 && (
                            <p className="text-[10px] text-muted">
                              {u.holdingCommissionCents > 0
                                ? `${formatBrlFromCents(u.holdingCommissionCents)} retido`
                                : "liberado"}
                            </p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <p className="text-[11px] text-muted">
            Por privacidade (LGPD), exibimos apenas o nome abreviado e a UF de cada convidado. No modelo
            CPA, o valor fixo entra na coluna <strong>CPA / Recarga</strong> assim que a 1ª compra é paga, e
            os ganhos das compras seguintes aparecem em <strong>Revshare</strong> quando o cliente utiliza os
            lances.
          </p>
        </div>
      )}
    </div>
  );
}
