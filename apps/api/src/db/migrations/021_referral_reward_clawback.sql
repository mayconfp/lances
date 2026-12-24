-- 021: Revogação automática de prêmios do "Indique e ganhe" em caso de estorno/chargeback.

ALTER TABLE referral_reward_grants
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_referral_reward_grants_active
  ON referral_reward_grants (beneficiary_user_id, created_at DESC)
  WHERE revoked_at IS NULL;
