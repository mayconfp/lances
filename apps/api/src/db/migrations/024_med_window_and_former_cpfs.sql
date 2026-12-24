-- 024: retenção pelo prazo do MED e CPF de contas excluídas.

-- 3) Comissão retida pelo prazo do MED (até 80 dias após o PIX). Só troca o padrão antigo (7);
--    se o admin escolheu outro valor, mantém.
UPDATE platform_settings SET value = '80'::jsonb, updated_at = NOW()
WHERE key = 'commission_hold_days' AND value = '7'::jsonb;

-- 4) CPF de conta excluída (só a impressão digital HMAC, nunca o CPF): quem volta com o mesmo CPF
--    não ganha de novo "1ª compra" (CPA de afiliado e prêmio do Indique e Ganhe).
CREATE TABLE IF NOT EXISTS former_account_cpfs (
  cpf_hash TEXT PRIMARY KEY,
  user_id UUID NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
