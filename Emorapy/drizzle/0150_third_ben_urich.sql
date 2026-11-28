ALTER TABLE "shared_runtime_operations" ADD COLUMN "state" text DEFAULT 'queued' NOT NULL;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "fence" bigint;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "worker_id" text;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "claimed_run_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "read_through_seq" bigint;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "membership_revision" bigint;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "eligibility_revision" bigint;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "execution_authority_digest" text;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "shared_runtime_operations_room_queue_idx" ON "shared_runtime_operations" USING btree ("fixture_namespace","room_id","state","trigger_seq","operation_id");--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD CONSTRAINT "shared_runtime_operations_state_check" CHECK ("shared_runtime_operations"."state" in (
        'queued', 'preparing', 'effect_pending', 'reconciliation_required',
        'completed', 'cancelled', 'failed'
      ));--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD CONSTRAINT "shared_runtime_operations_capture_shape_check" CHECK ((
        (
          (
            "shared_runtime_operations"."fence" is null
            and "shared_runtime_operations"."worker_id" is null
            and "shared_runtime_operations"."lease_expires_at" is null
            and "shared_runtime_operations"."claimed_run_started_at" is null
            and "shared_runtime_operations"."read_through_seq" is null
            and "shared_runtime_operations"."membership_revision" is null
            and "shared_runtime_operations"."eligibility_revision" is null
            and "shared_runtime_operations"."execution_authority_digest" is null
          )
          or (
            "shared_runtime_operations"."fence" is not null
            and "shared_runtime_operations"."fence" > 0
            and "shared_runtime_operations"."worker_id" is not null
            and char_length(btrim("shared_runtime_operations"."worker_id")) > 0
            and "shared_runtime_operations"."lease_expires_at" is not null
            and "shared_runtime_operations"."claimed_run_started_at" is not null
            and "shared_runtime_operations"."read_through_seq" is not null
            and "shared_runtime_operations"."read_through_seq" >= "shared_runtime_operations"."trigger_seq"
            and "shared_runtime_operations"."membership_revision" is not null
            and "shared_runtime_operations"."membership_revision" > 0
            and "shared_runtime_operations"."eligibility_revision" is not null
            and "shared_runtime_operations"."eligibility_revision" > 0
            and "shared_runtime_operations"."execution_authority_digest" is not null
            and "shared_runtime_operations"."execution_authority_digest" ~ '^[a-f0-9]{64}$'
          )
        )
        and (
          ("shared_runtime_operations"."state" = 'queued' and "shared_runtime_operations"."fence" is null)
          or ("shared_runtime_operations"."state" in ('preparing', 'effect_pending', 'reconciliation_required')
            and "shared_runtime_operations"."fence" is not null)
          or ("shared_runtime_operations"."state" in ('completed', 'cancelled', 'failed'))
        )
      ) is true);--> statement-breakpoint
CREATE FUNCTION "shared_runtime_operations_capture_fields_immutable_guard"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (
    OLD."read_through_seq" IS NOT NULL
    AND NEW."read_through_seq" IS DISTINCT FROM OLD."read_through_seq"
  ) OR (
    OLD."membership_revision" IS NOT NULL
    AND NEW."membership_revision" IS DISTINCT FROM OLD."membership_revision"
  ) OR (
    OLD."eligibility_revision" IS NOT NULL
    AND NEW."eligibility_revision" IS DISTINCT FROM OLD."eligibility_revision"
  ) OR (
    OLD."execution_authority_digest" IS NOT NULL
    AND NEW."execution_authority_digest" IS DISTINCT FROM OLD."execution_authority_digest"
  ) OR (
    OLD."claimed_run_started_at" IS NOT NULL
    AND NEW."claimed_run_started_at" IS DISTINCT FROM OLD."claimed_run_started_at"
  ) THEN
    RAISE EXCEPTION 'Shared runtime captured claim fields are immutable'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "shared_runtime_operations_capture_fields_immutable"
BEFORE UPDATE ON "shared_runtime_operations"
FOR EACH ROW
EXECUTE FUNCTION "shared_runtime_operations_capture_fields_immutable_guard"();
