ALTER TABLE auctions
  ADD COLUMN IF NOT EXISTS guard_extension_seconds INTEGER NOT NULL DEFAULT 600
  CHECK (guard_extension_seconds >= 0 AND guard_extension_seconds <= 3600);
