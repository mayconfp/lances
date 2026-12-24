import crypto from "node:crypto";
import { fakerPT_BR as faker } from "@faker-js/faker";
import { formatShortName } from "@lances/shared";
import type pg from "pg";
import { pool, withTransaction } from "../db/pool.js";
import { wsHub } from "../realtime/ws-hub.js";
import { getAuctionDtoById } from "./auction-engine.service.js";
import { getAuctionRealRevenueCents, getEffectiveTargetRevenueCents } from "./auction-meta.js";
import { mapBidRow } from "./mappers.js";
import { notifyRoundReset } from "./telegram.service.js";

const extendTargetCache = new Map<string, number>();
const duelCooldownTarget = new Map<string, number>();
const pendingExtendTimers = new Map<
  string,
  { endsAtMs: number; timer: ReturnType<typeof setTimeout> }
>();
const inFlightExtends = new Set<string>();
const openingWarmupNextAt = new Map<string, number>();
const openingWarmupCap = new Map<string, number>();
const auctionPaceWave = new Map<string, { regime: PaceRegime; untilMs: number }>();

const MIN_GLOBAL_NON_WINNER_POOL = 80;

export type PaceRegime = "calm" | "mixed" | "heated";
export type BotPersonality = "sniper" | "balanced" | "eager";
export type BotGender = "male" | "female";

function normalizeNamePart(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const MALE_FIRST_NAMES = new Set(
  (faker.definitions.person.first_name?.male ?? []).map(normalizeNamePart)
);
const FEMALE_FIRST_NAMES = new Set(
  (faker.definitions.person.first_name?.female ?? []).map(normalizeNamePart)
);
const MALE_ENDING_IN_A = new Set([
  "luca",
  "lucca",
  "caua",
  "joshua",
  "nicola",
  "mustafa",
]);

export function inferBotGender(fullName: string): BotGender {
  const cleaned = normalizeNamePart(
    fullName.replace(/^(Sr\.|Sra\.|Dr\.|Dra\.|Srta\.)\s+/i, "")
  );
  const parts = cleaned.split(" ").filter(Boolean);
  const compound = parts.slice(0, 2).join(" ");
  if (compound) {
    if (MALE_FIRST_NAMES.has(compound)) return "male";
    if (FEMALE_FIRST_NAMES.has(compound)) return "female";
  }
  const first = parts[0] || "";
  if (first) {
    if (MALE_FIRST_NAMES.has(first)) return "male";
    if (FEMALE_FIRST_NAMES.has(first)) return "female";
    if (first.endsWith("a") && !MALE_ENDING_IN_A.has(first)) return "female";
  }
  return "male";
}

export function pickDesiredBotGender(
  maleInRoom: number,
  femaleInRoom: number
): BotGender {
  if (maleInRoom > femaleInRoom) return "female";
  if (femaleInRoom > maleInRoom) return "male";
  return Math.random() < 0.5 ? "male" : "female";
}

/**
 * Estilo coerente por perfil @sys.internal (derivado deterministicamente do ID):
 * - ~60% `sniper` (espera os segundos finais <= 4,5s)
 * - ~25% `balanced` (faixa intermediária 4,5s–9,5s)
 * - ~15% `eager` (cobre cedo > 9,5s)
 */
export function getBotPersonality(botId: string): BotPersonality {
  const byte = crypto.createHash("sha256").update(`style:${botId}`).digest()[0] ?? 0;
  if (byte < 154) return "sniper";
  if (byte < 218) return "balanced";
  return "eager";
}

function personalityForRemainingMs(remainingMs: number): BotPersonality {
  if (remainingMs <= 4500) return "sniper";
  if (remainingMs > 9500) return "eager";
  return "balanced";
}

/**
 * Teto variável de perfis @sys.internal por leilão (2, 3 ou 4), determinístico
 * por `auctionId` para que nem toda disputa feche sempre com exatamente 4 contas.
 */
function getAuctionBotCap(auctionId: string): number {
  const hashByte = crypto.createHash("sha256").update(auctionId).digest()[0] ?? 0;
  return 2 + (hashByte % 3);
}

/**
 * Distribuição natural de estados brasileiros para novos perfis automáticos,
 * evitando excesso de UFs muito pequenas enquanto mantém variedade real.
 */
const BRAZILIAN_STATE_WEIGHTS: readonly [string, number][] = [
  ["SP", 28],
  ["MG", 11],
  ["RJ", 11],
  ["BA", 7],
  ["PR", 7],
  ["RS", 6],
  ["SC", 5],
  ["PE", 4],
  ["CE", 4],
  ["GO", 4],
  ["DF", 3],
  ["ES", 3],
  ["PA", 2],
  ["MT", 1],
  ["MS", 1],
  ["PB", 1],
  ["RN", 1],
  ["MA", 1],
];

function pickNaturalBrazilianState(excludeStates?: Set<string>): string {
  const filtered =
    excludeStates && excludeStates.size > 0
      ? BRAZILIAN_STATE_WEIGHTS.filter(([uf]) => !excludeStates.has(uf))
      : BRAZILIAN_STATE_WEIGHTS;
  const poolWeights = filtered.length > 0 ? filtered : BRAZILIAN_STATE_WEIGHTS;
  const total = poolWeights.reduce((acc, [, w]) => acc + w, 0);
  let roll = Math.random() * total;
  for (const [uf, weight] of poolWeights) {
    roll -= weight;
    if (roll < 0) return uf;
  }
  return poolWeights[0]?.[0] ?? "SP";
}

/**
 * Calcula a arrecadação real acumulada no leilão (APENAS lances pagos em PIX por usuários reais).
 * Lances de bônus, cortesia (ex.: influenciadores) e perfis automáticos (`@sys.internal`)
 * nunca entram nesta conta.
 */
// Meta e arrecadação real: regras únicas em ./auction-meta.ts (mesmas do lance e do encerramento).

/**
 * Alterna ondas naturais de clima (`calm`, `mixed`, `heated`) ao longo de disputas longas:
 * - `calm` (6–15 min): pessoal cauteloso esperando quase zerar
 * - `mixed` (5–12 min): distribuição equilibrada nos 15s
 * - `heated` (1,5–4 min): briga rápida cobrindo cedo
 */
export function getAuctionPaceRegime(auctionId: string, nowMs = Date.now()): PaceRegime {
  const existing = auctionPaceWave.get(auctionId);
  if (existing && nowMs < existing.untilMs) {
    return existing.regime;
  }
  if (auctionPaceWave.size > 500) {
    auctionPaceWave.clear();
  }

  const baseWeights: readonly [PaceRegime, number][] = [
    ["mixed", 45],
    ["calm", 35],
    ["heated", 20],
  ];
  const options = existing
    ? baseWeights.filter(([r]) => r !== existing.regime)
    : baseWeights;
  const total = options.reduce((acc, [, w]) => acc + w, 0);
  let roll = Math.random() * total;
  let regime: PaceRegime = options[0]![0];
  for (const [r, w] of options) {
    roll -= w;
    if (roll < 0) {
      regime = r;
      break;
    }
  }

  let durationMs: number;
  if (regime === "calm") {
    durationMs = 360_000 + Math.floor(Math.random() * 540_001); // 6–15 min
  } else if (regime === "heated") {
    durationMs = 90_000 + Math.floor(Math.random() * 150_001); // 1,5–4 min
  } else {
    durationMs = 300_000 + Math.floor(Math.random() * 420_001); // 5–12 min
  }

  auctionPaceWave.set(auctionId, { regime, untilMs: nowMs + durationMs });
  return regime;
}

/**
 * Sorteia o momento de disparo (em milissegundos restantes no cronômetro)
 * nos 15 segundos inteiros com jitter em ms conforme a onda de ritmo atual:
 * - `mixed` (padrão): 60% (1,5–5,5s), 25% (5,5–10,5s), 15% (10,5–13,2s)
 * - `calm`:           75% (1,5–4,5s), 20% (4,5–8,5s),  5%  (8,5–11,5s)
 * - `heated`:         50% (8,5–13,2s), 35% (4,5–8,5s), 15% (1,5–4,5s)
 */
export function sampleExtendRemainingMs(
  timerSeconds = 15,
  regime: PaceRegime = "mixed"
): number {
  const r = Math.random();
  let targetMs: number;

  if (regime === "calm") {
    if (r < 0.75) {
      targetMs = 1500 + Math.floor(Math.random() * 3001);
    } else if (r < 0.95) {
      targetMs = 4501 + Math.floor(Math.random() * 4000);
    } else {
      targetMs = 8501 + Math.floor(Math.random() * 3000);
    }
  } else if (regime === "heated") {
    if (r < 0.5) {
      targetMs = 8501 + Math.floor(Math.random() * 4700);
    } else if (r < 0.85) {
      targetMs = 4501 + Math.floor(Math.random() * 4000);
    } else {
      targetMs = 1500 + Math.floor(Math.random() * 3001);
    }
  } else {
    if (r < 0.6) {
      targetMs = 1500 + Math.floor(Math.random() * 4001);
    } else if (r < 0.85) {
      targetMs = 5501 + Math.floor(Math.random() * 5000);
    } else {
      targetMs = 10501 + Math.floor(Math.random() * 2700);
    }
  }

  // Se uma sala tiver timer menor que o padrão (ex.: 8s), mantém reação >= 1,8s
  if (timerSeconds < 15) {
    const maxAllowed = Math.max(1500, Math.round((timerSeconds - 1.8) * 1000));
    targetMs = Math.min(targetMs, maxAllowed);
  }

  return targetMs;
}

/**
 * Intervalo orgânico entre lances de aquecimento durante a fase longa
 * (opening_seconds >= 300, ex.: salas de 2 horas):
 * - 70%: 2,5 min – 8,5 min (ritmo normal)
 * - 20%: 14s – 58s (pequena sequência de disputa)
 * - 10%: 10 min – 16 min (pausa natural)
 */
export function sampleWarmupIntervalMs(): number {
  const r = Math.random();
  if (r < 0.7) return 150_000 + Math.floor(Math.random() * 360_001);
  if (r < 0.9) return 14_000 + Math.floor(Math.random() * 44_001);
  return 600_000 + Math.floor(Math.random() * 360_001);
}

/**
 * Multiplicador de ritmo pelo horário de Brasília (`America/Sao_Paulo`):
 * - 01h–06h59: 2,0x mais calmo na madrugada
 * - 18h–22h59: 0,75x mais dinâmico no horário nobre
 * - Demais horários: 1,0x padrão
 */
export function getBrasiliaWarmupMultiplier(now = new Date()): number {
  const hourStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    hour: "numeric",
    hour12: false,
  }).format(now);
  const hour = Number(hourStr) % 24;
  if (hour >= 1 && hour < 7) return 2.0;
  if (hour >= 18 && hour < 23) return 0.75;
  return 1.0;
}

function getOpeningWarmupCap(auctionId: string, openingSeconds: number): number {
  const cached = openingWarmupCap.get(auctionId);
  if (cached !== undefined) return cached;
  if (openingWarmupCap.size > 500) openingWarmupCap.clear();
  const base = Math.round(openingSeconds / 420);
  const jitter = Math.floor(Math.random() * 6) - 2; // -2..+3
  const cap = Math.min(30, Math.max(6, base + jitter));
  openingWarmupCap.set(auctionId, cap);
  return cap;
}

function getRandomExtendRemainingMs(
  auctionId: string,
  endsAtMs: number,
  timerSeconds: number
): number {
  const key = `${auctionId}:${endsAtMs}`;
  const cached = extendTargetCache.get(key);
  if (cached !== undefined) return cached;

  if (extendTargetCache.size > 500) {
    extendTargetCache.clear();
  }
  if (duelCooldownTarget.size > 500) {
    duelCooldownTarget.clear();
  }
  const cooldownMs = duelCooldownTarget.get(key);
  if (cooldownMs !== undefined) {
    duelCooldownTarget.delete(key);
    extendTargetCache.set(key, cooldownMs);
    return cooldownMs;
  }

  const chosen = sampleExtendRemainingMs(timerSeconds, getAuctionPaceRegime(auctionId));
  extendTargetCache.set(key, chosen);
  return chosen;
}

function cancelPendingExtendTimer(auctionId: string): void {
  const pending = pendingExtendTimers.get(auctionId);
  if (pending) {
    clearTimeout(pending.timer);
    pendingExtendTimers.delete(auctionId);
  }
}

export function clearAllTimerGuardState(): void {
  for (const pending of pendingExtendTimers.values()) {
    clearTimeout(pending.timer);
  }
  pendingExtendTimers.clear();
  extendTargetCache.clear();
  duelCooldownTarget.clear();
  openingWarmupNextAt.clear();
  openingWarmupCap.clear();
  auctionPaceWave.clear();
}

function toEpochMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  return new Date(String(value)).getTime();
}

interface BotBidder {
  id: string;
  username: string;
  name: string;
  state: string;
}

function mapBotRow(row: Record<string, unknown>): BotBidder {
  return {
    id: String(row.id),
    username: String(row.username),
    name: String(row.name),
    state: String(row.state).trim(),
  };
}

/**
 * Seleciona ou cria um perfil @sys.internal realista para o leilão:
 * 1. Janela deslizante (últimos 30 lances `source = 'auto'`): mantém 2 a 4 perfis ativos
 *    e permite rotatividade natural em disputas longas.
 * 2. Personalidade coerente por perfil ao reutilizar (snipeiro / equilibrado / apressado).
 * 3. Diversidade de UF (máx. 2 do mesmo estado na sala) e sem repetir nome abreviado.
 * 4. Nunca repete vencedores recentes (últimos 30 dias em `auctions.winner_id`).
 */
async function getOrCreateRandomBidder(
  client: pg.PoolClient,
  auctionId: string,
  excludeUserId: string | null,
  remainingMs?: number
): Promise<BotBidder | null> {
  const auctionBotsRes = await client.query(
    `SELECT DISTINCT u.id, u.username, u.name, u.state
     FROM (
       SELECT b.user_id
       FROM bids b
       JOIN users u0 ON u0.id = b.user_id
       WHERE b.auction_id = $1
         AND b.source = 'auto'
         AND u0.email LIKE '%@sys.internal'
       ORDER BY b.id DESC
       LIMIT 30
     ) recent
     JOIN users u ON u.id = recent.user_id`,
    [auctionId]
  );

  // Controles cruzados entre salas ao vivo e ofertas repetidas do mesmo produto:
  // 1) Anti-teletransporte: evita o mesmo bot dar lance em 2 salas com < 8s de diferença.
  // 2) Máximo de 2 salas ao vivo simultâneas (últimos 10 min), com ~90% preferência por exclusivos.
  // 3) Renovação em rodadas repetidas do mesmo `product_id` nas últimas 6h.
  const otherLiveRecentRes = await client.query(
    `SELECT DISTINCT b.user_id
     FROM bids b
     JOIN auctions a ON a.id = b.auction_id
     WHERE a.status = 'live'
       AND b.auction_id <> $1
       AND b.source = 'auto'
       AND b.created_at >= NOW() - INTERVAL '8 seconds'`,
    [auctionId]
  );
  const otherLiveActiveRes = await client.query(
    `SELECT b.user_id, COUNT(DISTINCT b.auction_id)::int AS other_live_cnt
     FROM bids b
     JOIN auctions a ON a.id = b.auction_id
     WHERE a.status = 'live'
       AND b.auction_id <> $1
       AND b.source = 'auto'
       AND b.created_at >= NOW() - INTERVAL '10 minutes'
     GROUP BY b.user_id`,
    [auctionId]
  );
  const sameProductRecentRes = await client.query(
    `SELECT DISTINCT b.user_id
     FROM bids b
     JOIN auctions a ON a.id = b.auction_id
     WHERE a.product_id = (SELECT product_id FROM auctions WHERE id = $1)
       AND b.auction_id <> $1
       AND b.source = 'auto'
       AND b.created_at >= NOW() - INTERVAL '6 hours'`,
    [auctionId]
  );

  const justBidElsewhereIds = new Set(
    otherLiveRecentRes.rows.map((r) => String(r.user_id))
  );
  const otherLiveCountMap = new Map<string, number>();
  for (const r of otherLiveActiveRes.rows) {
    otherLiveCountMap.set(String(r.user_id), Number(r.other_live_cnt || 0));
  }
  const recentSameProductIds = new Set(
    sameProductRecentRes.rows.map((r) => String(r.user_id))
  );

  const auctionBots = auctionBotsRes.rows.map(mapBotRow);
  const eligibleInAuction = auctionBots.filter((b) => b.id !== excludeUserId);
  const cooledInAuction = eligibleInAuction.filter(
    (b) => !justBidElsewhereIds.has(b.id)
  );
  const reusePool = cooledInAuction.length > 0 ? cooledInAuction : eligibleInAuction;

  if (auctionBots.length >= 2 && reusePool.length > 0) {
    const totalAutoRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM bids WHERE auction_id = $1 AND source = 'auto'`,
      [auctionId]
    );
    const totalAutoBids = Number(totalAutoRes.rows[0]?.cnt || 0);
    // Em disputas longas (>= 25 lances automáticos), ~10% das vezes entra um perfil novo
    // e o mais antigo sai da janela deslizante dos últimos 30 lances — evita ficar preso nos mesmos 3-4 nomes por horas.
    const rotateInFresh = totalAutoBids >= 25 && Math.random() < 0.1;

    const auctionCap = getAuctionBotCap(auctionId);
    const shouldReuse = !rotateInFresh && (auctionBots.length >= auctionCap || Math.random() < 0.8);
    if (shouldReuse) {
      if (remainingMs !== undefined) {
        const desired = personalityForRemainingMs(remainingMs);
        const matching = reusePool.filter((b) => getBotPersonality(b.id) === desired);
        if (matching.length > 0) {
          return matching[Math.floor(Math.random() * matching.length)]!;
        }
      }
      return reusePool[Math.floor(Math.random() * reusePool.length)]!;
    }
  }

  // Diversidade de UF, nomes abreviados e equilíbrio de gênero (50/50) entre os perfis ativos da sala
  const ufCounts = new Map<string, number>();
  const usedShortNames = new Set<string>();
  let maleInRoom = 0;
  let femaleInRoom = 0;
  for (const b of auctionBots) {
    const uf = b.state.toUpperCase();
    ufCounts.set(uf, (ufCounts.get(uf) || 0) + 1);
    usedShortNames.add(formatShortName(b.name));
    if (inferBotGender(b.name) === "male") maleInRoom += 1;
    else femaleInRoom += 1;
  }
  const desiredGender = pickDesiredBotGender(maleInRoom, femaleInRoom);
  const saturatedStates = new Set<string>();
  for (const [uf, cnt] of ufCounts) {
    if (cnt >= 2) saturatedStates.add(uf);
  }

  // Trazer um perfil novo para este leilão (excluindo quem já está na janela ativa,
  // o último ofertante imediato e vencedores dos últimos 30 dias).
  const excludeSet = new Set(auctionBots.map((b) => b.id));
  if (excludeUserId) excludeSet.add(excludeUserId);

  const nonWinnerPoolRes = await client.query(
    `SELECT u.id, u.username, u.name, u.state
     FROM users u
     WHERE u.email LIKE '%@sys.internal'
       AND NOT EXISTS (
         SELECT 1
         FROM auctions a
         WHERE a.winner_id = u.id
           AND COALESCE(a.finished_at, a.created_at) >= NOW() - INTERVAL '30 days'
       )
     ORDER BY RANDOM()`
  );

  const nonWinners = nonWinnerPoolRes.rows.map(mapBotRow);
  const eligibleNewForAuction = nonWinners.filter((b) => !excludeSet.has(b.id));

  if (
    nonWinners.length >= MIN_GLOBAL_NON_WINNER_POOL &&
    eligibleNewForAuction.length > 0
  ) {
    const seenRes = await client.query(
      `SELECT DISTINCT user_id FROM bids WHERE auction_id = $1 AND source = 'auto'`,
      [auctionId]
    );
    const seenInAuctionIds = new Set(seenRes.rows.map((r) => String(r.user_id)));

    // Anti-teletransporte + teto rígido de 2 salas ao vivo simultâneas
    const underRoomCap = eligibleNewForAuction.filter(
      (b) =>
        !justBidElsewhereIds.has(b.id) &&
        (otherLiveCountMap.get(b.id) || 0) < 2
    );
    const baseCandidates =
      underRoomCap.length > 0 ? underRoomCap : eligibleNewForAuction;

    // ~90% preferência por perfis exclusivos (0 outras salas ao vivo); ~10% aceita 1 outra sala
    const freeElsewhere = baseCandidates.filter(
      (b) => (otherLiveCountMap.get(b.id) || 0) === 0
    );
    const preferredByConcurrency =
      freeElsewhere.length > 0 && Math.random() < 0.9
        ? freeElsewhere
        : baseCandidates;

    // Renovação em ofertas repetidas do mesmo produto (últimas 6h)
    const freshForProduct = preferredByConcurrency.filter(
      (b) => !recentSameProductIds.has(b.id)
    );
    const candidates =
      freshForProduct.length > 0 ? freshForProduct : preferredByConcurrency;

    const genderMatched = candidates.filter(
      (b) => inferBotGender(b.name) === desiredGender
    );

    if (genderMatched.length > 0) {
      const unseenFreshUfAndName = genderMatched.find(
        (b) =>
          !seenInAuctionIds.has(b.id) &&
          !ufCounts.has(b.state.toUpperCase()) &&
          !usedShortNames.has(formatShortName(b.name))
      );
      if (unseenFreshUfAndName) return unseenFreshUfAndName;

      const unseenNonSatAndName = genderMatched.find(
        (b) =>
          !seenInAuctionIds.has(b.id) &&
          !saturatedStates.has(b.state.toUpperCase()) &&
          !usedShortNames.has(formatShortName(b.name))
      );
      if (unseenNonSatAndName) return unseenNonSatAndName;

      const freshUfAndName = genderMatched.find(
        (b) => !ufCounts.has(b.state.toUpperCase()) && !usedShortNames.has(formatShortName(b.name))
      );
      if (freshUfAndName) return freshUfAndName;

      const nonSatAndName = genderMatched.find(
        (b) =>
          !saturatedStates.has(b.state.toUpperCase()) &&
          !usedShortNames.has(formatShortName(b.name))
      );
      if (nonSatAndName) return nonSatAndName;

      const nonSat = genderMatched.find(
        (b) => !saturatedStates.has(b.state.toUpperCase())
      );
      return nonSat ?? genderMatched[0]!;
    }
    // Se não houver candidato elegível do gênero desejado no pool, cria um novo abaixo.
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const rawFirstName = faker.person.firstName(desiredGender).trim();
    const fallbackFirst = desiredGender === "male" ? "Lucas" : "Camila";
    const firstName =
      rawFirstName.replace(/^(Sr\.|Sra\.|Dr\.|Dra\.|Srta\.)\s+/i, "").trim() ||
      fallbackFirst;
    const lastName = faker.person.lastName().trim();
    const name = `${firstName} ${lastName}`;
    if (usedShortNames.has(formatShortName(name)) && attempt < 4) {
      continue;
    }
    const state = pickNaturalBrazilianState(saturatedStates);
    const cleanFirst =
      firstName
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z]/g, "") || "user";
    const username = `${cleanFirst}_${state.toLowerCase()}_${faker.number.int({ min: 10, max: 999 })}`;
    const email = `${username}.${crypto.randomBytes(3).toString("hex")}@sys.internal`;
    const cpf = faker.string.numeric(11);
    const randomPass = `disabled:${crypto.randomBytes(16).toString("hex")}`;

    const ins = await client.query(
      `INSERT INTO users (
         name, username, email, phone, cpf, state, password_hash, role,
         paid_tokens, bonus_tokens, courtesy_tokens, rebuy_points,
         cpf_verified, allow_courtesy, is_blocked, referral_code
       )
       VALUES ($1, $2, $3, '11900000000', $4, $5, $6, 'user',
               0, 0, 0, 0, TRUE, TRUE, FALSE, $2)
       ON CONFLICT DO NOTHING
       RETURNING id, username, name, state`,
      [name, username, email, cpf, state, randomPass]
    );

    if (ins.rowCount && ins.rowCount > 0) {
      return mapBotRow(ins.rows[0]);
    }
  }

  return eligibleNewForAuction[0] ?? eligibleInAuction[0] ?? null;
}

/**
 * Dá um lance orgânico de aquecimento durante a fase longa (`opening_seconds >= 300`,
 * ex.: salas de 2 horas) sem alterar `ends_at`, para a disputa não ficar zerada
 * até os segundos finais. Respeita o teto variável de lances de aquecimento por sala
 * e desativa `auto_extend_enabled` se a meta real em PIX já tiver sido batida.
 */
export async function tryOpeningWarmupBid(
  auctionId: string,
  maxWarmupBids?: number
): Promise<boolean> {
  const result = await withTransaction(async (client) => {
    const auctionRes = await client.query(
      `SELECT a.*, p.retail_price_cents, NOW() AS db_now
       FROM auctions a
       JOIN products p ON p.id = a.product_id
       WHERE a.id = $1
       FOR UPDATE OF a`,
      [auctionId]
    );
    if (auctionRes.rowCount === 0) return null;
    const auction = auctionRes.rows[0];

    if (auction.status !== "live" || !auction.auto_extend_enabled) return null;

    const openingSeconds = Number(auction.opening_seconds || 0);
    if (openingSeconds < 300) return null;

    const dbNowMs = toEpochMs(auction.db_now);
    const currentEndsAtMs = auction.ends_at ? toEpochMs(auction.ends_at) : 0;
    const timerSeconds = Number(auction.timer_seconds || 15);
    const finalStretchGuardMs = Math.max(timerSeconds + 5, 20) * 1000;
    if (currentEndsAtMs - dbNowMs <= finalStretchGuardMs) return null;

    const targetRevenueCents = getEffectiveTargetRevenueCents(auction);
    const realRevenueCents = await getAuctionRealRevenueCents(
      client,
      auctionId,
      Number(auction.bid_cost_tokens || 1)
    );
    if (realRevenueCents >= targetRevenueCents) {
      await client.query(
        `UPDATE auctions SET auto_extend_enabled = FALSE WHERE id = $1`,
        [auctionId]
      );
      return null;
    }

    // Se algum cliente real deu lance nos últimos 3 minutos, deixa o aquecimento quieto
    const recentHumanRes = await client.query(
      `SELECT 1
       FROM bids b
       JOIN users u ON u.id = b.user_id
       WHERE b.auction_id = $1
         AND u.email NOT LIKE '%@sys.internal'
         AND b.created_at >= NOW() - INTERVAL '3 minutes'
       LIMIT 1`,
      [auctionId]
    );
    if (recentHumanRes.rowCount && recentHumanRes.rowCount > 0) {
      return null;
    }

    const autoCntRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM bids WHERE auction_id = $1 AND source = 'auto'`,
      [auctionId]
    );
    const autoCount = Number(autoCntRes.rows[0]?.cnt || 0);
    const cap = maxWarmupBids ?? getOpeningWarmupCap(auctionId, openingSeconds);
    if (autoCount >= cap) return null;

    const bidder = await getOrCreateRandomBidder(
      client,
      auctionId,
      auction.last_bidder_id ? String(auction.last_bidder_id) : null
    );
    if (!bidder) return null;

    const newPriceCents =
      Number(auction.price_cents) + Number(auction.bid_increment_cents);
    const idempotencyKey = `warm:${auctionId}:${newPriceCents}:${crypto.randomUUID()}`;

    // Não mexe em ends_at: a contagem longa da sala segue intacta
    await client.query(
      `UPDATE auctions
       SET price_cents = $1,
           bid_count = bid_count + 1,
           last_bidder_id = $2
       WHERE id = $3`,
      [newPriceCents, bidder.id, auctionId]
    );

    const bidRes = await client.query(
      `INSERT INTO bids (
         auction_id, user_id, price_cents, token_bucket, source, idempotency_key,
         paid_spent, bonus_spent, courtesy_spent
       )
       VALUES ($1, $2, $3, 'courtesy', 'auto', $4, 0, 0, 1)
       RETURNING *`,
      [auctionId, bidder.id, newPriceCents, idempotencyKey]
    );

    const auctionDto = await getAuctionDtoById(auctionId, client);
    return {
      auction: auctionDto,
      bid: mapBidRow({
        ...bidRes.rows[0],
        username: bidder.username,
        name: bidder.name,
        state: bidder.state,
      }),
    };
  });

  if (result?.auction) {
    wsHub.recordActiveAccount(auctionId, result.bid.username);
    wsHub.broadcastAuctionUpdate(result.auction, result.bid);
    return true;
  }
  return false;
}

/**
 * Verifica leilões ao vivo:
 * - Na fase longa (`opening_seconds >= 300`), envia lances orgânicos espaçados sem encurtar `ends_at`.
 * - Na reta final, só age se pelo menos um cliente real tiver ofertado
 *   e enquanto estiver dentro da janela `guard_extension_seconds`.
 * - Dispara com curva estatística contínua (60% 1,5-5,5s, 25% 5,5-10,5s, 15% 10,5-13,2s)
 *   e jitter em milissegundos usando timer sub-segundo quando necessário.
 * - Se um cliente real clicar antes do horário sorteado, o timer anterior é cancelado.
 */
export async function runAuctionTimerGuardTick(): Promise<void> {
  const candidates = await pool.query(
    `SELECT id, ends_at, timer_seconds, opening_seconds, starts_at, NOW() AS db_now
     FROM auctions
     WHERE status = 'live'
       AND auto_extend_enabled = TRUE
       AND ends_at IS NOT NULL
       AND ends_at > NOW() - INTERVAL '1 second'`
  );

  const liveIds = new Set<string>();

  for (const row of candidates.rows) {
    const auctionId = String(row.id);
    liveIds.add(auctionId);

    const endsAtMs = toEpochMs(row.ends_at);
    const dbNowMs = toEpochMs(row.db_now);
    const remainingMs = endsAtMs - dbNowMs;
    const timerSeconds = Number(row.timer_seconds || 15);
    const openingSeconds = Number(row.opening_seconds || 0);
    const finalStretchGuardMs = Math.max(timerSeconds + 5, 20) * 1000;

    // Fase longa (ex.: 2h na loja): aquecimento orgânico sem mexer no relógio
    if (openingSeconds >= 300 && remainingMs > finalStretchGuardMs) {
      const nextAt = openingWarmupNextAt.get(auctionId);
      if (nextAt === undefined) {
        const startsAtMs = row.starts_at ? toEpochMs(row.starts_at) : dbNowMs;
        const initialDelayMs = 45_000 + Math.floor(Math.random() * 135_001);
        openingWarmupNextAt.set(auctionId, Math.max(dbNowMs + 5_000, startsAtMs + initialDelayMs));
        continue;
      }
      if (dbNowMs >= nextAt && !inFlightExtends.has(auctionId)) {
        inFlightExtends.add(auctionId);
        const mult = getBrasiliaWarmupMultiplier(new Date(dbNowMs));
        openingWarmupNextAt.set(auctionId, dbNowMs + Math.round(sampleWarmupIntervalMs() * mult));
        try {
          await tryOpeningWarmupBid(auctionId);
        } catch (err) {
          console.error(`[timer-guard] warmup error for ${auctionId}:`, err);
        } finally {
          inFlightExtends.delete(auctionId);
        }
      }
      continue;
    }

    // Se um cliente deu lance e renovou ends_at, cancela qualquer timer antigo agendado
    const pending = pendingExtendTimers.get(auctionId);
    if (pending && pending.endsAtMs !== endsAtMs) {
      cancelPendingExtendTimer(auctionId);
    }

    if (remainingMs > 14_000) continue;

    const targetRemainingMs = getRandomExtendRemainingMs(
      auctionId,
      endsAtMs,
      timerSeconds
    );
    const delayMs = remainingMs - targetRemainingMs;

    if (delayMs > 1100) continue;

    // Dentro dos últimos ~1,1s até o ponto sorteado: agenda disparo no milissegundo exato
    if (delayMs > 0) {
      if (pendingExtendTimers.has(auctionId) || inFlightExtends.has(auctionId)) {
        continue;
      }
      const timer = setTimeout(() => {
        pendingExtendTimers.delete(auctionId);
        void executeExtendWithGuard(auctionId, endsAtMs);
      }, delayMs);
      timer.unref?.();
      pendingExtendTimers.set(auctionId, { endsAtMs, timer });
      continue;
    }

    if (inFlightExtends.has(auctionId)) continue;
    if (pendingExtendTimers.has(auctionId)) {
      if (remainingMs > 1000) continue;
      cancelPendingExtendTimer(auctionId);
    }

    await executeExtendWithGuard(auctionId, endsAtMs);
  }

  for (const auctionId of pendingExtendTimers.keys()) {
    if (!liveIds.has(auctionId)) {
      cancelPendingExtendTimer(auctionId);
    }
  }
  for (const auctionId of openingWarmupNextAt.keys()) {
    if (!liveIds.has(auctionId)) {
      openingWarmupNextAt.delete(auctionId);
      openingWarmupCap.delete(auctionId);
    }
  }
  for (const auctionId of auctionPaceWave.keys()) {
    if (!liveIds.has(auctionId)) {
      auctionPaceWave.delete(auctionId);
    }
  }
}

async function executeExtendWithGuard(
  auctionId: string,
  expectedEndsAtMs: number
): Promise<void> {
  if (inFlightExtends.has(auctionId)) return;
  inFlightExtends.add(auctionId);
  try {
    await tryExtendAuctionTimer(auctionId, expectedEndsAtMs);
  } catch (err) {
    console.error(`[timer-guard] extend error for ${auctionId}:`, err);
  } finally {
    inFlightExtends.delete(auctionId);
    extendTargetCache.delete(`${auctionId}:${expectedEndsAtMs}`);
  }
}

export async function tryExtendAuctionTimer(
  auctionId: string,
  expectedEndsAtMs: number
): Promise<boolean> {
  const result = await withTransaction(async (client) => {
    const auctionRes = await client.query(
      `SELECT a.*, p.retail_price_cents, NOW() AS db_now
       FROM auctions a
       JOIN products p ON p.id = a.product_id
       WHERE a.id = $1
       FOR UPDATE OF a`,
      [auctionId]
    );
    if (auctionRes.rowCount === 0) return null;
    const auction = auctionRes.rows[0];

    if (auction.status !== "live" || !auction.auto_extend_enabled) return null;

    const dbNowMs = toEpochMs(auction.db_now);
    const currentEndsAtMs = auction.ends_at ? toEpochMs(auction.ends_at) : 0;

    // Se um usuário real clicou antes do horário sorteado e renovou o timer, ignora.
    // Atrasado demais: o encerramento recusa vencedor abaixo da meta e devolve segundos ao relógio,
    // e a trava cobre no ciclo seguinte.
    if (currentEndsAtMs !== expectedEndsAtMs || dbNowMs > currentEndsAtMs + 500) {
      return null;
    }

    // Busca quando foi o último lance de um cliente real (manual ou auto-bid, incluindo cortesia)
    const lastManualRes = await client.query(
      `SELECT MAX(b.created_at) AS last_manual_at
       FROM bids b
       JOIN users u ON u.id = b.user_id
       WHERE b.auction_id = $1
         AND u.email NOT LIKE '%@sys.internal'`,
      [auctionId]
    );
    const lastManualAt = lastManualRes.rows[0]?.last_manual_at;
    if (!lastManualAt) {
      return null;
    }

    const lastManualMs = toEpochMs(lastManualAt);
    const startsAtMs = auction.starts_at ? toEpochMs(auction.starts_at) : 0;
    const openingSeconds = Number(auction.opening_seconds || 0);
    const timerSecs = Number(auction.timer_seconds || 15);
    const finalStretchStartMs =
      openingSeconds > 0 && startsAtMs > 0
        ? startsAtMs + Math.max(0, openingSeconds - timerSecs) * 1000
        : 0;
    const referenceMs = Math.max(lastManualMs, finalStretchStartMs);

    const guardSeconds =
      auction.guard_extension_seconds !== null &&
        auction.guard_extension_seconds !== undefined
        ? Number(auction.guard_extension_seconds)
        : 600;
    const guardWindowMs = guardSeconds * 1000;

    // Quem lidera agora? Cliente real liderando abaixo da meta é SEMPRE coberto — ele nunca
    // pode arrematar sem a meta, mesmo depois da janela extra ou com o servidor atrasado.
    // Influenciador com prêmio real liberado leva produto de verdade: conta como cliente aqui.
    let leaderIsRealCustomer = false;
    if (auction.last_bidder_id) {
      const leaderRes = await client.query(
        `SELECT email, is_influencer, allow_real_prize FROM users WHERE id = $1`,
        [auction.last_bidder_id]
      );
      const leader = leaderRes.rows[0];
      leaderIsRealCustomer =
        Boolean(leader) &&
        !String(leader.email || "").endsWith("@sys.internal") &&
        (!leader.is_influencer || Boolean(leader.allow_real_prize));
    }

    // Passou da janela extra configurada (ex.: 10 ou 15 min) sem nenhum cliente voltar -> para de cobrir
    // (o último lance é de perfil automático, então ninguém arremata).
    if (dbNowMs - referenceMs > guardWindowMs && !leaderIsRealCustomer) {
      return null;
    }

    const targetRevenueCents = getEffectiveTargetRevenueCents(auction);
    const realRevenueCents = await getAuctionRealRevenueCents(
      client,
      auctionId,
      Number(auction.bid_cost_tokens || 1)
    );

    // Meta atingida ou superada -> libera o leilão para encerrar normalmente
    if (realRevenueCents >= targetRevenueCents) {
      await client.query(
        `UPDATE auctions SET auto_extend_enabled = FALSE WHERE id = $1`,
        [auctionId]
      );
      return null;
    }

    // Vitória programada de influenciador (para gravação):
    // enquanto ele não atingir `demo_winner_min_bids`, o bot disputa normalmente.
    // Quando ele está liderando e já atingiu o mínimo, o bot deixa o cronômetro zerar naturalmente.
    // Se outro usuário der lance antes da meta real, o bot volta a cobrir.
    if (
      auction.demo_winner_user_id &&
      String(auction.last_bidder_id || "") === String(auction.demo_winner_user_id)
    ) {
      const minBids = Math.max(0, Number(auction.demo_winner_min_bids || 0));
      const infBidsRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM bids WHERE auction_id = $1 AND user_id = $2`,
        [auctionId, auction.demo_winner_user_id]
      );
      if (Number(infBidsRes.rows[0]?.cnt || 0) >= minBids) {
        return null;
      }
    }

    // Duelo humano ativo: se >= 2 pessoas reais disputaram nos últimos 30s
    // e ainda restam > 4,5s, o bot fica quieto e deixa apenas os humanos disputarem.
    if (currentEndsAtMs - dbNowMs > 4500) {
      const duelRes = await client.query(
        `SELECT COUNT(DISTINCT b.user_id)::int AS active_humans
         FROM bids b
         JOIN users u ON u.id = b.user_id
         WHERE b.auction_id = $1
           AND u.email NOT LIKE '%@sys.internal'
           AND b.created_at >= NOW() - INTERVAL '30 seconds'`,
        [auctionId]
      );
      if (Number(duelRes.rows[0]?.active_humans || 0) >= 2) {
        // Quando o duelo humano esfriar, re-sorteia entre 1,5s e 4,2s para não concentrar em ~4,4s
        duelCooldownTarget.set(
          `${auctionId}:${currentEndsAtMs}`,
          1500 + Math.floor(Math.random() * 2701)
        );
        return null;
      }
    }

    const bidder = await getOrCreateRandomBidder(
      client,
      auctionId,
      auction.last_bidder_id ? String(auction.last_bidder_id) : null,
      currentEndsAtMs - dbNowMs
    );
    if (!bidder) return null;

    // Sobe o preço (+1 centavo), incrementa bid_count e renova o relógio
    const newPriceCents =
      Number(auction.price_cents) + Number(auction.bid_increment_cents);
    const timerSeconds = Number(auction.timer_seconds || 15);
    const newEndsAt = new Date(dbNowMs + timerSeconds * 1000);
    const idempotencyKey = `ext:${auctionId}:${newPriceCents}:${crypto.randomUUID()}`;

    await client.query(
      `UPDATE auctions
       SET price_cents = $1,
           bid_count = bid_count + 1,
           last_bidder_id = $2,
           ends_at = $3
       WHERE id = $4`,
      [newPriceCents, bidder.id, newEndsAt.toISOString(), auctionId]
    );

    const bidRes = await client.query(
      `INSERT INTO bids (
         auction_id, user_id, price_cents, token_bucket, source, idempotency_key,
         paid_spent, bonus_spent, courtesy_spent
       )
       VALUES ($1, $2, $3, 'courtesy', 'auto', $4, 0, 0, 1)
       RETURNING *`,
      [auctionId, bidder.id, newPriceCents, idempotencyKey]
    );

    const auctionDto = await getAuctionDtoById(auctionId, client);
    return {
      auction: auctionDto,
      bid: mapBidRow({
        ...bidRes.rows[0],
        username: bidder.username,
        name: bidder.name,
        state: bidder.state,
      }),
    };
  });

  if (result?.auction) {
    wsHub.recordActiveAccount(auctionId, result.bid.username);
    wsHub.broadcastAuctionUpdate(result.auction, result.bid);
    return true;
  }
  return false;
}

/**
 * Encerra e reseta ("em breve") leilões cuja janela máxima (ex.: 6h) venceu
 * sem atingir a meta de reserva.
 * Credita 1 ponto de recompra a cada 10 lances pagos de usuários reais (10%).
 */
export async function resetExpiredUnfundedAuctions(): Promise<void> {
  const expired = await pool.query(
    `SELECT id
     FROM auctions
     WHERE status = 'live'
       AND auto_reset_on_fail = TRUE
       AND deadline_at IS NOT NULL
       AND NOW() >= deadline_at`
  );

  for (const row of expired.rows) {
    const auctionId = String(row.id);

    let resetInfo: { name: string; revenue: number; requeued: boolean } | null = null;
    const resetDto = await withTransaction(async (client) => {
      const auctionRes = await client.query(
        `SELECT a.*, p.retail_price_cents, p.name AS product_name
         FROM auctions a
         JOIN products p ON p.id = a.product_id
         WHERE a.id = $1
         FOR UPDATE OF a`,
        [auctionId]
      );
      if (auctionRes.rowCount === 0) return null;
      const a = auctionRes.rows[0];

      if (a.status !== "live" || !a.auto_reset_on_fail || !a.deadline_at) {
        return null;
      }

      const deadlineCheck = await client.query(
        `SELECT (NOW() >= $1::timestamptz) AS is_past`,
        [a.deadline_at]
      );
      if (!deadlineCheck.rows[0]?.is_past) return null;

      if (!a.auto_extend_enabled) return null;

      const revenue = await getAuctionRealRevenueCents(
        client,
        auctionId,
        Number(a.bid_cost_tokens || 1)
      );
      const target = getEffectiveTargetRevenueCents(a);
      if (target > 0 && revenue >= target) return null;

      // Rodada expirada sem meta: credita 1 ponto de recompra a cada 10 lances pagos
      // de usuários reais. Bônus, cortesia e perfis internos nunca geram pontos.
      const paidBidders = await client.query(
        `SELECT b.user_id,
                COALESCE(SUM(
                  CASE
                    WHEN b.paid_spent > 0 OR b.bonus_spent > 0 OR b.courtesy_spent > 0 THEN b.paid_spent
                    WHEN b.token_bucket = 'paid' THEN $2::int
                    ELSE 0
                  END
                ), 0)::int AS paid_count
         FROM bids b
         JOIN users u ON u.id = b.user_id
         WHERE b.auction_id = $1
           AND u.email NOT LIKE '%@sys.internal'
           AND u.is_influencer = FALSE
         GROUP BY b.user_id`,
        [auctionId, Number(a.bid_cost_tokens || 1)]
      );
      for (const bidder of paidBidders.rows) {
        const points = Math.floor(Number(bidder.paid_count) * 0.1);
        if (points <= 0) continue;
        const uUpd = await client.query(
          `UPDATE users
           SET rebuy_points = rebuy_points + $1
           WHERE id = $2
           RETURNING rebuy_points`,
          [points, bidder.user_id]
        );
        const newBalance = Number(uUpd.rows[0]?.rebuy_points || 0);
        await client.query(
          `INSERT INTO rebuy_ledger (user_id, kind, points_delta, balance_after, reference_id, description)
           VALUES ($1, 'rebuy_credit', $2, $3, $4, $5)`,
          [
            bidder.user_id,
            points,
            newBalance,
            auctionId,
            `Pontos de recompra (rodada reiniciada): ${a.product_name}`,
          ]
        );
      }

      // Arquiva (prova de uso para MED) e remove os lances da rodada reiniciada,
      // para não violar UNIQUE (auction_id, price_cents) no recomeço.
      await client.query(
        `INSERT INTO bids_archive (bid_id, auction_id, user_id, data, reason)
         SELECT b.id, b.auction_id, b.user_id, to_jsonb(b), 'round_reset'
         FROM bids b WHERE b.auction_id = $1`,
        [auctionId]
      );
      await client.query(`DELETE FROM bids WHERE auction_id = $1`, [auctionId]);
      await client.query(
        `UPDATE autobids
         SET active = FALSE, used_bids = 0, updated_at = NOW()
         WHERE auction_id = $1`,
        [auctionId]
      );

      await client.query(
        `UPDATE auctions
         SET status = 'scheduled',
             time_tbd = TRUE,
             price_cents = 0,
             bid_count = 0,
             last_bidder_id = NULL,
             winner_id = NULL,
             starts_at = NULL,
             ends_at = NULL,
             deadline_at = NULL,
             auto_extend_enabled = TRUE,
             -- Fila automática: volta para o fim da fila se marcado; senão fica agendada esperando o admin.
             queue_position = CASE WHEN auto_requeue THEN nextval('auction_queue_seq') ELSE NULL END
         WHERE id = $1`,
        [auctionId]
      );

      resetInfo = { name: String(a.product_name), revenue, requeued: Boolean(a.auto_requeue) };
      return getAuctionDtoById(auctionId, client);
    });

    if (resetDto) {
      wsHub.clearActiveAccounts(auctionId);
      wsHub.broadcastAuctionUpdate(resetDto);
      const info = resetInfo as { name: string; revenue: number; requeued: boolean } | null;
      if (info) void notifyRoundReset(info.name, info.revenue, info.requeued);
    }
  }
}