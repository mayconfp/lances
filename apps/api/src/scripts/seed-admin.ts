/**
 * Script CLI privilegiado para criar ou atualizar a conta ADMIN.
 * Seguindo o padrão de segurança do CRM-SaaS (ADR 010):
 * NENHUMA rota HTTP pode criar ou promover administradores.
 *
 * Uso:
 *   npm run seed:admin
 *   ADMIN_EMAIL=voce@empresa.com ADMIN_PASSWORD=SenhaForte! npm run seed:admin
 */
import { cleanDigits, isValidCpf } from "@lances/shared";
import { pool } from "../db/pool.js";
import { hashPassword } from "../services/auth.service.js";

async function seedAdmin() {
  const email = (process.env.ADMIN_EMAIL || "admin@lanceplay.local")
    .trim()
    .toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "Admin@123";
  const name = (process.env.ADMIN_NAME || "Maycon Admin").trim();
  const phone = cleanDigits(process.env.ADMIN_PHONE || "11999990001");
  const cpf = cleanDigits(process.env.ADMIN_CPF || "11144477735");

  if (!isValidCpf(cpf)) {
    throw new Error("ADMIN_CPF inválido (falhou validação módulo 11).");
  }
  if (password.length < 8) {
    throw new Error("ADMIN_PASSWORD deve ter pelo menos 8 caracteres.");
  }

  const passwordHash = await hashPassword(password);

  const existing = await pool.query(
    "SELECT id FROM users WHERE email = $1 OR cpf = $2 LIMIT 1",
    [email, cpf]
  );

  let adminId: string;
  if (existing.rowCount && existing.rowCount > 0) {
    adminId = String(existing.rows[0].id);
    await pool.query(
      `UPDATE users
       SET role = 'admin',
           password_hash = $1,
           cpf_verified = TRUE,
           is_blocked = FALSE,
           self_excluded_until = NULL,
           locked_until = NULL,
           failed_login_count = 0
       WHERE id = $2`,
      [passwordHash, adminId]
    );
    console.log(`[seed:admin] conta admin atualizada (id=${adminId}, email=${email})`);
  } else {
    const ins = await pool.query(
      `INSERT INTO users (
         name, username, email, phone, cpf, state, password_hash, role,
         paid_tokens, bonus_tokens, courtesy_tokens, cpf_verified, referral_code
       ) VALUES ($1, 'admin', $2, $3, $4, 'SP', $5, 'admin', 150, 30, 20, TRUE, 'admin')
       RETURNING id`,
      [name, email, phone, cpf, passwordHash]
    );
    adminId = String(ins.rows[0].id);
    console.log(`[seed:admin] conta admin criada (id=${adminId}, email=${email})`);
  }

  await pool.query(
    `INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, metadata)
     VALUES (NULL, 'admin.seeded', 'user', $1, $2)`,
    [adminId, JSON.stringify({ via: "cli_script", email })]
  );
}

seedAdmin()
  .then(async () => {
    await pool.end();
  })
  .catch(async (err) => {
    console.error("[seed:admin] falha:", err instanceof Error ? err.message : err);
    await pool.end();
    process.exit(1);
  });
