"use client";

import { formatCpf, formatPhone, type UserPublic } from "@lances/shared";
import { Loader2, ShieldCheck, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useRef, useState, type FormEvent } from "react";
import { HumanCheck, type HumanCheckHandle } from "@/components/HumanCheck";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

function RegisterForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { setUser } = useAuth();
  const refFromUrl = params.get("ref") || "";

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [cpf, setCpf] = useState("");
  const [password, setPassword] = useState("");
  const [acceptTerms, setAcceptTerms] = useState(false);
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
      const res = await apiFetch<{ user: UserPublic }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          name,
          email,
          phone,
          cpf,
          password,
          acceptTerms,
          ...(refFromUrl ? { referralCode: refFromUrl } : {}),
          ...(humanToken ? { turnstileToken: humanToken } : {}),
        }),
      });
      setUser(res.user);
      router.push("/fichas");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao criar conta");
      humanRef.current?.reset();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="py-10 max-w-md mx-auto animate-reveal">
      <div className="flex flex-col items-center mb-6">
        <div className="flex items-end gap-1 h-10 mb-3">
          <span className="w-2.5 h-6 rounded-full bg-royal" />
          <span className="w-2.5 h-10 rounded-full bg-ink" />
          <span className="w-2.5 h-7 rounded-full bg-cyan" />
        </div>
        <h1 className="font-display font-bold text-2xl text-ink">
          Criar sua conta no Lance Pro
        </h1>
        <p className="text-sm text-muted mt-1 text-center">
          Regra de <strong>1 conta por CPF</strong> para disputas justas e
          pagamento seguro via PIX.
        </p>
        {refFromUrl && (
          <span className="mt-2 rounded-full bg-success-50 text-success px-3 py-1 text-xs font-bold">
            Indicação aplicada: {refFromUrl}
          </span>
        )}
      </div>

      <form onSubmit={handleSubmit} className="card border-gradient p-6 space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="reg-name" className="text-xs font-bold text-ink">
            Nome completo
          </label>
          <input
            id="reg-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="João da Silva"
            className="input-field"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="reg-email" className="text-xs font-bold text-ink">
            E-mail
          </label>
          <input
            id="reg-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="voce@email.com"
            className="input-field"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label htmlFor="reg-phone" className="text-xs font-bold text-ink">
              Celular (WhatsApp)
            </label>
            <input
              id="reg-phone"
              type="text"
              required
              value={phone}
              onChange={(e) => setPhone(formatPhone(e.target.value))}
              placeholder="(11) 99999-9999"
              className="input-field"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="reg-cpf" className="text-xs font-bold text-ink">
              CPF
            </label>
            <input
              id="reg-cpf"
              type="text"
              required
              value={cpf}
              onChange={(e) => setCpf(formatCpf(e.target.value))}
              placeholder="000.000.000-00"
              className="input-field"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="reg-pass" className="text-xs font-bold text-ink">
            Senha
          </label>
          <input
            id="reg-pass"
            type="password"
            required
            autoComplete="new-password"
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Mínimo 8 caracteres"
            className="input-field"
          />
        </div>

        <label className="flex items-start gap-2.5 text-xs text-muted cursor-pointer">
          <input
            type="checkbox"
            checked={acceptTerms}
            onChange={(e) => setAcceptTerms(e.target.checked)}
            className="mt-0.5 accent-royal"
            required
          />
          <span>
            Li e aceito os{" "}
            <Link href="/termos" className="text-royal underline">
              termos de uso
            </Link>{" "}
            e confirmo ser maior de 18 anos.
          </span>
        </label>

        <HumanCheck ref={humanRef} action="register" onToken={setHumanToken} onEnabledChange={setHumanCheckOn} />

        {error && (
          <p className="text-xs font-semibold text-danger bg-danger-50 border border-danger/25 rounded-xl px-3 py-2">
            {error}
          </p>
        )}

        <button type="submit" disabled={loading} className="btn-primary w-full">
          {loading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Criando conta…
            </>
          ) : (
            <>
              <UserPlus className="w-4 h-4" />
              Criar conta
            </>
          )}
        </button>

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-success font-semibold">
          <ShieldCheck className="w-4 h-4" />
          CPF validado matematicamente antes do cadastro
        </div>

        <p className="text-center text-xs text-muted pt-2 border-t border-line">
          Já tem uma conta?{" "}
          <Link href="/entrar" className="text-royal font-bold hover:underline">
            Entrar
          </Link>
        </p>
      </form>
    </div>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-muted">Carregando…</div>}>
      <RegisterForm />
    </Suspense>
  );
}
