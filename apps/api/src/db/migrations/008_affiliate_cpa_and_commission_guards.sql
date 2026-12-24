-- Comissão de afiliado: como ele ganha por recarga (purchase_mode) e revshare passam a ser
-- independentes, e só o admin define. Valor fixo por recarga (CPA) depende do pacote.

ALTER TABLE affiliates
  ADD COLUMN IF NOT EXISTS purchase_mode TEXT NOT NULL DEFAULT 'percent';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'affiliates_purchase_mode_check') THEN
    ALTER TABLE affiliates ADD CONSTRAINT affiliates_purchase_mode_check
      CHECK (purchase_mode IN ('percent', 'cpa', 'none'));
  END IF;
END $$;

-- Converte o modelo antigo: revshare puro = não ganha por recarga.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'affiliates' AND column_name = 'commission_model') THEN
    UPDATE affiliates SET purchase_mode = 'none' WHERE commission_model = 'revshare';
    UPDATE affiliates SET revshare_bps = 0 WHERE commission_model = 'purchase';
    ALTER TABLE affiliates DROP CONSTRAINT IF EXISTS affiliates_commission_model_check;
    ALTER TABLE affiliates DROP COLUMN commission_model;
  END IF;
END $$;

-- Valor fixo (R$) que o afiliado em modo CPA ganha quando o indicado compra este pacote.
ALTER TABLE bid_packages
  ADD COLUMN IF NOT EXISTS affiliate_cpa_cents INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bid_packages_affiliate_cpa_cents_check') THEN
    ALTER TABLE bid_packages ADD CONSTRAINT bid_packages_affiliate_cpa_cents_check
      CHECK (affiliate_cpa_cents >= 0);
  END IF;
END $$;

-- Travas globais da comissão por recarga.
INSERT INTO platform_settings (key, value, updated_at) VALUES
  ('commission_min_purchase_cents', '2000'::jsonb, NOW()),
  ('commission_max_pct_of_purchase', '30'::jsonb, NOW())
ON CONFLICT (key) DO NOTHING;
