import type { UserPublic } from "@lances/shared";
import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";
import { getUserBySessionToken } from "../services/auth.service.js";

declare global {
  namespace Express {
    interface Request {
      user?: UserPublic;
    }
  }
}

export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  try {
    const token = req.cookies?.[config.sessionCookieName] as string | undefined;
    if (token) {
      const user = await getUserBySessionToken(token);
      if (user) {
        req.user = user;
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const token = req.cookies?.[config.sessionCookieName] as string | undefined;
    if (!token) {
      res.status(401).json({ error: "Faça login para continuar" });
      return;
    }
    const user = await getUserBySessionToken(token);
    if (!user) {
      res.status(401).json({ error: "Sessão expirada. Faça login novamente." });
      return;
    }
    if (user.isBlocked) {
      res.status(403).json({ error: "Sua conta está temporariamente suspensa." });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

/** Admin que pode usar o painel: com a verificação em duas etapas ligada (quando ela é exigida). */
export function isVerifiedAdmin(user: UserPublic | undefined): boolean {
  if (!user || user.role !== "admin") return false;
  return !config.adminRequire2fa || Boolean(user.twoFactorEnabled);
}

/** Rotas do painel que o admin usa para ligar a verificação em duas etapas. */
const TWO_FACTOR_SETUP_PATHS = new Set(["/security/2fa", "/security/2fa/setup", "/security/2fa/enable"]);

export async function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction
) {
  await requireAuth(req, res, () => {
    if (!req.user || req.user.role !== "admin") {
      res.status(403).json({ error: "Acesso restrito a administradores" });
      return;
    }
    if (!isVerifiedAdmin(req.user) && !TWO_FACTOR_SETUP_PATHS.has(req.path)) {
      res.status(403).json({
        code: "ADMIN_2FA_REQUIRED",
        error: "Ligue a verificação em duas etapas para usar o painel.",
      });
      return;
    }
    next();
  });
}
