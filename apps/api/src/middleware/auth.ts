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
    next();
  });
}
