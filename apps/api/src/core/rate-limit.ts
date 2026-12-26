import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

interface RateLimitBucket {
  timestamps: number[];
  expiresAt: number;
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, RateLimitBucket>();
  private readonly maxBuckets: number;
  private readonly pruneThreshold: number;

  constructor(maxBuckets = 20_000) {
    this.maxBuckets = Math.max(100, maxBuckets);
    this.pruneThreshold = Math.min(5_000, Math.floor(this.maxBuckets * 0.75));
  }

  get size(): number {
    return this.buckets.size;
  }

  private pruneExpired(now: number) {
    for (const [k, bucket] of this.buckets.entries()) {
      if (bucket.expiresAt <= now) this.buckets.delete(k);
    }
  }

  private setBucket(key: string, bucket: RateLimitBucket) {
    // Reinsert so Map iteration order tracks least-recently-used keys first.
    this.buckets.delete(key);
    this.buckets.set(key, bucket);
  }

  consume(key: string, limit: number, windowMs: number): RateLimitResult {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = this.buckets.get(key)?.timestamps ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= limit) {
      const oldest = active[0] || now;
      const resetSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      const newest = active[active.length - 1] ?? now;
      this.setBucket(key, { timestamps: active, expiresAt: newest + windowMs });
      return { allowed: false, limit, remaining: 0, resetSeconds };
    }

    active.push(now);
    this.setBucket(key, { timestamps: active, expiresAt: now + windowMs });

    if (this.buckets.size > this.pruneThreshold) {
      this.pruneExpired(now);
    }

    if (this.buckets.size > this.maxBuckets) {
      const toEvict =
        this.buckets.size - this.maxBuckets + Math.max(1, Math.floor(this.maxBuckets * 0.1));
      let evicted = 0;
      for (const k of this.buckets.keys()) {
        this.buckets.delete(k);
        evicted += 1;
        if (evicted >= toEvict) break;
      }
    }

    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - active.length),
      resetSeconds: Math.max(1, Math.ceil(windowMs / 1000)),
    };
  }

  reset() {
    this.buckets.clear();
  }
}

export function hmacEmail(email: string): string {
  const key = config.hmacSecret || "dev-fallback-hmac-key-for-testing-only-32";
  return crypto
    .createHmac("sha256", key)
    .update(`email:${email.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 24);
}

/**
 * IP do cliente. Nunca lê X-Forwarded-For direto (o cliente forja à vontade):
 * `req.ip` só usa o cabeçalho quando `trust proxy` (TRUST_PROXY_HOPS) declara
 * quantos proxies confiáveis existem na frente da API.
 */
export function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

export function createRateLimitMiddleware(
  limiter: SlidingWindowRateLimiter,
  options: {
    bucket: string;
    limit: number;
    windowMs: number;
    keyFn?: (req: Request) => string;
  }
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const keyPart = options.keyFn
      ? options.keyFn(req)
      : req.user
        ? `u:${req.user.id}`
        : `ip:${getClientIp(req)}`;
    const fullKey = `${options.bucket}:${keyPart}`;
    const result = limiter.consume(fullKey, options.limit, options.windowMs);

    res.setHeader("X-RateLimit-Limit", String(result.limit));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    res.setHeader("X-RateLimit-Reset", String(result.resetSeconds));

    if (!result.allowed) {
      res.status(429).json({
        error: "Muitas requisições. Aguarde alguns instantes e tente novamente.",
        code: "RATE_LIMIT_EXCEEDED",
        requestId: req.requestId,
      });
      return;
    }
    next();
  };
}
