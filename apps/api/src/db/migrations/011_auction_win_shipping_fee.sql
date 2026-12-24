-- Taxa fixa de entrega cobrada junto com o arremate (valor definido pelo admin em Config).
-- Guardada no pagamento para mostrar ao cliente quanto foi arremate e quanto foi entrega.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS shipping_fee_cents INTEGER NOT NULL DEFAULT 0
  CHECK (shipping_fee_cents >= 0);
