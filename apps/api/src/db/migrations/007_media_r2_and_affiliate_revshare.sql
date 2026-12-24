-- Mídia no Cloudflare R2 (fotos, vídeos de envio, comprovantes) e modelos de
-- comissão de afiliado: % por compra, revshare sobre a perda líquida, ou ambos.

-- 1) Registro de cada arquivo enviado ao R2 (upload direto do navegador)
CREATE TABLE IF NOT EXISTS media_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('product_image', 'auction_proof_video', 'delivery_video', 'payout_receipt')),
  bucket TEXT NOT NULL CHECK (bucket IN ('public', 'private')),
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  ref_id UUID NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'deleted')),
  public_url TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_media_uploads_pending
  ON media_uploads(created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_media_uploads_owner ON media_uploads(owner_user_id, created_at DESC);

-- 2) Vídeo de recebimento do cliente: arquivo no R2 (privado até aprovar)
ALTER TABLE delivery_videos ALTER COLUMN video_url DROP NOT NULL;
ALTER TABLE delivery_videos
  ADD COLUMN IF NOT EXISTS upload_id UUID NULL REFERENCES media_uploads(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS public_url TEXT NULL;

-- 3) Comprovante do saque (PIX manual ou via gateway)
ALTER TABLE referral_redemptions
  ADD COLUMN IF NOT EXISTS receipt_upload_id UUID NULL REFERENCES media_uploads(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS paid_manually BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS processed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL;

-- 4) Modelo de comissão por afiliado
ALTER TABLE affiliates DROP CONSTRAINT IF EXISTS affiliates_commission_bps_check;
ALTER TABLE affiliates DROP CONSTRAINT IF EXISTS affiliates_first_purchase_bps_check;
ALTER TABLE affiliates
  ADD CONSTRAINT affiliates_commission_bps_check CHECK (commission_bps BETWEEN 0 AND 5000),
  ADD CONSTRAINT affiliates_first_purchase_bps_check CHECK (first_purchase_bps BETWEEN 0 AND 5000);

ALTER TABLE affiliates
  ADD COLUMN IF NOT EXISTS commission_model TEXT NOT NULL DEFAULT 'purchase',
  ADD COLUMN IF NOT EXISTS revshare_bps INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'affiliates_commission_model_check') THEN
    ALTER TABLE affiliates ADD CONSTRAINT affiliates_commission_model_check
      CHECK (commission_model IN ('purchase', 'revshare', 'hybrid'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'affiliates_revshare_bps_check') THEN
    ALTER TABLE affiliates ADD CONSTRAINT affiliates_revshare_bps_check
      CHECK (revshare_bps BETWEEN 0 AND 8000);
  END IF;
END $$;

-- 5) Comissão de revshare não pertence a uma única compra
ALTER TABLE referral_commissions ALTER COLUMN payment_id DROP NOT NULL;
ALTER TABLE referral_commissions DROP CONSTRAINT IF EXISTS referral_commissions_kind_check;
ALTER TABLE referral_commissions
  ADD CONSTRAINT referral_commissions_kind_check CHECK (kind IN ('referral', 'affiliate', 'revshare'));
ALTER TABLE referral_commissions DROP CONSTRAINT IF EXISTS referral_commissions_rate_bps_check;
ALTER TABLE referral_commissions
  ADD CONSTRAINT referral_commissions_rate_bps_check CHECK (rate_bps BETWEEN 0 AND 8000);
ALTER TABLE referral_commissions
  ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Cada compra entra em no máximo UMA apuração de revshare (commission_id nulo = apurada sem comissão)
CREATE TABLE IF NOT EXISTS revshare_payments (
  payment_id UUID PRIMARY KEY REFERENCES payments(id) ON DELETE CASCADE,
  commission_id UUID NULL REFERENCES referral_commissions(id) ON DELETE SET NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  settled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_revshare_payments_commission ON revshare_payments(commission_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS revshare_settled_at TIMESTAMPTZ NULL;

-- 6) Configurações editáveis pelo admin (antes fixas no código)
INSERT INTO platform_settings (key, value) VALUES
  ('payout_min_cents', '2000'::jsonb),
  ('commission_hold_days', '7'::jsonb)
ON CONFLICT (key) DO NOTHING;
