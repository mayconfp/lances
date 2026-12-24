import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      /** Corpo bruto (só em /api/webhooks/*), para conferir assinatura HMAC. */
      rawBody?: Buffer;
    }
  }
}

const OWASP_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy":
    "accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), usb=()",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  "Cache-Control": "no-store",
};

export function requestIdAndHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const incoming = req.headers["x-request-id"];
  const requestId =
    typeof incoming === "string" && /^[a-zA-Z0-9_-]{8,64}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader("X-Request-ID", requestId);

  for (const [k, v] of Object.entries(OWASP_HEADERS)) {
    res.setHeader(k, v);
  }
  next();
}

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * OriginCheckMiddleware (padrão CRM-SaaS):
 * Bloqueia qualquer mutação cross-site (CSRF), exceto webhooks assinados.
 */
export function originCheckMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (!STATE_CHANGING_METHODS.has(req.method)) {
    next();
    return;
  }
  if (req.path.startsWith("/api/webhooks/")) {
    next();
    return;
  }

  const secFetchSite = req.headers["sec-fetch-site"];
  if (secFetchSite === "cross-site") {
    res.status(403).json({
      error: "Requisição cross-site recusada por segurança",
      requestId: req.requestId,
    });
    return;
  }

  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.length > 0) {
    const allowed = config.allowedOrigins.includes(origin);
    if (!allowed) {
      res.status(403).json({
        error: "Origem não autorizada",
        requestId: req.requestId,
      });
      return;
    }
  }

  next();
}

function containsNullByte(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (typeof value === "string") return value.includes("\u0000");
  if (Array.isArray(value)) return value.some((v) => containsNullByte(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.values(value).some((v) => containsNullByte(v, depth + 1));
  }
  return false;
}

export function rejectNullBytesMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (containsNullByte(req.query) || containsNullByte(req.body)) {
    res.status(400).json({
      error: "Caracteres inválidos detectados na entrada",
      requestId: req.requestId,
    });
    return;
  }
  next();
}
