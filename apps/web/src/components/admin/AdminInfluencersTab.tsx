"use client";

import {
  formatBrlFromCents,
  type AdminInfluencerRow,
} from "@lances/shared";
import {
  CheckCircle2,
  Loader2,
  Megaphone,
  Plus,
  Search,
  UserCheck,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { AdminPager, type PageInfo } from "./AdminPager";
import { AdminUserDetail } from "./AdminUserDetail";

const UFS = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA",
  "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN",
  "RS", "RO", "RR", "SC", "SP", "SE", "TO",
];

export function AdminInfluencersTab({
  affiliates,
  onChanged,
}: {
  affiliates: { userId: string; name: string; code: string }[];
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<AdminInfluencerRow[]>([]);
  const [info, setInfo] = useState<PageInfo>({ total: 0, page: 1, pageSize: 25 });
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Formulário de criação
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [state, setState] = useState("SP");
  const [phone, setPhone] = useState("");
  const [cpf, setCpf] = useState("");
  const [code, setCode] = useState("");
  const [paidTokens, setPaidTokens] = useState("0");
  const [bonusTokens, setBonusTokens] = useState("0");
  const [courtesyTokens, setCourtesyTokens] = useState("0");
  const [rebuyPoints, setRebuyPoints] = useState("0");
  const [repeatPct, setRepeatPct] = useState("10");
  const [revsharePct, setRevsharePct] = useState("20");
  const [cpaReais, setCpaReais] = useState("10");
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: "25" });
      if (query) qs.set("q", query);
      const r = await apiFetch<{ influencers: AdminInfluencerRow[] } & PageInfo>(
        `/api/admin/influencers?${qs}`
      );
      setRows(r.influencers);
      setInfo({ total: r.total, page: r.page, pageSize: r.pageSize });
    } finally {
      setLoading(false);
    }
  }, [page, query]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setMsg(null);
    try {
      const commissionBps = Math.round(Math.max(0, Math.min(50, Number(repeatPct.replace(",", ".")) || 0)) * 100);
      const revshareBps = Math.round(Math.max(0, Math.min(80, Number(revsharePct.replace(",", ".")) || 0)) * 100);
      const cpaCents = Math.round(Math.max(0, Math.min(1000, Number(cpaReais.replace(",", ".")) || 0)) * 100);
      await apiFetch("/api/admin/influencers", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          password,
          state,
          phone: phone.trim() || undefined,
          cpf: cpf.trim() || undefined,
          code: code.trim() || undefined,
          paidTokens: Math.max(0, Math.floor(Number(paidTokens) || 0)),
          bonusTokens: Math.max(0, Math.floor(Number(bonusTokens) || 0)),
          courtesyTokens: Math.max(0, Math.floor(Number(courtesyTokens) || 0)),
          rebuyPoints: Math.max(0, Math.floor(Number(rebuyPoints) || 0)),
          commissionBps,
          revshareBps,
          cpaCents,
        }),
      });
      setMsg({ type: "ok", text: "Influenciador criado com sucesso! Ação registrada em auditoria." });
      setName("");
      setEmail("");
      setPassword("");
      setPhone("");
      setCpf("");
      setCode("");
      setPaidTokens("0");
      setBonusTokens("0");
      setCourtesyTokens("0");
      setRebuyPoints("0");
      setRepeatPct("10");
      setRevsharePct("20");
      setCpaReais("10");
      setShowCreate(false);
      await load();
      onChanged();
    } catch (err) {
      setMsg({ type: "error", text: err instanceof Error ? err.message : "Erro ao criar influenciador" });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (row: AdminInfluencerRow) => {
    setMsg(null);
    try {
      await apiFetch(`/api/admin/influencers/${row.userId}`, {
        method: "PATCH",
        body: JSON.stringify({ active: !row.active }),
      });
      await load();
      onChanged();
    } catch (err) {
      setMsg({ type: "error", text: err instanceof Error ? err.message : "Erro ao atualizar" });
    }
  };

  const handleEditRepeatPct = async (row: AdminInfluencerRow) => {
    const currentPct = ((row.commissionBps || 0) / 100).toFixed(1).replace(/\.0$/, "");
    const raw = window.prompt(
      `Novo % nas recargas seguintes (2ª+) para ${row.name} (0 a 50%):`,
      currentPct
    );
    if (raw === null) return;
    const pct = Number(raw.replace(",", "."));
    if (!Number.isFinite(pct) || pct < 0 || pct > 50) {
      alert("Informe um percentual entre 0 e 50.");
      return;
    }
    try {
      await apiFetch(`/api/admin/influencers/${row.userId}`, {
        method: "PATCH",
        body: JSON.stringify({ commissionBps: Math.round(pct * 100) }),
      });
      await load();
      onChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao atualizar % de recarga");
    }
  };

  const handleEditCpa = async (row: AdminInfluencerRow) => {
    const current = ((row.cpaCents ?? 1000) / 100).toFixed(2).replace(".", ",");
    const raw = window.prompt(
      `Novo valor do CPA (R$) pago na 1ª recarga de cada indicado de ${row.name} (0 = sem CPA):`,
      current
    );
    if (raw === null) return;
    const reais = Number(raw.replace(/\./g, "").replace(",", "."));
    if (!Number.isFinite(reais) || reais < 0 || reais > 1000) {
      alert("Informe um valor entre R$ 0 e R$ 1.000.");
      return;
    }
    try {
      await apiFetch(`/api/admin/influencers/${row.userId}`, {
        method: "PATCH",
        body: JSON.stringify({ cpaCents: Math.round(reais * 100) }),
      });
      await load();
      onChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao atualizar CPA");
    }
  };

  const handleEditRevshare = async (row: AdminInfluencerRow) => {
    const currentPct = (row.revshareBps / 100).toFixed(1).replace(/\.0$/, "");
    const raw = window.prompt(
      `Novo % de Revshare para ${row.name} (não passa do teto definido em Configurações):`,
      currentPct
    );
    if (raw === null) return;
    const pct = Number(raw.replace(",", "."));
    if (!Number.isFinite(pct) || pct < 0 || pct > 80) {
      alert("Informe um percentual entre 0 e 80.");
      return;
    }
    try {
      await apiFetch(`/api/admin/influencers/${row.userId}`, {
        method: "PATCH",
        body: JSON.stringify({ revshareBps: Math.round(pct * 100) }),
      });
      await load();
      onChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao atualizar revshare");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="font-display font-bold text-xl text-ink flex items-center gap-2">
            <Megaphone className="w-5 h-5 text-royal" />
            Influenciadores ({info.total})
          </h2>
          <p className="text-xs text-muted">
            Contas dedicadas, separadas de afiliados comuns. Clique em um influenciador para ajustar pontos ou registrar prêmios manuais.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Buscar nome, e-mail ou código"
              className="input-field !pl-9 !py-2 text-xs"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="btn-primary text-xs !py-2 !px-3.5 shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {showCreate ? "Fechar" : "Novo influenciador"}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-royal/20 bg-royal-50/60 px-4 py-3 text-xs text-ink space-y-1">
        <p className="font-bold text-royal">Regra de comissão e segurança</p>
        <p className="text-muted">
          Todo influenciador nasce em modo <strong>CPA</strong> (<strong>valor fixo que você define</strong>, padrão R$ 10,00, na 1ª recarga paga do indicado, a partir da recarga mínima) + <strong>% configurável nas recargas seguintes</strong> (2ª em diante, respeitando mínimo e teto global) + <strong>% de Revshare</strong> sobre a perda líquida (compras do indicado menos o valor dos produtos que ele ganhou, descontando o que já foi pago por recarga). O revshare nunca passa do teto definido em Configurações.
          Lances concedidos ao influenciador <strong>não contabilizam</strong> na meta real de reserva das disputas.
        </p>
      </div>

      {msg && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-bold flex items-center gap-2 ${
            msg.type === "ok"
              ? "bg-success-50 text-success border border-success/30"
              : "bg-danger-50 text-danger border border-danger/30"
          }`}
        >
          {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      {showCreate && (
        <form onSubmit={handleCreate} className="card p-5 space-y-4 border-royal/30">
          <h3 className="font-display font-bold text-base text-ink flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-royal" />
            Criar conta de influenciador
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-bold text-muted">Nome completo *</span>
              <input required minLength={3} value={name} onChange={(e) => setName(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">E-mail *</span>
              <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Senha inicial *</span>
              <input required type="password" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Estado (UF) *</span>
              <select value={state} onChange={(e) => setState(e.target.value)} className="input-field !py-2 text-xs">
                {UFS.map((uf) => (
                  <option key={uf} value={uf}>{uf}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Código de indicação (opcional)</span>
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ex.: joao_live" className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Telefone (opcional)</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="11999999999" className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">CPF (opcional)</span>
              <input value={cpf} onChange={(e) => setCpf(e.target.value)} placeholder="Gerado automaticamente se vazio" className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">% nas recargas 2ª+ (0–50%)</span>
              <input type="number" min={0} max={50} step="0.5" value={repeatPct} onChange={(e) => setRepeatPct(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">CPA na 1ª recarga (R$)</span>
              <input type="number" min={0} max={1000} step="0.5" value={cpaReais} onChange={(e) => setCpaReais(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Revshare % (até o teto de Configurações)</span>
              <input type="number" min={0} max={80} step="0.5" value={revsharePct} onChange={(e) => setRevsharePct(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Lances pagos iniciais</span>
              <input type="number" min={0} value={paidTokens} onChange={(e) => setPaidTokens(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Lances bônus iniciais</span>
              <input type="number" min={0} value={bonusTokens} onChange={(e) => setBonusTokens(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Lances cortesia iniciais</span>
              <input type="number" min={0} value={courtesyTokens} onChange={(e) => setCourtesyTokens(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-muted">Pontos recompra iniciais</span>
              <input type="number" min={0} value={rebuyPoints} onChange={(e) => setRebuyPoints(e.target.value)} className="input-field !py-2 text-xs" />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => setShowCreate(false)} className="btn-secondary text-xs !py-2 cursor-pointer">
              Cancelar
            </button>
            <button type="submit" disabled={submitting} className="btn-primary text-xs !py-2 cursor-pointer">
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : "Criar influenciador"}
            </button>
          </div>
        </form>
      )}

      <div className="card overflow-x-auto relative">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-surface/60">
            <Loader2 className="w-5 h-5 animate-spin text-royal" />
          </div>
        )}
        <table className="w-full text-xs">
          <thead className="bg-ice text-left uppercase text-muted">
            <tr>
              <th className="px-4 py-3 font-bold">Influenciador</th>
              <th className="px-4 py-3 font-bold">Código / UF</th>
              <th className="px-4 py-3 font-bold">Saldo (P/B/C · Pts)</th>
              <th className="px-4 py-3 font-bold">CPA / Revshare</th>
              <th className="px-4 py-3 font-bold text-right">Indicados / Vendas</th>
              <th className="px-4 py-3 font-bold text-right">Comissões</th>
              <th className="px-4 py-3 font-bold text-center">Prêmios manuais</th>
              <th className="px-4 py-3 font-bold text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.userId} className="hover:bg-royal-50/40">
                <td className="px-4 py-3">
                  <p className="font-bold text-ink">{r.name}</p>
                  <p className="text-muted">{r.email}</p>
                </td>
                <td className="px-4 py-3">
                  <span className="font-mono font-bold text-royal">{r.code || "—"}</span>
                  <span className="ml-1.5 text-muted">· {r.state}</span>
                </td>
                <td className="px-4 py-3 tabular-nums">
                  <span className="font-bold text-ink">{r.tokens.total}</span>
                  <span className="text-muted ml-1">
                    ({r.tokens.paid}/{r.tokens.bonus}/{r.tokens.courtesy}) · {r.tokens.rebuy} pts
                  </span>
                </td>
                <td className="px-4 py-3 space-x-1 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleEditCpa(r)}
                    className="rounded-full bg-royal-50 text-royal px-2 py-0.5 font-bold hover:bg-royal-100 cursor-pointer"
                    title="Editar o valor do CPA (1ª recarga do indicado)"
                  >
                    CPA {formatBrlFromCents(r.cpaCents ?? 1000)} (1ª)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEditRepeatPct(r)}
                    className="rounded-full bg-ice px-2 py-0.5 font-bold text-ink hover:bg-royal-100 cursor-pointer"
                    title="Editar % nas recargas seguintes (2ª+)"
                  >
                    {((r.commissionBps || 0) / 100).toFixed(1).replace(/\.0$/, "")}% rec
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEditRevshare(r)}
                    className="rounded-full bg-ice px-2 py-0.5 font-bold text-ink hover:bg-royal-100 cursor-pointer"
                    title="Editar % de Revshare"
                  >
                    {(r.revshareBps / 100).toFixed(1).replace(/\.0$/, "")}% rev
                  </button>
                </td>
                <td className="px-4 py-3 text-right tabular-nums">
                  <p className="font-bold text-ink">{r.signups}</p>
                  <p className="text-muted">{formatBrlFromCents(r.grossSalesCents)}</p>
                </td>
                <td className="px-4 py-3 text-right font-bold tabular-nums text-success">
                  {formatBrlFromCents(r.earnedCents)}
                </td>
                <td className="px-4 py-3 text-center font-bold tabular-nums text-ink">
                  {r.manualWinsCount}
                </td>
                <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                  <button
                    type="button"
                    onClick={() => setOpenId(r.userId)}
                    className="rounded-lg bg-midnight text-white px-2.5 py-1.5 font-bold hover:opacity-90 cursor-pointer"
                  >
                    Abrir ficha
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleActive(r)}
                    className={`rounded-lg px-2 py-1.5 font-bold cursor-pointer ${
                      r.active ? "bg-warning-50 text-amber-700" : "bg-success-50 text-success"
                    }`}
                  >
                    {r.active ? "Pausar" : "Ativar"}
                  </button>
                </td>
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-muted">
                  Nenhum influenciador cadastrado ainda.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <AdminPager info={info} onPage={setPage} loading={loading} />
      </div>

      {openId && (
        <AdminUserDetail
          userId={openId}
          affiliates={affiliates}
          onClose={() => setOpenId(null)}
          onChanged={() => {
            load();
            onChanged();
          }}
        />
      )}
    </div>
  );
}
