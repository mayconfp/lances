-- Security, Concurrency, Double-Layer Idempotency, Loyalty, Referrals, Limits & Full Admin Backoffice

-- 1) Users hardening + referral + responsible participation + theme preference
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS failed_login_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_failed_login_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS referral_code TEXT NULL,
  ADD COLUMN IF NOT EXISTS referred_by_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS referred_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS monthly_limit_cents INTEGER NULL CHECK (monthly_limit_cents IS NULL OR monthly_limit_cents >= 2000),
  ADD COLUMN IF NOT EXISTS pending_limit_cents INTEGER NULL CHECK (pending_limit_cents IS NULL OR pending_limit_cents >= 2000),
  ADD COLUMN IF NOT EXISTS pending_limit_effective_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS self_excluded_until TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS ui_theme TEXT NOT NULL DEFAULT 'emerald-stone';

UPDATE users SET referral_code = username WHERE referral_code IS NULL;

ALTER TABLE users
  ALTER COLUMN referral_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_referral_code ON users(referral_code);

-- 2) Bids physical anti-double-booking constraint (never two bids at the exact same cent in one auction)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_bids_auction_price'
  ) THEN
    ALTER TABLE bids ADD CONSTRAINT uq_bids_auction_price UNIQUE (auction_id, price_cents);
  END IF;
END $$;

-- 3) Payments FIFO remaining tokens + CDC 7-day refund fields + manual PIX notice
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS paid_tokens_remaining INTEGER NOT NULL DEFAULT 0 CHECK (paid_tokens_remaining >= 0),
  ADD COLUMN IF NOT EXISTS bonus_tokens_remaining INTEGER NOT NULL DEFAULT 0 CHECK (bonus_tokens_remaining >= 0),
  ADD COLUMN IF NOT EXISTS refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  ADD COLUMN IF NOT EXISTS refund_status TEXT NULL CHECK (refund_status IS NULL OR refund_status IN ('requested', 'refunded', 'rejected')),
  ADD COLUMN IF NOT EXISTS refund_pix_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS refund_requested_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS manual_notice_at TIMESTAMPTZ NULL;

UPDATE payments
SET paid_tokens_remaining = paid_tokens,
    bonus_tokens_remaining = bonus_tokens
WHERE status = 'paid'
  AND paid_tokens_remaining = 0
  AND bonus_tokens_remaining = 0
  AND refunded_cents = 0
  AND (paid_tokens > 0 OR bonus_tokens > 0);

-- 4) Shipments can also originate from the Rebuy Store
ALTER TABLE shipments
  ALTER COLUMN auction_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'auction_win' CHECK (source IN ('auction_win', 'rebuy_store')),
  ADD COLUMN IF NOT EXISTS product_id UUID NULL REFERENCES products(id) ON DELETE RESTRICT;

UPDATE shipments s
SET product_id = a.product_id
FROM auctions a
WHERE s.auction_id = a.id AND s.product_id IS NULL;

-- 5) Layer-2 Idempotency: processed webhook events (pattern from seatify-events)
CREATE TABLE IF NOT EXISTS processed_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, external_event_id)
);

-- 6) Layer-1 Idempotency: client mutating operations
CREATE TABLE IF NOT EXISTS idempotency_records (
  key TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7) Rebuy Loyalty Store
CREATE TABLE IF NOT EXISTS rebuy_packages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  points_cost INTEGER NOT NULL CHECK (points_cost > 0),
  lances_granted INTEGER NOT NULL CHECK (lances_granted > 0),
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rebuy_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('rebuy_credit', 'rebuy_spend', 'refund')),
  points_delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  reference_id UUID NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8) Customer Referrals & Partner Affiliates
CREATE TABLE IF NOT EXISTS affiliates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  commission_bps INTEGER NOT NULL DEFAULT 1000 CHECK (commission_bps BETWEEN 100 AND 5000),
  first_purchase_bps INTEGER NOT NULL DEFAULT 1500 CHECK (first_purchase_bps BETWEEN 100 AND 5000),
  is_manager BOOLEAN NOT NULL DEFAULT FALSE,
  parent_affiliate_id UUID NULL REFERENCES affiliates(id) ON DELETE SET NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referral_commissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  beneficiary_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL UNIQUE REFERENCES payments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'referral' CHECK (kind IN ('referral', 'affiliate')),
  rate_bps INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 5000),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  status TEXT NOT NULL DEFAULT 'holding' CHECK (status IN ('holding', 'available', 'revoked', 'paid')),
  releases_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referral_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'referral' CHECK (kind IN ('referral', 'affiliate')),
  mode TEXT NOT NULL CHECK (mode IN ('tokens', 'pix')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  tokens_credited INTEGER NOT NULL DEFAULT 0,
  pix_key TEXT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'rejected')),
  med_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NULL
);

-- 9) UGC: Reviews & Delivery Unboxing Videos (+10 bonus lances)
CREATE TABLE IF NOT EXISTS reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shipment_id UUID NOT NULL UNIQUE REFERENCES shipments(id) ON DELETE CASCADE,
  auction_id UUID NULL REFERENCES auctions(id) ON DELETE SET NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS delivery_videos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shipment_id UUID NOT NULL UNIQUE REFERENCES shipments(id) ON DELETE CASCADE,
  video_url TEXT NOT NULL,
  consent_marketing BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  bonus_granted BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10) Support Tickets
CREATE TABLE IF NOT EXISTS support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  message TEXT NOT NULL,
  page TEXT NOT NULL DEFAULT '/',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11) Platform Settings
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12) Append-only Immutable Audit Log (pattern from CRM-SaaS)
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id UUID NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  request_id TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION prevent_audit_logs_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_audit_logs_mutation();

CREATE INDEX IF NOT EXISTS idx_rebuy_ledger_user ON rebuy_ledger(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referral_commissions_ben ON referral_commissions(beneficiary_user_id, status);
CREATE INDEX IF NOT EXISTS idx_referral_redemptions_user ON referral_redemptions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_records(created_at);
