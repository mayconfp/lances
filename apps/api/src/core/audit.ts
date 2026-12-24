import type pg from "pg";
import { pool } from "../db/pool.js";

export interface AuditEntry {
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  requestId?: string | null;
}

/**
 * Grava um evento imutável em `audit_logs` (append-only via trigger PostgreSQL).
 * NUNCA passe CPF, telefone, senha, tokens ou conteúdo sensível em `metadata`.
 */
export async function writeAuditLog(
  entry: AuditEntry,
  client?: pg.PoolClient
): Promise<void> {
  const runner = client || pool;
  await runner.query(
    `INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, metadata, request_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      entry.actorUserId,
      entry.action,
      entry.targetType,
      entry.targetId ?? null,
      JSON.stringify(entry.metadata ?? {}),
      entry.requestId ?? null,
    ]
  );
}
