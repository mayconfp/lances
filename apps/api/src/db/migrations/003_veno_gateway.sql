-- Veno Payments PIX Gateway Integration:
-- Supports non-final Cash In statuses (contested/chargedback), dispute tracking,
-- double-credit guard (tokens_credited), and Cash Out tracking on referral_redemptions.

-- 1) Expand payments.status CHECK constraint dynamically (safe regardless of auto-generated name)
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
      AND pg_get_constraintdef(oid) LIKE '%pending%'
      AND pg_get_constraintdef(oid) NOT LIKE '%refund_status%'
  LOOP
    EXECUTE format('ALTER TABLE payments DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE payments
  ADD CONSTRAINT payments_status_check
  CHECK (status IN ('pending', 'paid', 'expired', 'refunded', 'failed', 'contested', 'chargedback'));

-- 2) Expand payments.refund_status CHECK constraint dynamically
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%refund_status%'
  LOOP
    EXECUTE format('ALTER TABLE payments DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE payments
  ADD CONSTRAINT payments_refund_status_check
  CHECK (
    refund_status IS NULL
    OR refund_status IN ('requested', 'processing', 'refunded', 'rejected', 'failed')
  );

-- 3) Additional gateway reconciliation columns on payments
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS provider_tx_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS provider_e2e TEXT NULL,
  ADD COLUMN IF NOT EXISTS fee_cents INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dispute_status TEXT NULL,
  ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS tokens_credited BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE payments
SET tokens_credited = TRUE
WHERE paid_at IS NOT NULL AND tokens_credited = FALSE;

-- 4) Cash Out reconciliation columns on referral_redemptions
ALTER TABLE referral_redemptions
  ADD COLUMN IF NOT EXISTS provider TEXT NULL,
  ADD COLUMN IF NOT EXISTS external_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS fee_cents INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT NULL;

-- 5) Lookup indexes for webhooks and reconciliation
CREATE INDEX IF NOT EXISTS idx_payments_provider_ext ON payments(provider, external_id);
CREATE INDEX IF NOT EXISTS idx_payments_provider_e2e ON payments(provider, provider_e2e) WHERE provider_e2e IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_redemptions_provider_ext ON referral_redemptions(provider, external_id) WHERE external_id IS NOT NULL;
