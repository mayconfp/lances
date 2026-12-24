-- Avaliações que o cliente envia por fora (ex.: WhatsApp) e o atendimento registra no admin.
-- Continuam presas a um cliente e a uma entrega reais; a origem fica marcada.
ALTER TABLE reviews
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'customer',
  ADD COLUMN IF NOT EXISTS created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'reviews_source_check'
  ) THEN
    ALTER TABLE reviews
      ADD CONSTRAINT reviews_source_check CHECK (source IN ('customer', 'support'));
  END IF;
END $$;
