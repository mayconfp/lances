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
