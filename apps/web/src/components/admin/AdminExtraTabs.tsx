"use client";

import {
  formatBrlFromCents,
  type AdminFinancialHealthDto,
  type AuditLogDto,
  type DeliveryVideoDto,
  type AdminPackageDto,
  type PaymentDto,
  type PlatformSettingsDto,
  type ReviewDto,
} from "@lances/shared";
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  FileText,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  Video,
  XCircle,
} from "lucide-react";
import { useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { apiFetch } from "@/lib/api";
import { AdminAppearanceCard } from "./AdminAppearanceCard";
import { AdminAffiliatesProgramCard } from "./AdminAffiliatesProgramCard";
import { AdminPackagesCard } from "./AdminPackagesCard";
import { AdminReviewRegisterCard } from "./AdminReviewRegisterCard";
import { AdminSecurity2faCard } from "./AdminSecurity2faCard";
import { MEDIA_ACCEPT, uploadMedia } from "@/lib/upload";
import { AdminTelegramCard } from "./AdminTelegramCard";
import { AdminUserDetail } from "./AdminUserDetail";

export function AdminFinancialTab({
  health,
}: {
  health: AdminFinancialHealthDto | null;
}) {
  if (!health) return null;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card p-5">
          <p className="text-[11px] font-bold uppercase text-muted">Receita bruta PIX</p>
          <p className="font-mono font-extrabold text-2xl text-ink mt-1">
            {formatBrlFromCents(health.revenue.grossPaidCents)}
          </p>
        </div>
        <div className="card p-5">
          <p className="text-[11px] font-bold uppercase text-muted">Reembolsado (CDC)</p>
          <p className="font-mono font-extrabold text-2xl text-danger mt-1">
            {formatBrlFromCents(health.revenue.refundedCents)}
          </p>
        </div>
        <div className="card p-5">
          <p className="text-[11px] font-bold uppercase text-muted">Receita líquida</p>
          <p className="font-mono font-extrabold text-2xl text-success mt-1">
            {formatBrlFromCents(health.revenue.netCents)}
          </p>
        </div>
        <div className="card p-5">
          <p className="text-[11px] font-bold uppercase text-muted">Comissões retidas (7d)</p>
          <p className="font-mono font-extrabold text-2xl text-warning mt-1">
            {formatBrlFromCents(health.commissions.holdingCents)}
          </p>
        </div>
      </div>

      <div className="card p-6 space-y-3">
        <h3 className="font-display font-bold text-lg text-ink flex items-center gap-2">
          <Coins className="w-5 h-5 text-royal" />
          Reconciliação dos 4 baldes em circulação
        </h3>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="rounded-xl bg-ice p-4">
            <p className="text-xs text-muted font-bold">Pagos (PIX)</p>
            <p className="font-mono font-extrabold text-xl text-royal">
              {health.buckets.paidInCirculation}
            </p>
          </div>
          <div className="rounded-xl bg-ice p-4">
            <p className="text-xs text-muted font-bold">Bônus</p>
            <p className="font-mono font-extrabold text-xl text-success">
              {health.buckets.bonusInCirculation}
            </p>
          </div>
          <div className="rounded-xl bg-ice p-4">
            <p className="text-xs text-muted font-bold">Cortesia</p>
            <p className="font-mono font-extrabold text-xl text-warning">
              {health.buckets.courtesyInCirculation}
            </p>
          </div>
          <div className="rounded-xl bg-ice p-4">
            <p className="text-xs text-muted font-bold">Pontos Recompra</p>
            <p className="font-mono font-extrabold text-xl text-ink">
              {health.buckets.rebuyPointsInCirculation}
            </p>
          </div>
        </div>
      </div>

      <div className="card p-6 space-y-3">
        <h3 className="font-display font-bold text-lg text-ink flex items-center gap-2">
          <AlertTriangle className="w-5 h-5 text-warning" />
          Monitoramento Anti-Bot (Score de Automação)
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-ice text-left text-xs uppercase text-muted">
              <tr>
                <th className="px-4 py-2.5">Usuário</th>
                <th className="px-4 py-2.5">Lances totais</th>
                <th className="px-4 py-2.5">Auto-Bid %</th>
                <th className="px-4 py-2.5">Última hora</th>
                <th className="px-4 py-2.5">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {health.automationAlerts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-muted text-xs">
                    Nenhum comportamento anômalo detectado.
                  </td>
                </tr>
              ) : (
                health.automationAlerts.map((a) => (
                  <tr key={a.userId}>
                    <td className="px-4 py-2.5">
                      <p className="font-bold text-ink">{a.name}</p>
                      <p className="text-xs text-muted">{a.email}</p>
                    </td>
                    <td className="px-4 py-2.5 font-mono">{a.totalBids}</td>
                    <td className="px-4 py-2.5 font-mono">{a.autoPct}%</td>
                    <td className="px-4 py-2.5 font-mono">{a.bidsLastHour}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-extrabold ${
                          a.score >= 70
                            ? "bg-danger-50 text-danger"
                            : a.score >= 35
                              ? "bg-warning-50 text-warning"
                              : "bg-success-50 text-success"
                        }`}
                      >
                        {a.score}/100
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

const REVIEW_STATUS_LABEL: Record<ReviewDto["status"], { text: string; cls: string }> = {
  pending: { text: "Aguardando", cls: "bg-warning-50 text-warning" },
  approved: { text: "Publicada", cls: "bg-success-50 text-success" },
  rejected: { text: "Oculta", cls: "bg-ice text-muted" },
};

export function AdminModerationTab({
  reviews,
  videos,
  onRefresh,
  reviewsPager,
  videosPager,
}: {
  reviews: ReviewDto[];
  videos: DeliveryVideoDto[];
  onRefresh: () => void;
  reviewsPager?: ReactNode;
  videosPager?: ReactNode;
}) {
  const deleteReview = async (r: ReviewDto) => {
    if (!window.confirm(`Excluir de vez a avaliação de ${r.userName}? Não dá para desfazer.`)) return;
    await apiFetch(`/api/admin/reviews/${r.id}`, { method: "DELETE" });
    onRefresh();
  };
  const actReview = async (id: string, action: "approve" | "reject") => {
    await apiFetch(`/api/admin/reviews/${id}`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    onRefresh();
  };
  const actVideo = async (id: string, action: "approve" | "reject") => {
    await apiFetch(`/api/admin/delivery-videos/${id}`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <AdminReviewRegisterCard onSaved={onRefresh} />

      <div className="card p-5 space-y-3">
        <h3 className="font-display font-bold text-lg text-ink flex items-center gap-2">
          <Star className="w-5 h-5 text-warning" />
          Avaliações de clientes
        </h3>
        {reviews.length === 0 ? (
          <p className="text-xs text-muted">Nenhuma avaliação registrada.</p>
        ) : (
          <div className="space-y-2">
            {reviews.map((r) => (
              <div
                key={r.id}
                className="p-3 rounded-xl border border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-0.5">
                  <p className="text-sm font-bold text-ink">
                    {r.userName} · {r.productName} ({r.rating}★)
                    {r.source === "support" && (
                      <span className="ml-2 text-[10px] font-bold text-royal bg-royal-50 px-1.5 py-0.5 rounded">
                        via atendimento
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-muted">{r.comment}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full ${REVIEW_STATUS_LABEL[r.status].cls}`}
                  >
                    {REVIEW_STATUS_LABEL[r.status].text}
                  </span>
                  {r.status !== "approved" && (
                    <button
                      type="button"
                      onClick={() => actReview(r.id, "approve")}
                      className="text-success hover:opacity-80 cursor-pointer"
                      title="Publicar"
                    >
                      <CheckCircle2 className="w-5 h-5" />
                    </button>
                  )}
                  {r.status !== "rejected" && (
                    <button
                      type="button"
                      onClick={() => actReview(r.id, "reject")}
                      className="text-warning hover:opacity-80 cursor-pointer"
                      title="Ocultar do site"
                    >
                      <XCircle className="w-5 h-5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => deleteReview(r)}
                    className="text-danger hover:opacity-80 cursor-pointer"
                    title="Excluir de vez"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {reviewsPager}
      </div>

      <div className="card p-5 space-y-3">
        <h3 className="font-display font-bold text-lg text-ink flex items-center gap-2">
          <Video className="w-5 h-5 text-royal" />
          Vídeos de unboxing (+10 lances bônus ao aprovar)
        </h3>
        {videos.length === 0 ? (
          <p className="text-xs text-muted">Nenhum vídeo aguardando moderação.</p>
        ) : (
          <div className="space-y-2">
            {videos.map((v) => (
              <div
                key={v.id}
                className="p-3 rounded-xl border border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <p className="text-sm font-bold text-ink">
                    {v.userName} · {v.productName}
                  </p>
                  {v.isUpload && v.previewUrl ? (
                    <video
                      src={v.previewUrl}
                      controls
                      preload="metadata"
                      playsInline
                      className="mt-2 w-40 aspect-[9/16] rounded-lg bg-black object-cover"
                    />
                  ) : v.previewUrl ? (
                    <a
                      href={v.previewUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="text-xs text-royal underline break-all"
                    >
                      {v.previewUrl}
                    </a>
                  ) : (
                    <p className="text-xs text-muted">Arquivo indisponível (R2 não configurado)</p>
                  )}
                  <p className="text-[11px] text-muted">
                    Status: {v.status} · Consentimento: {v.consentMarketing ? "Sim (vai para a vitrine ao aprovar)" : "Não (fica privado)"} · Bônus
                    concedido: {v.bonusGranted ? "Sim (+10)" : "Não"}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => actVideo(v.id, "approve")}
                    className="btn-primary !py-1.5 !px-3 text-xs"
                  >
                    Aprovar
                  </button>
                  <button
                    type="button"
                    onClick={() => actVideo(v.id, "reject")}
                    className="btn-secondary !py-1.5 !px-3 text-xs"
                  >
                    Recusar
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {videosPager}
      </div>
    </div>
  );
}

export interface AdminAffiliateRow {
  id: string;
  userId: string;
  active?: boolean;
  name: string;
  email: string;
  code: string;
  commissionBps: number;
  firstPurchaseBps: number;
  purchaseMode?: "percent" | "cpa" | "none";
  cpaCents?: number;
  revshareBps?: number;
  isManager: boolean;
  signups?: number;
  grossSalesCents?: number;
  earnedCents?: number;
}

export interface AdminPayoutRow {
  id: string;
  userId?: string;
  userName: string;
  userEmail?: string;
  kind?: string;
  amountCents: number;
  pixKey: string;
  pixType?: string | null;
  status: string;
  medVerified: boolean;
  provider?: string | null;
  failureReason?: string | null;
  externalId?: string | null;
  paidManually?: boolean;
  hasReceipt?: boolean;
  createdAt?: string;
  processedAt?: string | null;
  /** Preenchido quando é pagamento de prêmio em dinheiro (ganhador que não quis o produto). */
  prize?: { productName: string | null; retailPriceCents: number | null; feePct: number | null } | null;
}

const MODE_LABEL: Record<string, string> = {
  percent: "% da recarga",
  cpa: "CPA fixo na 1ª recarga",
  none: "Nada por recarga (só revshare)",
};

const PAYOUT_STATUS_LABEL: Record<string, string> = {
  pending: "Pendente",
  processing: "Enviando PIX",
  completed: "Pago",
  rejected: "Recusado",
  failed: "Falhou",
};

function pctToBps(v: string): number {
  const n = Number(v.replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** "10" ou "10,50" (reais) → centavos. */
function reaisToCents(v: string): number {
  const n = Number(v.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

export function AdminAffiliatesTab({
  packages,
  affiliates,
  payouts,
  onRefresh,
  affiliatesPager,
  payoutsPager,
}: {
  packages: AdminPackageDto[];
  affiliates: AdminAffiliateRow[];
  payouts: AdminPayoutRow[];
  onRefresh: () => void;
  affiliatesPager?: ReactNode;
  payoutsPager?: ReactNode;
}) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [mode, setMode] = useState<"percent" | "cpa" | "none">("percent");
  const [purchasePct, setPurchasePct] = useState("10");
  const [firstPct, setFirstPct] = useState("15");
  const [revsharePct, setRevsharePct] = useState("0");
  const [cpaReais, setCpaReais] = useState("10");
  const [isManager, setIsManager] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<"open" | "all">("open");
  const [detailUserId, setDetailUserId] = useState<string | null>(null);

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      await apiFetch("/api/admin/affiliates", {
        method: "POST",
        body: JSON.stringify({
          email,
          code,
          purchaseMode: mode,
          commissionBps: mode === "percent" || mode === "cpa" ? pctToBps(purchasePct) : 0,
          firstPurchaseBps: mode === "percent" ? pctToBps(firstPct) : 0,
          revshareBps: pctToBps(revsharePct),
          cpaCents: reaisToCents(cpaReais),
          isManager,
        }),
      });
      setEmail("");
      setCode("");
      setIsManager(false);
      onRefresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Erro ao salvar afiliado");
    }
  };

  const verifyMed = async (id: string) => {
    const res = await apiFetch<{ clean: boolean; refundedCount: number; blockReason?: string | null }>(
      `/api/admin/payouts/${id}/verify`
    );
    alert(
      res.clean
        ? "Verificação anti-MED OK: pode fazer o PIX pelo banco e depois anexar o comprovante."
        : res.blockReason
          ? `Não pague este saque: ${res.blockReason}`
          : `Atenção: ${res.refundedCount} compra(s) reembolsada(s)/contestada(s) encontrada(s)!`
    );
    onRefresh();
  };

  const process = async (id: string, action: "reject") => {
    if (!confirm("Recusar este saque? O valor volta ao saldo do afiliado.")) return;
    setBusy(id);
    try {
      await apiFetch<{ status: string }>(`/api/admin/payouts/${id}`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao processar saque");
    } finally {
      setBusy(null);
    }
    onRefresh();
  };

  // Pagamento feito por fora (app do banco): sobe o comprovante e marca como pago.
  const handleReceipt = async (
    p: AdminPayoutRow,
    action: "mark_paid" | "attach_receipt",
    e: ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (
      action === "mark_paid" &&
      !confirm(`Confirmar que você já pagou ${formatBrlFromCents(p.amountCents)} para a chave ${p.pixKey}?`)
    ) {
      return;
    }
    setBusy(p.id);
    try {
      const done = await uploadMedia(file, "payout_receipt", { refId: p.id });
      await apiFetch(`/api/admin/payouts/${p.id}`, {
        method: "POST",
        body: JSON.stringify({ action, receiptUploadId: done.uploadId }),
      });
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao enviar comprovante");
    } finally {
      setBusy(null);
    }
    onRefresh();
  };

  const openReceipt = async (id: string) => {
    try {
      const { url } = await apiFetch<{ url: string }>(`/api/admin/payouts/${id}/receipt`);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      alert(err instanceof Error ? err.message : "Comprovante indisponível");
    }
  };

  const startEdit = (a: AdminAffiliateRow) => {
    setEmail(a.email);
    setCode(a.code);
    setMode(a.purchaseMode || "percent");
    setPurchasePct(String(a.commissionBps / 100));
    setFirstPct(String(a.firstPurchaseBps / 100));
    setRevsharePct(String((a.revshareBps || 0) / 100));
    setCpaReais(String((a.cpaCents ?? 1000) / 100).replace(".", ","));
    setIsManager(a.isManager);
    setFormError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  const visiblePayouts =
    filter === "open"
      ? payouts.filter((p) => ["pending", "processing", "failed"].includes(p.status))
      : payouts;
  const pendingTotal = payouts
    .filter((p) => p.status === "pending")
    .reduce((acc, p) => acc + p.amountCents, 0);

  return (
    <div className="space-y-6">
      <AdminAffiliatesProgramCard packages={packages} onSaved={onRefresh} />

      <form onSubmit={handleAdd} className="card p-5 space-y-3">
        <h3 className="font-display font-bold text-lg text-ink">Cadastrar / editar parceiro em dinheiro (legado / gerente)</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            type="email"
            required
            placeholder="E-mail do usuário (já cadastrado)"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input-field"
          />
          <input
            type="text"
            required
            placeholder="Código do link (ex.: influ10)"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="input-field"
          />
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as typeof mode)}
            className="input-field"
          >
            <option value="cpa">CPA: valor fixo na 1ª recarga (+ % ou Revshare nas seguintes)</option>
            <option value="percent">Por recarga: % do valor pago</option>
            <option value="none">Nada por recarga (só Revshare)</option>
          </select>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          {mode === "percent" && (
            <>
              <div>
                <label className="text-xs font-bold text-ink">% nas recargas seguintes</label>
                <input value={purchasePct} onChange={(e) => setPurchasePct(e.target.value)} inputMode="decimal" className="input-field mt-1" />
              </div>
              <div>
                <label className="text-xs font-bold text-ink">% na 1ª recarga</label>
                <input value={firstPct} onChange={(e) => setFirstPct(e.target.value)} inputMode="decimal" className="input-field mt-1" />
              </div>
            </>
          )}
          {mode === "cpa" && (
            <>
              <div>
                <label className="text-xs font-bold text-ink">Valor do CPA na 1ª recarga (R$)</label>
                <input value={cpaReais} onChange={(e) => setCpaReais(e.target.value)} inputMode="decimal" className="input-field mt-1" />
              </div>
              <div>
                <label className="text-xs font-bold text-ink">% nas recargas seguintes (2ª+)</label>
                <input value={purchasePct} onChange={(e) => setPurchasePct(e.target.value)} inputMode="decimal" className="input-field mt-1" />
              </div>
              <div className="rounded-xl bg-royal-50 border border-royal/20 p-2.5 text-[11px] text-ink">
                <strong>CPA {formatBrlFromCents(reaisToCents(cpaReais))} na 1ª + {purchasePct || 0}% nas seguintes:</strong>{" "}
                a 1ª recarga paga credita <strong>{formatBrlFromCents(reaisToCents(cpaReais))}</strong>; da 2ª em
                diante paga <strong>{purchasePct || 0}%</strong> (respeitando travas) e o Revshare desconta esse valor.
              </div>
            </>
          )}
          <div>
            <label className="text-xs font-bold text-ink">% revshare da perda (0 = desligado; não passa do teto de Configurações)</label>
            <input value={revsharePct} onChange={(e) => setRevsharePct(e.target.value)} inputMode="decimal" className="input-field mt-1" />
          </div>
          <label className="flex items-center gap-2 text-xs font-bold text-ink">
            <input type="checkbox" checked={isManager} onChange={(e) => setIsManager(e.target.checked)} />
            Gerente (pode cadastrar subafiliados)
          </label>
          <button type="submit" className="btn-primary text-xs !py-2.5">
            Salvar afiliado
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2">
          <div className="rounded-2xl bg-ice p-4 text-xs text-ink space-y-2">
            <p className="font-extrabold uppercase tracking-wide text-muted">
              Simulação da regra selecionada · {MODE_LABEL[mode]}
            </p>
            {mode === "cpa" && (
              <ul className="space-y-1.5 leading-relaxed">
                <li>
                  • <strong>1ª compra do indicado (ex.: pacote de R$ 20,00):</strong> afiliado recebe{" "}
                  <strong className="text-success">{formatBrlFromCents(reaisToCents(cpaReais))}</strong> de CPA (sem
                  corte pelo teto de %; a compra precisa ter pelo menos a recarga mínima de Configurações).
                </li>
                <li>
                  • <strong>2ª compra em diante do mesmo cliente:</strong> afiliado recebe{" "}
                  <strong>R$ 0,00 de CPA</strong> no ato da recarga.
                </li>
                <li>
                  • <strong>Revshare contínuo ({Number(revsharePct.replace(",", ".")) || 0}%):</strong> da 2ª
                  compra em diante, quando o cliente consome os lances sem arrematar, o afiliado ganha{" "}
                  <strong className="text-royal">{Number(revsharePct.replace(",", ".")) || 0}%</strong> da
                  perda líquida daquelas recargas (ex.: comprou R$ 50 na 2ª vez e zerou →{" "}
                  <strong className="text-success">
                    {formatBrlFromCents(
                      Math.floor(5000 * ((Number(revsharePct.replace(",", ".")) || 0) / 100))
                    )}
                  </strong>
                  ).
                </li>
              </ul>
            )}
            {mode === "percent" && (
              <ul className="space-y-1.5 leading-relaxed">
                <li>
                  • <strong>1ª recarga do indicado:</strong> paga <strong>{firstPct || 0}%</strong> do PIX
                  (respeitando a recarga mínima e o teto global da aba Config).
                </li>
                <li>
                  • <strong>2ª recarga em diante:</strong> paga <strong>{purchasePct || 0}%</strong> do PIX.
                </li>
                <li>
                  • <strong>Com Revshare ({Number(revsharePct.replace(",", ".")) || 0}%):</strong> ao zerar os
                  lances, o sistema desconta o que já foi pago por recarga para não pagar duas vezes sobre a
                  mesma compra.
                </li>
              </ul>
            )}
            {mode === "none" && (
              <ul className="space-y-1.5 leading-relaxed">
                <li>
                  • <strong>No ato da recarga:</strong> paga <strong>R$ 0,00</strong> em todas as compras.
                </li>
                <li>
                  • <strong>Ganho 100% no Revshare ({Number(revsharePct.replace(",", ".")) || 0}%):</strong>{" "}
                  apurado sempre que o indicado zera o saldo de lances (compras confirmadas − valor de loja de
                  eventuais produtos arrematados).
                </li>
              </ul>
            )}
          </div>

          <details className="self-start rounded-2xl border border-line p-4 text-xs text-ink space-y-2 open:bg-surface">
            <summary className="cursor-pointer font-bold">
              Como configurar comissões de afiliados e influenciadores? (clique para abrir)
            </summary>
            <p>
              <strong>1. Como ativar um afiliado (CPA + Revshare):</strong> peça para o parceiro
              criar uma conta normal no site. Depois informe o <strong>e-mail</strong> dele acima, escolha um{" "}
              <strong>código</strong> para o link (<code>/cadastro?ref=codigo</code>), selecione{" "}
              <strong>CPA: valor fixo na 1ª recarga</strong>, digite o <strong>valor do CPA</strong> (ex.:{" "}
              <code>10</code> = R$ 10,00) e defina o <strong>% revshare da perda</strong> (ex.: <code>20</code> ou{" "}
              <code>30</code>; o máximo é o teto que você definiu em Configurações).
            </p>
            <p>
              <strong>2. Como funciona o CPA:</strong> assim que o cliente indicado paga o{" "}
              <strong>1º pacote de lances</strong> (de pelo menos a recarga mínima de Configurações), o sistema
              credita o <strong>valor do CPA</strong> daquele afiliado (ex.: R$ 10,00). Da{" "}
              <strong>2ª compra em diante</strong> desse mesmo cliente, nenhum CPA é pago (R$ 0,00).
            </p>
            <p>
              <strong>3. Como funciona o Revshare após a 1ª compra:</strong> nas compras seguintes (2ª, 3ª,
              4ª...), quando o cliente indicado usa todos os lances (saldo pagos + bônus chega a zero), o
              sistema calcula automaticamente <strong>compras do ciclo − valor de loja dos produtos arrematados</strong>{" "}
              e paga a <strong>% de Revshare</strong> configurada naquele afiliado, sem descontar o CPA da 1ª
              recarga. Exemplo: comprou R$ 5.000, ganhou um produto de R$ 2.000 → perda líquida R$ 3.000; com
              revshare de 30% o afiliado recebe R$ 900 (menos o que já ganhou por recarga nessas compras). Se o
              valor dos produtos ganhos for maior que o que ele comprou, o revshare é zero.
            </p>
            <p>
              <strong>4. Retenção anti-MED e estorno:</strong> toda comissão (CPA, % ou Revshare) nasce como{" "}
              <em>Retida</em> pelo prazo configurado em <strong>Config &amp; Aparência</strong> (padrão 7 dias).
              Se o cliente pedir reembolso CDC ou abrir contestação/chargeback, a comissão é cancelada
              automaticamente antes do saque.
            </p>
            <p>
              <strong>5. Gerente e subafiliados:</strong> marcando <strong>Gerente</strong>, o parceiro pode
              cadastrar membros na equipe dele pelo painel <code>/afiliado</code>, mas todo subafiliado nasce
              zerado até você definir a taxa dele aqui no Admin.
            </p>
            <p>
              <strong>6. Aprovação de saque PIX:</strong> quando o afiliado solicita saque, clique primeiro em{" "}
              <strong>Checar MED</strong> para o sistema auditar se houve estorno nos indicados dele. Depois faça
              o PIX do valor pelo app do banco e clique em <strong>Já paguei (comprovante)</strong> anexando o
              comprovante: o sistema confere tudo de novo na hora antes de marcar como pago.
            </p>
          </details>
        </div>
        {formError && <p className="text-xs text-danger">{formError}</p>}
      </form>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-ice text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-4 py-3">Afiliado</th>
              <th className="px-4 py-3">Código</th>
              <th className="px-4 py-3">Modelo</th>
              <th className="px-4 py-3">Taxas</th>
              <th className="px-4 py-3">Indicados</th>
              <th className="px-4 py-3">Vendas</th>
              <th className="px-4 py-3">Comissão gerada</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {affiliates.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-6 text-center text-muted text-xs">
                  Nenhum afiliado parceiro cadastrado.
                </td>
              </tr>
            ) : (
              affiliates.map((a) => {
                const m = a.purchaseMode || "percent";
                return (
                  <tr key={a.id}>
                    <td className="px-4 py-3">
                      <p className="font-bold text-ink">{a.name}</p>
                      <p className="text-xs text-muted">{a.email}</p>
                    </td>
                    <td className="px-4 py-3 font-mono font-bold text-royal">{a.code}</td>
                    <td className="px-4 py-3 text-xs">
                      {MODE_LABEL[m]}
                      {a.isManager && <span className="ml-1 rounded-full bg-ice px-2 py-0.5 text-[10px] font-bold text-royal">Gerente</span>}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs space-y-0.5">
                      {m === "percent" && (
                        <p>
                          {(a.commissionBps / 100).toFixed(1)}% · 1ª {(a.firstPurchaseBps / 100).toFixed(1)}%
                        </p>
                      )}
                      {m === "cpa" && <p>1ª recarga: {formatBrlFromCents(a.cpaCents ?? 1000)} (CPA)</p>}
                      {(a.revshareBps || 0) > 0 && <p>Revshare {((a.revshareBps || 0) / 100).toFixed(1)}%</p>}
                      {m === "none" && !(a.revshareBps || 0) && <p className="text-danger">Sem comissão</p>}
                    </td>
                    <td className="px-4 py-3 tabular-nums">{a.signups ?? "—"}</td>
                    <td className="px-4 py-3 tabular-nums">
                      {a.grossSalesCents !== undefined ? formatBrlFromCents(a.grossSalesCents) : "—"}
                    </td>
                    <td className="px-4 py-3 tabular-nums font-bold">
                      {a.earnedCents !== undefined ? formatBrlFromCents(a.earnedCents) : "—"}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap space-x-3">
                      <button
                        type="button"
                        onClick={() => setDetailUserId(a.userId)}
                        className="text-xs font-bold text-royal hover:underline"
                      >
                        Extrato
                      </button>
                      <button type="button" onClick={() => startEdit(a)} className="text-xs font-bold text-royal hover:underline">
                        Editar
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        {affiliatesPager}
      </div>

      <div className="card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display font-bold text-lg text-ink">
            Solicitações de saque PIX
            <span className="ml-2 text-xs font-semibold text-muted">
              pendente: {formatBrlFromCents(pendingTotal)}
            </span>
          </h3>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as "open" | "all")}
            className="input-field !w-auto !py-1.5 text-xs"
          >
            <option value="open">Em aberto</option>
            <option value="all">Todos</option>
          </select>
        </div>
        {visiblePayouts.length === 0 ? (
          <p className="text-xs text-muted">Nenhum saque {filter === "open" ? "em aberto" : "registrado"}.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-ice text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">Quem pediu</th>
                  <th className="px-3 py-2">Valor</th>
                  <th className="px-3 py-2">Chave PIX</th>
                  <th className="px-3 py-2">Pedido em</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visiblePayouts.map((p) => (
                  <tr key={p.id} className="align-top">
                    <td className="px-3 py-2">
                      <p className="font-bold text-ink">
                        {p.userName}
                        {p.userId && (
                          <button
                            type="button"
                            onClick={() => setDetailUserId(p.userId!)}
                            className="ml-2 text-[11px] font-bold text-royal hover:underline"
                          >
                            ver extrato
                          </button>
                        )}
                      </p>
                      <p className="text-[11px] text-muted">
                        {p.userEmail} ·{" "}
                        {p.kind === "prize" ? (
                          <span className="font-bold text-success">Prêmio em dinheiro</span>
                        ) : p.kind === "affiliate" ? (
                          "Afiliado"
                        ) : (
                          "Indicação"
                        )}
                      </p>
                      {p.prize && (
                        <p className="text-[11px] text-muted">
                          {p.prize.productName ?? "Produto"}
                          {p.prize.retailPriceCents !== null &&
                            ` · loja ${formatBrlFromCents(p.prize.retailPriceCents)} − ${p.prize.feePct ?? 0}%`}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono font-bold text-royal whitespace-nowrap">
                      {formatBrlFromCents(p.amountCents)}
                    </td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => copy(p.pixKey)}
                        className="font-mono text-xs text-ink hover:text-royal cursor-pointer break-all text-left"
                        title="Copiar chave"
                      >
                        {p.pixKey}
                      </button>
                      {p.pixType && <p className="text-[10px] uppercase text-muted">{p.pixType}</p>}
                    </td>
                    <td className="px-3 py-2 text-xs text-muted whitespace-nowrap">
                      {p.createdAt ? new Date(p.createdAt).toLocaleString("pt-BR") : "—"}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <p className="font-bold">{PAYOUT_STATUS_LABEL[p.status] || p.status}</p>
                      <p className="text-muted">
                        Anti-MED: {p.medVerified ? "OK" : "pendente"}
                        {p.paidManually ? " · pago manualmente" : p.provider ? ` · via ${p.provider}` : ""}
                      </p>
                      {p.failureReason && <p className="text-danger">Motivo: {p.failureReason}</p>}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {p.status === "pending" && (
                          <button
                            type="button"
                            onClick={() => verifyMed(p.id)}
                            className="btn-secondary !py-1.5 !px-2.5 text-xs"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Checar MED
                          </button>
                        )}
                        {p.status === "pending" && p.medVerified && (
                          <>
                            {/* Saque é pago manualmente: PIX pelo app do banco + comprovante. */}
                            <label className="btn-primary !py-1.5 !px-2.5 text-xs cursor-pointer">
                              <Upload className="w-3.5 h-3.5" />
                              Já paguei (comprovante)
                              <input
                                type="file"
                                accept={MEDIA_ACCEPT.receipt}
                                disabled={busy === p.id}
                                onChange={(e) => handleReceipt(p, "mark_paid", e)}
                                className="hidden"
                              />
                            </label>
                          </>
                        )}
                        {p.status === "pending" && (
                          <button
                            type="button"
                            disabled={busy === p.id}
                            onClick={() => process(p.id, "reject")}
                            className="btn-secondary !py-1.5 !px-2.5 text-xs text-danger"
                          >
                            Recusar
                          </button>
                        )}
                        {p.status === "completed" && p.hasReceipt && (
                          <button
                            type="button"
                            onClick={() => openReceipt(p.id)}
                            className="btn-secondary !py-1.5 !px-2.5 text-xs"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            Ver comprovante
                          </button>
                        )}
                        {p.status === "completed" && !p.hasReceipt && (
                          <label className="btn-secondary !py-1.5 !px-2.5 text-xs cursor-pointer">
                            <Upload className="w-3.5 h-3.5" />
                            Anexar comprovante
                            <input
                              type="file"
                              accept={MEDIA_ACCEPT.receipt}
                              disabled={busy === p.id}
                              onChange={(e) => handleReceipt(p, "attach_receipt", e)}
                              className="hidden"
                            />
                          </label>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {payoutsPager}
      </div>

      {detailUserId && (
        <AdminUserDetail
          userId={detailUserId}
          affiliates={affiliates.map((a) => ({ userId: a.userId, name: a.name, code: a.code }))}
          onClose={() => setDetailUserId(null)}
          onChanged={onRefresh}
        />
      )}
    </div>
  );
}

export function AdminSettingsAuditTab({
  packages,
  settings,
  auditLogs,
  onRefresh,
  auditPager,
}: {
  packages: AdminPackageDto[];
  settings: PlatformSettingsDto | null;
  auditLogs: AuditLogDto[];
  onRefresh: () => void;
  auditPager?: ReactNode;
}) {
  const [draft, setDraft] = useState<PlatformSettingsDto | null>(settings);
  const [saving, setSaving] = useState(false);

  const saveSettings = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await apiFetch("/api/admin/settings", {
        method: "PATCH",
        // O tema é publicado pelo cartão de Aparência; não sobrescrever com o rascunho.
        // Tema e fila automática têm cartões próprios: não sobrescrever com o rascunho.
        body: JSON.stringify({ ...draft, site_theme: undefined, queue_enabled: undefined, max_live_auctions: undefined }),
      });
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao salvar configurações");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <AdminAppearanceCard savedTheme={settings?.site_theme ?? "emerald-stone"} onSaved={onRefresh} />
      <AdminSecurity2faCard />
      <AdminTelegramCard />
      {draft && (
        <div className="card p-6 space-y-4 max-w-2xl">
          <h3 className="font-display font-bold text-lg text-ink">
            Configurações globais da plataforma
          </h3>
          <label className="flex items-center gap-2 text-sm font-semibold text-ink cursor-pointer">
            <input
              type="checkbox"
              checked={draft.require_pix_verified_for_live_bid}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  require_pix_verified_for_live_bid: e.target.checked,
                })
              }
              className="accent-royal"
            />
            Exigir 1º PIX confirmado antes de dar lances (barreira antifraude)
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-bold text-ink">Ordem de consumo</label>
              <select
                value={draft.bid_consumption_order}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    bid_consumption_order: e.target.value as "paid_first" | "bonus_first",
                  })
                }
                className="input-field mt-1"
              >
                <option value="paid_first">Pagos primeiro</option>
                <option value="bonus_first">Bônus primeiro</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Prazo pagamento (h)</label>
              <input
                type="number"
                value={draft.winner_payment_hours}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    winner_payment_hours: Number(e.target.value) || 48,
                  })
                }
                className="input-field mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Reserva BRL (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                value={draft.brl_reserve_pct}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    brl_reserve_pct: Number(e.target.value) || 30,
                  })
                }
                className="input-field mt-1"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-line">
            <div>
              <label className="text-xs font-bold text-ink">Taxa de entrega do arremate (R$)</label>
              <input
                type="number"
                min={0}
                step="1"
                value={Math.round((draft.shipping_fee_cents ?? 10000) / 100)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    shipping_fee_cents: Math.max(0, Math.round(Number(e.target.value) * 100) || 0),
                  })
                }
                className="input-field mt-1"
              />
              <p className="text-[11px] text-muted mt-1">
                Valor fixo somado ao arremate no PIX do ganhador (vale para quem recebe o produto e para quem
                recebe em dinheiro). Vale para os próximos PIX gerados. 0 = sem taxa.
              </p>
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Taxa para receber o prêmio em dinheiro (%)</label>
              <input
                type="number"
                min={0}
                max={90}
                step="1"
                value={draft.prize_cash_fee_pct ?? 20}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    prize_cash_fee_pct: Math.min(90, Math.max(0, Math.round(Number(e.target.value)) || 0)),
                  })
                }
                className="input-field mt-1"
              />
              <p className="text-[11px] text-muted mt-1">
                Descontada do preço de loja. Ex.: 20% num produto de R$ 8.900 → o ganhador recebe R$ 7.120. O pedido
                entra em Afiliados &amp; Saques como &ldquo;Prêmio em dinheiro&rdquo;.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-line">
            <div>
              <label className="text-xs font-bold text-ink">Saque mínimo de comissão (R$)</label>
              <input
                type="number"
                min={1}
                step="1"
                value={Math.round((draft.payout_min_cents ?? 2000) / 100)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    payout_min_cents: Math.max(100, Math.round(Number(e.target.value) * 100) || 100),
                  })
                }
                className="input-field mt-1"
              />
              <p className="text-[11px] text-muted mt-1">Vale para afiliados e indicações.</p>
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Retenção da comissão (dias)</label>
              <input
                type="number"
                min={0}
                max={90}
                value={draft.commission_hold_days ?? 7}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    commission_hold_days: Math.min(90, Math.max(0, Number(e.target.value) || 0)),
                  })
                }
                className="input-field mt-1"
              />
              <p className="text-[11px] text-muted mt-1">
                Prazo antes de liberar para saque (proteção contra MED/estorno). Recomendado: 7+.
              </p>
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Recarga mínima para gerar comissão (R$)</label>
              <input
                type="number"
                min={0}
                step="1"
                value={Math.round((draft.commission_min_purchase_cents ?? 2000) / 100)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    commission_min_purchase_cents: Math.max(0, Math.round(Number(e.target.value) * 100) || 0),
                  })
                }
                className="input-field mt-1"
              />
              <p className="text-[11px] text-muted mt-1">
                Vale para comissões em % e para o CPA da 1ª recarga. O Revshare continua valendo.
              </p>
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Teto da comissão por recarga (% do valor pago)</label>
              <input
                type="number"
                min={0}
                max={80}
                value={draft.commission_max_pct_of_purchase ?? 30}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    commission_max_pct_of_purchase: Math.min(80, Math.max(0, Number(e.target.value) || 0)),
                  })
                }
                className="input-field mt-1"
              />
              <p className="text-[11px] text-muted mt-1">
                Limita apenas comissões em % por recarga. Não reduz o CPA fixo da 1ª recarga (definido em cada afiliado).
              </p>
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Teto do revshare (% da perda líquida do indicado)</label>
              <input
                type="number"
                min={0}
                max={80}
                value={draft.revshare_max_pct ?? 30}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    revshare_max_pct: Math.min(80, Math.max(0, Number(e.target.value) || 0)),
                  })
                }
                className="input-field mt-1"
              />
              <p className="text-[11px] text-muted mt-1">
                Ninguém recebe revshare acima deste %, nem quem foi cadastrado antes. Ex.: 30 = no máximo R$ 300 de
                cada R$ 1.000 que o indicado perdeu (compras menos produtos ganhos).
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-line pt-4">
            <div>
              <label className="text-xs font-bold text-ink">Razão social (rodapé do site)</label>
              <input
                type="text"
                maxLength={160}
                value={draft.company_legal_name ?? ""}
                onChange={(e) => setDraft({ ...draft, company_legal_name: e.target.value })}
                className="input-field mt-1"
                placeholder="Ex.: Empresa Exemplo Ltda"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-ink">CNPJ (rodapé do site)</label>
              <input
                type="text"
                maxLength={18}
                value={draft.company_cnpj ?? ""}
                onChange={(e) => setDraft({ ...draft, company_cnpj: e.target.value })}
                className="input-field mt-1"
                placeholder="00.000.000/0000-00"
              />
              <p className="text-[11px] text-muted mt-1">Deixe vazio para não exibir.</p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={saveSettings}
            className="btn-primary text-xs"
          >
            {saving ? "Salvando…" : "Salvar configurações"}
          </button>
        </div>
      )}

      <AdminPackagesCard packages={packages} onSaved={onRefresh} />

      <div className="card p-5 space-y-3">
        <h3 className="font-display font-bold text-lg text-ink">
          Auditoria imutável (append-only)
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-ice text-left uppercase text-muted">
              <tr>
                <th className="px-3 py-2">Ação</th>
                <th className="px-3 py-2">Alvo</th>
                <th className="px-3 py-2">Ator</th>
                <th className="px-3 py-2">Data</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {auditLogs.slice(0, 25).map((log) => (
                <tr key={log.id}>
                  <td className="px-3 py-2 font-mono font-bold text-royal">
                    {log.action}
                  </td>
                  <td className="px-3 py-2 text-muted">
                    {log.targetType}
                    {log.targetId ? `:${log.targetId.slice(0, 8)}` : ""}
                  </td>
                  <td className="px-3 py-2 text-ink">
                    {log.actorEmail || "Sistema / CLI"}
                  </td>
                  <td className="px-3 py-2 text-muted">
                    {new Date(log.createdAt).toLocaleString("pt-BR")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {auditPager}
      </div>
    </div>
  );
}
