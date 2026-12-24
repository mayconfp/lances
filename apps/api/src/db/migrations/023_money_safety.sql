-- 023: proteções contra perda de dinheiro.

-- 1) Lances nunca são apagados sem cópia: a rodada que reinicia por não bater a meta (e a exclusão
--    de disputa) arquiva cada lance aqui antes. É a prova de uso dos lances num MED/contestação.
CREATE TABLE IF NOT EXISTS bids_archive (
  id BIGSERIAL PRIMARY KEY,
  bid_id BIGINT NOT NULL,
  auction_id UUID NOT NULL,
  user_id UUID NOT NULL,
  data JSONB NOT NULL,
  reason TEXT NOT NULL,
  archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bids_archive_user ON bids_archive (user_id, archived_at DESC);
CREATE INDEX IF NOT EXISTS idx_bids_archive_auction ON bids_archive (auction_id);

-- 2) Multiplicador de meta nunca 0 ou negativo (0 desligava a trava no 1º lance pago).
UPDATE auctions SET revenue_multiplier = 5 WHERE revenue_multiplier IS NULL OR revenue_multiplier <= 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_auctions_revenue_multiplier_positive') THEN
    ALTER TABLE auctions ADD CONSTRAINT chk_auctions_revenue_multiplier_positive CHECK (revenue_multiplier > 0);
  END IF;
END $$;

