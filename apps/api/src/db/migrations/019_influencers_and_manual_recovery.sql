-- 019: Influenciadores, ajuste manual de pontos de recompra e registro manual de produtos ganhos.

-- 1. Identificação de influenciadores (separado de afiliados comuns)
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_influencer BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_users_is_influencer
  ON users (is_influencer)
  WHERE is_influencer = TRUE;

ALTER TABLE affiliates
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'affiliate';

ALTER TABLE affiliates
  DROP CONSTRAINT IF EXISTS affiliates_kind_check;

ALTER TABLE affiliates
  ADD CONSTRAINT affiliates_kind_check
  CHECK (kind IN ('affiliate', 'influencer'));

CREATE INDEX IF NOT EXISTS idx_affiliates_kind
  ON affiliates (kind, active);

-- 2. Expandir tipos do extrato de pontos de recompra
ALTER TABLE rebuy_ledger
  DROP CONSTRAINT IF EXISTS rebuy_ledger_kind_check;

ALTER TABLE rebuy_ledger
  ADD CONSTRAINT rebuy_ledger_kind_check
  CHECK (kind IN ('rebuy_credit', 'rebuy_spend', 'refund', 'manual_adjustment', 'manual_redemption'));

-- 3. Metadados para registro manual de produtos ganhos/arrematados
-- (`auction_id` já é nullable em 002_full_platform_and_security.sql, permitindo
--  ilimitados registros manuais sem violar UNIQUE (auction_id) nem distorcer auctions/payments/revshare.)
ALTER TABLE shipments
  ADD COLUMN IF NOT EXISTS is_manual BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS manual_final_price_cents INTEGER NULL
    CHECK (manual_final_price_cents IS NULL OR manual_final_price_cents >= 0),
  ADD COLUMN IF NOT EXISTS manual_bids_used INTEGER NULL
    CHECK (manual_bids_used IS NULL OR manual_bids_used >= 0),
  ADD COLUMN IF NOT EXISTS manual_points_spent INTEGER NULL
    CHECK (manual_points_spent IS NULL OR manual_points_spent >= 0),
  ADD COLUMN IF NOT EXISTS manual_notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS won_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_shipments_manual
  ON shipments (user_id, is_manual)
  WHERE is_manual = TRUE;
