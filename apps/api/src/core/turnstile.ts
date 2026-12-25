import { config } from "../config.js";

/**
 * Verificação anti-robô da Cloudflare (Turnstile) no cadastro e no login.
 * Só vale quando as duas chaves estão configuradas (TURNSTILE_SITE_KEY e TURNSTILE_SECRET_KEY):
 * sem elas o site não mostra a caixinha e a API não cobra o token.
 * O token é de uso único, curto (5 min) e preso à ação ("login" ou "register").
 */
export function isTurnstileEnabled(): boolean {
  return Boolean(config.turnstile.siteKey && config.turnstile.secretKey);
}

export async function verifyTurnstileToken(
  token: string | undefined,
  action: "login" | "register",
  remoteIp: string | undefined
): Promise<boolean> {
  if (!isTurnstileEnabled()) return true;
  if (!token || token.length > 4096) return false;
  try {
    const body = new URLSearchParams({ secret: config.turnstile.secretKey, response: token });
    if (remoteIp) body.set("remoteip", remoteIp);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(6_000),
    });
    const data = (await res.json()) as {
      success?: boolean;
      action?: string;
      hostname?: string;
    };
    if (data.success !== true) return false;
    if (data.action && data.action !== action) return false;
    if (config.turnstile.hostnames.length && data.hostname && !config.turnstile.hostnames.includes(data.hostname)) {
      return false;
    }
    return true;
  } catch (err) {
    // Sem resposta da Cloudflare não dá para confirmar: recusa (o cliente tenta de novo).
    console.warn("[turnstile] falha ao verificar:", err instanceof Error ? err.name : "erro");
    return false;
  }
}
