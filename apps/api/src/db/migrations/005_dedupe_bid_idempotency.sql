-- Remove a constraint duplicada criada por uma versão anterior de 004_veno_flows_and_hardening.sql:
-- uq_bids_user_idem (004_security_fixes_and_veno.sql) já garante UNIQUE (user_id, idempotency_key).
ALTER TABLE bids DROP CONSTRAINT IF EXISTS uq_bids_user_idempotency;
