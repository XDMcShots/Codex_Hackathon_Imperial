-- CTX-004A operational rollback is intentionally non-destructive.
-- Keep additive authority columns, legacy provenance, and selector receipts.
UPDATE shared_ai_source_time_controls
SET
  execution_state = 'disabled',
  activated_at = NULL,
  updated_at = now()
WHERE execution_state <> 'disabled';
