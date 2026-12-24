-- Correções do code review + suporte completo ao gateway Veno (Cash In / Cash Out / webhooks)

-- 1) Payments: reconciliação por consulta de status, disputa reversível e reembolso CDC em 2 fases
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS last_status_check_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS revoked_paid_tokens INTEGER NOT NULL DEFAULT 0 CHECK (revoked_paid_tokens >= 0),
  ADD COLUMN IF NOT EXISTS revoked_bonus_tokens INTEGER NOT NULL DEFAULT 0 CHECK (revoked_bonus_tokens >= 0),
  ADD COLUMN IF NOT EXISTS refund_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (refund_amount_cents >= 0),
  ADD COLUMN IF NOT EXISTS refund_paid_revoked INTEGER NOT NULL DEFAULT 0 CHECK (refund_paid_revoked >= 0),
  ADD COLUMN IF NOT EXISTS refund_bonus_revoked INTEGER NOT NULL DEFAULT 0 CHECK (refund_bonus_revoked >= 0),
  ADD COLUMN IF NOT EXISTS refund_provider TEXT NULL,
  ADD COLUMN IF NOT EXISTS refund_external_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS refund_idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS refund_pix_type TEXT NULL,
  ADD COLUMN IF NOT EXISTS refund_failure_reason TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_refund_ext
  ON payments(refund_provider, refund_external_id)
  WHERE refund_external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_pending_reconcile
  ON payments(status, created_at)
  WHERE status IN ('pending', 'expired');

-- 2) Bids: quanto cada lance consumiu de cada balde (para estorno exato ao cancelar disputa)
ALTER TABLE bids
  ADD COLUMN IF NOT EXISTS paid_spent INTEGER NOT NULL DEFAULT 0 CHECK (paid_spent >= 0),
  ADD COLUMN IF NOT EXISTS bonus_spent INTEGER NOT NULL DEFAULT 0 CHECK (bonus_spent >= 0),
  ADD COLUMN IF NOT EXISTS courtesy_spent INTEGER NOT NULL DEFAULT 0 CHECK (courtesy_spent >= 0);

UPDATE bids b
SET paid_spent = CASE WHEN b.token_bucket = 'paid' THEN a.bid_cost_tokens ELSE 0 END,
    bonus_spent = CASE WHEN b.token_bucket = 'bonus' THEN a.bid_cost_tokens ELSE 0 END,
    courtesy_spent = CASE WHEN b.token_bucket = 'courtesy' THEN a.bid_cost_tokens ELSE 0 END
FROM auctions a
WHERE a.id = b.auction_id
  AND b.paid_spent = 0 AND b.bonus_spent = 0 AND b.courtesy_spent = 0;

-- 3) Bids: chave de idempotência passa a ser única POR USUÁRIO (não global)
ALTER TABLE bids DROP CONSTRAINT IF EXISTS bids_idempotency_key_key;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_bids_user_idem') THEN
    ALTER TABLE bids ADD CONSTRAINT uq_bids_user_idem UNIQUE (user_id, idempotency_key);
  END IF;
END $$;

-- 4) Saques (referral_redemptions): estados intermediários do Cash Out
ALTER TABLE referral_redemptions DROP CONSTRAINT IF EXISTS referral_redemptions_status_check;
ALTER TABLE referral_redemptions
  ADD CONSTRAINT referral_redemptions_status_check
  CHECK (status IN ('pending', 'processing', 'completed', 'rejected', 'failed'));

ALTER TABLE referral_redemptions
  ADD COLUMN IF NOT EXISTS pix_type TEXT NULL,
  ADD COLUMN IF NOT EXISTS payout_document TEXT NULL,
  ADD COLUMN IF NOT EXISTS payout_idempotency_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ NULL;

-- 5) Caixa de entrada de webhooks: grava antes de responder 200, processa e reprocessa em falha
CREATE TABLE IF NOT EXISTS gateway_webhook_inbox (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  event_key TEXT NOT NULL,
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  UNIQUE (provider, event_key)
);

CREATE INDEX IF NOT EXISTS idx_webhook_inbox_unprocessed
  ON gateway_webhook_inbox(received_at)
  WHERE processed_at IS NULL;
