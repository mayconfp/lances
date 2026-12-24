-- Fila automática de disputas: o sistema coloca no ar a próxima da fila sempre que
-- houver vaga (limite max_live_auctions em platform_settings).
CREATE SEQUENCE IF NOT EXISTS auction_queue_seq;

ALTER TABLE auctions
  -- Não nulo = está na fila automática (menor número sai primeiro).
  ADD COLUMN IF NOT EXISTS queue_position BIGINT,
  -- Se a rodada não bater a meta (ou o leilão fixo terminar), volta para o fim da fila.
  ADD COLUMN IF NOT EXISTS auto_requeue BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_auctions_queue
  ON auctions (queue_position)
  WHERE status = 'scheduled' AND queue_position IS NOT NULL;
