/**
 * Emergência: o admin perdeu o celular do autenticador.
 * Só roda no servidor (precisa do acesso SSH): desliga a verificação em duas etapas da conta
 * e derruba todas as sessões dela. No próximo login o painel pede para configurar de novo.
 *
 * Uso: ADMIN_EMAIL=admin@exemplo.com npm run admin:reset-2fa
 */
import { pool } from "../db/pool.js";

async function main() {
  const email = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (!email) throw new Error("Informe ADMIN_EMAIL.");
  const r = await pool.query(
    `UPDATE users
     SET totp_secret_enc = NULL, totp_enabled = FALSE, totp_enabled_at = NULL, totp_last_counter = NULL
     WHERE email = $1 AND role = 'admin'
     RETURNING id`,
    [email]
  );
  if (!r.rowCount) throw new Error("Nenhuma conta de admin com esse e-mail.");
  const id = String(r.rows[0].id);
  await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [id]);
  await pool.query(
    `INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, metadata)
     VALUES (NULL, 'admin.2fa_reset_by_server', 'user', $1, '{}'::jsonb)`,
    [id]
  );
  console.log("[admin:reset-2fa] verificação em duas etapas desligada e sessões encerradas.");
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error("[admin:reset-2fa]", err instanceof Error ? err.message : err);
    await pool.end();
    process.exit(1);
  });
