import crypto from "node:crypto";
import { promisify } from "node:util";
import type { ThemeId, UserPublic } from "@lances/shared";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { publicUserKey } from "../core/public-id.js";
import { matchTotpCounter } from "../core/totp.js";

const scryptAsync = promisify(crypto.scrypt);

// Pre-computed dummy hash for constant-time anti-enumeration login checks
let dummyHashPromise: Promise<string> | null = null;
export function getDummyPasswordHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword("dummy-anti-enumeration-secret-value-00");
  }
  return dummyHashPromise;
}

export async function enforceMinAuthDelay(startMs: number): Promise<void> {
  const elapsed = Date.now() - startMs;
  const wait = config.authMinResponseMs - elapsed;
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, "hex");
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

const VALID_THEMES = new Set<ThemeId>([
  "emerald-stone",
  "obsidian-mint",
  "terracotta-sand",
  "titanium-cobalt",
  "ivory-olive",
]);

export function mapUserRow(row: Record<string, unknown>): UserPublic {
  const paid = Number(row.paid_tokens || 0);
  const bonus = Number(row.bonus_tokens || 0);
  const courtesy = Number(row.courtesy_tokens || 0);
  const rebuy = Number(row.rebuy_points || 0);
  const rawTheme = String(row.ui_theme || "emerald-stone") as ThemeId;

  return {
    id: String(row.id),
    name: String(row.name),
    username: String(row.username),
    email: String(row.email),
    phone: String(row.phone),
    cpf: String(row.cpf),
    state: String(row.state).trim(),
    role: row.role === "admin" ? "admin" : "user",
    cpfVerified: Boolean(row.cpf_verified),
    pixVerified: Boolean(row.cpf_verified),
    allowCourtesy: Boolean(row.allow_courtesy),
    isBlocked: Boolean(row.is_blocked),
    isInfluencer: Boolean(row.is_influencer),
    referralCode: String(row.referral_code || row.username),
    bidderKey: String(publicUserKey(String(row.id))),
    uiTheme: VALID_THEMES.has(rawTheme) ? rawTheme : "emerald-stone",
    selfExcludedUntil: row.self_excluded_until
      ? new Date(String(row.self_excluded_until)).toISOString()
      : null,
    tokens: {
      total: paid + bonus + courtesy,
      paid,
      bonus,
      courtesy,
      rebuy,
    },
    createdAt: new Date(String(row.created_at)).toISOString(),
    ...(row.role === "admin" ? { twoFactorEnabled: Boolean(row.totp_enabled) } : {}),
  };
}

/** Tempo de vida da sessão (e do cookie) para o papel da conta. */
export function sessionMaxAgeFor(role: unknown): number {
  return role === "admin" ? config.adminSessionMaxAgeMs : config.sessionMaxAgeMs;
}

/**
 * Confere o código do autenticador e o "gasta": o mesmo código (ou um mais antigo) não vale
 * de novo, nem se alguém o copiar da tela ou da rede logo depois.
 */
export async function consumeTotpCode(
  userId: string,
  secretBase32: string,
  code: string
): Promise<boolean> {
  const counter = matchTotpCounter(secretBase32, code);
  if (counter === null) return false;
  const r = await pool.query(
    `UPDATE users SET totp_last_counter = $2
     WHERE id = $1 AND (totp_last_counter IS NULL OR totp_last_counter < $2)
     RETURNING id`,
    [userId, counter]
  );
  return (r.rowCount ?? 0) > 0;
}

/** Encerra as sessões da conta, menos a atual (quando informada). */
export async function deleteOtherSessions(userId: string, keepRawToken?: string): Promise<void> {
  if (keepRawToken) {
    await pool.query(`DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`, [
      userId,
      hashSessionToken(keepRawToken),
    ]);
  } else {
    await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  }
}

export async function createSession(userId: string, maxAgeMs = config.sessionMaxAgeMs): Promise<string> {
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + maxAgeMs);

  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
    [tokenHash, userId, expiresAt]
  );

  return rawToken;
}

export async function deleteSession(rawToken: string): Promise<void> {
  const tokenHash = hashSessionToken(rawToken);
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
}

export async function getUserBySessionToken(
  rawToken: string
): Promise<UserPublic | null> {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const res = await pool.query(
    `SELECT u.*,
            s.created_at AS session_created_at,
            s.last_seen_at AS session_last_seen_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [tokenHash]
  );
  if (res.rowCount === 0) return null;
  const row = res.rows[0];
  const now = Date.now();
  const lastSeenMs = row.session_last_seen_at ? new Date(String(row.session_last_seen_at)).getTime() : now;
  if (row.role === "admin") {
    const createdMs = new Date(String(row.session_created_at)).getTime();
    // Vale também para sessões antigas (de antes desta regra): acima de 12h ou 30 min parada, sai.
    if (now - createdMs > config.adminSessionMaxAgeMs || now - lastSeenMs > config.adminSessionIdleMs) {
      await pool.query(`DELETE FROM sessions WHERE token_hash = $1`, [tokenHash]);
      return null;
    }
  }
  // Marca o uso no máximo uma vez por minuto (não grava no banco a cada requisição).
  if (now - lastSeenMs > 60_000) {
    await pool.query(`UPDATE sessions SET last_seen_at = NOW() WHERE token_hash = $1`, [tokenHash]);
  }
  return mapUserRow(row);
}

export function buildUsernameFromName(name: string): string {
  const first =
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 10) || "user";
  const suffix = Math.floor(1000 + Math.random() * 9000);
  return `${first}${suffix}`;
}

export function computeProgressiveLockoutMs(failedCount: number): number {
  if (failedCount < 5) return 0;
  const exponent = Math.min(failedCount - 5, 6); // 1m, 2m, 4m, 8m, 16m, 32m, 60m cap
  return Math.min(60_000 * 2 ** exponent, 60 * 60_000);
}
