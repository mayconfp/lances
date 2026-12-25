import type { PlatformSettingsDto } from "@lances/shared";
import type pg from "pg";
import { pool } from "../db/pool.js";

const DEFAULT_SETTINGS: PlatformSettingsDto = {
  demo_mode: false,
  require_pix_verified_for_live_bid: true,
  winner_payment_hours: 48,
  bid_consumption_order: "paid_first",
  brl_reserve_pct: 30,
  payout_min_cents: 2000,
  // Comissão fica retida estes dias antes de poder ser sacada. A gateway executa o MED na hora
  // ou em poucos dias; um MED que chegue depois ainda revoga a comissão e bloqueia o saque.
  commission_hold_days: 7,
  commission_min_purchase_cents: 2000,
  commission_max_pct_of_purchase: 30,
  // Teto do revshare que o admin permite dar a um afiliado/influenciador (% da perda líquida).
  revshare_max_pct: 30,
  site_theme: "emerald-stone",
  company_legal_name: "",
  company_cnpj: "",
  shipping_fee_cents: 10000,
  prize_cash_fee_pct: 20,
  queue_enabled: false,
  max_live_auctions: 2,
};

export async function getPlatformSettings(
  client?: pg.PoolClient
): Promise<PlatformSettingsDto> {
  const runner = client || pool;
  const res = await runner.query("SELECT key, value FROM platform_settings");
  const out: PlatformSettingsDto = { ...DEFAULT_SETTINGS };
  for (const row of res.rows) {
    const key = String(row.key) as keyof PlatformSettingsDto;
    if (key in out) {
      (out as unknown as Record<string, unknown>)[key] = row.value;
    }
  }
  return out;
}

export async function updatePlatformSettings(
  patch: Partial<PlatformSettingsDto>
): Promise<PlatformSettingsDto> {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    await pool.query(
      `INSERT INTO platform_settings (key, value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [key, JSON.stringify(value)]
    );
  }
  return getPlatformSettings();
}
