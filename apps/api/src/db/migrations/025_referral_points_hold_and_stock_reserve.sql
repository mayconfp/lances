-- 025: pontos do Indique e Ganhe retidos pelo prazo do MED e reserva de estoque do arremate.

-- Pontos de recompra da indicação (trocáveis por produto) só entram depois do prazo de MED da
-- 1ª recarga do amigo. Os lances bônus continuam entrando na hora.
ALTER TABLE referral_reward_grants
  ADD COLUMN IF NOT EXISTS points_status TEXT NOT NULL DEFAULT 'released'
    CHECK (points_status IN ('holding', 'released', 'revoked')),
  ADD COLUMN IF NOT EXISTS points_release_at TIMESTAMPTZ NULL;
CREATE INDEX IF NOT EXISTS idx_referral_grants_points_holding
  ON referral_reward_grants (points_release_at) WHERE points_status = 'holding';

-- O arremate só "segura" uma unidade quando o estoque foi de fato baixado; se o ganhador não pagar
-- no prazo, a unidade volta.
ALTER TABLE shipments ADD COLUMN IF NOT EXISTS stock_reserved BOOLEAN NOT NULL DEFAULT FALSE;
