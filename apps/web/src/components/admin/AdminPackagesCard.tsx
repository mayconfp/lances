"use client";

import { formatBrlFromCents, type AdminPackageDto } from "@lances/shared";
import { Loader2, Pencil, Plus, Sparkles, Trash2, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { InfoTip } from "./InfoTip";

interface PackageFormDraft {
  name: string;
  priceReais: string;
  paidTokens: string;
  bonusTokens: string;
  highlight: boolean;
  referralBonusTokens: string;
  referralRebuyPoints: string;
}

function centsToInputReais(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

function parseReaisToCents(raw: string): number {
  const cleaned = raw.replace(/[R$\s]/gi, "").trim();
  if (!cleaned) return 0;
  let normalized = cleaned;
  if (cleaned.includes(",")) {
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, "");
  }
  const n = Number(normalized);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100);
}

export function AdminPackagesCard({
  packages,
  onSaved,
}: {
  packages: AdminPackageDto[];
  onSaved: () => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AdminPackageDto | null>(null);
  const [draft, setDraft] = useState<PackageFormDraft>({
    name: "",
    priceReais: "20,00",
    paidTokens: "20",
    bonusTokens: "0",
    highlight: false,
    referralBonusTokens: "5",
    referralRebuyPoints: "0",
  });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const openCreate = () => {
    setEditing(null);
    setDraft({
      name: "",
      priceReais: "20,00",
      paidTokens: "20",
      bonusTokens: "0",
      highlight: false,
      referralBonusTokens: "5",
      referralRebuyPoints: "0",
    });
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (pkg: AdminPackageDto) => {
    setEditing(pkg);
    setDraft({
      name: pkg.name,
      priceReais: centsToInputReais(pkg.priceCents),
      paidTokens: String(pkg.paidTokens),
      bonusTokens: String(pkg.bonusTokens),
      highlight: pkg.highlight,
      referralBonusTokens: String(pkg.referralBonusTokens ?? 0),
      referralRebuyPoints: String(pkg.referralRebuyPoints ?? 0),
    });
    setFormError(null);
    setModalOpen(true);
  };

  const closeModal = () => {
    if (submitting) return;
    setModalOpen(false);
    setEditing(null);
    setFormError(null);
  };

  const toggleActive = async (pkg: AdminPackageDto) => {
    setBusyId(pkg.id);
    try {
      await apiFetch(`/api/admin/packages/${pkg.id}`, {
        method: "PATCH",
        body: JSON.stringify({ active: !pkg.active }),
      });
      onSaved();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao alterar pacote");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (pkg: AdminPackageDto) => {
    if (
      !confirm(
        `Excluir o pacote "${pkg.name}" (${formatBrlFromCents(pkg.priceCents)})?\n\n` +
          "Se ninguém comprou, ele é apagado. Se já foi comprado, sai da loja e do painel, mas as compras antigas continuam no histórico."
      )
    ) {
      return;
    }
    setBusyId(pkg.id);
    try {
      await apiFetch(`/api/admin/packages/${pkg.id}`, { method: "DELETE" });
      onSaved();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao excluir pacote");
    } finally {
      setBusyId(null);
    }
  };

  const previewPriceCents = parseReaisToCents(draft.priceReais);
  const previewPaid = Math.max(0, Math.floor(Number(draft.paidTokens) || 0));
  const previewBonus = Math.max(0, Math.floor(Number(draft.bonusTokens) || 0));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const name = draft.name.trim();
    if (name.length < 2) {
      setFormError("Informe um nome com pelo menos 2 caracteres.");
      return;
    }
    if (previewPriceCents < 300) {
      setFormError("O valor mínimo do pacote é R$ 3,00 (exigência do PIX).");
      return;
    }
    if (previewPaid < 1) {
      setFormError("Informe pelo menos 1 lance pago.");
      return;
    }
    if (previewPaid * 100 > previewPriceCents) {
      setFormError(
        "Lances pagos não podem exceder o valor em R$ do pacote (coloque extras em Lances bônus)."
      );
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const payload = {
        name,
        priceCents: previewPriceCents,
        paidTokens: previewPaid,
        bonusTokens: previewBonus,
        highlight: draft.highlight,
        referralBonusTokens: Math.max(0, Math.floor(Number(draft.referralBonusTokens) || 0)),
        referralRebuyPoints: Math.max(0, Math.floor(Number(draft.referralRebuyPoints) || 0)),
      };
      if (editing) {
        await apiFetch(`/api/admin/packages/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch("/api/admin/packages", {
          method: "POST",
          body: JSON.stringify({ ...payload, active: true }),
        });
      }
      setModalOpen(false);
      setEditing(null);
      onSaved();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Erro ao salvar pacote");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="card p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display font-bold text-lg text-ink">
          Pacotes ({packages.length})
        </h3>
        <button
          type="button"
          onClick={openCreate}
          className="btn-primary text-xs !py-2 !px-3.5"
        >
          <Plus className="w-3.5 h-3.5" />
          Novo pacote
        </button>
      </div>

      <div className="rounded-xl border border-royal/20 bg-royal-50 p-3 text-xs text-ink space-y-1">
        <p>
          <strong>Regra CPA de afiliados ativa:</strong> afiliados em modo <strong>CPA</strong> recebem{" "}
          <strong>R$ 10,00 fixos garantidos apenas na 1ª recarga paga</strong> do indicado em qualquer pacote
          abaixo (inclusive no de R$ 20,00), e a partir da 2ª recarga passam a ganhar exclusivamente pelo{" "}
          <strong>% de Revshare</strong> configurado na aba Afiliados.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {packages.map((pkg) => {
          const isBusy = busyId === pkg.id;
          return (
            <div
              key={pkg.id}
              className={`rounded-xl bg-ice p-3.5 text-xs space-y-1.5 border ${
                pkg.highlight ? "border-royal/50 ring-1 ring-royal/30" : "border-transparent"
              } ${pkg.active ? "" : "opacity-70"}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <p className="font-display font-bold text-sm text-ink">{pkg.name}</p>
                  {pkg.highlight && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-royal text-white px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider">
                      <Sparkles className="w-2.5 h-2.5" />
                      Mais escolhido
                    </span>
                  )}
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0 ${
                    pkg.active
                      ? "bg-success-50 text-success"
                      : "bg-surface text-muted border border-line"
                  }`}
                >
                  {pkg.active ? "Na loja" : "Fora da loja"}
                </span>
              </div>

              <p className="font-mono font-extrabold text-base text-royal tabular-nums pt-0.5">
                {formatBrlFromCents(pkg.priceCents)}
              </p>
              <p className="text-muted">
                {pkg.paidTokens} pagos ·{" "}
                <strong className={pkg.bonusTokens > 0 ? "text-success" : "text-muted font-normal"}>
                  {pkg.bonusTokens > 0 ? `+${pkg.bonusTokens} lances extras` : "sem lances extras"}
                </strong>
              </p>
              <p className="text-[11px] font-semibold text-ink">
                Total creditado: <span className="font-mono text-royal">{pkg.totalTokens}</span> lances
              </p>
              <p className="text-[10px] text-muted">
                Indique e ganhe (1ª rec.):{" "}
                <strong className="text-royal">+{pkg.referralBonusTokens ?? 0} lances</strong>
                {(pkg.referralRebuyPoints ?? 0) > 0 && (
                  <>
                    {" "}· <strong className="text-success">+{pkg.referralRebuyPoints} pts</strong>
                  </>
                )}
              </p>

              <div className="flex items-center gap-1.5 pt-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => openEdit(pkg)}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-surface border border-line px-2.5 py-1.5 text-[11px] font-bold text-royal hover:bg-royal-50 cursor-pointer"
                >
                  <Pencil className="w-3 h-3" />
                  Editar
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => toggleActive(pkg)}
                  className="flex-1 rounded-lg bg-surface border border-line px-2 py-1.5 text-[11px] font-bold text-ink hover:bg-royal-50 cursor-pointer"
                >
                  {pkg.active ? "Tirar da loja" : "Pôr na loja"}
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => remove(pkg)}
                  title="Excluir pacote"
                  className="rounded-lg bg-danger-50 text-danger px-2 py-1.5 hover:bg-danger/20 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={closeModal}
        >
          <div
            className="card w-full max-w-md p-6 space-y-4 shadow-lift max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h4 className="font-display font-bold text-lg text-ink">
                  {editing ? `Editar pacote · ${editing.name}` : "Novo pacote de lances"}
                </h4>
                <p className="text-xs text-muted">
                  Toque no <span className="font-bold">ⓘ</span> de cada campo para ver o que ele faz e um exemplo.
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="rounded-lg p-1.5 text-muted hover:bg-ice hover:text-ink cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div>
                <label className="text-xs font-bold text-ink inline-flex items-center gap-1">
                  Nome do pacote
                  <InfoTip title="Nome do pacote">
                    <p>É só o nome que o cliente vê na página de fichas.</p>
                    <p><b>Exemplo:</b> &ldquo;Básico&rdquo;, &ldquo;Popular&rdquo;, &ldquo;VIP&rdquo;.</p>
                  </InfoTip>
                </label>
                <input
                  type="text"
                  required
                  maxLength={60}
                  placeholder="Ex.: Inicial, Popular, VIP 500"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="input-field mt-1"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-bold text-ink inline-flex items-center gap-1">
                    Preço (R$)
                    <InfoTip title="Preço (R$)">
                      <p>Quanto o cliente paga no PIX por este pacote.</p>
                      <p>Mínimo <b>R$ 3,00</b> (limite da Veno).</p>
                      <p><b>Exemplo:</b> a Ana quer gastar pouco para conhecer o site. Ela escolhe o pacote de <b>20,00</b> e paga R$ 20 no PIX.</p>
                    </InfoTip>
                  </label>
                  <input
                    type="text"
                    required
                    inputMode="decimal"
                    placeholder="Ex.: 20,00 ou 500"
                    value={draft.priceReais}
                    onChange={(e) => setDraft({ ...draft, priceReais: e.target.value })}
                    className="input-field mt-1 font-mono"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-ink inline-flex items-center gap-1">
                    Lances pagos
                    <InfoTip title="Lances pagos">
                      <p>Os lances que o cliente está comprando com o dinheiro.</p>
                      <p><b>Regra:</b> cada lance pago vale até R$ 1,00. Então não pode passar do preço: no pacote de R$ 20, no máximo 20.</p>
                      <p>Só lance pago conta para a <b>meta</b> do leilão e gera <b>pontos de recompra</b> (1 ponto a cada 10 lances quando a rodada termina sem bater a meta).</p>
                      <p><b>Exemplo:</b> o Bruno paga R$ 20 no pacote Básico. Coloque <b>20</b> aqui: ele recebe 20 lances, R$ 1,00 cada.</p>
                      <p><b>Dica:</b> na dúvida, use o mesmo número do preço.</p>
                      <p><b>Não faça:</b> 1 pago + 10 bônus por R$ 20. O cliente pagou pelos 11, então não são presente. E os bônus não andam a meta do leilão.</p>
                    </InfoTip>
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={100000}
                    value={draft.paidTokens}
                    onChange={(e) => setDraft({ ...draft, paidTokens: e.target.value })}
                    className="input-field mt-1 font-mono"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-ink inline-flex items-center gap-1">
                    Lances bônus
                    <InfoTip title="Lances bônus">
                      <p>Lances de presente que vão junto com o pacote. O cliente usa igual aos pagos.</p>
                      <p>Não contam para a meta do leilão e não geram pontos, então são um &ldquo;agrado&rdquo; para o pacote vender mais.</p>
                      <p><b>Exemplo:</b> a Carla compra o Popular de R$ 50. Ela leva <b>50 pagos</b> (o que pagou) + <b>10 bônus</b> (presente) = 60 lances.</p>
                      <p>Pacote pequeno normalmente fica com 0. Quanto maior o pacote, mais bônus, para valer a pena subir de pacote.</p>
                    </InfoTip>
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    max={100000}
                    value={draft.bonusTokens}
                    onChange={(e) => setDraft({ ...draft, bonusTokens: e.target.value })}
                    className="input-field mt-1 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="text-xs font-bold text-ink inline-flex items-center gap-1">
                    Indique e ganhe: lances bônus (1ª rec.)
                    <InfoTip title="Indique e ganhe: lances bônus">
                      <p>Prêmio para <b>quem indicou</b>, não para quem comprou.</p>
                      <p>Quando o amigo indicado faz a <b>primeira recarga</b> escolhendo este pacote, quem indicou ganha esses lances bônus. Vale <b>uma vez por amigo</b>.</p>
                      <p>Influenciadores parceiros não usam este campo (eles têm comissão própria).</p>
                      <p><b>Exemplo:</b> a Maria manda o link dela para o João. O João se cadastra e compra o Básico pela 1ª vez. Com <b>5</b> aqui, a <b>Maria</b> ganha 5 lances. O João não ganha nada deste campo, só os lances do pacote dele.</p>
                      <p>Se o João comprar de novo depois, a Maria não ganha outra vez.</p>
                      <p>A Maria só consegue usar esses lances depois de ter feito pelo menos 1 recarga via PIX.</p>
                    </InfoTip>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={draft.referralBonusTokens}
                    onChange={(e) => setDraft({ ...draft, referralBonusTokens: e.target.value })}
                    className="input-field mt-1 font-mono"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-ink inline-flex items-center gap-1">
                    Indique e ganhe: pontos (1ª rec.)
                    <InfoTip title="Indique e ganhe: pontos">
                      <p>Mesma regra do campo ao lado, mas quem indicou ganha <b>pontos de recompra</b> em vez de lances.</p>
                      <p>Pontos são usados na Loja de recompra: trocar por lances ou comprar produtos (um produto de R$ 1.000 custa 10.000 pontos, se você não definir outro valor).</p>
                      <p><b>Exemplo:</b> a Maria indicou o Pedro, que comprou o VIP pela 1ª vez. Com <b>5</b> aqui, a Maria ganha 5 pontos, que ela junta para trocar depois na Loja de recompra.</p>
                      <p><b>Diferença:</b> lances são usados na hora para dar lance. Pontos são juntados e trocados depois.</p>
                      <p><b>Sugestão:</b> pacotes pequenos 0, médios 3 a 5, grandes 6 ou mais. Use 0 para não dar pontos.</p>
                    </InfoTip>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={draft.referralRebuyPoints}
                    onChange={(e) => setDraft({ ...draft, referralRebuyPoints: e.target.value })}
                    className="input-field mt-1 font-mono"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs font-bold text-ink cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={draft.highlight}
                  onChange={(e) => setDraft({ ...draft, highlight: e.target.checked })}
                  className="accent-royal"
                />
                Destacar na loja com o selo &ldquo;Mais escolhido&rdquo;
                <InfoTip title="Selo “Mais escolhido”">
                  <p>Coloca um selo e uma borda de destaque neste pacote na página de fichas.</p>
                  <p>Marque em <b>um só pacote</b>: o que você mais quer vender.</p>
                </InfoTip>
              </label>

              <div className="rounded-xl bg-ice border border-line p-3 text-xs space-y-1">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted">
                  Prévia na loja pública
                </p>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-display font-bold text-sm text-ink">
                    {draft.name.trim() || "Nome do pacote"}
                  </span>
                  <span className="font-mono font-extrabold text-base text-ink">
                    {formatBrlFromCents(previewPriceCents)}
                  </span>
                </div>
                <p className={previewBonus > 0 ? "font-bold text-success" : "text-muted"}>
                  {previewBonus > 0 ? `+${previewBonus} lances extras` : "sem lances extras"}
                </p>
                {previewPaid > 0 && previewPriceCents > 0 && (
                  <p
                    className={
                      previewPaid * 100 > previewPriceCents ? "font-bold text-danger" : "text-muted"
                    }
                  >
                    {previewPaid * 100 > previewPriceCents
                      ? `Lances pagos acima do permitido: no máximo ${Math.floor(previewPriceCents / 100)} para esse preço.`
                      : `Cada lance sai a ${formatBrlFromCents(Math.round(previewPriceCents / (previewPaid + previewBonus)))} para o cliente${previewBonus > 0 ? " (contando o bônus)" : ""}.`}
                  </p>
                )}
                <p className="text-ink font-semibold">
                  {previewPaid} pagos + {previewBonus} bônus ={" "}
                  <strong className="text-royal font-mono">{previewPaid + previewBonus} lances</strong>
                </p>
              </div>

              {formError && (
                <p className="rounded-lg bg-danger-50 border border-danger/20 px-3 py-2 text-xs font-semibold text-danger">
                  {formError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={closeModal}
                  className="btn-secondary text-xs !py-2 !px-4"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-primary text-xs !py-2 !px-4"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Salvando…
                    </>
                  ) : editing ? (
                    "Salvar alterações"
                  ) : (
                    "Criar pacote"
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
