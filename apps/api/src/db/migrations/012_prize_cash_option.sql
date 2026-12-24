-- O ganhador escolhe: receber o produto ou receber o valor em dinheiro
-- (preço de loja menos a taxa definida pelo admin). Nos dois casos paga arremate + taxa fixa.
ALTER TABLE shipments ADD COLUMN IF NOT EXISTS delivery_choice TEXT NOT NULL DEFAULT 'product';
ALTER TABLE shipments DROP CONSTRAINT IF EXISTS shipments_delivery_choice_check;
ALTER TABLE shipments ADD CONSTRAINT shipments_delivery_choice_check
  CHECK (delivery_choice IN ('product', 'cash'));

-- cash_pending = pago, esperando o PIX do prêmio; cash_paid = prêmio em dinheiro pago.
ALTER TABLE shipments DROP CONSTRAINT IF EXISTS shipments_status_check;
ALTER TABLE shipments ADD CONSTRAINT shipments_status_check CHECK (status IN (
  'awaiting_payment', 'awaiting_address', 'preparing', 'shipped', 'delivered', 'canceled',
  'cash_pending', 'cash_paid'
));

-- O pagamento do prêmio usa a mesma fila de saques do admin (verificação, Veno ou manual, comprovante).
ALTER TABLE referral_redemptions DROP CONSTRAINT IF EXISTS referral_redemptions_kind_check;
ALTER TABLE referral_redemptions ADD CONSTRAINT referral_redemptions_kind_check
  CHECK (kind IN ('referral', 'affiliate', 'prize'));
ALTER TABLE referral_redemptions ADD COLUMN IF NOT EXISTS shipment_id UUID NULL
  REFERENCES shipments(id) ON DELETE SET NULL;
ALTER TABLE referral_redemptions ADD COLUMN IF NOT EXISTS fee_pct INTEGER NULL;
-- No máximo um pagamento de prêmio em andamento/concluído por arremate.
CREATE UNIQUE INDEX IF NOT EXISTS referral_redemptions_prize_shipment_uq
  ON referral_redemptions (shipment_id)
  WHERE kind = 'prize' AND status IN ('pending', 'processing', 'completed');

-- Prêmio pago (por qualquer caminho: Veno, manual, webhook) → arremate marcado como pago em dinheiro.
CREATE OR REPLACE FUNCTION prize_payout_completed() RETURNS trigger AS $$
BEGIN
  IF NEW.kind = 'prize' AND NEW.status = 'completed' AND NEW.shipment_id IS NOT NULL
     AND (OLD.status IS DISTINCT FROM 'completed') THEN
    UPDATE shipments SET status = 'cash_paid', updated_at = NOW()
    WHERE id = NEW.shipment_id AND status = 'cash_pending';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prize_payout_completed ON referral_redemptions;
CREATE TRIGGER trg_prize_payout_completed
  AFTER UPDATE OF status ON referral_redemptions
  FOR EACH ROW EXECUTE FUNCTION prize_payout_completed();
