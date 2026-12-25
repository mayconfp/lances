"use client";

import { CheckCircle2, Copy, Loader2, ShieldCheck, ShieldOff } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";

interface TwoFaStatus {
  enabled: boolean;
  enabledAt: string | null;
}

interface TwoFaSetup {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
}

export function AdminSecurity2faCard({ onEnabled }: { onEnabled?: () => void } = {}) {
  const [status, setStatus] = useState<TwoFaStatus | null>(null);
  const [setup, setSetup] = useState<TwoFaSetup | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiFetch<TwoFaStatus>("/api/admin/security/2fa");
      setStatus(res);
    } catch {
      setStatus({ enabled: false, enabledAt: null });
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleStartSetup = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<TwoFaSetup>("/api/admin/security/2fa/setup", {
        method: "POST",
      });
      setSetup(res);
      setPassword("");
      setCode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao iniciar configuração 2FA");
    } finally {
      setBusy(false);
    }
  };

  const handleEnable = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch("/api/admin/security/2fa/enable", {
        method: "POST",
        body: JSON.stringify({ password, code }),
      });
      setSetup(null);
      setPassword("");
      setCode("");
      setMessage("2FA ativado! A partir do próximo login o código de 6 dígitos será exigido.");
      await loadStatus();
      onEnabled?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Código ou senha inválidos");
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch("/api/admin/security/2fa/disable", {
        method: "POST",
        body: JSON.stringify({ password, code }),
      });
      setPassword("");
      setCode("");
      setMessage("2FA desativado para esta conta administrativa.");
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Código ou senha inválidos");
    } finally {
      setBusy(false);
    }
  };

  const handleCopySecret = async () => {
    if (!setup?.secret) return;
    await navigator.clipboard?.writeText(setup.secret).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="card p-6 space-y-4 max-w-2xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="w-5 h-5 text-royal shrink-0 mt-0.5" />
          <div>
            <h3 className="font-display font-bold text-lg text-ink">
              Segurança do Admin · Autenticação em 2 Fatores (2FA)
            </h3>
            <p className="text-xs text-muted mt-0.5">
              Exige um código temporário de 6 dígitos (Google Authenticator, Authy ou 1Password)
              toda vez que esta conta admin fizer login.
            </p>
          </div>
        </div>
        {status && (
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-extrabold ${
              status.enabled
                ? "bg-success-50 text-success"
                : "bg-warning-50 text-amber-700"
            }`}
          >
            {status.enabled ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                Ativo
              </>
            ) : (
              "Desativado"
            )}
          </span>
        )}
      </div>

      {error && (
        <p className="rounded-xl bg-danger-50 border border-danger/25 px-3 py-2 text-xs font-semibold text-danger">
          {error}
        </p>
      )}
      {message && (
        <p className="rounded-xl bg-success-50 border border-success/25 px-3 py-2 text-xs font-semibold text-success">
          {message}
        </p>
      )}

      {!status ? (
        <div className="text-xs text-muted flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Verificando status do 2FA…
        </div>
      ) : status.enabled ? (
        <form onSubmit={handleDisable} className="space-y-3 pt-2 border-t border-line">
          <p className="text-xs text-muted">
            {status.enabledAt
              ? `Ativado em ${new Date(status.enabledAt).toLocaleString("pt-BR")}. `
              : ""}
            Para desativar, confirme sua senha atual e um código válido do aplicativo autenticador.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-ink">Senha atual</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input-field mt-1"
                placeholder="Sua senha do admin"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Código de 6 dígitos</label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                maxLength={6}
                pattern="\d{6}"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className="input-field mt-1 font-mono tracking-widest"
                placeholder="000000"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="btn-secondary text-xs !py-2 text-danger"
          >
            {busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldOff className="w-3.5 h-3.5" />
            )}
            Desativar 2FA
          </button>
        </form>
      ) : setup ? (
        <form onSubmit={handleEnable} className="space-y-4 pt-2 border-t border-line">
          <div className="flex flex-col sm:flex-row gap-4 items-center sm:items-start">
            <img
              src={setup.qrDataUrl}
              alt="QR Code 2FA"
              className="w-44 h-44 rounded-xl border border-line bg-white p-2 shrink-0"
            />
            <div className="space-y-2 text-xs text-ink flex-1 min-w-0">
              <p className="font-bold">1. Escaneie o QR Code no aplicativo autenticador</p>
              <p className="text-muted">
                Ou adicione manualmente a chave secreta abaixo (tipo: baseada em tempo / TOTP):
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-lg bg-ice border border-line px-2.5 py-2 font-mono text-[11px] break-all select-all">
                  {setup.secret}
                </code>
                <button
                  type="button"
                  onClick={handleCopySecret}
                  className="btn-secondary !py-2 !px-2.5 text-xs shrink-0"
                  title="Copiar chave"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copied ? "Copiado" : "Copiar"}
                </button>
              </div>
              <p className="text-muted pt-1">
                2. Informe sua senha atual e o código de 6 dígitos gerado pelo app para confirmar.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-ink">Senha atual</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input-field mt-1"
                placeholder="Sua senha do admin"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-ink">Código de 6 dígitos</label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                maxLength={6}
                pattern="\d{6}"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className="input-field mt-1 font-mono tracking-widest"
                placeholder="000000"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className="btn-primary text-xs !py-2">
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              Confirmar e ativar 2FA
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setSetup(null);
                setError(null);
              }}
              className="btn-secondary text-xs !py-2"
            >
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <div className="pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={handleStartSetup}
            className="btn-primary text-xs !py-2.5"
          >
            {busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5" />
            )}
            Ativar 2FA agora
          </button>
        </div>
      )}
    </div>
  );
}
