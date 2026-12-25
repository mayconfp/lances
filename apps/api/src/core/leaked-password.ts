import type { Request } from "express";

/**
 * O Cloudflare compara a senha enviada com bases de senhas vazadas (sem guardar a
 * senha) e avisa o servidor pelo cabeçalho `Exposed-Credential-Check`:
 * 1 = e-mail e senha vazados juntos, 4 = só a senha vazada.
 * Um cliente pode forjar o cabeçalho, mas isso só barraria a própria senha dele.
 */
export function isPasswordLeakedPerCloudflare(req: Request): boolean {
  const raw = req.get("exposed-credential-check");
  if (!raw) return false;
  return raw
    .split(",")
    .map((v) => v.trim())
    .some((v) => v === "1" || v === "4");
}

export const LEAKED_PASSWORD_ERROR =
  "Essa senha já apareceu em vazamentos de outros sites. Escolha outra senha para proteger sua conta.";
