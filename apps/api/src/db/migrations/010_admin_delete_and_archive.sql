-- Exclusão pelo painel admin.
-- Registro sem histórico é apagado de vez. Registro com histórico financeiro
-- (pagamentos, lances, entregas) não pode sumir do banco: vira "excluído"
-- (usuário anonimizado) ou "arquivado" (produto/pacote) e sai das listas.

ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;
ALTER TABLE bid_packages ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS users_active_created_idx ON users (created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS shipments_updated_idx ON shipments (updated_at DESC);
CREATE INDEX IF NOT EXISTS bids_user_auction_idx ON bids (user_id, auction_id);
CREATE INDEX IF NOT EXISTS payments_user_created_idx ON payments (user_id, created_at DESC);
