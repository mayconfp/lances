"use client";

import { Send } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface Status {
  configured: boolean;
  linked: boolean;
}

/** Conecta o Telegram do admin logado ao bot (código de uso único, 10 minutos). */
export function AdminTelegramCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [code, setCode] = useState<{ code: string; botUsername: string | null; expiresInMinutes: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setStatus(await apiFetch<Status>("/api/admin/telegram"));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Enquanto o código está na tela, confere a cada 4s se o vínculo foi feito.
  useEffect(() => {
    if (!code || status?.linked) return;
    const id = setInterval(() => void load(), 4000);
    return () => clearInterval(id);
  }, [code, status?.linked, load]);

  const generate = async () => {
    setBusy(true);
    try {
      setCode(await apiFetch("/api/admin/telegram/link-code", { method: "POST" }));
    } catch (err) {
      alert(err instanceof Error ? err.message : "Não foi possível gerar o código");
    } finally {
      setBusy(false);
    }
  };

  const unlink = async () => {
    setBusy(true);
    try {
      await apiFetch("/api/admin/telegram/link", { method: "DELETE" });
      setCode(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!status) return null;

  return (
    <div className="card p-5 space-y-3">
      <div className="flex items-center gap-2">
        <Send className="w-5 h-5 text-royal" />
        <div>
          <p className="font-display font-bold text-ink">Telegram</p>
          <p className="text-xs text-muted">
            Crie e repita disputas, controle a fila e receba avisos (encerrou, bateu a meta, ganhador pagou, saque
            pendente) pelo celular.
          </p>
        </div>
      </div>

      {!status.configured ? (
        <p className="rounded-xl bg-warning-50 text-warning px-3 py-2 text-xs font-bold">
          Bot desligado: falta o TELEGRAM_BOT_TOKEN no .env da API.
        </p>
      ) : status.linked ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-bold text-success">✓ Seu Telegram está conectado.</p>
          <button
            type="button"
            disabled={busy}
            onClick={unlink}
            className="rounded-lg bg-danger-50 text-danger px-3 py-1.5 text-xs font-bold cursor-pointer"
          >
            Desconectar
          </button>
        </div>
      ) : code ? (
        <div className="space-y-2 text-sm">
          <p>
            1. Abra o bot{" "}
            {code.botUsername ? (
              <a
                href={`https://t.me/${code.botUsername}?start=${code.code}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-royal underline"
              >
                @{code.botUsername}
              </a>
            ) : (
              "do Telegram"
            )}{" "}
            (o link já envia o código) <span className="text-muted">ou</span> mande este código para ele:
          </p>
          <p className="font-mono text-2xl font-extrabold tracking-[0.3em] text-ink select-all">{code.code}</p>
          <p className="text-xs text-muted">
            Vale por {code.expiresInMinutes} minutos e só uma vez. Esta tela confirma sozinha quando conectar.
          </p>
        </div>
      ) : (
        <button type="button" disabled={busy} onClick={generate} className="btn-primary text-sm !py-2">
          Conectar meu Telegram
        </button>
      )}
    </div>
  );
}
