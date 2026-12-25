import crypto from "node:crypto";
import { config } from "../config.js";

/**
 * Autenticação em 2 fatores TOTP (RFC 6238 / Google Authenticator / Authy)
 * implementada apenas com `node:crypto` (zero dependências externas).
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";

  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(raw: string): Buffer {
  const cleaned = raw.toUpperCase().replace(/[\s=-]+/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error("Segredo Base32 inválido");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

function hotpAtCounter(secretBase32: string, counter: number): string {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const codeInt =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  return String(codeInt % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export function generateTotpCode(secretBase32: string, timeMs = Date.now()): string {
  const counter = Math.floor(timeMs / 1000 / TOTP_STEP_SECONDS);
  return hotpAtCounter(secretBase32, counter);
}

/** Devolve o passo de tempo (contador) do código aceito, ou null se o código não vale. */
export function matchTotpCounter(
  secretBase32: string,
  rawCode: string,
  windowSteps = 1,
  timeMs = Date.now()
): number | null {
  const code = String(rawCode || "").replace(/\D/g, "");
  if (code.length !== TOTP_DIGITS) return null;
  const givenBuf = Buffer.from(code, "utf8");
  const baseCounter = Math.floor(timeMs / 1000 / TOTP_STEP_SECONDS);

  let matched: number | null = null;
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidate = hotpAtCounter(secretBase32, baseCounter + delta);
    const candBuf = Buffer.from(candidate, "utf8");
    // Sem sair do laço cedo: o tempo de resposta não indica qual janela bateu.
    if (givenBuf.length === candBuf.length && crypto.timingSafeEqual(givenBuf, candBuf)) {
      if (matched === null) matched = baseCounter + delta;
    }
  }
  return matched;
}

export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  windowSteps = 1,
  timeMs = Date.now()
): boolean {
  return matchTotpCounter(secretBase32, rawCode, windowSteps, timeMs) !== null;
}

export function buildOtpAuthUri(
  email: string,
  secretBase32: string,
  issuer = "Lance Pro Admin"
): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${iss}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
}

function deriveEncryptionKey(): Buffer {
  if (config.isProduction && !config.hmacSecret) {
    throw new Error("HMAC_SECRET obrigatório em produção para criptografia 2FA");
  }
  return crypto
    .createHash("sha256")
    .update(`totp-enc:${config.hmacSecret || "dev-totp-secret"}`)
    .digest();
}

export function encryptTotpSecret(secret: string): string {
  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${authTag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptTotpSecret(encoded: string): string {
  const parts = encoded.split(".");
  if (parts.length !== 3) throw new Error("Segredo 2FA criptografado inválido");
  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const key = deriveEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final(),
  ]);
  return plain.toString("utf8");
}
