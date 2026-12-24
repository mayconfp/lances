import crypto from "node:crypto";
import { formatBrlFromCents } from "@lances/shared";
import { config } from "../config.js";
import { writeAuditLog } from "../core/audit.js";
import { pool } from "../db/pool.js";
import {
  createQuickAuction,
  fillLiveSlotsFromQueue,
  listQueue,
  repeatAuction,
  START_AUCTION_SET_SQL,
} from "./auction-queue.service.js";
import { getAuctionDtoById } from "./auction-engine.service.js";
import { wsHub } from "../realtime/ws-hub.js";
import { getPlatformSettings, updatePlatformSettings } from "./settings.service.js";

/**
 * Bot do Telegram para os admins.
 *
 * - Usa "long polling" (só conexões de saída para api.telegram.org): não abre nenhuma
 *   porta nem rota pública na API.
 * - Só responde em chat privado com um Telegram vinculado a um admin ativo
 *   (vínculo por código de uso único gerado no painel). Qualquer outro chat é ignorado.
 * - Saques e pagamentos nunca são aprovados por aqui: o bot só avisa.
 */

type InlineButton = { text: string; callback_data: string };
type Keyboard = InlineButton[][];

interface TgUser {
  id: string;
  name: string;
}

const API_BASE = "https://api.telegram.org";
const LINK_CODE_TTL_MIN = 10;

let running = false;
let stopRequested = false;
let offset = 0;
let alertsTimer: NodeJS.Timeout | null = null;

// Rascunho do fluxo /novo por chat (memória; some se a API reiniciar).
const drafts = new Map<string, { productId?: string; productName?: string; opening?: number | null; mult?: number }>();
// Limite simples por chat: 30 ações por minuto.
const rate = new Map<string, { count: number; resetAt: number }>();

export function isTelegramConfigured(): boolean {
  return Boolean(config.telegram.botToken);
}

async function tg<T = unknown>(method: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<T | null> {
  if (!isTelegramConfigured()) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}/bot${config.telegram.botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
    if (!json?.ok) {
      // Nunca loga a URL (contém o token).
      if (method !== "getUpdates") console.warn(`[telegram] ${method} falhou: ${json?.description || res.status}`);
      return null;
    }
    return json.result ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function send(chatId: string, text: string, keyboard?: Keyboard) {
  await tg("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  });
}

function hashCode(code: string): string {
  return crypto.createHash("sha256").update(`tg-link:${code.toUpperCase()}`).digest("hex");
}

/** Código de uso único (10 min) que o admin manda para o bot para vincular o Telegram. */
export async function createTelegramLinkCode(userId: string): Promise<{ code: string; botUsername: string | null; expiresInMinutes: number }> {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(8);
  const code = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  await pool.query(`DELETE FROM telegram_link_codes WHERE user_id = $1 AND used_at IS NULL`, [userId]);
  await pool.query(
    `INSERT INTO telegram_link_codes (code_hash, user_id, expires_at)
     VALUES ($1, $2, NOW() + make_interval(mins => $3))`,
    [hashCode(code), userId, LINK_CODE_TTL_MIN]
  );
  const me = await tg<{ username?: string }>("getMe", {});
  return { code, botUsername: me?.username ?? null, expiresInMinutes: LINK_CODE_TTL_MIN };
}

export async function getTelegramStatus(userId: string) {
  const r = await pool.query(`SELECT telegram_chat_id FROM users WHERE id = $1`, [userId]);
  return { configured: isTelegramConfigured(), linked: Boolean(r.rows[0]?.telegram_chat_id) };
}

export async function unlinkTelegram(userId: string) {
  await pool.query(`UPDATE users SET telegram_chat_id = NULL WHERE id = $1`, [userId]);
}

/** Admin ativo vinculado a este chat, ou null. */
async function adminForChat(chatId: string): Promise<TgUser | null> {
  const r = await pool.query(
    `SELECT id, name FROM users
     WHERE telegram_chat_id = $1 AND role = 'admin' AND is_blocked = FALSE AND deleted_at IS NULL`,
    [chatId]
  );
  return r.rows[0] ? { id: String(r.rows[0].id), name: String(r.rows[0].name) } : null;
}

async function tryLink(chatId: string, raw: string): Promise<boolean> {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z0-9]{8}$/.test(code)) return false;
  const r = await pool.query(
    `UPDATE telegram_link_codes SET used_at = NOW()
     WHERE code_hash = $1 AND used_at IS NULL AND expires_at > NOW()
     RETURNING user_id`,
    [hashCode(code)]
  );
  if (!r.rows[0]) return false;
  const userId = String(r.rows[0].user_id);
  const u = await pool.query(`SELECT role, is_blocked FROM users WHERE id = $1`, [userId]);
  if (u.rows[0]?.role !== "admin" || u.rows[0]?.is_blocked) return false;
  // Um chat só pode estar ligado a um admin.
  await pool.query(`UPDATE users SET telegram_chat_id = NULL WHERE telegram_chat_id = $1`, [chatId]);
  await pool.query(`UPDATE users SET telegram_chat_id = $1 WHERE id = $2`, [chatId, userId]);
  await writeAuditLog({ actorUserId: userId, action: "telegram.linked", targetType: "user", targetId: userId });
  return true;
}

function rateLimited(chatId: string): boolean {
  const now = Date.now();
  const r = rate.get(chatId);
  if (!r || r.resetAt < now) {
    rate.set(chatId, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  r.count += 1;
  return r.count > 30;
}

function fmtDuration(secs: number | null): string {
  if (!secs) return "reta final direto";
  if (secs >= 86400) return `${+(secs / 86400).toFixed(1)} dia(s)`;
  if (secs >= 3600) return `${+(secs / 3600).toFixed(1)} h`;
  return `${Math.round(secs / 60)} min`;
}

function fmtRemaining(endsAt: Date | null): string {
  if (!endsAt) return "-";
  const s = Math.max(0, Math.round((endsAt.getTime() - Date.now()) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

const REAL_REVENUE_SQL = `
  COALESCE((
    SELECT SUM(CASE
      WHEN b.paid_spent > 0 OR b.bonus_spent > 0 OR b.courtesy_spent > 0 THEN b.paid_spent
      WHEN b.token_bucket = 'paid' THEN a.bid_cost_tokens
      ELSE 0 END)
    FROM bids b JOIN users u ON u.id = b.user_id
    WHERE b.auction_id = a.id AND u.email NOT LIKE '%@sys.internal'
  ), 0)::int * 100`;

const TARGET_SQL = `CASE WHEN a.target_revenue_cents > 0 THEN a.target_revenue_cents
                         ELSE ROUND(p.retail_price_cents * a.revenue_multiplier)::bigint END`;

// ---------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------

const HELP = [
  "<b>Comandos</b>",
  "/status — disputas ao vivo, preço, lances reais e meta",
  "/fila — próximas da fila (topo, tirar, iniciar)",
  "/novo — criar disputa com botões",
  "/repetir — subir de novo uma disputa encerrada",
  "/pausar · /retomar — desliga ou liga a fila automática",
  "/salas 3 — quantas disputas ao vivo ao mesmo tempo",
  "/estoque — produtos com pouco estoque",
  "/ajuda — esta lista",
].join("\n");

async function cmdStatus(chatId: string) {
  const settings = await getPlatformSettings();
  const r = await pool.query(
    `SELECT a.id, a.price_cents, a.ends_at, p.name, ${REAL_REVENUE_SQL} AS real_cents, ${TARGET_SQL} AS target_cents,
            (SELECT COUNT(*) FROM bids b JOIN users u ON u.id = b.user_id
              WHERE b.auction_id = a.id AND u.email NOT LIKE '%@sys.internal')::int AS real_bids
     FROM auctions a JOIN products p ON p.id = a.product_id
     WHERE a.status = 'live' ORDER BY a.ends_at ASC LIMIT 20`
  );
  const q = await pool.query(`SELECT COUNT(*)::int AS n FROM auctions WHERE status = 'scheduled' AND queue_position IS NOT NULL`);
  const head = `<b>Ao vivo: ${r.rowCount}</b> · fila ${settings.queue_enabled ? "ligada" : "desligada"} (${settings.max_live_auctions} salas) · ${q.rows[0].n} na fila`;
  if (!r.rowCount) return send(chatId, `${head}\n\nNenhuma disputa ao vivo.`);
  const lines = r.rows.map((row) => {
    const real = Number(row.real_cents);
    const target = Number(row.target_cents);
    const pct = target > 0 ? Math.min(100, Math.round((real / target) * 100)) : 0;
    return `• <b>${esc(String(row.name))}</b>\n  ${formatBrlFromCents(Number(row.price_cents))} · faltam ${fmtRemaining(row.ends_at ? new Date(row.ends_at) : null)}\n  ${row.real_bids} lances reais · ${formatBrlFromCents(real)} de ${formatBrlFromCents(target)} (${pct}%)`;
  });
  return send(chatId, `${head}\n\n${lines.join("\n")}`);
}

async function cmdFila(chatId: string) {
  const items = await listQueue();
  if (!items.length) return send(chatId, "A fila está vazia. Use /novo ou /repetir.");
  const top = items.slice(0, 8);
  const text = top
    .map(
      (it, i) =>
        `${i + 1}. <b>${esc(it.product.name)}</b> — loja ${fmtDuration(it.openingSeconds)}, meta ${
          it.targetRevenueCents > 0 ? formatBrlFromCents(it.targetRevenueCents) : `${it.revenueMultiplier}x`
        }${it.autoRequeue ? ", volta p/ fila" : ""}${it.blockedReason ? ` ⚠️ ${it.blockedReason}` : ""}`
    )
    .join("\n");
  const kb: Keyboard = top.map((it, i) => [
    { text: `${i + 1} ▶ Iniciar`, callback_data: `qs:${it.auctionId}` },
    { text: "⏫ Topo", callback_data: `qt:${it.auctionId}` },
    { text: "✖ Tirar", callback_data: `qr:${it.auctionId}` },
  ]);
  return send(chatId, `<b>Fila (${items.length})</b>\n${text}${items.length > 8 ? `\n… e mais ${items.length - 8}` : ""}`, kb);
}

async function cmdNovo(chatId: string) {
  drafts.set(chatId, {});
  const r = await pool.query(
    `SELECT id, name, stock, retail_price_cents FROM products
     WHERE active = TRUE AND archived_at IS NULL AND stock > 0
     ORDER BY name ASC LIMIT 12`
  );
  if (!r.rowCount) return send(chatId, "Nenhum produto ativo com estoque. Cadastre ou ajuste o estoque no painel.");
  const kb: Keyboard = r.rows.map((p) => [
    { text: `${String(p.name).slice(0, 40)} (${formatBrlFromCents(Number(p.retail_price_cents))}, est. ${p.stock})`, callback_data: `np:${p.id}` },
  ]);
  return send(chatId, "<b>Nova disputa</b>\n1/3 · Escolha o produto:", kb);
}

async function cmdRepetir(chatId: string) {
  const r = await pool.query(
    `SELECT a.id, a.status, a.finished_at, p.name, a.winner_id IS NOT NULL AS had_winner
     FROM auctions a JOIN products p ON p.id = a.product_id
     WHERE a.status IN ('finished', 'canceled') AND p.archived_at IS NULL
     ORDER BY a.finished_at DESC NULLS LAST LIMIT 8`
  );
  if (!r.rowCount) return send(chatId, "Nenhuma disputa encerrada para repetir.");
  const kb: Keyboard = r.rows.map((a) => [
    { text: `🔁 ${String(a.name).slice(0, 34)}${a.status === "canceled" ? " (cancelada)" : a.had_winner ? "" : " (sem vencedor)"}`, callback_data: `rp:${a.id}` },
  ]);
  return send(chatId, "<b>Subir de novo</b> (mesma configuração, entra no fim da fila):", kb);
}

async function cmdEstoque(chatId: string) {
  const r = await pool.query(
    `SELECT name, stock FROM products WHERE active = TRUE AND archived_at IS NULL AND stock <= 2 ORDER BY stock ASC, name LIMIT 20`
  );
  if (!r.rowCount) return send(chatId, "Todos os produtos ativos têm 3 ou mais unidades.");
  return send(chatId, `<b>Estoque baixo</b>\n${r.rows.map((p) => `• ${esc(String(p.name))}: ${p.stock}`).join("\n")}`);
}

async function handleText(chatId: string, admin: TgUser, text: string) {
  const [cmdRaw, ...args] = text.trim().split(/\s+/);
  const cmd = (cmdRaw || "").toLowerCase().replace(/@.*$/, "");
  switch (cmd) {
    case "/start":
    case "/ajuda":
    case "/help":
      return send(chatId, `Olá, ${esc(admin.name.split(" ")[0] || "admin")}!\n\n${HELP}`);
    case "/status":
      return cmdStatus(chatId);
    case "/fila":
      return cmdFila(chatId);
    case "/novo":
      return cmdNovo(chatId);
    case "/repetir":
      return cmdRepetir(chatId);
    case "/estoque":
      return cmdEstoque(chatId);
    case "/pausar":
    case "/retomar": {
      const on = cmd === "/retomar";
      await updatePlatformSettings({ queue_enabled: on });
      await writeAuditLog({ actorUserId: admin.id, action: on ? "auction.queue_enabled" : "auction.queue_disabled", targetType: "settings", metadata: { via: "telegram" } });
      if (on) await fillLiveSlotsFromQueue().catch(() => undefined);
      return send(chatId, on ? "▶️ Fila automática <b>ligada</b>." : "⏸ Fila automática <b>pausada</b>. Nada entra no ar sozinho.");
    }
    case "/salas": {
      const n = Number(args[0]);
      if (!Number.isInteger(n) || n < 1 || n > 50) return send(chatId, "Use assim: <code>/salas 3</code> (de 1 a 50).");
      await updatePlatformSettings({ max_live_auctions: n });
      await writeAuditLog({ actorUserId: admin.id, action: "auction.queue_max_live", targetType: "settings", metadata: { via: "telegram", n } });
      await fillLiveSlotsFromQueue().catch(() => undefined);
      return send(chatId, `Agora a fila mantém até <b>${n}</b> disputa(s) ao vivo.`);
    }
    default:
      return send(chatId, HELP);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handleCallback(chatId: string, admin: TgUser, data: string) {
  const [kind, value = ""] = data.split(":");
  const audit = (action: string, targetId: string | null, metadata: Record<string, unknown> = {}) =>
    writeAuditLog({ actorUserId: admin.id, action, targetType: "auction", targetId, metadata: { via: "telegram", ...metadata } });

  // Fluxo /novo
  if (kind === "np" && UUID_RE.test(value)) {
    const p = await pool.query(`SELECT name FROM products WHERE id = $1 AND active = TRUE AND archived_at IS NULL`, [value]);
    if (!p.rows[0]) return send(chatId, "Produto não encontrado.");
    drafts.set(chatId, { productId: value, productName: String(p.rows[0].name) });
    return send(chatId, `<b>${esc(String(p.rows[0].name))}</b>\n2/3 · Tempo na loja:`, [
      [
        { text: "1 h", callback_data: "no:3600" },
        { text: "2 h", callback_data: "no:7200" },
        { text: "6 h", callback_data: "no:21600" },
      ],
      [
        { text: "12 h", callback_data: "no:43200" },
        { text: "1 dia", callback_data: "no:86400" },
        { text: "Só reta final", callback_data: "no:0" },
      ],
    ]);
  }
  if (kind === "no") {
    const d = drafts.get(chatId);
    if (!d?.productId) return send(chatId, "Comece de novo com /novo.");
    const secs = Number(value);
    d.opening = secs > 0 ? Math.min(604800, secs) : null;
    return send(chatId, "3/3 · Meta (× preço de loja):", [
      [
        { text: "2x", callback_data: "nm:2" },
        { text: "3x", callback_data: "nm:3" },
        { text: "5x", callback_data: "nm:5" },
        { text: "10x", callback_data: "nm:10" },
      ],
    ]);
  }
  if (kind === "nm") {
    const d = drafts.get(chatId);
    if (!d?.productId) return send(chatId, "Comece de novo com /novo.");
    // Mesmo mínimo do painel: meta nunca abaixo de 1x o preço de loja.
    d.mult = Math.min(100, Math.max(1, Number(value) || 5));
    return send(
      chatId,
      `<b>${esc(d.productName || "")}</b>\nLoja ${fmtDuration(d.opening ?? null)} · meta ${d.mult}x · trava ligada\n\nComo subir?`,
      [
        [{ text: "▶ Iniciar agora", callback_data: "nc:now" }],
        [{ text: "📋 Colocar na fila", callback_data: "nc:queue" }],
        [{ text: "🔁 Fila + volta se não bater a meta", callback_data: "nc:queue_requeue" }],
        [{ text: "Cancelar", callback_data: "nc:cancel" }],
      ]
    );
  }
  if (kind === "nc") {
    const d = drafts.get(chatId);
    drafts.delete(chatId);
    if (value === "cancel") return send(chatId, "Cancelado.");
    if (!d?.productId || !d.mult) return send(chatId, "Comece de novo com /novo.");
    const mode = value === "now" ? "now" : value === "queue_requeue" ? "queue_requeue" : "queue";
    const id = await createQuickAuction({ productId: d.productId, openingSeconds: d.opening ?? null, revenueMultiplier: d.mult, mode });
    await audit("auction.created", id, { mode });
    if (mode !== "now") await fillLiveSlotsFromQueue().catch(() => undefined);
    const st = await pool.query(`SELECT status FROM auctions WHERE id = $1`, [id]);
    return send(chatId, st.rows[0]?.status === "live" ? `✅ <b>${esc(d.productName || "")}</b> está no ar.` : `✅ <b>${esc(d.productName || "")}</b> entrou na fila.`);
  }

  if (!UUID_RE.test(value)) return;

  if (kind === "rp") {
    try {
      const id = await repeatAuction(value, true);
      await audit("auction.repeated", id, { from: value });
      await fillLiveSlotsFromQueue().catch(() => undefined);
      return send(chatId, "✅ Subiu de novo: entrou no fim da fila.");
    } catch (err) {
      return send(chatId, `Não deu: ${esc((err as Error).message)}`);
    }
  }
  if (kind === "qt") {
    await pool.query(
      `UPDATE auctions SET queue_position = COALESCE((SELECT MIN(queue_position) FROM auctions WHERE queue_position IS NOT NULL), 1) - 1
       WHERE id = $1 AND status = 'scheduled' AND queue_position IS NOT NULL`,
      [value]
    );
    await audit("auction.queue_top", value);
    await fillLiveSlotsFromQueue().catch(() => undefined);
    return cmdFila(chatId);
  }
  if (kind === "qr") {
    await pool.query(`UPDATE auctions SET queue_position = NULL WHERE id = $1 AND status = 'scheduled'`, [value]);
    await audit("auction.queue_remove", value);
    return cmdFila(chatId);
  }
  if (kind === "qs") {
    const r = await pool.query(
      `UPDATE auctions a SET ${START_AUCTION_SET_SQL}
       FROM products p
       WHERE a.id = $1 AND a.status = 'scheduled' AND p.id = a.product_id AND p.active = TRUE AND p.archived_at IS NULL AND p.stock > 0
       RETURNING a.id`,
      [value]
    );
    if (!r.rowCount) return send(chatId, "Não foi possível iniciar (já saiu da fila ou o produto está sem estoque).");
    const dto = await getAuctionDtoById(value);
    if (dto) wsHub.broadcastAuctionUpdate(dto);
    await audit("auction.started", value);
    return send(chatId, "✅ Iniciada agora.");
  }
}

// ---------------------------------------------------------------------------
// Recebimento (long polling)
// ---------------------------------------------------------------------------

export interface TgUpdate {
  update_id: number;
  message?: { chat: { id: number; type: string }; text?: string };
  callback_query?: { id: string; data?: string; message?: { chat: { id: number; type: string } } };
}

/** Exportado para testes. */
export async function handleUpdate(u: TgUpdate) {
  if (u.callback_query) {
    const cq = u.callback_query;
    await tg("answerCallbackQuery", { callback_query_id: cq.id });
    const chat = cq.message?.chat;
    if (!chat || chat.type !== "private" || !cq.data) return;
    const chatId = String(chat.id);
    if (rateLimited(chatId)) return;
    const admin = await adminForChat(chatId);
    if (!admin) return;
    await handleCallback(chatId, admin, cq.data);
    return;
  }
  const msg = u.message;
  if (!msg || msg.chat.type !== "private" || !msg.text) return;
  const chatId = String(msg.chat.id);
  if (rateLimited(chatId)) return;
  const text = msg.text.trim();

  const admin = await adminForChat(chatId);
  if (!admin) {
    // Vincular: "/start CODIGO" ou só o código.
    const candidate = text.startsWith("/start") ? text.split(/\s+/)[1] || "" : text;
    if (await tryLink(chatId, candidate)) {
      const linked = await adminForChat(chatId);
      await send(chatId, `✅ Telegram conectado ao painel.\n\n${HELP}`);
      if (linked) console.log("[telegram] admin vinculado");
      return;
    }
    await send(chatId, "Este bot é de uso interno. Para conectar, gere um código no painel admin (Config → Telegram) e envie aqui.");
    return;
  }
  await handleText(chatId, admin, text);
}

async function pollLoop() {
  while (!stopRequested) {
    const updates = await tg<TgUpdate[]>(
      "getUpdates",
      { offset, timeout: 25, allowed_updates: ["message", "callback_query"] },
      35_000
    );
    if (!updates) {
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }
    for (const u of updates) {
      offset = u.update_id + 1;
      try {
        await handleUpdate(u);
      } catch (err) {
        console.error("[telegram] erro ao processar mensagem:", (err as Error).message);
      }
    }
  }
  running = false;
}

// ---------------------------------------------------------------------------
// Alertas automáticos
// ---------------------------------------------------------------------------

async function adminChats(): Promise<string[]> {
  const r = await pool.query(
    `SELECT telegram_chat_id FROM users
     WHERE telegram_chat_id IS NOT NULL AND role = 'admin' AND is_blocked = FALSE AND deleted_at IS NULL`
  );
  return r.rows.map((x) => String(x.telegram_chat_id));
}

// Nos testes automáticos nunca manda alerta para o Telegram real dos admins.
const IN_TESTS = Boolean(process.env.VITEST);

export async function notifyAdmins(text: string): Promise<void> {
  if (!isTelegramConfigured() || IN_TESTS) return;
  for (const chatId of await adminChats()) await send(chatId, text);
}

let lastCheck = new Date();
const metaNotified = new Set<string>();

async function alertsTick() {
  const since = lastCheck;
  const now = new Date();

  // Encerradas
  const fin = await pool.query(
    `SELECT a.id, a.price_cents, p.name, p.cost_cents, w.name AS winner_name,
            (w.email LIKE '%@sys.internal') AS winner_is_system,
            ${REAL_REVENUE_SQL} AS real_cents, ${TARGET_SQL} AS target_cents
     FROM auctions a
     JOIN products p ON p.id = a.product_id
     LEFT JOIN users w ON w.id = a.winner_id
     WHERE a.status = 'finished' AND a.finished_at > $1 AND a.finished_at <= $2`,
    [since, now]
  );
  for (const a of fin.rows) {
    const real = Number(a.real_cents);
    const net = real + Number(a.price_cents) - Number(a.cost_cents || 0);
    const who = a.winner_name
      ? `${esc(String(a.winner_name))} (${a.winner_is_system ? "perfil do sistema" : "cliente real"})`
      : "ninguém arrematou";
    await notifyAdmins(
      `🏁 <b>Encerrou: ${esc(String(a.name))}</b>\nVencedor: ${who}\nArremate: ${formatBrlFromCents(Number(a.price_cents))}\nLances pagos: ${formatBrlFromCents(real)} de ${formatBrlFromCents(Number(a.target_cents))}\nResultado estimado: ${formatBrlFromCents(net)}`
    );
    metaNotified.delete(String(a.id));
  }

  // Bateu a meta (ao vivo)
  const live = await pool.query(
    `SELECT a.id, p.name, ${REAL_REVENUE_SQL} AS real_cents, ${TARGET_SQL} AS target_cents
     FROM auctions a JOIN products p ON p.id = a.product_id WHERE a.status = 'live'`
  );
  for (const a of live.rows) {
    const id = String(a.id);
    if (!metaNotified.has(id) && Number(a.target_cents) > 0 && Number(a.real_cents) >= Number(a.target_cents)) {
      metaNotified.add(id);
      await notifyAdmins(`🎯 <b>Bateu a meta: ${esc(String(a.name))}</b>\n${formatBrlFromCents(Number(a.real_cents))} em lances pagos.`);
    }
  }

  // Ganhador pagou
  const paid = await pool.query(
    `SELECT pay.amount_cents, p.name, u.name AS user_name
     FROM payments pay
     JOIN auctions a ON a.id = pay.auction_id
     JOIN products p ON p.id = a.product_id
     JOIN users u ON u.id = pay.user_id
     WHERE pay.kind = 'auction_win' AND pay.status = 'paid' AND pay.paid_at > $1 AND pay.paid_at <= $2`,
    [since, now]
  );
  for (const p of paid.rows) {
    await notifyAdmins(`💰 <b>Ganhador pagou</b>: ${esc(String(p.user_name))} — ${esc(String(p.name))} (${formatBrlFromCents(Number(p.amount_cents))}). Prepare o envio no painel.`);
  }

  // Saques pendentes novos
  const payouts = await pool.query(
    `SELECT r.amount_cents, r.kind, u.name AS user_name
     FROM referral_redemptions r JOIN users u ON u.id = r.user_id
     WHERE r.status = 'pending' AND r.created_at > $1 AND r.created_at <= $2`,
    [since, now]
  );
  for (const r of payouts.rows) {
    await notifyAdmins(
      `🏦 <b>Saque pendente</b>${r.kind === "prize" ? " (prêmio em dinheiro)" : ""}: ${esc(String(r.user_name))} — ${formatBrlFromCents(Number(r.amount_cents))}. Aprovação só pelo painel.`
    );
  }

  lastCheck = now;
}

/** Aviso imediato quando uma rodada reinicia sem bater a meta (chamado pelo timer). */
export async function notifyRoundReset(productName: string, realCents: number, requeued: boolean) {
  await notifyAdmins(
    `⏱ <b>Não bateu a meta: ${esc(productName)}</b>\nArrecadou ${formatBrlFromCents(realCents)} em lances pagos. ${
      requeued ? "Voltou para o fim da fila." : "Ficou agendada, esperando vocês."
    }`
  ).catch(() => undefined);
}

export function startTelegramBot(): () => void {
  if (!isTelegramConfigured() || running || IN_TESTS) return () => undefined;
  running = true;
  stopRequested = false;
  lastCheck = new Date();
  void tg("setMyCommands", {
    commands: [
      { command: "status", description: "Disputas ao vivo e metas" },
      { command: "fila", description: "Fila automática" },
      { command: "novo", description: "Criar disputa" },
      { command: "repetir", description: "Subir de novo uma encerrada" },
      { command: "pausar", description: "Pausar a fila" },
      { command: "retomar", description: "Ligar a fila" },
      { command: "salas", description: "Quantas ao vivo (ex.: /salas 3)" },
      { command: "estoque", description: "Estoque baixo" },
      { command: "ajuda", description: "Lista de comandos" },
    ],
  });
  void pollLoop();
  let alerting = false;
  alertsTimer = setInterval(() => {
    if (alerting) return;
    alerting = true;
    alertsTick()
      .catch((err) => console.error("[telegram] alertas:", (err as Error).message))
      .finally(() => {
        alerting = false;
      });
  }, 10_000);
  console.log("[telegram] bot dos admins ligado");
  return () => {
    stopRequested = true;
    if (alertsTimer) clearInterval(alertsTimer);
  };
}
