import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.js";
import { pool } from "../src/db/pool.js";
import { hashPassword } from "../src/services/auth.service.js";
import { getPlatformSettings, updatePlatformSettings } from "../src/services/settings.service.js";
import { createTelegramLinkCode, getTelegramStatus, handleUpdate } from "../src/services/telegram.service.js";

function testCpf(): string {
  const n = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  if (n.every((d) => d === n[0])) n[0] = (n[0] + 1) % 10;
  const dv = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += n[i] * (len + 1 - i);
    const d = (sum * 10) % 11;
    return d === 10 ? 0 : d;
  };
  n.push(dv(9));
  n.push(dv(10));
  return n.join("");
}

describe("Bot do Telegram dos admins (Telegram simulado, nada sai para a internet)", () => {
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  const userIds: string[] = [];
  const adminChat = 900_000_000 + Math.floor(Math.random() * 1_000_000);
  const strangerChat = adminChat + 1;
  let original = { max_live_auctions: 2, queue_enabled: false };
  const realToken = config.telegram.botToken;
  let updateId = 1;

  const msg = (chatId: number, text: string) =>
    handleUpdate({ update_id: updateId++, message: { chat: { id: chatId, type: "private" }, text } });
  const lastText = () => String(sent.filter((s) => s.method === "sendMessage").at(-1)?.body.text || "");

  async function user(role: "admin" | "user") {
    const s = crypto.randomBytes(4).toString("hex");
    const r = await pool.query(
      `INSERT INTO users (name, username, email, phone, cpf, state, password_hash, role, cpf_verified, referral_code)
       VALUES ('Tg Teste', $1, $2, '11988887777', $3, 'SP', $4, $5, TRUE, $1) RETURNING id`,
      [`tg_${s}`, `tg_${s}@test.local`, testCpf(), await hashPassword("Test@12345"), role]
    );
    userIds.push(String(r.rows[0].id));
    return String(r.rows[0].id);
  }

  beforeAll(async () => {
    const cur = await getPlatformSettings();
    original = { max_live_auctions: cur.max_live_auctions, queue_enabled: cur.queue_enabled };
    (config.telegram as { botToken: string }).botToken = "test-token";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        const method = String(url).split("/").pop() || "";
        sent.push({ method, body: JSON.parse(init.body) });
        const result = method === "getMe" ? { username: "lances_test_bot" } : true;
        return { status: 200, json: async () => ({ ok: true, result }) } as unknown as Response;
      })
    );
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    (config.telegram as { botToken: string }).botToken = realToken;
    await updatePlatformSettings(original);
    await pool.query(`UPDATE users SET telegram_chat_id = NULL WHERE id = ANY($1::uuid[])`, [userIds]);
    for (const id of userIds) {
      await pool.query(`DELETE FROM users WHERE id = $1`, [id]).catch(() =>
        pool.query(`UPDATE users SET is_blocked = TRUE WHERE id = $1`, [id])
      );
    }
    await pool.end();
  });

  it("só vincula com código válido de admin e ignora estranhos", async () => {
    const adminId = await user("admin");
    await msg(strangerChat, "/status");
    expect(lastText()).toContain("uso interno");

    await msg(adminChat, "ZZZZZZZZ"); // código inválido
    expect((await getTelegramStatus(adminId)).linked).toBe(false);

    const { code, botUsername } = await createTelegramLinkCode(adminId);
    expect(botUsername).toBe("lances_test_bot");
    await msg(adminChat, `/start ${code}`);
    expect(lastText()).toContain("conectado");
    expect((await getTelegramStatus(adminId)).linked).toBe(true);

    // Código é de uso único
    await msg(strangerChat, code);
    expect(lastText()).toContain("uso interno");
  });

  it("comandos do admin: /salas, /pausar e /novo com botões", async () => {
    await msg(adminChat, "/salas 4");
    expect((await getPlatformSettings()).max_live_auctions).toBe(4);
    await msg(adminChat, "/salas 999");
    expect(lastText()).toContain("de 1 a 50");

    await msg(adminChat, "/pausar");
    expect((await getPlatformSettings()).queue_enabled).toBe(false);

    await msg(adminChat, "/novo");
    const novo = sent.filter((s) => s.method === "sendMessage").at(-1)!;
    expect(String(novo.body.text)).toMatch(/Nova disputa|Nenhum produto/);
  });

  it("usuário comum nunca consegue vincular, mesmo com código", async () => {
    const userId = await user("user");
    // Código gerado para um não-admin (não deveria acontecer pelo painel) não vincula
    const { code } = await createTelegramLinkCode(userId);
    await msg(strangerChat, code);
    expect((await getTelegramStatus(userId)).linked).toBe(false);
  });
});
