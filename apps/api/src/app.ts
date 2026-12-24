import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { config } from "./config.js";
import type { AppContainer } from "./core/container.js";
import { errorHandler } from "./core/errors.js";
import { createRateLimitMiddleware } from "./core/rate-limit.js";
import {
  originCheckMiddleware,
  rejectNullBytesMiddleware,
  requestIdAndHeadersMiddleware,
} from "./core/security.middleware.js";
import { adminRouter } from "./routes/admin.routes.js";
import { createAuctionRouter } from "./routes/auction.routes.js";
import { createAuthRouter } from "./routes/auth.routes.js";
import { createMeRouter } from "./routes/me.routes.js";
import { createPaymentRouter } from "./routes/payment.routes.js";
import { publicRouter } from "./routes/public.routes.js";
import { rebuyRouter } from "./routes/rebuy.routes.js";
import { referralRouter } from "./routes/referral.routes.js";
import { createUploadRouter } from "./routes/upload.routes.js";

/**
 * Factory da aplicação Express com Injeção de Dependências (padrão seatify-events/src/main.py).
 */
export function createApp(container: AppContainer) {
  const app = express();
  app.disable("x-powered-by");
  // IP do cliente: só confia em X-Forwarded-For quando há proxy reverso declarado.
  app.set("trust proxy", config.trustProxy);

  // 1) Request ID + OWASP headers on EVERY response (including 4xx/5xx)
  app.use(requestIdAndHeadersMiddleware);

  // 2) Explicit CORS + OriginCheck anti-CSRF
  app.use(
    cors({
      origin: config.allowedOrigins,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    })
  );
  app.use(originCheckMiddleware);

  // 3) Cookies + Strict 64 KiB body limit (pattern CRM-SaaS MAX_BODY_BYTES) + null-byte guard
  app.use(cookieParser());
  app.use(
    express.json({
      limit: "64kb",
      // Webhooks: guarda o corpo exato recebido para conferir a assinatura HMAC.
      verify: (req, _res, buf) => {
        const r = req as express.Request;
        if (r.originalUrl?.startsWith("/api/webhooks/")) r.rawBody = Buffer.from(buf);
      },
    })
  );
  app.use(rejectNullBytesMiddleware);

  // 4) Global sliding-window rate limit (webhooks excluded)
  const globalLimiter = createRateLimitMiddleware(container.rateLimiter, {
    bucket: "global",
    limit: 240,
    windowMs: 60_000,
  });
  app.use((req, res, next) => {
    if (req.path.startsWith("/api/webhooks/")) {
      next();
      return;
    }
    globalLimiter(req, res, next);
  });

  // 5) Feature routers
  app.use("/api", publicRouter);
  app.use("/api/auth", createAuthRouter(container.rateLimiter));
  app.use("/api/auctions", createAuctionRouter(container.rateLimiter));
  app.use("/api", createPaymentRouter(container.rateLimiter));
  app.use("/api/rebuy", rebuyRouter);
  app.use("/api", referralRouter);
  app.use("/api/me", createMeRouter(container.rateLimiter));
  app.use("/api/uploads", createUploadRouter(container.rateLimiter));
  app.use("/api/admin", adminRouter);

  // 6) Centralized safe error handler
  app.use(errorHandler);

  return app;
}
