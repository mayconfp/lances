-- 022: Segurança operacional de influenciadores (sem envio físico real por padrão)
-- e controle de vitória simulada / pausa do bot por disputa.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS allow_real_prize BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE auctions
  ADD COLUMN IF NOT EXISTS demo_winner_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS demo_winner_min_bids INTEGER NOT NULL DEFAULT 0
    CHECK (demo_winner_min_bids >= 0);

CREATE INDEX IF NOT EXISTS idx_auctions_demo_winner
  ON auctions (demo_winner_user_id)
  WHERE demo_winner_user_id IS NOT NULL;
