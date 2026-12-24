"use client";

import { CheckCircle2, HelpCircle, Loader2, Send, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

export function SupportWidget() {
  const pathname = usePathname();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [website, setWebsite] = useState(""); // invisible honeypot
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOpen = () => {
    setName(user?.name || "");
    setEmail(user?.email || "");
    setSent(false);
    setError(null);
    setOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      await apiFetch("/api/support", {
        method: "POST",
        body: JSON.stringify({
          name,
          email,
          message,
          website,
          page: pathname || "/",
        }),
      });
      setSent(true);
      setMessage("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao enviar mensagem");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        className="fixed bottom-20 md:bottom-6 right-4 z-40 inline-flex items-center gap-2 rounded-full bg-midnight text-white border border-white/15 px-4 py-2.5 text-xs font-extrabold shadow-lift hover:scale-105 transition cursor-pointer"
      >
        <HelpCircle className="w-4 h-4 text-cyan" />
        Ajuda
      </button>

      {open && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card max-w-md w-full overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="bg-midnight text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HelpCircle className="w-5 h-5 text-cyan" />
                <h3 className="font-display font-bold text-base">
                  Suporte Lance Pro
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="h-8 w-8 rounded-full hover:bg-white/15 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5">
              {sent ? (
                <div className="text-center py-6 space-y-3">
                  <CheckCircle2 className="w-12 h-12 text-success mx-auto" />
                  <h4 className="font-display font-bold text-lg text-ink">
                    Mensagem enviada!
                  </h4>
                  <p className="text-sm text-muted">
                    Nossa equipe responderá no e-mail informado em breve.
                  </p>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="btn-primary w-full mt-2"
                  >
                    Fechar
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-3.5">
                  <div>
                    <label htmlFor="sup-name" className="text-xs font-bold text-ink">
                      Nome
                    </label>
                    <input
                      id="sup-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="input-field mt-1"
                    />
                  </div>
                  <div>
                    <label htmlFor="sup-email" className="text-xs font-bold text-ink">
                      E-mail
                    </label>
                    <input
                      id="sup-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="input-field mt-1"
                    />
                  </div>
                  <div>
                    <label htmlFor="sup-msg" className="text-xs font-bold text-ink">
                      Como podemos ajudar?
                    </label>
                    <textarea
                      id="sup-msg"
                      required
                      rows={4}
                      minLength={10}
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      className="input-field mt-1"
                      placeholder="Conte rapidamente sua dúvida…"
                    />
                  </div>
                  {/* Hidden honeypot field against spam bots */}
                  <input
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    className="hidden"
                    aria-hidden="true"
                  />
                  {error && (
                    <p className="text-xs font-semibold text-danger bg-danger-50 rounded-xl px-3 py-2">
                      {error}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={sending}
                    className="btn-primary w-full text-sm"
                  >
                    {sending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    Enviar mensagem
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
