"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";

/**
 * Caixinha anti-robô da Cloudflare (Turnstile). Só aparece quando a plataforma liga a
 * verificação (a API devolve a chave pública em /api/public-config). Pessoas normais quase
 * sempre passam sem clicar; robôs e agentes automatizados ficam presos aqui.
 */

interface TurnstileApi {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let scriptPromise: Promise<void> | null = null;
let siteKeyPromise: Promise<string | null> | null = null;

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  scriptPromise ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error("turnstile"));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

function loadSiteKey(): Promise<string | null> {
  siteKeyPromise ??= apiFetch<{ turnstileSiteKey?: string | null }>("/api/public-config")
    .then((r) => r.turnstileSiteKey || null)
    .catch(() => {
      siteKeyPromise = null;
      return null;
    });
  return siteKeyPromise;
}

export interface HumanCheckHandle {
  /** O token é de uso único: depois de cada envio, gere outro. */
  reset: () => void;
}

interface Props {
  action: "login" | "register";
  onToken: (token: string | null) => void;
  /** Avisa se a verificação está ligada (para o formulário esperar o token). */
  onEnabledChange?: (enabled: boolean) => void;
}

export const HumanCheck = forwardRef<HumanCheckHandle, Props>(function HumanCheck(
  { action, onToken, onEnabledChange },
  ref
) {
  const boxRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const [failed, setFailed] = useState(false);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onEnabledRef = useRef(onEnabledChange);
  onEnabledRef.current = onEnabledChange;

  useImperativeHandle(ref, () => ({
    reset: () => {
      onTokenRef.current(null);
      if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
    },
  }));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const siteKey = await loadSiteKey();
      if (cancelled) return;
      onEnabledRef.current?.(Boolean(siteKey));
      if (!siteKey) return;
      try {
        await loadScript();
      } catch {
        if (!cancelled) setFailed(true);
        return;
      }
      if (cancelled || !boxRef.current || !window.turnstile) return;
      widgetId.current = window.turnstile.render(boxRef.current, {
        sitekey: siteKey,
        action,
        theme: "auto",
        language: "pt-br",
        appearance: "interaction-only",
        callback: (token: string) => onTokenRef.current(token),
        "expired-callback": () => onTokenRef.current(null),
        "error-callback": () => {
          onTokenRef.current(null);
          return true;
        },
      });
    })();
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [action]);

  return (
    <div>
      <div ref={boxRef} className="flex justify-center" />
      {failed && (
        <p className="text-xs text-danger text-center mt-1">
          Não carregou a verificação de segurança. Confira a sua internet e recarregue a página.
        </p>
      )}
    </div>
  );
});
