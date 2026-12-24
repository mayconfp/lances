"use client";

import type { ProductDto, RebuyHistoryItemDto } from "@lances/shared";
import { Award, CheckCircle2, Coins, ImagePlus, Loader2, XCircle } from "lucide-react";
import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { MEDIA_ACCEPT, uploadMedia } from "@/lib/upload";

const LEDGER_KIND_LABEL: Record<RebuyHistoryItemDto["kind"], string> = {
  rebuy_credit: "Crédito disputa",
  rebuy_spend: "Resgate loja",
  refund: "Estorno",
  manual_adjustment: "Ajuste admin",
  manual_redemption: "Resgate manual",
};

export function AdminUserRecoveryCard({
  userId,
  currentRebuyPoints,
  rebuyHistory,
  onSaved,
}: {
  userId: string;
  currentRebuyPoints: number;
  rebuyHistory: RebuyHistoryItemDto[];
  onSaved: () => void;
}) {
  // Ajuste de pontos
  const [ptMode, setPtMode] = useState<"adjustment" | "redemption">("adjustment");
  const [ptDelta, setPtDelta] = useState("");
  const [ptDesc, setPtDesc] = useState("");
  const [ptBusy, setPtBusy] = useState(false);
  const [ptMsg, setPtMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  // Registro manual de ganho/arremate
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [productMode, setProductMode] = useState<"catalog" | "custom">("catalog");
  const [productId, setProductId] = useState("");
  const [customName, setCustomName] = useState("");
  const [customRetailBrl, setCustomRetailBrl] = useState("");
  const [customImageUrl, setCustomImageUrl] = useState("");
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [source, setSource] = useState<"auction_win" | "rebuy_store">("auction_win");
  const [status, setStatus] = useState<"awaiting_address" | "preparing" | "shipped" | "delivered">("delivered");
  const [finalPriceBrl, setFinalPriceBrl] = useState("");
  const [bidsUsed, setBidsUsed] = useState("");
  const [pointsSpent, setPointsSpent] = useState("");
  const [deductPoints, setDeductPoints] = useState(false);
  const [wonAt, setWonAt] = useState("");
  const [reason, setReason] = useState("");
  const [winBusy, setWinBusy] = useState(false);
  const [winMsg, setWinMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  const loadProducts = () => {
    apiFetch<{ products: ProductDto[] }>("/api/admin/products")
      .then((r) => {
        setProducts(r.products);
        if (r.products.length > 0) setProductId((prev) => prev || r.products[0].id);
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadProducts();
  }, []);

  const handleCustomPhoto = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setWinMsg(null);
    try {
      setUploadPct(0);
      const done = await uploadMedia(file, "product_image", { onProgress: setUploadPct });
      if (done.publicUrl) setCustomImageUrl(done.publicUrl);
    } catch (err) {
      setWinMsg({ type: "error", text: err instanceof Error ? err.message : "Erro ao enviar foto" });
    } finally {
      setUploadPct(null);
    }
  };

  const handleAdjustPoints = async (e: FormEvent) => {
    e.preventDefault();
    const rawDelta = Math.trunc(Number(ptDelta));
    if (!Number.isFinite(rawDelta) || rawDelta === 0) {
      setPtMsg({ type: "error", text: "Informe um número inteiro diferente de zero." });
      return;
    }
    const delta = ptMode === "redemption" && rawDelta > 0 ? -rawDelta : rawDelta;
    setPtBusy(true);
    setPtMsg(null);
    try {
      await apiFetch(`/api/admin/users/${userId}/rebuy-points`, {
        method: "POST",
        body: JSON.stringify({
          delta,
          description: ptDesc.trim(),
          mode: ptMode,
        }),
      });
      setPtMsg({ type: "ok", text: "Pontos atualizados e registrados na auditoria." });
      setPtDelta("");
      setPtDesc("");
      onSaved();
    } catch (err) {
      setPtMsg({ type: "error", text: err instanceof Error ? err.message : "Erro ao ajustar pontos" });
    } finally {
      setPtBusy(false);
    }
  };

  const handleRecordWin = async (e: FormEvent) => {
    e.preventDefault();
    if (productMode === "catalog" && !productId) {
      setWinMsg({ type: "error", text: "Selecione um produto." });
      return;
    }
    const customRetailCents = customRetailBrl.trim()
      ? Math.round(Number(customRetailBrl.replace(",", ".")) * 100)
      : 0;
    if (productMode === "custom") {
      if (customName.trim().length < 2) {
        setWinMsg({ type: "error", text: "Informe o nome do produto." });
        return;
      }
      if (!Number.isFinite(customRetailCents) || customRetailCents < 100) {
        setWinMsg({ type: "error", text: "Informe o valor de loja (mínimo R$ 1,00)." });
        return;
      }
    }
    setWinBusy(true);
    setWinMsg(null);
    try {
      const priceNum = finalPriceBrl.trim()
        ? Math.round(Number(finalPriceBrl.replace(",", ".")) * 100)
        : null;
      const payload = {
        ...(productMode === "custom"
          ? {
              customProduct: {
                name: customName.trim(),
                retailPriceCents: customRetailCents,
                imageUrl: customImageUrl.trim(),
              },
            }
          : { productId }),
        source,
        status,
        finalPriceCents: priceNum !== null && Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : null,
        bidsUsed: bidsUsed.trim() ? Math.max(0, Math.trunc(Number(bidsUsed))) : null,
        pointsSpent: pointsSpent.trim() ? Math.max(0, Math.trunc(Number(pointsSpent))) : null,
        deductPoints: source === "rebuy_store" ? deductPoints : false,
        wonAt: wonAt.trim() ? new Date(wonAt).toISOString() : null,
        reason: reason.trim(),
      };
      await apiFetch(`/api/admin/users/${userId}/manual-wins`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setWinMsg({
        type: "ok",
        text: "Ganho manual registrado no histórico e em auditoria (sem afetar faturamento ou revshare).",
      });
      setCustomName("");
      setCustomRetailBrl("");
      setCustomImageUrl("");
      setFinalPriceBrl("");
      setBidsUsed("");
      setPointsSpent("");
      setDeductPoints(false);
      setWonAt("");
      setReason("");
      if (productMode === "custom") loadProducts();
      onSaved();
    } catch (err) {
      setWinMsg({ type: "error", text: err instanceof Error ? err.message : "Erro ao registrar ganho" });
    } finally {
      setWinBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Bloco 1: Pontos de recompra */}
      <section className="card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-display font-bold text-ink flex items-center gap-2 text-sm">
            <Coins className="w-4 h-4 text-royal" />
            Ajustar pontos de recompra
          </h4>
          <span className="rounded-full bg-ice px-2.5 py-0.5 text-xs font-bold text-ink tabular-nums">
            Saldo atual: {currentRebuyPoints.toLocaleString("pt-BR")} pts
          </span>
        </div>

        <form onSubmit={handleAdjustPoints} className="space-y-2.5 text-xs">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setPtMode("adjustment")}
              className={`rounded-lg px-2.5 py-1 font-bold cursor-pointer ${
                ptMode === "adjustment" ? "bg-midnight text-white" : "bg-ice text-muted"
              }`}
            >
              Ajuste (+ ou −)
            </button>
            <button
              type="button"
              onClick={() => setPtMode("redemption")}
              className={`rounded-lg px-2.5 py-1 font-bold cursor-pointer ${
                ptMode === "redemption" ? "bg-midnight text-white" : "bg-ice text-muted"
              }`}
            >
              Resgate manual (desconta pts)
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr_auto] gap-2">
            <input
              type="number"
              required
              value={ptDelta}
              onChange={(e) => setPtDelta(e.target.value)}
              placeholder={ptMode === "redemption" ? "-100" : "+200 ou -50"}
              className="input-field !py-1.5 text-xs"
            />
            <input
              type="text"
              required
              minLength={3}
              value={ptDesc}
              onChange={(e) => setPtDesc(e.target.value)}
              placeholder={
                ptMode === "redemption"
                  ? "Ex.: Resgate manual de fone Bluetooth"
                  : "Motivo obrigatório para auditoria"
              }
              className="input-field !py-1.5 text-xs"
            />
            <button type="submit" disabled={ptBusy} className="btn-primary text-xs !py-1.5 !px-3 cursor-pointer">
              {ptBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Salvar"}
            </button>
          </div>
          {ptMsg && (
            <p className={`flex items-center gap-1 font-bold ${ptMsg.type === "ok" ? "text-success" : "text-danger"}`}>
              {ptMsg.type === "ok" ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              {ptMsg.text}
            </p>
          )}
        </form>

        {rebuyHistory.length > 0 && (
          <div className="border-t border-line pt-2 max-h-40 overflow-y-auto">
            <table className="w-full text-[11px]">
              <thead className="text-left text-muted uppercase">
                <tr>
                  <th className="py-1 font-bold">Tipo</th>
                  <th className="py-1 font-bold">Descrição</th>
                  <th className="py-1 font-bold text-right">Delta</th>
                  <th className="py-1 font-bold text-right">Saldo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rebuyHistory.slice(0, 10).map((h) => (
                  <tr key={h.id}>
                    <td className="py-1 whitespace-nowrap text-muted">{LEDGER_KIND_LABEL[h.kind] ?? h.kind}</td>
                    <td className="py-1 pr-2 text-ink truncate max-w-[240px]">{h.description}</td>
                    <td className={`py-1 text-right font-mono font-bold ${h.pointsDelta >= 0 ? "text-success" : "text-danger"}`}>
                      {h.pointsDelta >= 0 ? `+${h.pointsDelta}` : h.pointsDelta}
                    </td>
                    <td className="py-1 text-right font-mono text-muted">{h.balanceAfter}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Bloco 2: Registrar produto ganho / arremate manual */}
      <section className="card p-4 space-y-3">
        <div>
          <h4 className="font-display font-bold text-ink flex items-center gap-2 text-sm">
            <Award className="w-4 h-4 text-royal" />
            Registrar produto ganho / arremate manual
          </h4>
          <p className="text-[11px] text-muted">
            Para migração de conta perdida ou histórico anterior. Não cria cobrança nem distorce cálculos de faturamento ou revshare.
          </p>
        </div>

        <form onSubmit={handleRecordWin} className="space-y-2.5 text-xs">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setProductMode("catalog")}
              className={`rounded-lg px-2.5 py-1 font-bold cursor-pointer ${
                productMode === "catalog" ? "bg-midnight text-white" : "bg-ice text-muted"
              }`}
            >
              Catálogo existente
            </button>
            <button
              type="button"
              onClick={() => setProductMode("custom")}
              className={`rounded-lg px-2.5 py-1 font-bold cursor-pointer ${
                productMode === "custom" ? "bg-midnight text-white" : "bg-ice text-muted"
              }`}
            >
              + Novo produto (foto e nome)
            </button>
          </div>

          {productMode === "custom" && (
            <div className="rounded-xl border border-line bg-ice/50 p-3 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px] gap-2">
                <label className="space-y-0.5">
                  <span className="font-bold text-muted">Nome do produto *</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="Ex.: PlayStation 5 Slim"
                    className="input-field !py-1.5 text-xs"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="font-bold text-muted">Valor de loja (R$) *</span>
                  <input
                    type="text"
                    required
                    value={customRetailBrl}
                    onChange={(e) => setCustomRetailBrl(e.target.value)}
                    placeholder="ex.: 3899,00"
                    className="input-field !py-1.5 text-xs"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="btn-secondary !py-1.5 !px-3 text-xs cursor-pointer shrink-0">
                  <ImagePlus className="w-3.5 h-3.5" />
                  {uploadPct !== null ? `Enviando ${uploadPct}%` : "Enviar foto"}
                  <input
                    type="file"
                    accept={MEDIA_ACCEPT.image}
                    className="hidden"
                    disabled={uploadPct !== null}
                    onChange={handleCustomPhoto}
                  />
                </label>
                <input
                  type="text"
                  value={customImageUrl}
                  onChange={(e) => setCustomImageUrl(e.target.value)}
                  placeholder="Ou cole uma URL https:// da foto (opcional)"
                  className="input-field !py-1.5 text-xs flex-1 min-w-[180px]"
                />
                {customImageUrl && (
                  <img
                    src={customImageUrl}
                    alt="Prévia"
                    className="w-9 h-9 rounded-lg object-contain bg-surface border border-line p-0.5"
                  />
                )}
              </div>
              <p className="text-[10px] text-muted">
                O produto é salvo com estoque 0 e desativado (não aparece na loja pública nem em disputas).
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
            {productMode === "catalog" && (
              <label className="space-y-0.5">
                <span className="font-bold text-muted">Produto *</span>
                <select
                  required
                  value={productId}
                  onChange={(e) => setProductId(e.target.value)}
                  className="input-field !py-1.5 text-xs"
                >
                  {products.length === 0 && <option value="">Carregando…</option>}
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="space-y-0.5">
              <span className="font-bold text-muted">Origem *</span>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value as "auction_win" | "rebuy_store")}
                className="input-field !py-1.5 text-xs"
              >
                <option value="auction_win">Arremate em disputa</option>
                <option value="rebuy_store">Loja de recompra (pontos)</option>
              </select>
            </label>
            <label className="space-y-0.5">
              <span className="font-bold text-muted">Status</span>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as typeof status)}
                className="input-field !py-1.5 text-xs"
              >
                <option value="delivered">Entregue</option>
                <option value="shipped">Enviado</option>
                <option value="preparing">Preparando</option>
                <option value="awaiting_address">Falta endereço</option>
              </select>
            </label>
            <label className="space-y-0.5">
              <span className="font-bold text-muted">Valor arremate (R$, opc.)</span>
              <input
                type="text"
                value={finalPriceBrl}
                onChange={(e) => setFinalPriceBrl(e.target.value)}
                placeholder="ex.: 1,25"
                className="input-field !py-1.5 text-xs"
              />
            </label>
            <label className="space-y-0.5">
              <span className="font-bold text-muted">Lances usados (opc.)</span>
              <input
                type="number"
                min={0}
                value={bidsUsed}
                onChange={(e) => setBidsUsed(e.target.value)}
                placeholder="ex.: 45"
                className="input-field !py-1.5 text-xs"
              />
            </label>
            <label className="space-y-0.5">
              <span className="font-bold text-muted">Pontos gastos (opc.)</span>
              <input
                type="number"
                min={0}
                value={pointsSpent}
                onChange={(e) => setPointsSpent(e.target.value)}
                placeholder="ex.: 500"
                className="input-field !py-1.5 text-xs"
              />
            </label>
            <label className="space-y-0.5">
              <span className="font-bold text-muted">Data do ocorrido (opc.)</span>
              <input
                type="date"
                value={wonAt}
                onChange={(e) => setWonAt(e.target.value)}
                className="input-field !py-1.5 text-xs"
              />
            </label>
            <label className="space-y-0.5 sm:col-span-2">
              <span className="font-bold text-muted">Motivo / observação de auditoria *</span>
              <input
                type="text"
                required
                minLength={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Ex.: Recuperação de conta antiga perdida pelo usuário"
                className="input-field !py-1.5 text-xs"
              />
            </label>
          </div>

          {source === "rebuy_store" && Number(pointsSpent) > 0 && (
            <label className="inline-flex items-center gap-2 text-xs text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={deductPoints}
                onChange={(e) => setDeductPoints(e.target.checked)}
              />
              Descontar {pointsSpent} pontos do saldo atual do usuário
            </label>
          )}

          <div className="flex items-center justify-between gap-2">
            {winMsg ? (
              <p className={`flex items-center gap-1 font-bold ${winMsg.type === "ok" ? "text-success" : "text-danger"}`}>
                {winMsg.type === "ok" ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                {winMsg.text}
              </p>
            ) : (
              <span />
            )}
            <button type="submit" disabled={winBusy} className="btn-primary text-xs !py-1.5 !px-3.5 cursor-pointer shrink-0">
              {winBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Registrar ganho"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
