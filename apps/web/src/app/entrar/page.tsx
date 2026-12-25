"use client";

import type { UserPublic } from "@lances/shared";
import { Gavel, Loader2, LogIn, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useRef, useState, type FormEvent } from "react";
import { HumanCheck, type HumanCheckHandle } from "@/components/HumanCheck";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { setUser } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpRequired, setTotpRequired] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [humanToken, setHumanToken] = useState<string | null>(null);
  const [humanCheckOn, setHumanCheckOn] = useState(false);
  const humanRef = useRef<HumanCheckHandle>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (humanCheckOn && !humanToken) {
      setError("Aguarde a verificação de segurança terminar (ou marque a caixinha).");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ user: UserPublic }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email,
          password,
          ...(totpRequired ? { totpCode: totpCode.trim() } : {}),
          ...(humanToken ? { turnstileToken: humanToken } : {}),
        }),
      });
      setUser(res.user);
      // Só volta para página do próprio site (nunca para um endereço de fora).
      const rawNext = params.get("next") || "/";
      const next = /^\/(?![\/\\])/.test(rawNext) ? rawNext : "/";
      router.push(next);
    } catch (err) {
      if (err instanceof ApiError && err.code === "TOTP_REQUIRED") {
        setTotpRequired(true);
        setError("Esta conta possui 2FA ativo. Informe o código de 6 dígitos do autenticador.");
      } else {
        setError(err instanceof Error ? err.message : "Erro ao entrar");
      }
      // O token anti-robô vale uma vez: gera outro para a próxima tentativa.
      humanRef.current?.reset();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="py-12 max-w-md mx-auto">
      <div className="flex flex-col items-center mb-6">
        <div className="h-16 w-16 rounded-2xl bg-gradient-to-br from-midnight via-royal to-cyan flex items-center justify-center shadow-lift mb-3">
          <Gavel className="w-8 h-8 text-white" />
        </div>
        <h1 className="font-display font-extrabold text-2xl text-ink">
          Entrar na Lance Pro
        </h1>
        <p className="text-sm text-muted mt-1">
          Acesse sua conta com e-mail e senha.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="card p-6 space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="login-email" className="text-xs font-bold text-ink">
            E-mail
          </label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="voce@email.com"
            className="input-field"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="login-password" className="text-xs font-bold text-ink">
            Senha
          </label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="input-field"
          />
        </div>

        {totpRequired && (
          <div className="space-y-1.5 rounded-xl bg-royal-50 border border-royal/25 p-3">
            <label
              htmlFor="login-totp"
              className="text-xs font-bold text-royal flex items-center gap-1.5"
            >
              <ShieldCheck className="w-4 h-4" />
              Código do autenticador (2FA)
            </label>
            <input
              id="login-totp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              required
              maxLength={6}
              pattern="\d{6}"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="000000"
              className="input-field font-mono text-center text-lg tracking-[0.4em]"
            />
          </div>
        )}

        <HumanCheck ref={humanRef} action="login" onToken={setHumanToken} onEnabledChange={setHumanCheckOn} />

        {error && (
          <p className="text-xs font-semibold text-danger bg-danger-50 border border-danger/25 rounded-xl px-3 py-2">
            {error}
          </p>
        )}

        <button type="submit" disabled={loading} className="btn-primary w-full">
          {loading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Entrando…
            </>
          ) : (
            <>
              <LogIn className="w-4 h-4" />
              Entrar
            </>
          )}
        </button>

        <div className="pt-3 border-t border-line text-center text-xs text-muted space-y-2">
          <p>
            Ainda não tem conta?{" "}
            <Link href="/cadastro" className="text-royal font-bold hover:underline">
              Criar conta grátis
            </Link>
          </p>
        </div>
      </form>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-muted">Carregando…</div>}>
      <LoginForm />
    </Suspense>
  );
}
