import type pg from "pg";
import { pool } from "../db/pool.js";
import { gatewayRegistry } from "../gateways/gateway.registry.js";
import { wsHub } from "../realtime/ws-hub.js";
import { SlidingWindowRateLimiter } from "./rate-limit.js";

/**
 * Dependency Injection Container (padrão seatify-events/src/deps.py):
 * Permite injetar banco, rate limiter, gateways e hub WS na factory createApp().
 */
export interface AppContainer {
  db: pg.Pool;
  rateLimiter: SlidingWindowRateLimiter;
  gateways: typeof gatewayRegistry;
  ws: typeof wsHub;
}

export function createDefaultContainer(): AppContainer {
  return {
    db: pool,
    rateLimiter: new SlidingWindowRateLimiter(),
    gateways: gatewayRegistry,
    ws: wsHub,
  };
}
