import crypto from "node:crypto";
import { config } from "../config.js";

/**
 * Código público e anônimo de um usuário nas disputas.
 * As telas públicas nunca recebem o ID real nem o username (que é o código de indicação):
 * só este código, que não dá para reverter e só serve para a própria pessoa saber
 * "sou eu que estou na frente".
 */
if (config.isProduction && !config.hmacSecret) {
  throw new Error("HMAC_SECRET obrigatório em produção para publicUserKey");
}
const SECRET = config.hmacSecret || "dev-public-key-secret";

export function publicUserKey(userId: string | null | undefined): string | null {
  if (!userId) return null;
  return crypto.createHmac("sha256", SECRET).update(`bidder:${userId}`).digest("base64url").slice(0, 16);
}

/**
 * Impressão digital do CPF (não reversível) para lembrar de contas excluídas sem guardar o CPF.
 * Serve para que quem apaga a conta e volta com o mesmo CPF não conte como "1ª compra" de novo
 * (CPA de afiliado e prêmio do Indique e Ganhe).
 */
export function cpfFingerprint(cpf: string | null | undefined): string | null {
  const digits = String(cpf || "").replace(/\D/g, "");
  if (digits.length !== 11) return null;
  return crypto.createHmac("sha256", SECRET).update(`cpf:${digits}`).digest("hex");
}
