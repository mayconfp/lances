-- Autenticação em 2 fatores (TOTP RFC 6238) para contas de administrador.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT NULL,
  ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ NULL;
