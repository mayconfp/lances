-- 020: Recompensas configuráveis por pacote no programa de Afiliados (Indique e Ganhe).
-- Usuário comum que indica amigos ganha lances bônus + pontos de recompra apenas 1x por pessoa
-- indicada (na 1ª recarga paga), conforme o plano escolhido. Influenciadores (em `affiliates`)
-- continuam com CPA R$ 10,00 na 1ª recarga + Revshare sobre perda líquida nas seguintes.

ALTER TABLE bid_packages
  ADD COLUMN IF NOT EXISTS referral_bonus_tokens INTEGER NOT NULL DEFAULT 0
    CHECK (referral_bonus_tokens >= 0),
  ADD COLUMN IF NOT EXISTS referral_rebuy_points INTEGER NOT NULL DEFAULT 0
    CHECK (referral_rebuy_points >= 0);

-- Defaults coerentes para planos já cadastrados que ainda não foram configurados
UPDATE bid_packages
SET
  referral_bonus_tokens = CASE
    WHEN price_cents <= 3000 THEN 5
    WHEN price_cents <= 7500 THEN 10
    WHEN price_cents <= 15000 THEN 12
    ELSE 15
  END,
  referral_rebuy_points = CASE
    WHEN price_cents <= 3000 THEN 0
    WHEN price_cents <= 7500 THEN 3
    WHEN price_cents <= 15000 THEN 5
    ELSE 6
  END
WHERE referral_bonus_tokens = 0 AND referral_rebuy_points = 0;

-- Garante fisicamente no PostgreSQL no máximo 1 premiação por pessoa indicada.
CREATE TABLE IF NOT EXISTS referral_reward_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  beneficiary_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL UNIQUE REFERENCES payments(id) ON DELETE CASCADE,
  package_id UUID NULL REFERENCES bid_packages(id) ON DELETE SET NULL,
  package_name TEXT NOT NULL DEFAULT '',
  bonus_tokens INTEGER NOT NULL DEFAULT 0 CHECK (bonus_tokens >= 0),
  rebuy_points INTEGER NOT NULL DEFAULT 0 CHECK (rebuy_points >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_referral_reward_grants_beneficiary
  ON referral_reward_grants (beneficiary_user_id, created_at DESC);
