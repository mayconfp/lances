-- Veno Payments: reembolso CDC e saques via Cash Out (duas fases), reconciliação
-- de cobranças e correções de integridade apontadas no code review.

-- 1) Reembolso CDC enviado por Cash Out (a API Veno não tem rota de estorno)
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS refund_external_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS refund_pix_type TEXT NULL,
  ADD COLUMN IF NOT EXISTS refund_fee_cents INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refund_failure_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS refund_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gateway_status TEXT NULL,
  ADD COLUMN IF NOT EXISTS last_status_check_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_payments_refund_ext
  ON payments(provider, refund_external_id) WHERE refund_external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_reconcile
  ON payments(status, created_at) WHERE status IN ('pending', 'expired');

-- 2) Saques de indicação/afiliado: estados 'processing' (Cash Out enviado) e 'failed'
ALTER TABLE referral_redemptions
  DROP CONSTRAINT IF EXISTS referral_redemptions_status_check;

ALTER TABLE referral_redemptions
  ADD CONSTRAINT referral_redemptions_status_check
  CHECK (status IN ('pending', 'processing', 'completed', 'rejected', 'failed'));

ALTER TABLE referral_redemptions
  ADD COLUMN IF NOT EXISTS pix_type TEXT NULL,
  ADD COLUMN IF NOT EXISTS pix_document TEXT NULL,
  ADD COLUMN IF NOT EXISTS payout_attempts INTEGER NOT NULL DEFAULT 0;

-- 3) Idempotência de lance por usuário: já criada em 004_security_fixes_and_veno.sql
--    (constraint uq_bids_user_idem). Nada a fazer aqui.
