"use client";

import { Handshake } from "lucide-react";
import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";

export interface UserAffiliateInfo {
  code: string;
  active: boolean;
  purchaseMode: string;
  commissionBps: number;
  firstPurchaseBps: number;
  cpaCents?: number;
  revshareBps: number;
  isManager: boolean;
}

type Mode = "percent" | "cpa" | "none";

const pct = (bps: number) => String(bps / 100);
const toBps = (v: string) => Math.max(0, Math.round(Number(v.replace(",", ".")) * 100) || 0);
const reais = (cents: number) => String(cents / 100).replace(".", ",");
const brl = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Na ficha do usuário: transformar em afiliado ou ajustar o que ele ganha. */
export function AdminUserAffiliateCard({
  email,
  username,
  affiliate,
  onSaved,
}: {
  email: string;
  username: string;
  affiliate: UserAffiliateInfo | null;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState(affiliate?.code ?? username.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32));
  const [mode, setMode] = useState<Mode>((affiliate?.purchaseMode as Mode) ?? "percent");
  const [purchasePct, setPurchasePct] = useState(pct(affiliate?.commissionBps ?? 1000));
  const [firstPct, setFirstPct] = useState(pct(affiliate?.firstPurchaseBps ?? 1500));
  const [revsharePct, setRevsharePct] = useState(pct(affiliate?.revshareBps ?? 0));
  const [cpaReais, setCpaReais] = useState(reais(affiliate?.cpaCents ?? 1000));
  const [isManager, setIsManager] = useState(affiliate?.isManager ?? false);
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch("/api/admin/affiliates", {
        method: "POST",
        body: JSON.stringify({
          email,
          code,
          purchaseMode: mode,
          commissionBps: toBps(purchasePct),
          firstPurchaseBps: toBps(firstPct),
          revshareBps: toBps(revsharePct),
          cpaCents: toBps(cpaReais),
          isManager,
        }),
      });
      setOpen(false);
      onSaved();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao salvar afiliado");
    } finally {
      setSaving(false);
    }
  };

  const modeLabel: Record<string, string> = {
    percent: "% de cada recarga",
    cpa: "valor fixo na 1ª recarga (CPA)",
    none: "nada por recarga",
  };

  return (
    <section className="space-y-2">
      <h4 className="font-display font-bold text-ink flex items-center gap-2">
        <Handshake className="w-4 h-4 text-royal" />
        Afiliado
      </h4>
      <div className="card p-4 space-y-3 text-sm">
        {affiliate ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-ink">
              Código <strong className="font-mono">{affiliate.code}</strong>
              {!affiliate.active && <span className="text-danger font-bold"> (inativo)</span>} · ganha{" "}
              <strong>{modeLabel[affiliate.purchaseMode] ?? affiliate.purchaseMode}</strong>
              {affiliate.purchaseMode === "percent" &&
                ` (${pct(affiliate.firstPurchaseBps)}% na 1ª, ${pct(affiliate.commissionBps)}% nas seguintes)`}
              {affiliate.purchaseMode === "cpa" &&
                ` (${brl(affiliate.cpaCents ?? 1000)} na 1ª${affiliate.commissionBps > 0 ? `, ${pct(affiliate.commissionBps)}% nas seguintes` : ""})`}
              {affiliate.revshareBps > 0 && ` + revshare ${pct(affiliate.revshareBps)}%`}
              {affiliate.isManager && " · gerente"}
            </p>
            {!open && (
              <button type="button" onClick={() => setOpen(true)} className="btn-secondary !py-1.5 !px-3 text-xs">
                Ajustar
              </button>
            )}
          </div>
        ) : (
          !open && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-muted text-xs">
                Esta pessoa não é afiliada. Como afiliada, ela ganha comissão quando quem ela indicar comprar lances.
              </p>
              <button type="button" onClick={() => setOpen(true)} className="btn-primary !py-1.5 !px-3 text-xs">
                Tornar afiliado
              </button>
            </div>
          )
        )}

        {open && (
          <form onSubmit={submit} className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <div>
              <label className="text-xs font-bold text-ink">Código do link</label>
              <input value={code} onChange={(e) => setCode(e.target.value)} className="input-field mt-1 font-mono" />
            </div>
            <div className="md:col-span-2">
              <label className="text-xs font-bold text-ink">Como ganha por recarga</label>
              <select value={mode} onChange={(e) => setMode(e.target.value as Mode)} className="input-field mt-1">
                <option value="percent">% do valor pago</option>
                <option value="cpa">Valor fixo na 1ª recarga do indicado (CPA)</option>
                <option value="none">Nada por recarga (só revshare)</option>
              </select>
            </div>
            {mode === "percent" && (
              <div>
                <label className="text-xs font-bold text-ink">% na 1ª recarga</label>
                <input value={firstPct} onChange={(e) => setFirstPct(e.target.value)} inputMode="decimal" className="input-field mt-1" />
              </div>
            )}
            {mode === "cpa" && (
              <div>
                <label className="text-xs font-bold text-ink">Valor do CPA na 1ª recarga (R$)</label>
                <input value={cpaReais} onChange={(e) => setCpaReais(e.target.value)} inputMode="decimal" className="input-field mt-1" />
              </div>
            )}
            {(mode === "percent" || mode === "cpa") && (
              <div>
                <label className="text-xs font-bold text-ink">% nas recargas seguintes</label>
                <input value={purchasePct} onChange={(e) => setPurchasePct(e.target.value)} inputMode="decimal" className="input-field mt-1" />
              </div>
            )}
            <div>
              <label className="text-xs font-bold text-ink">% revshare (0 = desligado; máx. = teto de Configurações)</label>
              <input value={revsharePct} onChange={(e) => setRevsharePct(e.target.value)} inputMode="decimal" className="input-field mt-1" />
            </div>
            <label className="flex items-center gap-2 text-xs font-bold text-ink">
              <input type="checkbox" checked={isManager} onChange={(e) => setIsManager(e.target.checked)} />
              Gerente (pode cadastrar subafiliados)
            </label>
            <div className="flex gap-2 md:col-span-2 justify-end">
              <button type="button" onClick={() => setOpen(false)} className="btn-secondary text-xs !py-2">
                Cancelar
              </button>
              <button type="submit" disabled={saving} className="btn-primary text-xs !py-2">
                {saving ? "Salvando…" : affiliate ? "Salvar afiliado" : "Tornar afiliado"}
              </button>
            </div>
            <p className="md:col-span-3 text-[11px] text-muted">
              As travas de recarga mínima e teto em % (Config &amp; Aparência) valem para todo afiliado. O vínculo de
              quem ele indicar vale só daqui para frente.
            </p>
          </form>
        )}
      </div>
    </section>
  );
}
