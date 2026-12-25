import { config } from "../config.js";
import { pool } from "./pool.js";

/**
 * A API não pode falar com o banco como superusuário: com ele, um único furo de SQL viraria
 * acesso total (apagar a trava da auditoria, ler tudo, rodar comandos no servidor do banco).
 * Em produção a API se recusa a subir assim. ALLOW_DB_SUPERUSER=true libera só em emergência.
 */
export async function assertLimitedDatabaseRole(): Promise<void> {
  const r = await pool.query(
    `SELECT current_user AS name, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls
     FROM pg_roles WHERE rolname = current_user`
  );
  const row = r.rows[0] || {};
  const tooPowerful = Boolean(row.rolsuper || row.rolcreaterole || row.rolcreatedb || row.rolbypassrls);
  if (!tooPowerful) return;
  const msg =
    "[db] a API está conectada ao banco com um usuário com poder demais (superusuário). Use o usuário próprio da aplicação em DATABASE_URL.";
  if (config.isProduction && process.env.ALLOW_DB_SUPERUSER !== "true") {
    console.error(msg);
    process.exit(1);
  }
  if (config.isProduction) console.warn(msg);
}
