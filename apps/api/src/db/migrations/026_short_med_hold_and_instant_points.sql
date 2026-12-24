-- 026: retenção curta da comissão e pontos do Indique e Ganhe na hora.

-- 1) A gateway executa o MED na hora ou em poucos dias: a comissão volta a ficar retida 7 dias.
--    Só troca o valor que a 024 colocou (80); se o admin escolheu outro, mantém.
UPDATE platform_settings SET value = '7'::jsonb, updated_at = NOW()
WHERE key = 'commission_hold_days' AND value = '80'::jsonb;

-- 1b) Comissões já criadas com a retenção de 80 dias passam a liberar 7 dias após a criação
--     (só se o prazo em uso agora é 7; o MED que chegar depois ainda revoga a comissão).
UPDATE referral_commissions
SET releases_at = LEAST(releases_at, created_at + INTERVAL '7 days')
WHERE status = 'holding'
  AND NOT EXISTS (
    SELECT 1 FROM platform_settings
    WHERE key = 'commission_hold_days' AND value <> '7'::jsonb
  );

-- 2) Pontos do Indique e Ganhe que ficaram retidos: liberam no próximo ciclo da limpeza
--    (releaseReferralRewardPoints confere se a recarga do amigo segue paga).
UPDATE referral_reward_grants SET points_release_at = NOW()
WHERE points_status = 'holding' AND revoked_at IS NULL;
