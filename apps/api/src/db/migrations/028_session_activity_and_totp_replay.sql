-- Sessão do admin cai quando fica parada: guarda o último uso de cada sessão.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

-- Código do autenticador vale uma vez só: guarda o último passo de tempo aceito.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_counter BIGINT;
