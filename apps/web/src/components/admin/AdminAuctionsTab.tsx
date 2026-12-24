"use client";

import {
  formatBrlFromCents,
  type AdminInfluencerRow,
  type AuctionDto,
  type BidDto,
  type PlatformSettingsDto,
  type ProductDto,
} from "@lances/shared";
import { Download, Flag, List, ListPlus, ListX, Megaphone, Pause, Play, Plus, RotateCcw, Trash2, Video, X, XCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { MEDIA_ACCEPT, uploadMedia } from "@/lib/upload";
import { apiFetch } from "@/lib/api";
import { ModalPortal } from "./ModalPortal";
import { AdminQueueCard } from "./AdminQueueCard";
import { AdminPager, FilterChips, type PageInfo } from "@/components/admin/AdminPager";

/** "26000" → "26.000"; "26000,5" → "26.000,5" (formata enquanto digita, padrão brasileiro). */
function maskBrl(raw: string): string {
  const cleaned = raw.replace(/[^\d,]/g, "");
  const [intRaw, ...rest] = cleaned.split(",");
  const intPart = (intRaw || "").replace(/^0+(?=\d)/, "");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return rest.length ? `${grouped},${rest.join("").slice(0, 2)}` : grouped;
}

/** "26.000,50" → 2600050 centavos; vazio/inválido → 0. */
function parseBrlToCents(text: string): number {
  const n = Number(text.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

export type AuctionStatusFilter = "all" | "live" | "scheduled" | "finished" | "canceled";

interface AdminAuctionsTabProps {
  auctions: AuctionDto[];
  products: ProductDto[];
  settings?: PlatformSettingsDto | null;
  onRefresh: () => void;
  pageInfo: PageInfo;
  statusFilter: AuctionStatusFilter;
  onPage: (page: number) => void;
  onStatusFilter: (s: AuctionStatusFilter) => void;
}

export function AdminAuctionsTab({
  auctions,
  products,
  settings,
  onRefresh,
  pageInfo,
  statusFilter,
  onPage,
  onStatusFilter,
}: AdminAuctionsTabProps) {
  const [productId, setProductId] = useState(products[0]?.id || "");
  const [timerSeconds, setTimerSeconds] = useState(15);
  const [targetReais, setTargetReais] = useState("");
  const [revenueMultiplier, setRevenueMultiplier] = useState(5);
  const [maxDurationMinutes, setMaxDurationMinutes] = useState("");
  const [maxDurationUnit, setMaxDurationUnit] = useState<"min" | "h" | "d">("h");
  const [openingValue, setOpeningValue] = useState("");
  const [openingUnit, setOpeningUnit] = useState<"min" | "h" | "d">("h");
  const [guardExtensionMinutes, setGuardExtensionMinutes] = useState("10");
  const [guardExtensionUnit, setGuardExtensionUnit] = useState<"min" | "h" | "d">("min");
  const [autoExtendEnabled, setAutoExtendEnabled] = useState(true);
  const [startImmediately, setStartImmediately] = useState(false);
  const [addToQueue, setAddToQueue] = useState(false);
  const [autoRequeue, setAutoRequeue] = useState(false);
  const [queueRefresh, setQueueRefresh] = useState(0);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [auditAuction, setAuditAuction] = useState<AuctionDto | null>(null);
  const [auditBids, setAuditBids] = useState<BidDto[]>([]);
  const [loadingBids, setLoadingBids] = useState(false);
  const [proofUpload, setProofUpload] = useState<{ id: string; pct: number } | null>(null);
  const [influencers, setInfluencers] = useState<AdminInfluencerRow[]>([]);
  const [demoModalAuction, setDemoModalAuction] = useState<AuctionDto | null>(null);
  const [demoUserId, setDemoUserId] = useState("");
  const [demoMinBids, setDemoMinBids] = useState("10");

  useEffect(() => {
    apiFetch<{ influencers: AdminInfluencerRow[] }>("/api/admin/influencers?pageSize=100")
      .then((r) => setInfluencers(r.influencers))
      .catch(() => {});
  }, []);

  const handleToggleBot = async (a: AuctionDto) => {
    const currentlyOn = Boolean(a.adminReserve?.autoExtendEnabled);
    setBusyId(a.id);
    try {
      await apiFetch(`/api/admin/auctions/${a.id}/control`, {
        method: "PATCH",
        body: JSON.stringify({ autoExtendEnabled: !currentlyOn }),
      });
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao alternar bot");
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenDemoModal = (a: AuctionDto) => {
    setDemoModalAuction(a);
    setDemoUserId(a.adminReserve?.demoWinnerUserId || influencers[0]?.userId || "");
    setDemoMinBids(String(a.adminReserve?.demoWinnerMinBids || 10));
  };

  const handleSaveDemoWinner = async (e: FormEvent) => {
    e.preventDefault();
    if (!demoModalAuction) return;
    setBusyId(demoModalAuction.id);
    try {
      await apiFetch(`/api/admin/auctions/${demoModalAuction.id}/control`, {
        method: "PATCH",
        body: JSON.stringify({
          demoWinnerUserId: demoUserId || null,
          demoWinnerMinBids: demoUserId ? Math.max(0, Math.floor(Number(demoMinBids) || 0)) : 0,
        }),
      });
      setDemoModalAuction(null);
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao configurar influenciador");
    } finally {
      setBusyId(null);
    }
  };

  const handleClearDemoWinner = async () => {
    if (!demoModalAuction) return;
    setBusyId(demoModalAuction.id);
    try {
      await apiFetch(`/api/admin/auctions/${demoModalAuction.id}/control`, {
        method: "PATCH",
        body: JSON.stringify({ demoWinnerUserId: null, demoWinnerMinBids: 0 }),
      });
      setDemoModalAuction(null);
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao remover influenciador");
    } finally {
      setBusyId(null);
    }
  };

  const handleFinishNow = async (a: AuctionDto) => {
    if (
      !confirm(
        `Encerrar imediatamente a disputa "${a.product.name}"?\n\n` +
          `O último participante (${a.lastBidderName || "ninguém"}) será registrado como vencedor. ` +
          "Se for influenciador, NÃO consome estoque nem gera envio físico real."
      )
    ) {
      return;
    }
    setBusyId(a.id);
    try {
      await apiFetch(`/api/admin/auctions/${a.id}/finish-now`, { method: "POST" });
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao encerrar disputa");
    } finally {
      setBusyId(null);
    }
  };

  // Vídeo do envio ("Comprovante de Envio"): vai direto para o R2 e aparece na disputa e em Vencedores.
  const handleProofVideo = async (auctionId: string, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setProofUpload({ id: auctionId, pct: 0 });
    try {
      const done = await uploadMedia(file, "auction_proof_video", {
        refId: auctionId,
        onProgress: (pct) => setProofUpload({ id: auctionId, pct }),
      });
      await apiFetch(`/api/admin/auctions/${auctionId}/proof-video`, {
        method: "PUT",
        body: JSON.stringify({ uploadId: done.uploadId }),
      });
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao enviar o vídeo do envio");
    } finally {
      setProofUpload(null);
    }
  };

  const handleOpenBids = async (auction: AuctionDto) => {
    setAuditAuction(auction);
    setAuditBids([]);
    setLoadingBids(true);
    try {
      const res = await apiFetch<{ bids: BidDto[] }>(
        `/api/admin/auctions/${auction.id}/bids`
      );
      setAuditBids(res.bids);
    } finally {
      setLoadingBids(false);
    }
  };

  const handleExportCsv = () => {
    if (!auditAuction || auditBids.length === 0) return;
    const header = "id,data_hora,preco_centavos,preco_brl,origem,carteira,usuario,nome,uf";
    const escape = (v: string | number | undefined) =>
      `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = auditBids.map((b) =>
      [
        b.id,
        b.createdAt,
        b.priceCents,
        formatBrlFromCents(b.priceCents),
        b.source,
        b.tokenBucket || "",
        b.username,
        b.name,
        b.place,
      ]
        .map(escape)
        .join(",")
    );
    const csv = [header, ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `lances-${auditAuction.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Simulação da disputa com os valores do formulário (atualiza enquanto digita).
  const selectedProduct = products.find((p) => p.id === (productId || products[0]?.id));
  const sim = (() => {
    if (!selectedProduct) return null;
    const retail = selectedProduct.retailPriceCents;
    const cost = selectedProduct.costCents ?? 0;
    const prizeRefCents = cost > 0 ? cost : retail;
    const usingRetailFallback = cost <= 0;
    const fixedCents = parseBrlToCents(targetReais);
    const usingFixed = fixedCents > 0;
    const targetCents = usingFixed ? fixedCents : Math.round(retail * revenueMultiplier);
    const bidsNeeded = Math.ceil(targetCents / 100); // 1 lance pago = R$ 1,00, sobe R$ 0,01 o preço
    const finalPriceCents = bidsNeeded; // R$ 0,01 por lance

    // Teto real de comissão entre influenciadores ativos (não soma recarga % + revshare porque o revshare já desconta a comissão paga na recarga)
    const activeInfs = influencers.filter((i) => i.active);
    const maxRepeatBps = Math.max(0, ...activeInfs.map((i) => i.commissionBps || 0));
    const maxRevshareBps = Math.max(0, ...activeInfs.map((i) => i.revshareBps || 0));
    const hasConfiguredInfluencer = activeInfs.some(
      (i) => (i.commissionBps || 0) > 0 || (i.revshareBps || 0) > 0
    );
    const effectiveCommBps = hasConfiguredInfluencer
      ? Math.max(maxRepeatBps, maxRevshareBps)
      : 3000; // fallback conservador de 30% se nenhum influenciador ativo tiver taxa configurada

    const cashFeePct = Math.min(90, Math.max(0, Number(settings?.prize_cash_fee_pct ?? 20)));
    const shippingFeeCents = Math.max(0, Number(settings?.shipping_fee_cents ?? 0));

    const baseGrossCents = targetCents + finalPriceCents;
    const estCommissionCents = Math.round((targetCents * effectiveCommBps) / 10000);

    // Cenário 1: Produto físico (cliente paga arremate + frete configurado, se houver)
    const productGrossCents = baseGrossCents + shippingFeeCents;
    const productPixFeeCents = Math.round(productGrossCents * 0.02); // ~2% taxa gateway PIX
    const netProductCents =
      productGrossCents - prizeRefCents - estCommissionCents - productPixFeeCents;
    const productMarginPct =
      productGrossCents > 0 ? Math.round((netProductCents / productGrossCents) * 100) : 0;

    // Cenário 2: Prêmio em dinheiro via PIX (desconto da taxa configurada sobre preço de loja; sem frete)
    const cashPrizeCents = Math.floor((retail * (100 - cashFeePct)) / 100);
    const cashGrossCents = baseGrossCents;
    const cashPixFeeCents = Math.round(cashGrossCents * 0.02);
    const netCashCents =
      cashGrossCents - cashPrizeCents - estCommissionCents - cashPixFeeCents;
    const cashMarginPct =
      cashGrossCents > 0 ? Math.round((netCashCents / cashGrossCents) * 100) : 0;

    const worstScenario: "product" | "cash" =
      netCashCents < netProductCents ? "cash" : "product";
    const worstNetCents = Math.min(netProductCents, netCashCents);
    const worstMarginPct = worstScenario === "cash" ? cashMarginPct : productMarginPct;
    const worstPrizeCents = Math.max(prizeRefCents, cashPrizeCents);
    const recommendedTargetCents = Math.round(worstPrizeCents * 3);

    const riskLevel: "loss" | "tight" | "healthy" =
      worstNetCents <= 0 || targetCents < worstPrizeCents
        ? "loss"
        : worstMarginPct < 25 || targetCents < worstPrizeCents * 2.5
          ? "tight"
          : "healthy";

    const netPerBidCents = 101 - (100 * effectiveCommBps) / 10000 - 101 * 0.02;
    const breakEvenBids =
      netPerBidCents > 0 ? Math.ceil(worstPrizeCents / netPerBidCents) : bidsNeeded;

    const fmtPct = (bps: number) =>
      (bps / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 });

    return {
      retail,
      cost,
      prizeRefCents,
      usingRetailFallback,
      usingFixed,
      targetCents,
      bidsNeeded,
      finalPriceCents,
      shippingFeeCents,
      cashFeePct,
      cashPrizeCents,
      hasConfiguredInfluencer,
      maxRepeatPctLabel: fmtPct(maxRepeatBps),
      maxRevsharePctLabel: fmtPct(maxRevshareBps),
      effectiveCommPctLabel: fmtPct(effectiveCommBps),
      estCommissionCents,
      productGrossCents,
      productPixFeeCents,
      netProductCents,
      productMarginPct,
      cashGrossCents,
      cashPixFeeCents,
      netCashCents,
      cashMarginPct,
      worstScenario,
      worstNetCents,
      worstMarginPct,
      recommendedTargetCents,
      riskLevel,
      breakEvenBids,
    };
  })();

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const pid = productId || products[0]?.id;
    if (!pid) return;
    setCreating(true);
    try {
      const targetRevenueCents = parseBrlToCents(targetReais);
      const parsedMax = Number(maxDurationMinutes.replace(",", "."));
      const unitSeconds = maxDurationUnit === "d" ? 86400 : maxDurationUnit === "h" ? 3600 : 60;
      const maxDurationSeconds =
        Number.isFinite(parsedMax) && parsedMax > 0
          ? Math.max(60, Math.round(parsedMax * unitSeconds))
          : null;
      const parsedOpening = Number(openingValue.replace(",", "."));
      const openingUnitSeconds = openingUnit === "d" ? 86400 : openingUnit === "h" ? 3600 : 60;
      const openingSeconds =
        Number.isFinite(parsedOpening) && parsedOpening > 0
          ? Math.min(604800, Math.max(60, Math.round(parsedOpening * openingUnitSeconds)))
          : null;
      const parsedGuard = Number(guardExtensionMinutes.replace(",", "."));
      const guardUnitSeconds =
        guardExtensionUnit === "d" ? 86400 : guardExtensionUnit === "h" ? 3600 : 60;
      const guardExtensionSeconds =
        Number.isFinite(parsedGuard) && parsedGuard >= 0
          ? Math.min(604800, Math.max(0, Math.round(parsedGuard * guardUnitSeconds)))
          : 600;

      await apiFetch("/api/admin/auctions", {
        method: "POST",
        body: JSON.stringify({
          productId: pid,
          timerSeconds,
          bidIncrementCents: 1,
          bidCostTokens: 1,
          timeTbd: !startImmediately,
          startImmediately: startImmediately && !addToQueue,
          addToQueue,
          autoRequeue,
          autoExtendEnabled,
          revenueMultiplier,
          targetRevenueCents,
          maxDurationSeconds,
          openingSeconds,
          guardExtensionSeconds,
          autoResetOnFail: true,
        }),
      });
      setCreateModalOpen(false);
      onRefresh();
    } finally {
      setCreating(false);
    }
  };

  const handleQueue = async (id: string, action: "add" | "remove") => {
    setBusyId(id);
    try {
      await apiFetch(`/api/admin/auctions/${id}/queue`, { method: "POST", body: JSON.stringify({ action }) });
      setQueueRefresh((n) => n + 1);
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Não foi possível alterar a fila");
    } finally {
      setBusyId(null);
    }
  };

  const handleRepeat = async (id: string) => {
    setBusyId(id);
    try {
      await apiFetch(`/api/admin/auctions/${id}/repeat`, { method: "POST", body: JSON.stringify({ addToQueue: true }) });
      setQueueRefresh((n) => n + 1);
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Não foi possível subir de novo");
    } finally {
      setBusyId(null);
    }
  };

  const handleStart = async (id: string) => {
    setBusyId(id);
    try {
      await apiFetch(`/api/admin/auctions/${id}/start`, { method: "POST" });
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (id: string) => {
    if (!confirm("Cancelar esta disputa?")) return;
    setBusyId(id);
    try {
      await apiFetch(`/api/admin/auctions/${id}/cancel`, { method: "POST" });
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (a: AuctionDto) => {
    const msg =
      a.status === "live"
        ? ""
        : `Excluir a disputa de "${a.product.name}"?\n\n` +
          (a.bidCount > 0
            ? `Os ${a.bidCount} lances dela também serão apagados (os lances gastos não voltam para ninguém). `
            : "") +
          "Isso não pode ser desfeito.";
    if (!msg || !confirm(msg)) return;
    setBusyId(a.id);
    try {
      await apiFetch(`/api/admin/auctions/${a.id}`, { method: "DELETE" });
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao excluir disputa");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display font-bold text-xl text-ink">
            Disputas ({pageInfo.total})
          </h2>
          <p className="text-xs text-muted">
            Acompanhe fila, metas reais em PIX, bots e vitórias de influenciadores sem rolagem lateral.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateModalOpen(true)}
          className="btn-primary text-xs !py-2.5 !px-4 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Nova disputa
        </button>
      </div>

      {createModalOpen && (
        <ModalPortal onClose={() => setCreateModalOpen(false)}>
          <div className="card w-full max-w-4xl max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 border-b border-line bg-surface">
              <div>
                <h3 className="font-display font-bold text-lg text-ink">Nova disputa</h3>
                <p className="text-xs text-muted">Configure produto, tempo, meta real e regra do robô.</p>
              </div>
              <button
                type="button"
                onClick={() => setCreateModalOpen(false)}
                className="rounded-lg p-1.5 text-muted hover:bg-ice hover:text-ink cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={handleCreate}
              className="p-5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
            >
        <div className="md:col-span-4 space-y-1">
          <label className="text-xs font-bold text-ink">Produto</label>
          <select
            value={productId || products[0]?.id || ""}
            onChange={(e) => setProductId(e.target.value)}
            className="input-field"
          >
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({formatBrlFromCents(p.retailPriceCents)})
              </option>
            ))}
          </select>
        </div>
        <div className="md:col-span-2 space-y-1">
          <label className="text-xs font-bold text-ink">Cronômetro (s)</label>
          <input
            type="number"
            min={5}
            max={120}
            value={timerSeconds}
            onChange={(e) => setTimerSeconds(Number(e.target.value) || 15)}
            className="input-field"
          />
        </div>
        <div className="md:col-span-2 space-y-1">
          <label
            className="text-xs font-bold text-ink"
            title="Valor fixo em R$ de lances manuais reais para liberar o arremate. Se deixar vazio/0, usa o Multiplicador."
          >
            Meta fixa (R$)
          </label>
          <input
            type="text"
            inputMode="decimal"
            placeholder="Vazio = usa o multiplicador"
            value={targetReais}
            onChange={(e) => setTargetReais(maskBrl(e.target.value))}
            className="input-field font-mono"
          />
          {parseBrlToCents(targetReais) > 0 && (
            <p className="text-[10px] text-muted">
              = {(parseBrlToCents(targetReais) / 100).toLocaleString("pt-BR")} lances de R$ 1,00
            </p>
          )}
        </div>
        <div className="md:col-span-2 space-y-1">
          <label
            className="text-xs font-bold text-ink"
            title="Usado quando Meta fixa está vazia ou 0 (ex.: 5x preço de loja)"
          >
            Multiplicador (x)
          </label>
          <input
            type="number"
            min={0}
            max={100}
            step="0.5"
            value={revenueMultiplier}
            onChange={(e) => setRevenueMultiplier(Number(e.target.value) || 0)}
            disabled={parseBrlToCents(targetReais) > 0}
            className="input-field disabled:opacity-40"
          />
          {parseBrlToCents(targetReais) > 0 && (
            <p className="text-[10px] text-muted">Não usado: a meta fixa está preenchida</p>
          )}
        </div>
        <div className="md:col-span-3 space-y-1">
          <label
            className="text-xs font-bold text-ink"
            title="Quanto tempo a disputa fica na loja com a contagem longa antes da reta final. Vazio = já começa na reta final."
          >
            Tempo na loja
          </label>
          <div className="flex gap-1">
            <input
              type="text"
              inputMode="decimal"
              placeholder="Digite (ex.: 2)"
              value={openingValue}
              onChange={(e) => setOpeningValue(e.target.value.replace(/[^\d,.]/g, ""))}
              className="input-field min-w-0"
            />
            <select
              value={openingUnit}
              onChange={(e) => setOpeningUnit(e.target.value as "min" | "h" | "d")}
              className="input-field !w-auto !px-2"
              aria-label="Unidade do tempo na loja"
            >
              <option value="min">min</option>
              <option value="h">horas</option>
              <option value="d">dias</option>
            </select>
          </div>
          {(() => {
            const v = Number(openingValue.replace(",", "."));
            if (!(v > 0)) return <p className="text-[10px] text-muted">Vazio = já começa nos {timerSeconds}s finais</p>;
            const secs = v * (openingUnit === "d" ? 86400 : openingUnit === "h" ? 3600 : 60);
            return secs > 604800 ? (
              <p className="text-[10px] font-bold text-danger">Máximo de 7 dias</p>
            ) : (
              <p className="text-[10px] text-muted">Contagem longa, depois reta final de {timerSeconds}s</p>
            );
          })()}
        </div>
        <div className="md:col-span-3 space-y-1">
          <label
            className="text-xs font-bold text-ink"
            title="Conta a partir do fim do tempo na loja. Se não bater a meta nesse prazo, a rodada recomeça. Vazio = sem limite."
          >
            Prazo da trava
          </label>
          <div className="flex gap-1">
            <input
              type="text"
              inputMode="decimal"
              placeholder="Vazio = sem limite"
              value={maxDurationMinutes}
              onChange={(e) => setMaxDurationMinutes(e.target.value.replace(/[^\d,.]/g, ""))}
              className="input-field min-w-0"
            />
            <select
              value={maxDurationUnit}
              onChange={(e) => setMaxDurationUnit(e.target.value as "min" | "h" | "d")}
              className="input-field !w-auto !px-2"
              aria-label="Unidade do prazo"
            >
              <option value="min">min</option>
              <option value="h">horas</option>
              <option value="d">dias</option>
            </select>
          </div>
          {(() => {
            const v = Number(maxDurationMinutes.replace(",", "."));
            if (!(v > 0)) return <p className="text-[10px] text-muted">Depois do tempo na loja. Vazio = sem limite</p>;
            const secs = v * (maxDurationUnit === "d" ? 86400 : maxDurationUnit === "h" ? 3600 : 60);
            return secs > 604800 ? (
              <p className="text-[10px] font-bold text-danger">Máximo de 7 dias</p>
            ) : (
              <p className="text-[10px] text-muted">
                = {secs >= 86400 ? `${(secs / 86400).toLocaleString("pt-BR")} dia(s)` : `${(secs / 3600).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`}
              </p>
            );
          })()}
        </div>
        <div className="md:col-span-3 space-y-1">
          <label
            className="text-xs font-bold text-ink"
            title="Por quanto tempo os perfis automáticos continuam cobrindo após o último lance real enquanto a meta real (PIX) não for atingida. Máx. 7 dias."
          >
            Janela extra robô
          </label>
          <div className="flex gap-1">
            <input
              type="text"
              inputMode="decimal"
              value={guardExtensionMinutes}
              onChange={(e) => setGuardExtensionMinutes(e.target.value.replace(/[^\d,.]/g, ""))}
              disabled={!autoExtendEnabled}
              className="input-field min-w-0 disabled:opacity-40"
            />
            <select
              value={guardExtensionUnit}
              onChange={(e) => setGuardExtensionUnit(e.target.value as "min" | "h" | "d")}
              disabled={!autoExtendEnabled}
              className="input-field !w-auto !px-2 disabled:opacity-40"
              aria-label="Unidade da janela extra do robô"
            >
              <option value="min">min</option>
              <option value="h">horas</option>
              <option value="d">dias</option>
            </select>
          </div>
          {(() => {
            const v = Number(guardExtensionMinutes.replace(",", "."));
            const secs = Number.isFinite(v) && v >= 0
              ? v * (guardExtensionUnit === "d" ? 86400 : guardExtensionUnit === "h" ? 3600 : 60)
              : 0;
            if (secs > 604800) {
              return <p className="text-[10px] font-bold text-danger">Máximo de 7 dias</p>;
            }
            return (
              <p className="text-[10px] text-muted">
                Máx. 7 dias · desliga na hora ao bater a meta real em PIX
              </p>
            );
          })()}
        </div>
        {sim && (
          <div className="md:col-span-12 grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="rounded-2xl bg-ice p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-extrabold uppercase tracking-wide text-muted">
                  Simulação · {selectedProduct?.name}
                </p>
                <span className="rounded-full bg-surface border border-line px-2 py-0.5 text-[10px] font-bold text-ink">
                  {sim.hasConfiguredInfluencer
                    ? `Teto auto: ${sim.effectiveCommPctLabel}%`
                    : "Teto padrão: 30%"}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div>
                  <p className="text-muted font-semibold">Preço de loja</p>
                  <p className="font-mono font-extrabold text-ink">{formatBrlFromCents(sim.retail)}</p>
                </div>
                <div>
                  <p className="text-muted font-semibold">Custo do produto</p>
                  <p className="font-mono font-extrabold text-ink">
                    {sim.cost > 0 ? formatBrlFromCents(sim.cost) : "não informado"}
                  </p>
                </div>
                <div>
                  <p className="text-muted font-semibold">
                    Meta {sim.usingFixed ? "(fixa)" : `(${revenueMultiplier}x)`}
                  </p>
                  <p className="font-mono font-extrabold text-royal">{formatBrlFromCents(sim.targetCents)}</p>
                </div>
                <div>
                  <p className="text-muted font-semibold">Lances pagos</p>
                  <p className="font-mono font-extrabold text-ink">{sim.bidsNeeded.toLocaleString("pt-BR")}</p>
                </div>
              </div>

              <div className="rounded-xl bg-surface/70 border border-line px-3 py-2 text-[11px] space-y-0.5">
                <p className="font-bold text-ink">
                  Comissão teto:{" "}
                  <span className="font-mono text-amber-700">
                    −{formatBrlFromCents(sim.estCommissionCents)} ({sim.effectiveCommPctLabel}%)
                  </span>
                </p>
                <p className="text-[10px] text-muted">
                  {sim.hasConfiguredInfluencer
                    ? `Influenciadores ativos — Recarga máx. ${sim.maxRepeatPctLabel}% · Revshare máx. ${sim.maxRevsharePctLabel}% → considera o maior (${sim.effectiveCommPctLabel}%), pois o revshare já desconta a comissão da recarga.`
                    : "Nenhum influenciador ativo com taxa > 0%. Usando padrão conservador de 30%."}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div
                  className={`rounded-xl border p-3 space-y-1 bg-surface ${
                    sim.worstScenario === "product" ? "border-amber-500/50" : "border-line"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <p className="font-extrabold text-ink">Se levar o Produto</p>
                    {sim.worstScenario === "product" && (
                      <span className="text-[9px] font-bold uppercase text-amber-700">Pior cenário</span>
                    )}
                  </div>
                  <p className="text-[10px] text-muted">
                    {sim.usingRetailFallback ? "Preço de loja" : "Custo"}:{" "}
                    <span className="font-mono font-semibold text-ink">
                      −{formatBrlFromCents(sim.prizeRefCents)}
                    </span>
                  </p>
                  <p className="text-[10px] text-muted">
                    Arremate:{" "}
                    <span className="font-mono font-semibold text-ink">
                      +{formatBrlFromCents(sim.finalPriceCents)}
                    </span>
                    {sim.shippingFeeCents > 0 && (
                      <>
                        {" "}· Frete:{" "}
                        <span className="font-mono font-semibold text-ink">
                          +{formatBrlFromCents(sim.shippingFeeCents)}
                        </span>
                      </>
                    )}
                  </p>
                  <p className="text-[10px] text-muted">
                    Taxa PIX (~2%):{" "}
                    <span className="font-mono">−{formatBrlFromCents(sim.productPixFeeCents)}</span>
                  </p>
                  <p
                    className={`font-mono font-extrabold text-sm pt-1 border-t border-line ${
                      sim.netProductCents <= 0
                        ? "text-danger"
                        : sim.productMarginPct < 25
                          ? "text-amber-700"
                          : "text-success"
                    }`}
                  >
                    {sim.netProductCents >= 0 ? "+" : ""}
                    {formatBrlFromCents(sim.netProductCents)} ({sim.productMarginPct}%)
                  </p>
                </div>

                <div
                  className={`rounded-xl border p-3 space-y-1 bg-surface ${
                    sim.worstScenario === "cash" ? "border-amber-500/50" : "border-line"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <p className="font-extrabold text-ink">Se escolher Dinheiro (−{sim.cashFeePct}%)</p>
                    {sim.worstScenario === "cash" && (
                      <span className="text-[9px] font-bold uppercase text-amber-700">Pior cenário</span>
                    )}
                  </div>
                  <p className="text-[10px] text-muted">
                    Repasse PIX:{" "}
                    <span className="font-mono font-semibold text-ink">
                      −{formatBrlFromCents(sim.cashPrizeCents)}
                    </span>
                  </p>
                  <p className="text-[10px] text-muted">
                    Arremate:{" "}
                    <span className="font-mono font-semibold text-ink">
                      +{formatBrlFromCents(sim.finalPriceCents)}
                    </span>{" "}
                    · Sem frete
                  </p>
                  <p className="text-[10px] text-muted">
                    Taxa PIX (~2%):{" "}
                    <span className="font-mono">−{formatBrlFromCents(sim.cashPixFeeCents)}</span>
                  </p>
                  <p
                    className={`font-mono font-extrabold text-sm pt-1 border-t border-line ${
                      sim.netCashCents <= 0
                        ? "text-danger"
                        : sim.cashMarginPct < 25
                          ? "text-amber-700"
                          : "text-success"
                    }`}
                  >
                    {sim.netCashCents >= 0 ? "+" : ""}
                    {formatBrlFromCents(sim.netCashCents)} ({sim.cashMarginPct}%)
                  </p>
                </div>
              </div>

              {autoExtendEnabled && sim.riskLevel === "loss" && (
                <div className="rounded-xl border border-danger/30 bg-danger-50 px-3 py-2 text-[11px] font-bold text-danger">
                  Atenção — risco de prejuízo no pior cenário (
                  {sim.worstScenario === "cash" ? "Dinheiro via PIX" : "Produto físico"})!
                  Com teto de {sim.effectiveCommPctLabel}% de comissão + taxa PIX (~2%), esta meta pode dar prejuízo ou empatar.
                  Recomendado: no mínimo <strong>{formatBrlFromCents(sim.recommendedTargetCents)}</strong> (3x o maior prêmio).
                </div>
              )}
              {autoExtendEnabled && sim.riskLevel === "tight" && (
                <div className="rounded-xl border border-warning/30 bg-warning-50 px-3 py-2 text-[11px] font-bold text-amber-700">
                  Margem apertada ({sim.worstMarginPct}%) no pior cenário (
                  {sim.worstScenario === "cash" ? "Dinheiro via PIX" : "Produto físico"}).
                  Com teto de {sim.effectiveCommPctLabel}% de comissão, prefira metas de <strong>3x a 5x</strong> (mínimo recomendado:{" "}
                  <strong>{formatBrlFromCents(sim.recommendedTargetCents)}</strong>).
                </div>
              )}
              {autoExtendEnabled && sim.riskLevel === "healthy" && (
                <div className="rounded-xl border border-success/30 bg-success-50 px-3 py-2 text-[11px] font-bold text-success">
                  Margem saudável ({sim.worstMarginPct}% no pior cenário:{" "}
                  {sim.worstScenario === "cash" ? "Dinheiro via PIX" : "Produto físico"}, com teto de {sim.effectiveCommPctLabel}% de comissão).
                </div>
              )}
              {!autoExtendEnabled && (
                <p className="text-[11px] font-bold text-amber-700">
                  Trava desligada: a meta não vale. Quem der o último lance quando o tempo zerar leva, mesmo que
                  tenham entrado poucos lances (pode dar prejuízo).
                </p>
              )}
              <p className="text-[10px] text-muted">
                Empate estimado no pior cenário: ~<strong>{sim.breakEvenBids.toLocaleString("pt-BR")}</strong> lances pagos.
                Apenas lances <strong>pagos (PIX)</strong> de clientes reais entram na meta (bônus, cortesia e influenciadores ficam fora).
                “Indique e ganhe” paga bônus/pontos e não reduz a margem em R$. Não inclui CPA fixo de 1ª recarga (R$ 10) nem pontos de rodadas expiradas.
              </p>
            </div>

            <details className="self-start rounded-2xl border border-line p-4 text-xs text-ink space-y-3 open:bg-surface">
              <summary className="cursor-pointer font-bold">Como funciona e quando usar cada campo?</summary>

              <div className="rounded-xl bg-ice p-3 space-y-1">
                <p className="font-bold">A disputa anda em 3 fases</p>
                <p>
                  <strong>1. Na loja (Tempo na loja):</strong> o produto aparece com uma contagem longa, ex.: 2:00:00.
                  Quem der lance aqui fica na frente, mas o tempo não muda.
                </p>
                <p>
                  <strong>2. Reta final (Cronômetro):</strong> quando faltam 15 s, cada lance volta o relógio para 15 s.
                  Enquanto houver lances, a disputa continua, mesmo passando das 2 horas.
                </p>
                <p>
                  <strong>3. Fim:</strong> o relógio zera sem ninguém cobrir e o último a dar lance arremata. Com a
                  trava ligada, isso só acontece depois de bater a meta (ou quando os limites abaixo acabarem).
                </p>
              </div>

              <p>
                <strong>Tempo na loja</strong> — quanto tempo a disputa fica online antes da reta final.
                <br />
                <em>Quando usar:</em> sempre que quiser que o produto fique exposto e junte participantes. Ex.: 2 horas
                para uma disputa no mesmo dia, 1 dia para produtos caros. Vazio = começa direto nos 15 s finais (só use
                se já tiver gente esperando).
              </p>
              <p>
                <strong>Cronômetro (s)</strong> — segundos que voltam a cada lance na reta final.
                <br />
                <em>Quando usar:</em> 15 s é o padrão. Menos tempo = mais rápido e mais disputado; mais tempo = dá chance
                para quem está no celular.
              </p>
              <p>
                <strong>Como o lance funciona:</strong> cada lance custa ao cliente <strong>R$ 1,00</strong> (1 lance do
                pacote) e sobe o preço do produto em <strong>R$ 0,01</strong>. Ex.: 26.000 lances = R$ 26.000
                arrecadados e o produto arrematado por ~R$ 260, que o ganhador paga à parte.
              </p>
              <p>
                <strong>Meta fixa (R$) ou Multiplicador</strong> — quanto a disputa precisa arrecadar em lances{" "}
                <strong>pagos (PIX)</strong> de clientes para poder terminar. Lances de bônus e cortesia (ex.: saldo de
                influenciadores) <strong>não</strong> entram na meta e nunca destravam o produto. Use{" "}
                <em>um ou outro</em>: meta fixa = valor exato (ex.: 20.000); multiplicador = preço de loja × número
                (iPhone R$ 8.900 × 2 = R$ 17.800).
                <br />
                <em>Quando usar:</em> meta fixa quando você sabe quanto quer arrecadar; multiplicador para seguir o preço
                do produto. Meta alta = disputa mais longa.
              </p>
              <p>
                <strong>Trava de meta</strong> — se o relógio for zerar antes da meta, um perfil automático do sistema dá
                1 lance e o relógio volta para 15 s. Só age depois que pelo menos 1 cliente deu lance, e nunca cobre a si
                mesmo duas vezes seguidas.
                <br />
                <em>Quando usar:</em> ligada quando o produto não pode sair abaixo da meta. Desligada = a disputa termina
                no primeiro zero, valendo o lance que estiver na frente.
              </p>
              <p>
                <strong>Janela extra robô (min)</strong> — por quantos minutos depois do último lance de cliente a trava
                continua cobrindo. Passou disso sem cliente voltar, ela para e a disputa termina.
                <br />
                <em>Quando usar:</em> 10 min é o padrão. Aumente se o público demora a voltar; 0 = a trava só cobre logo
                após um lance de cliente.
              </p>
              <p>
                <strong>Prazo da trava</strong> — limite total da reta final com a trava ligada, contado a partir do fim
                do tempo na loja. Se passar sem bater a meta, a rodada recomeça: os lances dela são apagados, a disputa
                volta para Agendada e quem deu lances pagos ganha 1 ponto de fidelidade a cada 10 lances (os lances
                gastos não voltam).
                <br />
                <em>Quando usar:</em> quando você prefere recomeçar a entregar abaixo da meta. Ex.: 1 hora. Vazio = sem
                limite (para começar, pode deixar vazio).
              </p>

              <div className="rounded-xl bg-ice p-3 space-y-1">
                <p className="font-bold">Receita rápida</p>
                <p>Tempo na loja 2 h · Cronômetro 15 s · Multiplicador 2 · Trava ligada · Janela 10 min · Prazo vazio ·
                  marque &quot;Iniciar ao vivo&quot;.</p>
              </div>
            </details>
          </div>
        )}

        <label className="md:col-span-5 flex items-center gap-2 text-xs font-bold text-ink py-1 cursor-pointer">
          <input
            type="checkbox"
            checked={autoExtendEnabled}
            onChange={(e) => setAutoExtendEnabled(e.target.checked)}
            className="accent-royal"
          />
          Trava de meta ativa (renova timer até bater a meta real)
        </label>
        <label className="md:col-span-5 flex items-center gap-2 text-xs font-bold text-ink py-1 cursor-pointer">
          <input
            type="checkbox"
            checked={startImmediately && !addToQueue}
            disabled={addToQueue}
            onChange={(e) => setStartImmediately(e.target.checked)}
            className="accent-royal"
          />
          Iniciar ao vivo imediatamente
        </label>
        <label className="md:col-span-5 flex items-center gap-2 text-xs font-bold text-ink py-1 cursor-pointer">
          <input
            type="checkbox"
            checked={addToQueue}
            onChange={(e) => setAddToQueue(e.target.checked)}
            className="accent-royal"
          />
          Colocar na fila automática (entra no ar sozinha quando abrir vaga)
        </label>
        <label className="md:col-span-5 flex items-center gap-2 text-xs font-bold text-ink py-1 cursor-pointer">
          <input
            type="checkbox"
            checked={autoRequeue}
            onChange={(e) => setAutoRequeue(e.target.checked)}
            className="accent-royal"
          />
          Se não bater a meta (ou ninguém arrematar), volta para o fim da fila
        </label>
        <div className="md:col-span-2 flex gap-2 justify-end">
          <button
            type="button"
            onClick={() => setCreateModalOpen(false)}
            className="btn-secondary text-xs !py-2.5 cursor-pointer"
          >
            Fechar
          </button>
          <button
            type="submit"
            disabled={creating || products.length === 0}
            className="btn-primary text-sm !py-2.5 !px-4 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Criar
          </button>
        </div>
      </form>
          </div>
        </ModalPortal>
      )}

      <AdminQueueCard refreshKey={queueRefresh} onChanged={onRefresh} />

      <FilterChips<AuctionStatusFilter>
        value={statusFilter}
        onChange={onStatusFilter}
        options={[
          { key: "all", label: "Todas" },
          { key: "live", label: "Ao vivo" },
          { key: "scheduled", label: "Agendadas" },
          { key: "finished", label: "Encerradas" },
          { key: "canceled", label: "Canceladas" },
        ]}
      />

      <div className="space-y-3">
        {auctions.map((a) => {
          const isOpen = a.status === "live" || a.status === "scheduled";
          const resv = a.adminReserve;
          const pct =
            resv && resv.effectiveTargetCents > 0
              ? Math.round((resv.realRevenueCents / resv.effectiveTargetCents) * 100)
              : 0;
          const hit = Boolean(
            resv && resv.effectiveTargetCents > 0 && resv.realRevenueCents >= resv.effectiveTargetCents
          );
          const surplus = resv ? resv.realRevenueCents - resv.effectiveTargetCents : 0;
          const missingCents = resv ? Math.max(0, resv.effectiveTargetCents - resv.realRevenueCents) : 0;
          const missingBids = Math.ceil(missingCents / 100);
          return (
            <div key={a.id} className="card p-4 space-y-3">
              {/* Faixa superior: dados principais */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-[minmax(240px,1.5fr)_130px_minmax(240px,1.4fr)_160px] gap-4 items-center">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={a.product.images[0] || "/products/iphone-17-pro-max.svg"}
                    alt={a.product.name}
                    className="w-12 h-12 rounded-xl bg-ice p-1 object-contain shrink-0"
                  />
                  <div className="min-w-0 space-y-1">
                    <Link
                      href={`/leilao/${a.id}`}
                      className="block font-display font-bold text-sm text-ink hover:text-royal truncate"
                      title={a.product.name}
                    >
                      {a.product.name}
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                          a.status === "live"
                            ? "bg-danger-50 text-danger"
                            : a.status === "scheduled"
                              ? "bg-warning-50 text-amber-700"
                              : a.status === "finished"
                                ? "bg-success-50 text-success"
                                : "bg-ice text-muted"
                        }`}
                      >
                        {a.status === "live"
                          ? "Ao vivo"
                          : a.status === "scheduled"
                            ? "Agendado"
                            : a.status === "finished"
                              ? "Encerrado"
                              : "Cancelado"}
                      </span>
                      {resv?.queuePosition != null && (
                        <span className="rounded-full bg-royal-50 text-royal px-2 py-0.5 text-[10px] font-bold">
                          Fila #{resv.queuePosition}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <p className="text-[10px] font-bold uppercase text-muted">Preço / Lances</p>
                  <p className="font-mono font-extrabold text-base text-royal tabular-nums">
                    {formatBrlFromCents(a.priceCents)}
                  </p>
                  <p className="text-[11px] text-muted tabular-nums">
                    {a.bidCount.toLocaleString("pt-BR")} lance(s)
                  </p>
                </div>

                <div className="text-xs space-y-1">
                  {resv ? (
                    isOpen ? (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase text-muted">Meta real (PIX)</span>
                          <span className="font-mono font-bold text-ink tabular-nums">
                            {formatBrlFromCents(resv.realRevenueCents)} / {formatBrlFromCents(resv.effectiveTargetCents)}
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-line overflow-hidden">
                          <div
                            className={`h-full transition-all ${hit ? "bg-success" : "bg-royal"}`}
                            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          {hit ? (
                            <span className="rounded-full bg-success-50 text-success px-2 py-0.5 font-extrabold">
                              {surplus > 0
                                ? `Meta ultrapassada · ${pct}% (+${formatBrlFromCents(surplus)})`
                                : "Meta batida · 100%"}
                            </span>
                          ) : (
                            <>
                              <span className="text-muted font-semibold tabular-nums">
                                Faltam {formatBrlFromCents(missingCents)} ({missingBids.toLocaleString("pt-BR")} lances)
                              </span>
                              <span className={resv.autoExtendEnabled ? "text-amber-700 font-bold" : "text-success font-bold"}>
                                · {resv.autoExtendEnabled ? `${pct}% · Trava ON` : "Liberado ✓"}
                              </span>
                            </>
                          )}
                          {resv.demoWinnerUserId && (
                            <span
                              className={`rounded-full px-2 py-0.5 font-bold ${
                                (resv.demoWinnerBidsCount ?? 0) >= (resv.demoWinnerMinBids ?? 0)
                                  ? "bg-success-50 text-success"
                                  : "bg-royal-50 text-royal"
                              }`}
                            >
                              Inf: {resv.demoWinnerName || "Influenciador"} · {resv.demoWinnerBidsCount ?? 0}/{resv.demoWinnerMinBids ?? 0}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-bold uppercase text-muted">Resumo final (PIX)</p>
                        <p className="font-mono font-bold text-ink tabular-nums">
                          Arrecadado: {formatBrlFromCents(resv.realRevenueCents)}
                        </p>
                        <p className="text-[11px] text-muted tabular-nums">
                          Meta: {formatBrlFromCents(resv.effectiveTargetCents)}
                        </p>
                      </div>
                    )
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>

                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase text-muted">
                    {a.status === "finished" ? "Vencedor" : "Líder"}
                  </p>
                  <p className="text-xs font-bold text-ink truncate">
                    {a.status === "finished" ? a.winnerName || "—" : a.lastBidderName || "—"}
                  </p>
                </div>
              </div>

              {/* Faixa inferior: barra de ações organizada sem cortar */}
              <div className="border-t border-line pt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleOpenBids(a)}
                    className="inline-flex items-center gap-1 rounded-lg bg-ice text-ink px-2.5 py-1.5 text-xs font-bold hover:bg-royal-50 hover:text-royal cursor-pointer"
                  >
                    <List className="w-3.5 h-3.5" />
                    Lances ({a.bidCount})
                  </button>
                  {a.status === "scheduled" && (
                    <>
                      <button
                        type="button"
                        disabled={busyId === a.id}
                        onClick={() => handleStart(a.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-success text-white px-3 py-1.5 text-xs font-extrabold hover:bg-emerald-700 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Iniciar agora
                      </button>
                      <button
                        type="button"
                        disabled={busyId === a.id}
                        onClick={() => handleQueue(a.id, resv?.queuePosition != null ? "remove" : "add")}
                        className="inline-flex items-center gap-1 rounded-lg bg-royal-50 text-royal px-2.5 py-1.5 text-xs font-bold hover:bg-royal/20 cursor-pointer"
                      >
                        {resv?.queuePosition != null ? (
                          <>
                            <ListX className="w-3.5 h-3.5" />
                            Tirar da fila
                          </>
                        ) : (
                          <>
                            <ListPlus className="w-3.5 h-3.5" />
                            Pôr na fila
                          </>
                        )}
                      </button>
                    </>
                  )}
                  {isOpen && (
                    <>
                      <button
                        type="button"
                        disabled={busyId === a.id}
                        onClick={() => handleToggleBot(a)}
                        title="Pausar ou reativar o bot imediatamente nesta disputa"
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold cursor-pointer ${
                          resv?.autoExtendEnabled
                            ? "bg-warning-50 text-amber-700 hover:bg-warning/20"
                            : "bg-success-50 text-success hover:bg-success/20"
                        }`}
                      >
                        {resv?.autoExtendEnabled ? (
                          <>
                            <Pause className="w-3.5 h-3.5" />
                            Pausar bot
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5" />
                            Ativar bot
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === a.id}
                        onClick={() => handleOpenDemoModal(a)}
                        title="Programar vitória simulada de influenciador (sem baixar estoque real)"
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold cursor-pointer ${
                          resv?.demoWinnerUserId
                            ? "bg-royal text-white"
                            : "bg-royal-50 text-royal hover:bg-royal/20"
                        }`}
                      >
                        <Megaphone className="w-3.5 h-3.5" />
                        Influenciador
                      </button>
                    </>
                  )}
                  {a.status === "live" && (
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      onClick={() => handleFinishNow(a)}
                      title="Encerra a disputa agora e registra o último lance como vencedor"
                      className="inline-flex items-center gap-1 rounded-lg bg-midnight text-white px-2.5 py-1.5 text-xs font-bold hover:opacity-90 cursor-pointer"
                    >
                      <Flag className="w-3.5 h-3.5" />
                      Encerrar agora
                    </button>
                  )}
                  {a.status === "finished" && a.winnerName && (
                    <label
                      className="inline-flex items-center gap-1 rounded-lg bg-royal-50 text-royal px-2.5 py-1.5 text-xs font-bold hover:bg-royal hover:text-white cursor-pointer"
                      title="Vídeo vertical (9:16) do produto sendo embalado/enviado. MP4 até 300 MB."
                    >
                      <Video className="w-3.5 h-3.5" />
                      {proofUpload?.id === a.id
                        ? `Enviando ${proofUpload.pct}%`
                        : a.proofVideoUrl
                          ? "Trocar vídeo do envio"
                          : "Vídeo do envio"}
                      <input
                        type="file"
                        accept={MEDIA_ACCEPT.video}
                        disabled={proofUpload !== null}
                        onChange={(e) => handleProofVideo(a.id, e)}
                        className="hidden"
                      />
                    </label>
                  )}
                  {!isOpen && (
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      onClick={() => handleRepeat(a.id)}
                      title="Cria uma nova disputa igual e coloca no fim da fila"
                      className="inline-flex items-center gap-1 rounded-lg bg-royal-50 text-royal px-2.5 py-1.5 text-xs font-bold hover:bg-royal/20 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Subir de novo
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 ml-auto">
                  {isOpen && (
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      onClick={() => handleCancel(a.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-danger-50 text-danger px-2.5 py-1.5 text-xs font-bold hover:bg-danger/20 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Cancelar
                    </button>
                  )}
                  {a.status !== "live" && (
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      onClick={() => handleDelete(a)}
                      title="Excluir disputa"
                      className="inline-flex items-center gap-1 rounded-lg bg-danger-50 text-danger px-2.5 py-1.5 text-xs font-bold hover:bg-danger/20 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Excluir
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {auctions.length === 0 && (
          <div className="card px-4 py-10 text-center text-sm text-muted">
            Nenhuma disputa aqui.
          </div>
        )}

        <div className="card overflow-hidden">
          <AdminPager info={pageInfo} onPage={onPage} />
        </div>
      </div>

      {auditAuction && (
        <ModalPortal onClose={() => setAuditAuction(null)}>
          <div className="card w-full max-w-3xl max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-line">
              <div>
                <h3 className="font-display font-bold text-lg text-ink">
                  Auditoria de lances — {auditAuction.product.name}
                </h3>
                <p className="text-xs text-muted">
                  Últimos {auditBids.length} registros (limite 300) · Preço atual:{" "}
                  {formatBrlFromCents(auditAuction.priceCents)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={auditBids.length === 0}
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1 rounded-lg bg-royal-50 text-royal px-3 py-1.5 text-xs font-bold hover:bg-royal-100 disabled:opacity-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Exportar CSV
                </button>
                <button
                  type="button"
                  onClick={() => setAuditAuction(null)}
                  className="rounded-lg p-1.5 text-muted hover:text-ink hover:bg-ice cursor-pointer"
                  aria-label="Fechar"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="overflow-auto flex-1">
              {loadingBids ? (
                <p className="p-8 text-center text-sm text-muted">
                  Carregando lances…
                </p>
              ) : auditBids.length === 0 ? (
                <p className="p-8 text-center text-sm text-muted">
                  Nenhum lance registrado nesta disputa.
                </p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="bg-ice text-left uppercase text-muted sticky top-0">
                    <tr>
                      <th className="px-4 py-2.5 font-bold">#</th>
                      <th className="px-4 py-2.5 font-bold">Horário</th>
                      <th className="px-4 py-2.5 font-bold">Participante</th>
                      <th className="px-4 py-2.5 font-bold">Valor</th>
                      <th className="px-4 py-2.5 font-bold">Origem</th>
                      <th className="px-4 py-2.5 font-bold">Carteira</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {auditBids.map((b) => (
                      <tr key={b.id}>
                        <td className="px-4 py-2 font-mono text-muted">
                          {b.id}
                        </td>
                        <td className="px-4 py-2 font-mono whitespace-nowrap">
                          {new Date(b.createdAt).toLocaleString("pt-BR")}
                        </td>
                        <td className="px-4 py-2">
                          <span className="font-bold text-ink">{b.name}</span>{" "}
                          <span className="text-muted">
                            (@{b.username} · {b.place})
                          </span>
                        </td>
                        <td className="px-4 py-2 font-bold text-royal tabular-nums">
                          {formatBrlFromCents(b.priceCents)}
                        </td>
                        <td className="px-4 py-2 uppercase font-bold">
                          {b.source === "auto" ? (
                            <span className="text-amber-700">Auto</span>
                          ) : (
                            <span className="text-success">Manual</span>
                          )}
                        </td>
                        <td className="px-4 py-2 uppercase text-muted font-semibold">
                          {b.tokenBucket || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </ModalPortal>
      )}

      {demoModalAuction && (
        <ModalPortal onClose={() => setDemoModalAuction(null)}>
          <div className="card w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display font-bold text-lg text-ink flex items-center gap-2">
                  <Megaphone className="w-5 h-5 text-royal" />
                  Vitória de Influenciador
                </h3>
                <p className="text-xs text-muted mt-0.5">
                  {demoModalAuction.product.name} · arrecadação real continua ignorando lances do influenciador.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDemoModalAuction(null)}
                className="rounded-lg p-1.5 text-muted hover:bg-ice hover:text-ink cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveDemoWinner} className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-bold text-ink">Influenciador</span>
                <select
                  value={demoUserId}
                  onChange={(e) => setDemoUserId(e.target.value)}
                  className="input-field"
                >
                  <option value="">— nenhum (desativado) —</option>
                  {influencers.map((inf) => (
                    <option key={inf.userId} value={inf.userId}>
                      {inf.name} ({inf.email})
                    </option>
                  ))}
                </select>
              </label>

              {demoUserId && (
                <label className="block space-y-1">
                  <span className="font-bold text-ink">
                    Quantos lances ele deve dar para o bot liberar a vitória
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={demoMinBids}
                    onChange={(e) => setDemoMinBids(e.target.value)}
                    className="input-field font-mono"
                  />
                  <p className="text-[11px] text-muted">
                    Enquanto ele tiver menos lances que isso, o bot disputa normalmente. Ao atingir o mínimo estando na liderança, o bot para de cobri-lo e deixa o relógio zerar.
                    Se outro jogador real der lance antes da meta financeira, o bot volta a cobrir. A vitória é sempre registrada como manual (sem consumir estoque real).
                  </p>
                </label>
              )}

              <div className="flex items-center justify-between gap-2 pt-2">
                {demoModalAuction.adminReserve?.demoWinnerUserId ? (
                  <button
                    type="button"
                    disabled={busyId === demoModalAuction.id}
                    onClick={handleClearDemoWinner}
                    className="btn-secondary text-xs !py-2 text-danger"
                  >
                    Remover
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setDemoModalAuction(null)}
                    className="btn-secondary text-xs !py-2"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={busyId === demoModalAuction.id}
                    className="btn-primary text-xs !py-2"
                  >
                    Salvar regra
                  </button>
                </div>
              </div>
            </form>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
