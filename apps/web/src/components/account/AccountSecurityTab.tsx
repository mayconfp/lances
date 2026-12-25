"use client";

import { KeyRound, Loader2, LogOut } from "lucide-react";
import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";

/** Troca de senha e "sair dos outros aparelhos". */
export function AccountSecurityTab() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  const handleChange = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (newPassword !== confirmPassword) {
      setMsg({ type: "error", text: "A confirmação não é igual à nova senha." });
      return;
    }
    setSaving(true);
    try {
      await apiFetch("/api/auth/password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setMsg({ type: "ok", text: "Senha trocada. Quem estava com a sua conta em outro aparelho foi desconectado." });
    } catch (err) {
      setMsg({ type: "error", text: err instanceof Error ? err.message : "Não foi possível trocar a senha." });
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async () => {
    setMsg(null);
    setRevoking(true);
    try {
      await apiFetch("/api/auth/sessions/revoke-others", { method: "POST" });
      setMsg({ type: "ok", text: "Pronto: os outros aparelhos foram desconectados. Este continua conectado." });
    } catch (err) {
      setMsg({ type: "error", text: err instanceof Error ? err.message : "Não foi possível desconectar." });
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="space-y-6 max-w-xl">
      <div>
        <h1 className="font-display font-bold text-2xl text-ink">Senha e acesso</h1>
        <p className="text-sm text-muted">
          Troque a sua senha quando quiser. Nunca peça nem passe a sua senha para ninguém: a nossa equipe
          não pede senha.
        </p>
      </div>

      <form onSubmit={handleChange} className="card p-6 space-y-4">
        <h2 className="font-display font-bold text-lg text-ink flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-royal" />
          Trocar senha
        </h2>
        <div className="space-y-1.5">
          <label htmlFor="sec-current" className="text-xs font-bold text-ink">Senha atual</label>
          <input
            id="sec-current"
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="input-field"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="sec-new" className="text-xs font-bold text-ink">Nova senha</label>
          <input
            id="sec-new"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={128}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Mínimo 8 caracteres"
            className="input-field"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="sec-confirm" className="text-xs font-bold text-ink">Repita a nova senha</label>
          <input
            id="sec-confirm"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={128}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="input-field"
          />
        </div>
        <button type="submit" disabled={saving} className="btn-primary">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
          Trocar senha
        </button>
      </form>

      <div className="card p-6 space-y-3">
        <h2 className="font-display font-bold text-lg text-ink flex items-center gap-2">
          <LogOut className="w-5 h-5 text-royal" />
          Sair dos outros aparelhos
        </h2>
        <p className="text-sm text-muted">
          Entrou na sua conta num celular ou computador que não é seu? Desconecte todos os outros
          aparelhos. Este aqui continua conectado.
        </p>
        <button type="button" onClick={handleRevoke} disabled={revoking} className="btn-secondary">
          {revoking ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
          Desconectar os outros aparelhos
        </button>
      </div>

      {msg && (
        <p
          className={`text-xs font-semibold rounded-xl px-3 py-2 ${
            msg.type === "ok" ? "text-success bg-success-50" : "text-danger bg-danger-50"
          }`}
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}
