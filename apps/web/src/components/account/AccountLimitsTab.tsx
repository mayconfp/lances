"use client";

import { formatBrlFromCents, type UserLimitsDto } from "@lances/shared";
import { AlertTriangle, Loader2, Shield } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

export function AccountLimitsTab() {
  const { refreshUser } = useAuth();
  const [limits, setLimits] = useState<UserLimitsDto | null>(null);
  const [limitReais, setLimitReais] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<UserLimitsDto>("/api/me/limits");
    setLimits(res);
    setLimitReais(
      res.monthlyLimitCents ? String(res.monthlyLimitCents / 100) : ""
    );
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSaveLimit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const cents = limitReais.trim()
        ? Math.round(Number(limitReais.replace(",", ".")) * 100)
        : null;
      const res = await apiFetch<{ message: string }>("/api/me/limits", {
        method: "PUT",
        body: JSON.stringify({ monthlyLimitCents: cents }),
      });
      setMsg({ type: "ok", text: res.message });
      load();
    } catch (err) {
      setMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao salvar limite",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleExclude = async (days: number) => {
    if (
      !confirm(
        `Atenção: sua conta será pausada de forma IRREVERSÍVEL por ${days} dias (compras e lances bloqueados). Confirmar?`
      )
    ) {
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      await apiFetch("/api/me/self-exclusion", {
        method: "POST",
        body: JSON.stringify({ days }),
      });
      setMsg({
        type: "ok",
        text: `Pausa responsável ativada por ${days} dias.`,
      });
      await Promise.all([load(), refreshUser()]);
    } catch (err) {
      setMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao pausar conta",
      });
    } finally {
      setSaving(false);
    }
  };

  if (!limits) {
    return (
      <div className="py-12 text-center text-muted flex items-center justify-center gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        Carregando limites…
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-xl">
      <div>
        <h2 className="font-display font-bold text-2xl text-ink flex items-center gap-2">
          <Shield className="w-6 h-6 text-royal" />
          Participação responsável
        </h2>
        <p className="text-sm text-muted mt-1">
          Defina quanto pode recarregar por mês ou dê uma pausa temporária
          quando preferir.
        </p>
      </div>

      {msg && (
        <p
          className={`text-xs font-semibold rounded-xl px-4 py-3 ${
            msg.type === "ok"
              ? "bg-success-50 text-success"
              : "bg-danger-50 text-danger"
          }`}
        >
          {msg.text}
        </p>
      )}

      <form onSubmit={handleSaveLimit} className="card p-6 space-y-4">
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted">Gasto neste mês</span>
          <strong className="font-mono text-ink">
            {formatBrlFromCents(limits.spentThisMonthCents)}
          </strong>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="limit-input" className="text-xs font-bold text-ink">
            Limite mensal de recargas (R$) — deixe vazio para sem limite
          </label>
          <input
            id="limit-input"
            type="text"
            value={limitReais}
            onChange={(e) => setLimitReais(e.target.value)}
            placeholder="Ex.: 200"
            className="input-field"
          />
          <p className="text-[11px] text-muted">
            Reduções valem <strong>na hora</strong>. Aumentos ou remoção passam
            por uma quarentena de segurança de <strong>7 dias</strong>.
          </p>
        </div>

        {limits.pendingLimitEffectiveAt && (
          <div className="rounded-xl bg-warning-50 border border-warning/30 px-3 py-2 text-xs text-warning font-semibold">
            Alteração pendente para{" "}
            {limits.pendingLimitCents
              ? formatBrlFromCents(limits.pendingLimitCents)
              : "Sem limite"}{" "}
            em {new Date(limits.pendingLimitEffectiveAt).toLocaleDateString("pt-BR")}.
          </div>
        )}

        <button type="submit" disabled={saving} className="btn-primary text-sm">
          Salvar limite mensal
        </button>
      </form>

      <div className="card p-6 border-danger/30 bg-danger-50/30 space-y-4">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
          <div>
            <h3 className="font-display font-bold text-base text-danger">
              Pausa voluntária / Autoexclusão
            </h3>
            <p className="text-xs text-muted mt-1 leading-relaxed">
              Bloqueia novas recargas, lances e desliga seus lances automáticos
              pelo período escolhido. Esta ação é <strong>irreversível</strong>{" "}
              até o fim do prazo.
            </p>
          </div>
        </div>

        {limits.selfExcludedUntil &&
        new Date(limits.selfExcludedUntil).getTime() > Date.now() ? (
          <p className="text-xs font-bold text-danger bg-danger-50 rounded-xl px-3 py-2">
            Sua conta está em pausa até{" "}
            {new Date(limits.selfExcludedUntil).toLocaleDateString("pt-BR")}.
          </p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {limits.exclusionDays.map((d) => (
              <button
                key={d}
                type="button"
                disabled={saving}
                onClick={() => handleExclude(d)}
                className="rounded-xl border border-danger/40 bg-surface hover:bg-danger hover:text-white text-danger text-xs font-extrabold py-2.5 transition cursor-pointer"
              >
                {d === 365 ? "1 ano" : d >= 90 ? `${d / 30} meses` : `${d} dias`}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
