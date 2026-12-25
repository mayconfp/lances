-- 027: valores de comissão controlados pelo admin, preço de loja guardado no arremate
-- e registros duráveis para conferência (PIX pago desconhecido e alertas de integridade).

-- CPA (valor fixo da 1ª recarga do indicado) passa a ser definido pelo admin em cada
-- afiliado/influenciador. Padrão R$ 10,00, igual à regra que estava fixa no código.
ALTER TABLE affiliates
  ADD COLUMN IF NOT EXISTS cpa_cents INTEGER NOT NULL DEFAULT 1000;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'affiliates_cpa_cents_check') THEN
    ALTER TABLE affiliates ADD CONSTRAINT affiliates_cpa_cents_check
      CHECK (cpa_cents >= 0 AND cpa_cents <= 100000);
  END IF;
END $$;

-- Teto do revshare definido pelo admin em Configurações (padrão 30%).
INSERT INTO platform_settings (key, value, updated_at)
VALUES ('revshare_max_pct', '30'::jsonb, NOW())
ON CONFLICT (key) DO NOTHING;

-- Preço de loja no momento do arremate: o prêmio em dinheiro não muda se o produto for
-- editado depois.
ALTER TABLE shipments
  ADD COLUMN IF NOT EXISTS prize_retail_cents INTEGER NULL;

UPDATE shipments s
SET prize_retail_cents = p.retail_price_cents
FROM products p
WHERE p.id = s.product_id
  AND s.prize_retail_cents IS NULL;

-- Aviso da gateway sobre uma cobrança que o sistema não conhece (guardado para conferência).
CREATE TABLE IF NOT EXISTS gateway_unknown_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  raw_status TEXT NOT NULL,
  status TEXT NOT NULL,
  amount_cents INTEGER NULL,
  payload JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, external_id, raw_status)
);

-- Alertas da conferência automática: cada problema avisa uma vez só, mesmo com a API reiniciando.
CREATE TABLE IF NOT EXISTS integrity_alerts (
  alert_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
