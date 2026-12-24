import type pg from "pg";
import { isPgUniqueViolation } from "./errors.js";

/**
 * Helper de idempotência em dupla camada (padrão seatify-events):
 * 1. Fast-path por leitura prévia na tabela `idempotency_records`.
 * 2. Gravação atômica na mesma transação; colisão concorrente captura `23505`.
 */
export async function findIdempotencyRecord(
  client: pg.PoolClient,
  key: string,
  userId: string,
  scope: string
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const res = await client.query(
    `SELECT response_status, response_body
     FROM idempotency_records
     WHERE key = $1 AND user_id = $2 AND scope = $3`,
    [key, userId, scope]
  );
  if (res.rowCount && res.rowCount > 0) {
    return {
      status: Number(res.rows[0].response_status),
      body: res.rows[0].response_body as Record<string, unknown>,
    };
  }
  return null;
}

export async function saveIdempotencyRecord(
  client: pg.PoolClient,
  key: string,
  userId: string,
  scope: string,
  status: number,
  body: Record<string, unknown>
): Promise<boolean> {
  try {
    await client.query(
      `INSERT INTO idempotency_records (key, user_id, scope, response_status, response_body)
       VALUES ($1, $2, $3, $4, $5)`,
      [key, userId, scope, status, JSON.stringify(body)]
    );
    return true;
  } catch (err) {
    if (isPgUniqueViolation(err).isUnique) {
      return false;
    }
    throw err;
  }
}
