INSERT INTO usage_ledger.storage_authority
  (singleton, paused, writer_generation, minimum_reader_generation)
VALUES
  (true, true, 1, 1);

CREATE FUNCTION usage_ledger.enforce_storage_write_authority()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $usage_ledger$
DECLARE
  stored_writer_generation integer;
  stored_paused boolean;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('emorapy.usage-ledger.authority', 0)
  );

  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed'
     OR pg_catalog.current_setting('transaction_read_only') IS DISTINCT FROM 'off' THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger writes require READ COMMITTED and read-write mode';
  END IF;

  SELECT authority.writer_generation, authority.paused
    INTO stored_writer_generation, stored_paused
    FROM usage_ledger.storage_authority AS authority
   WHERE authority.singleton = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger storage authority is missing';
  END IF;

  IF stored_paused THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger writes are paused';
  END IF;

  IF pg_catalog.current_setting('emorapy.usage_ledger_writer_generation', true)
       IS DISTINCT FROM stored_writer_generation::text THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger writer generation is not authorized';
  END IF;

  IF TG_TABLE_NAME = 'receipts' AND TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger receipts are append-only';
  END IF;

  RETURN NULL;
END;
$usage_ledger$;

CREATE TRIGGER usage_ledger_scopes_write_fence
BEFORE INSERT OR UPDATE OR DELETE ON usage_ledger.scopes
FOR EACH STATEMENT
EXECUTE FUNCTION usage_ledger.enforce_storage_write_authority();

CREATE TRIGGER usage_ledger_projection_heads_write_fence
BEFORE INSERT OR UPDATE OR DELETE ON usage_ledger.projection_heads
FOR EACH STATEMENT
EXECUTE FUNCTION usage_ledger.enforce_storage_write_authority();

CREATE TRIGGER usage_ledger_facts_write_fence
BEFORE INSERT OR UPDATE OR DELETE ON usage_ledger.facts
FOR EACH STATEMENT
EXECUTE FUNCTION usage_ledger.enforce_storage_write_authority();

CREATE TRIGGER usage_ledger_receipts_write_fence
BEFORE INSERT OR UPDATE OR DELETE ON usage_ledger.receipts
FOR EACH STATEMENT
EXECUTE FUNCTION usage_ledger.enforce_storage_write_authority();

CREATE FUNCTION usage_ledger.reject_receipt_truncate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $usage_ledger$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'usage ledger receipts are append-only';
  RETURN NULL;
END;
$usage_ledger$;

CREATE TRIGGER usage_ledger_receipts_no_truncate
BEFORE TRUNCATE ON usage_ledger.receipts
FOR EACH STATEMENT
EXECUTE FUNCTION usage_ledger.reject_receipt_truncate();

CREATE FUNCTION usage_ledger.fence_storage_authority_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $usage_ledger$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('emorapy.usage-ledger.authority', 0)
  );

  IF OLD.singleton IS DISTINCT FROM true OR NEW.singleton IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger storage authority singleton cannot change';
  END IF;

  IF NEW.writer_generation < OLD.writer_generation THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger writer generation cannot decrease';
  END IF;

  IF NEW.minimum_reader_generation < OLD.minimum_reader_generation THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger reader generation cannot decrease';
  END IF;

  IF NEW.writer_generation IS DISTINCT FROM OLD.writer_generation
     AND NOT (OLD.paused = true AND NEW.paused = true) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'usage ledger writer generation changes require a paused transition';
  END IF;

  RETURN NEW;
END;
$usage_ledger$;

CREATE TRIGGER usage_ledger_storage_authority_update_fence
BEFORE UPDATE ON usage_ledger.storage_authority
FOR EACH ROW
EXECUTE FUNCTION usage_ledger.fence_storage_authority_update();

CREATE FUNCTION usage_ledger.reject_storage_authority_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $usage_ledger$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('emorapy.usage-ledger.authority', 0)
  );

  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'usage ledger storage authority cannot be deleted';
  RETURN NULL;
END;
$usage_ledger$;

CREATE TRIGGER usage_ledger_storage_authority_delete_fence
BEFORE DELETE ON usage_ledger.storage_authority
FOR EACH ROW
EXECUTE FUNCTION usage_ledger.reject_storage_authority_delete();
