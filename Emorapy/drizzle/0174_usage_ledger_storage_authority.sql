CREATE SCHEMA "usage_ledger";
--> statement-breakpoint
CREATE TABLE "usage_ledger"."facts" (
	"ledger_id" text NOT NULL,
	"kind" text NOT NULL,
	"fact_id" text NOT NULL,
	"association" text DEFAULT '' NOT NULL,
	"ordinal" bigint NOT NULL,
	"expires_at_ms" bigint,
	"grant_pool_id" text,
	"grant_account_id" text,
	"grant_cycle_id" text,
	"payload" jsonb NOT NULL,
	CONSTRAINT "usage_ledger_facts_pk" PRIMARY KEY("ledger_id","kind","fact_id"),
	CONSTRAINT "usage_ledger_facts_kind_check" CHECK ("usage_ledger"."facts"."kind" in ('rate', 'policy', 'grant', 'operation', 'observation_sequence', 'attempt', 'valuation', 'entry')),
	CONSTRAINT "usage_ledger_facts_identity_nonempty" CHECK (length("usage_ledger"."facts"."fact_id") > 0),
	CONSTRAINT "usage_ledger_facts_ordinal_range" CHECK ("usage_ledger"."facts"."ordinal" > 0 and "usage_ledger"."facts"."ordinal" <= 9007199254740991),
	CONSTRAINT "usage_ledger_facts_expiry_shape" CHECK (("usage_ledger"."facts"."kind" = 'operation' and "usage_ledger"."facts"."expires_at_ms" is not null and "usage_ledger"."facts"."expires_at_ms" between -9007199254740991 and 9007199254740991)
        or ("usage_ledger"."facts"."kind" <> 'operation' and "usage_ledger"."facts"."expires_at_ms" is null)),
	CONSTRAINT "usage_ledger_facts_grant_index_shape" CHECK (("usage_ledger"."facts"."kind" = 'grant'
          and (("usage_ledger"."facts"."grant_pool_id" is null and "usage_ledger"."facts"."grant_account_id" is null and "usage_ledger"."facts"."grant_cycle_id" is null)
            or ("usage_ledger"."facts"."grant_pool_id" is not null and "usage_ledger"."facts"."grant_account_id" is not null and "usage_ledger"."facts"."grant_cycle_id" is not null)))
        or ("usage_ledger"."facts"."kind" <> 'grant'
          and "usage_ledger"."facts"."grant_pool_id" is null and "usage_ledger"."facts"."grant_account_id" is null and "usage_ledger"."facts"."grant_cycle_id" is null)),
	CONSTRAINT "usage_ledger_facts_payload_object" CHECK (jsonb_typeof("usage_ledger"."facts"."payload") = 'object'),
	CONSTRAINT "usage_ledger_facts_operation_held_marker" CHECK ("usage_ledger"."facts"."kind" <> 'operation' or jsonb_typeof("usage_ledger"."facts"."payload"->'record'->'held') is not distinct from 'boolean')
);
--> statement-breakpoint
CREATE TABLE "usage_ledger"."projection_heads" (
	"ledger_id" text NOT NULL,
	"revision" bigint NOT NULL,
	"valuation_count" bigint DEFAULT 0 NOT NULL,
	"grant_index_ready" boolean DEFAULT false NOT NULL,
	CONSTRAINT "usage_ledger_projection_heads_pk" PRIMARY KEY("ledger_id"),
	CONSTRAINT "usage_ledger_projection_heads_revision_range" CHECK ("usage_ledger"."projection_heads"."revision" >= 0 and "usage_ledger"."projection_heads"."revision" <= 9007199254740991),
	CONSTRAINT "usage_ledger_projection_heads_valuation_range" CHECK ("usage_ledger"."projection_heads"."valuation_count" >= 0 and "usage_ledger"."projection_heads"."valuation_count" <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "usage_ledger"."receipts" (
	"ledger_id" text NOT NULL,
	"ordinal" bigint NOT NULL,
	"event_id" text NOT NULL,
	"entry" jsonb NOT NULL,
	CONSTRAINT "usage_ledger_receipts_pk" PRIMARY KEY("ledger_id","ordinal"),
	CONSTRAINT "usage_ledger_receipts_event_unique" UNIQUE("ledger_id","event_id"),
	CONSTRAINT "usage_ledger_receipts_ordinal_range" CHECK ("usage_ledger"."receipts"."ordinal" > 0 and "usage_ledger"."receipts"."ordinal" <= 9007199254740991),
	CONSTRAINT "usage_ledger_receipts_event_nonempty" CHECK (length("usage_ledger"."receipts"."event_id") > 0),
	CONSTRAINT "usage_ledger_receipts_entry_object" CHECK (jsonb_typeof("usage_ledger"."receipts"."entry") = 'object')
);
--> statement-breakpoint
CREATE TABLE "usage_ledger"."scopes" (
	"ledger_id" text NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_ledger_scopes_pk" PRIMARY KEY("ledger_id"),
	CONSTRAINT "usage_ledger_scopes_identity_nonempty" CHECK (length("usage_ledger"."scopes"."ledger_id") > 0),
	CONSTRAINT "usage_ledger_scopes_revision_range" CHECK ("usage_ledger"."scopes"."revision" >= 0 and "usage_ledger"."scopes"."revision" <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "usage_ledger"."storage_authority" (
	"singleton" boolean DEFAULT true NOT NULL,
	"paused" boolean DEFAULT true NOT NULL,
	"writer_generation" integer DEFAULT 1 NOT NULL,
	"minimum_reader_generation" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "usage_ledger_storage_authority_pk" PRIMARY KEY("singleton"),
	CONSTRAINT "usage_ledger_storage_authority_singleton_true" CHECK ("usage_ledger"."storage_authority"."singleton" = true),
	CONSTRAINT "usage_ledger_storage_authority_writer_generation_positive" CHECK ("usage_ledger"."storage_authority"."writer_generation" > 0),
	CONSTRAINT "usage_ledger_storage_authority_reader_generation_positive" CHECK ("usage_ledger"."storage_authority"."minimum_reader_generation" > 0),
	CONSTRAINT "usage_ledger_storage_authority_active_reader_floor" CHECK ("usage_ledger"."storage_authority"."paused" = true or "usage_ledger"."storage_authority"."minimum_reader_generation" >= 2)
);
--> statement-breakpoint
ALTER TABLE "usage_ledger"."facts" ADD CONSTRAINT "usage_ledger_facts_head_fk" FOREIGN KEY ("ledger_id") REFERENCES "usage_ledger"."projection_heads"("ledger_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_ledger"."projection_heads" ADD CONSTRAINT "usage_ledger_projection_heads_scope_fk" FOREIGN KEY ("ledger_id") REFERENCES "usage_ledger"."scopes"("ledger_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_ledger"."receipts" ADD CONSTRAINT "usage_ledger_receipts_scope_fk" FOREIGN KEY ("ledger_id") REFERENCES "usage_ledger"."scopes"("ledger_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_ledger_facts_scope_ordinal_idx" ON "usage_ledger"."facts" USING btree ("ledger_id","kind","ordinal");--> statement-breakpoint
CREATE INDEX "usage_ledger_facts_association_ordinal_idx" ON "usage_ledger"."facts" USING btree ("ledger_id","kind","association","ordinal");--> statement-breakpoint
CREATE INDEX "usage_ledger_facts_held_due_idx" ON "usage_ledger"."facts" USING btree ("ledger_id","expires_at_ms","ordinal") WHERE "usage_ledger"."facts"."kind" = 'operation'
          and "usage_ledger"."facts"."payload"->'record'->>'held' = 'true'
          and "usage_ledger"."facts"."expires_at_ms" is not null;--> statement-breakpoint
CREATE INDEX "usage_ledger_facts_grant_pool_idx" ON "usage_ledger"."facts" USING btree ("ledger_id","grant_pool_id","ordinal") WHERE "usage_ledger"."facts"."kind" = 'grant';--> statement-breakpoint
CREATE INDEX "usage_ledger_facts_grant_account_cycle_idx" ON "usage_ledger"."facts" USING btree ("ledger_id","grant_account_id","grant_cycle_id","ordinal") WHERE "usage_ledger"."facts"."kind" = 'grant';
--> statement-breakpoint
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

