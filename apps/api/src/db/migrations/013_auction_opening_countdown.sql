-- Tempo inicial na loja: contagem longa (ex.: 2 horas) antes da reta final de 15s.
ALTER TABLE auctions
  ADD COLUMN IF NOT EXISTS opening_seconds INTEGER
    CHECK (opening_seconds IS NULL OR (opening_seconds >= 60 AND opening_seconds <= 604800));
