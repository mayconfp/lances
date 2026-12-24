-- Permite configurar a janela extra do robô (guard_extension_seconds) em horas ou dias (até 7 dias = 604800s).
-- O robô continua desligando imediatamente assim que a meta real em lances pagos (PIX) é batida.
DO $$
DECLARE
  con_name TEXT;
BEGIN
  FOR con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'auctions'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%guard_extension_seconds%'
  LOOP
    EXECUTE format('ALTER TABLE auctions DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE auctions
  ADD CONSTRAINT auctions_guard_extension_seconds_check
  CHECK (guard_extension_seconds >= 0 AND guard_extension_seconds <= 604800);
