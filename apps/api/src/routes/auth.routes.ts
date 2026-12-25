import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  ufFromPhone,
  updateThemeSchema,
} from "@lances/shared";
import { Router } from "express";
import { config } from "../config.js";
import { writeAuditLog } from "../core/audit.js";
import { decryptTotpSecret } from "../core/totp.js";
import { verifyTurnstileToken } from "../core/turnstile.js";
import { isPasswordLeakedPerCloudflare, LEAKED_PASSWORD_ERROR } from "../core/leaked-password.js";

const HUMAN_CHECK_ERROR = "Não conseguimos confirmar que você não é um robô. Marque a verificação e tente de novo.";
import {
  createRateLimitMiddleware,
  hmacEmail,
  type SlidingWindowRateLimiter,
} from "../core/rate-limit.js";
import { pool } from "../db/pool.js";
import { requireAuth } from "../middleware/auth.js";
import {
  buildUsernameFromName,
  computeProgressiveLockoutMs,
  consumeTotpCode,
  createSession,
  deleteOtherSessions,
  deleteSession,
  enforceMinAuthDelay,
  getDummyPasswordHash,
  getUserBySessionToken,
  hashPassword,
  mapUserRow,
  sessionMaxAgeFor,
  verifyPassword,
} from "../services/auth.service.js";

export function createAuthRouter(limiter: SlidingWindowRateLimiter) {
  const router = Router();

  const registerLimiter = createRateLimitMiddleware(limiter, {
    bucket: "auth:register:ip",
    limit: 5,
    windowMs: 60 * 60_000,
  });

  const loginIpLimiter = createRateLimitMiddleware(limiter, {
    bucket: "auth:login:ip",
    limit: 10,
    windowMs: 60_000,
  });

  const loginEmailLimiter = createRateLimitMiddleware(limiter, {
    bucket: "auth:login:email",
    limit: 5,
    windowMs: 60_000,
    keyFn: (req) => {
      const email =
        typeof req.body?.email === "string" ? req.body.email : "unknown";
      return `em:${hmacEmail(email)}`;
    },
  });

  router.get("/me", async (req, res) => {
    const token = req.cookies?.[config.sessionCookieName] as string | undefined;
    if (!token) {
      res.json({ user: null });
      return;
    }
    const user = await getUserBySessionToken(token);
    res.json({ user });
  });

  router.post("/register", registerLimiter, async (req, res) => {
    const startMs = Date.now();
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      await enforceMinAuthDelay(startMs);
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Dados inválidos",
      });
      return;
    }
    if (!(await verifyTurnstileToken(parsed.data.turnstileToken, "register", req.ip))) {
      await enforceMinAuthDelay(startMs);
      res.status(400).json({ code: "HUMAN_CHECK_FAILED", error: HUMAN_CHECK_ERROR });
      return;
    }
    if (isPasswordLeakedPerCloudflare(req)) {
      await enforceMinAuthDelay(startMs);
      res.status(400).json({ code: "PASSWORD_LEAKED", error: LEAKED_PASSWORD_ERROR });
      return;
    }

    const { name, email, phone, cpf, password, referralCode } = parsed.data;
    const dup = await pool.query(
      "SELECT email, cpf FROM users WHERE email = $1 OR cpf = $2 LIMIT 1",
      [email, cpf]
    );
    if (dup.rowCount && dup.rowCount > 0) {
      await enforceMinAuthDelay(startMs);
      res.status(409).json({
        error: "Não foi possível concluir o cadastro com os dados informados",
      });
      return;
    }

    // Resolve optional referral code from body or cookie (never self-referral)
    let referredByUserId: string | null = null;
    const rawRef = (
      referralCode ||
      (req.cookies?.lp_ref as string | undefined) ||
      ""
    )
      .trim()
      .toLowerCase();
    if (rawRef) {
      const affRef = await pool.query(
        `SELECT user_id FROM affiliates WHERE LOWER(code) = $1 AND active = TRUE LIMIT 1`,
        [rawRef]
      );
      if (affRef.rowCount && affRef.rowCount > 0) {
        referredByUserId = String(affRef.rows[0].user_id);
      } else {
        const userRef = await pool.query(
          `SELECT id FROM users WHERE LOWER(referral_code) = $1 LIMIT 1`,
          [rawRef]
        );
        if (userRef.rowCount && userRef.rowCount > 0) {
          referredByUserId = String(userRef.rows[0].id);
        }
      }
    }

    const passwordHash = await hashPassword(password);
    const state = ufFromPhone(phone);
    let username = buildUsernameFromName(name);
    for (let i = 0; i < 5; i++) {
      const exists = await pool.query(
        "SELECT 1 FROM users WHERE username = $1 OR referral_code = $1",
        [username]
      );
      if (exists.rowCount === 0) break;
      username = buildUsernameFromName(name);
    }

    // Role is hardcoded to 'user' — NO HTTP route can ever create or promote admin
    const insert = await pool.query(
      `INSERT INTO users (
         name, username, email, phone, cpf, state, password_hash, role,
         referral_code, referred_by_user_id, referred_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'user', $2, $8, CASE WHEN $8::uuid IS NOT NULL THEN NOW() ELSE NULL END)
       RETURNING *`,
      [name, username, email, phone, cpf, state, passwordHash, referredByUserId]
    );

    const user = mapUserRow(insert.rows[0]);
    const token = await createSession(user.id);

    await writeAuditLog({
      actorUserId: user.id,
      action: "user.registered",
      targetType: "user",
      targetId: user.id,
      metadata: { state, referred: Boolean(referredByUserId) },
      requestId: req.requestId,
    });

    res.cookie(config.sessionCookieName, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.isProduction,
      path: "/",
      maxAge: config.sessionMaxAgeMs,
    });

    await enforceMinAuthDelay(startMs);
    res.status(201).json({ user });
  });

  router.post("/login", loginIpLimiter, loginEmailLimiter, async (req, res) => {
    const startMs = Date.now();
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      await enforceMinAuthDelay(startMs);
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Credenciais inválidas",
      });
      return;
    }

    if (!(await verifyTurnstileToken(parsed.data.turnstileToken, "login", req.ip))) {
      await enforceMinAuthDelay(startMs);
      res.status(400).json({ code: "HUMAN_CHECK_FAILED", error: HUMAN_CHECK_ERROR });
      return;
    }

    const { email, password } = parsed.data;
    const result = await pool.query("SELECT * FROM users WHERE email = $1 LIMIT 1", [
      email,
    ]);

    if (result.rowCount === 0) {
      // Constant-time dummy check (anti-enumeration pattern from CRM-SaaS)
      const dummy = await getDummyPasswordHash();
      await verifyPassword(password, dummy);
      await enforceMinAuthDelay(startMs);
      res.status(401).json({ error: "E-mail ou senha incorretos" });
      return;
    }

    const row = result.rows[0];
    if (
      row.locked_until &&
      new Date(String(row.locked_until)).getTime() > Date.now()
    ) {
      await enforceMinAuthDelay(startMs);
      res.status(401).json({ error: "E-mail ou senha incorretos" });
      return;
    }

    const valid = await verifyPassword(password, String(row.password_hash));
    if (!valid) {
      const lastFailMs = row.last_failed_login_at
        ? new Date(String(row.last_failed_login_at)).getTime()
        : 0;
      const resetCounter = Date.now() - lastFailMs > 15 * 60_000;
      const nextCount = resetCounter ? 1 : Number(row.failed_login_count || 0) + 1;
      const lockMs = computeProgressiveLockoutMs(nextCount);
      await pool.query(
        `UPDATE users
         SET failed_login_count = $1,
             last_failed_login_at = NOW(),
             locked_until = $2
         WHERE id = $3`,
        [nextCount, lockMs > 0 ? new Date(Date.now() + lockMs) : null, row.id]
      );
      await enforceMinAuthDelay(startMs);
      res.status(401).json({ error: "E-mail ou senha incorretos" });
      return;
    }

    if (row.is_blocked) {
      await enforceMinAuthDelay(startMs);
      res.status(401).json({ error: "E-mail ou senha incorretos" });
      return;
    }

    if (row.role === "admin" && Boolean(row.totp_enabled) && row.totp_secret_enc) {
      if (!parsed.data.totpCode) {
        await enforceMinAuthDelay(startMs);
        res.status(401).json({
          code: "TOTP_REQUIRED",
          error: "Informe o código de 6 dígitos do seu aplicativo autenticador.",
        });
        return;
      }
      let secret = "";
      try {
        secret = decryptTotpSecret(String(row.totp_secret_enc));
      } catch {
        await enforceMinAuthDelay(startMs);
        res.status(500).json({ error: "Falha ao validar 2FA da conta" });
        return;
      }
      if (!(await consumeTotpCode(String(row.id), secret, parsed.data.totpCode))) {
        const lastFailMs = row.last_failed_login_at
          ? new Date(String(row.last_failed_login_at)).getTime()
          : 0;
        const resetCounter = Date.now() - lastFailMs > 15 * 60_000;
        const nextCount = resetCounter ? 1 : Number(row.failed_login_count || 0) + 1;
        const lockMs = computeProgressiveLockoutMs(nextCount);
        await pool.query(
          `UPDATE users
           SET failed_login_count = $1, last_failed_login_at = NOW(), locked_until = $2
           WHERE id = $3`,
          [nextCount, lockMs > 0 ? new Date(Date.now() + lockMs) : null, row.id]
        );
        await writeAuditLog({
          actorUserId: String(row.id),
          action: "admin.login_2fa_failed",
          targetType: "user",
          targetId: String(row.id),
          requestId: req.requestId,
        });
        await enforceMinAuthDelay(startMs);
        res.status(401).json({
          code: "TOTP_INVALID",
          error: "Código do autenticador inválido ou expirado.",
        });
        return;
      }
    }

    // Reset failed login counter on success
    await pool.query(
      `UPDATE users
       SET failed_login_count = 0, last_failed_login_at = NULL, locked_until = NULL
       WHERE id = $1`,
      [row.id]
    );

    const user = mapUserRow(row);
    const maxAgeMs = sessionMaxAgeFor(row.role);
    const token = await createSession(user.id, maxAgeMs);

    res.cookie(config.sessionCookieName, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.isProduction,
      path: "/",
      maxAge: maxAgeMs,
    });

    await enforceMinAuthDelay(startMs);
    res.json({ user });
  });

  const passwordLimiter = createRateLimitMiddleware(limiter, {
    bucket: "auth:password:user",
    limit: 5,
    windowMs: 15 * 60_000,
    keyFn: (req) => `u:${req.user?.id || req.ip}`,
  });

  /** Troca a senha e encerra as outras sessões (quem estiver com a conta em outro aparelho sai). */
  router.post("/password", requireAuth, passwordLimiter, async (req, res) => {
    const startMs = Date.now();
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
      return;
    }
    const r = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [req.user!.id]);
    const ok = r.rowCount
      ? await verifyPassword(parsed.data.currentPassword, String(r.rows[0].password_hash))
      : false;
    if (!ok) {
      await enforceMinAuthDelay(startMs);
      res.status(400).json({ error: "Senha atual incorreta" });
      return;
    }
    const newHash = await hashPassword(parsed.data.newPassword);
    await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [newHash, req.user!.id]);
    const token = req.cookies?.[config.sessionCookieName] as string | undefined;
    await deleteOtherSessions(req.user!.id, token);
    await writeAuditLog({
      actorUserId: req.user!.id,
      action: "user.password_changed",
      targetType: "user",
      targetId: req.user!.id,
      requestId: req.requestId,
    });
    await enforceMinAuthDelay(startMs);
    res.json({ ok: true });
  });

  /** Sai de todos os outros aparelhos sem trocar a senha. */
  router.post("/sessions/revoke-others", requireAuth, passwordLimiter, async (req, res) => {
    const token = req.cookies?.[config.sessionCookieName] as string | undefined;
    await deleteOtherSessions(req.user!.id, token);
    await writeAuditLog({
      actorUserId: req.user!.id,
      action: "user.sessions_revoked",
      targetType: "user",
      targetId: req.user!.id,
      requestId: req.requestId,
    });
    res.json({ ok: true });
  });

  router.post("/logout", requireAuth, async (req, res) => {
    const token = req.cookies?.[config.sessionCookieName] as string | undefined;
    if (token) {
      await deleteSession(token);
    }
    res.clearCookie(config.sessionCookieName, { path: "/", secure: config.isProduction, httpOnly: true, sameSite: "lax" });
    res.json({ ok: true });
  });

  router.put("/theme", requireAuth, async (req, res) => {
    const parsed = updateThemeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Tema inválido" });
      return;
    }
    await pool.query("UPDATE users SET ui_theme = $1 WHERE id = $2", [
      parsed.data.theme,
      req.user!.id,
    ]);
    res.json({ theme: parsed.data.theme });
  });

  return router;
}
