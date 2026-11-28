CREATE TYPE "public"."private_context_mode" AS ENUM('ordinary', 'current_segment_only');--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" DROP CONSTRAINT "private_continuity_decisions_versions_safe";--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" DROP CONSTRAINT "private_continuity_decisions_first_slice_shape";--> statement-breakpoint
ALTER TABLE "private_thread_context_authorities" DROP CONSTRAINT "private_thread_context_authorities_versions_safe";--> statement-breakpoint
ALTER TABLE "private_thread_context_authorities" ADD COLUMN "context_mode" "private_context_mode" DEFAULT 'ordinary' NOT NULL;--> statement-breakpoint
ALTER TABLE "private_thread_context_authorities" ADD COLUMN "context_mode_version" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_decisions_versions_safe" CHECK ("private_continuity_eligibility_decisions"."source_message_version" > 0
        and "private_continuity_eligibility_decisions"."source_future_model_use_version" > 0
        and "private_continuity_eligibility_decisions"."continuity_epoch" > 0
        and "private_continuity_eligibility_decisions"."trigger_ordinal" > 0
        and "private_continuity_eligibility_decisions"."eligibility_epoch" > 0
        and "private_continuity_eligibility_decisions"."authority_version" > 0
        and "private_continuity_eligibility_decisions"."lifecycle_version" > 0
        and "private_continuity_eligibility_decisions"."correction_version" >= 0
        and "private_continuity_eligibility_decisions"."safety_version" >= 0
        and "private_continuity_eligibility_decisions"."source_message_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."source_future_model_use_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."continuity_epoch" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."trigger_ordinal" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."eligibility_epoch" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."authority_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."lifecycle_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."correction_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."safety_version" <= 9007199254740991
        and ("private_continuity_eligibility_decisions"."context_mode_version" is null
          or ("private_continuity_eligibility_decisions"."context_mode_version" > 0
            and "private_continuity_eligibility_decisions"."context_mode_version" <= 9007199254740991)));--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_decisions_first_slice_shape" CHECK ("private_continuity_eligibility_decisions"."operation_binding_version" = 'private_operation_authority_binding.v1'
        and "private_continuity_eligibility_decisions"."provenance" = 'new_writer'
        and "private_continuity_eligibility_decisions"."source_future_model_use_state" = 'eligible'
        and "private_continuity_eligibility_decisions"."source_future_model_use_version" = 1
        and "private_continuity_eligibility_decisions"."operation_binding_digest" ~ '^[a-f0-9]{64}$'
        and "private_continuity_eligibility_decisions"."decision_digest" ~ '^[a-f0-9]{64}$'
        and (
          ("private_continuity_eligibility_decisions"."decision_schema_version" = 'private_continuity_eligibility_decision.v1'
            and "private_continuity_eligibility_decisions"."decision_digest_version" = 'private_continuity_decision_digest.v1'
            and "private_continuity_eligibility_decisions"."context_mode" is null
            and "private_continuity_eligibility_decisions"."context_mode_version" is null)
          or ("private_continuity_eligibility_decisions"."decision_schema_version" = 'private_continuity_eligibility_decision.v2'
            and "private_continuity_eligibility_decisions"."decision_digest_version" = 'private_continuity_decision_digest.v2'
            and "private_continuity_eligibility_decisions"."context_mode" in ('ordinary', 'current_segment_only')
            and "private_continuity_eligibility_decisions"."context_mode_version" > 0)
        )
        and (
          ("private_continuity_eligibility_decisions"."resolution_state" = 'resolved'
            and "private_continuity_eligibility_decisions"."eligibility_ceiling" = 'exact_only'
            and "private_continuity_eligibility_decisions"."policy_version" = 'private_continuity_exact_only.v1'
            and "private_continuity_eligibility_decisions"."decision_reason" = 'conservative_exact_only')
          or ("private_continuity_eligibility_decisions"."resolution_state" = 'unresolved'
            and "private_continuity_eligibility_decisions"."eligibility_ceiling" is null
            and "private_continuity_eligibility_decisions"."policy_version" is null
            and "private_continuity_eligibility_decisions"."decision_reason" in ('policy_unavailable', 'operation_authority_unbound', 'source_authority_incomplete'))
        ));--> statement-breakpoint
ALTER TABLE "private_thread_context_authorities" ADD CONSTRAINT "private_thread_context_authorities_versions_safe" CHECK ("private_thread_context_authorities"."continuity_epoch" > 0
        and "private_thread_context_authorities"."eligibility_epoch" > 0
        and "private_thread_context_authorities"."last_trigger_ordinal" >= 0
        and "private_thread_context_authorities"."authority_version" > 0
        and "private_thread_context_authorities"."lifecycle_version" > 0
        and "private_thread_context_authorities"."correction_version" >= 0
        and "private_thread_context_authorities"."safety_version" >= 0
        and "private_thread_context_authorities"."context_mode_version" > 0
        and "private_thread_context_authorities"."continuity_epoch" <= 9007199254740991
        and "private_thread_context_authorities"."eligibility_epoch" <= 9007199254740991
        and "private_thread_context_authorities"."last_trigger_ordinal" <= 9007199254740991
        and "private_thread_context_authorities"."authority_version" <= 9007199254740991
        and "private_thread_context_authorities"."lifecycle_version" <= 9007199254740991
        and "private_thread_context_authorities"."correction_version" <= 9007199254740991
        and "private_thread_context_authorities"."safety_version" <= 9007199254740991
        and "private_thread_context_authorities"."context_mode_version" <= 9007199254740991);--> statement-breakpoint
CREATE OR REPLACE FUNCTION "private_context_segments_guard_immutable_v1"() RETURNS trigger AS $$
DECLARE
	authority_record record;
BEGIN
	IF TG_OP <> 'INSERT' THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: private context segments are immutable';
	END IF;

	IF NEW."segment_ordinal" = 1
		AND NEW."provenance" = 'new_write'
		AND NEW."id" = "private_context_segment_id_v1"(
			NEW."fixture_namespace",
			NEW."thread_id",
			1
		)
		AND NOT EXISTS (
			SELECT 1
			FROM "private_context_segments" AS segment
			WHERE segment."fixture_namespace" = NEW."fixture_namespace"
				AND segment."owner_user_id" = NEW."owner_user_id"
				AND segment."thread_id" = NEW."thread_id"
		)
		AND NOT EXISTS (
			SELECT 1
			FROM "private_thread_context_authorities" AS authority
			WHERE authority."fixture_namespace" = NEW."fixture_namespace"
				AND authority."owner_user_id" = NEW."owner_user_id"
				AND authority."thread_id" = NEW."thread_id"
		)
	THEN
		RETURN NEW;
	END IF;

	SELECT
		authority."continuity_epoch",
		authority."context_mode",
		authority."updated_at",
		thread."status" AS thread_status,
		thread."version" AS thread_version
	INTO authority_record
	FROM "private_thread_context_authorities" AS authority
	JOIN "private_threads" AS thread
		ON thread."id" = authority."thread_id"
		AND thread."owner_user_id" = authority."owner_user_id"
		AND thread."fixture_namespace" = authority."fixture_namespace"
	WHERE authority."thread_id" = NEW."thread_id"
		AND authority."owner_user_id" = NEW."owner_user_id"
		AND authority."fixture_namespace" = NEW."fixture_namespace"
	FOR UPDATE OF authority, thread;

	IF FOUND
		AND authority_record.thread_status = 'archived'
		AND NEW."provenance" = 'new_write'
		AND NEW."segment_ordinal" = authority_record."continuity_epoch" + 1
		AND NEW."id" = "private_context_segment_id_v1"(
			NEW."fixture_namespace",
			NEW."thread_id",
			NEW."segment_ordinal"
		)
		AND NEW."created_at" >= authority_record."updated_at"
	THEN
		RETURN NEW;
	END IF;

	IF FOUND
		AND authority_record.thread_status = 'active'
		AND NEW."provenance" = 'new_write'
		AND NEW."segment_ordinal" = authority_record."continuity_epoch" + 1
		AND NEW."id" = "private_context_segment_id_v1"(
			NEW."fixture_namespace",
			NEW."thread_id",
			NEW."segment_ordinal"
		)
		AND NEW."created_at" >= authority_record."updated_at"
		AND EXISTS (
			SELECT 1
			FROM "operation_receipts" AS receipt
			WHERE receipt."fixture_namespace" = NEW."fixture_namespace"
				AND receipt."actor_user_id" = NEW."owner_user_id"
				AND receipt."command_type" IN (
					'private_thread.reset_continuity',
					'private_thread.enter_current_segment_only'
				)
				AND receipt."target_id" = NEW."thread_id"
				AND receipt."resulting_version" = authority_record.thread_version + 1
				AND receipt."committed_at" = NEW."created_at"
				AND (
					receipt."command_type" = 'private_thread.reset_continuity'
					OR authority_record."context_mode" = 'ordinary'
				)
		)
	THEN
		RETURN NEW;
	END IF;

	RAISE EXCEPTION 'ctx003a1_write_fence: unsupported private context segment insertion';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "private_thread_context_authorities_guard_a1_v1"() RETURNS trigger AS $$
DECLARE
	thread_record "private_threads"%ROWTYPE;
	current_segment_ordinal bigint;
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: private context authority deletion is unavailable';
	END IF;

	IF NEW."thread_id" IS NOT DISTINCT FROM OLD."thread_id"
		AND NEW."owner_user_id" IS NOT DISTINCT FROM OLD."owner_user_id"
		AND NEW."current_context_segment_id" IS NOT DISTINCT FROM OLD."current_context_segment_id"
		AND NEW."continuity_epoch" IS NOT DISTINCT FROM OLD."continuity_epoch"
		AND NEW."eligibility_epoch" IS NOT DISTINCT FROM OLD."eligibility_epoch"
		AND NEW."authority_version" IS NOT DISTINCT FROM OLD."authority_version"
		AND NEW."lifecycle_version" IS NOT DISTINCT FROM OLD."lifecycle_version"
		AND NEW."correction_version" IS NOT DISTINCT FROM OLD."correction_version"
		AND NEW."safety_version" IS NOT DISTINCT FROM OLD."safety_version"
		AND NEW."context_mode" IS NOT DISTINCT FROM OLD."context_mode"
		AND NEW."context_mode_version" IS NOT DISTINCT FROM OLD."context_mode_version"
		AND NEW."provenance" IS NOT DISTINCT FROM OLD."provenance"
		AND NEW."created_at" IS NOT DISTINCT FROM OLD."created_at"
		AND NEW."fixture_namespace" IS NOT DISTINCT FROM OLD."fixture_namespace"
		AND NEW."last_trigger_ordinal" = OLD."last_trigger_ordinal" + 1
		AND NEW."updated_at" >= OLD."updated_at"
	THEN
		RETURN NEW;
	END IF;

	SELECT thread.*
	INTO thread_record
	FROM "private_threads" AS thread
	WHERE thread."id" = OLD."thread_id"
		AND thread."owner_user_id" = OLD."owner_user_id"
		AND thread."fixture_namespace" = OLD."fixture_namespace"
	FOR UPDATE OF thread;

	IF FOUND
		AND thread_record."status" = 'archived'
		AND NEW."thread_id" IS NOT DISTINCT FROM OLD."thread_id"
		AND NEW."owner_user_id" IS NOT DISTINCT FROM OLD."owner_user_id"
		AND NEW."current_context_segment_id" IS NOT DISTINCT FROM OLD."current_context_segment_id"
		AND NEW."continuity_epoch" IS NOT DISTINCT FROM OLD."continuity_epoch"
		AND NEW."eligibility_epoch" = OLD."eligibility_epoch" + 1
		AND NEW."last_trigger_ordinal" IS NOT DISTINCT FROM OLD."last_trigger_ordinal"
		AND NEW."authority_version" = OLD."authority_version" + 1
		AND NEW."lifecycle_version" = OLD."lifecycle_version" + 1
		AND NEW."correction_version" IS NOT DISTINCT FROM OLD."correction_version"
		AND NEW."safety_version" IS NOT DISTINCT FROM OLD."safety_version"
		AND NEW."context_mode" IS NOT DISTINCT FROM OLD."context_mode"
		AND NEW."context_mode_version" IS NOT DISTINCT FROM OLD."context_mode_version"
		AND NEW."provenance" IS NOT DISTINCT FROM OLD."provenance"
		AND NEW."created_at" IS NOT DISTINCT FROM OLD."created_at"
		AND NEW."fixture_namespace" IS NOT DISTINCT FROM OLD."fixture_namespace"
		AND NEW."updated_at" >= OLD."updated_at"
		AND NEW."updated_at" IS NOT DISTINCT FROM thread_record."updated_at"
	THEN
		RETURN NEW;
	END IF;

	SELECT segment."segment_ordinal"
	INTO current_segment_ordinal
	FROM "private_context_segments" AS segment
	WHERE segment."id" = NEW."current_context_segment_id"
		AND segment."thread_id" = OLD."thread_id"
		AND segment."owner_user_id" = OLD."owner_user_id"
		AND segment."fixture_namespace" = OLD."fixture_namespace";

	IF thread_record."status" = 'archived'
		AND current_segment_ordinal = OLD."continuity_epoch" + 1
		AND NEW."thread_id" IS NOT DISTINCT FROM OLD."thread_id"
		AND NEW."owner_user_id" IS NOT DISTINCT FROM OLD."owner_user_id"
		AND NEW."current_context_segment_id" IS DISTINCT FROM OLD."current_context_segment_id"
		AND NEW."continuity_epoch" = OLD."continuity_epoch" + 1
		AND NEW."eligibility_epoch" = OLD."eligibility_epoch" + 1
		AND NEW."last_trigger_ordinal" = 0
		AND NEW."authority_version" = OLD."authority_version" + 1
		AND NEW."lifecycle_version" = OLD."lifecycle_version" + 1
		AND NEW."correction_version" IS NOT DISTINCT FROM OLD."correction_version"
		AND NEW."safety_version" IS NOT DISTINCT FROM OLD."safety_version"
		AND NEW."context_mode" IS NOT DISTINCT FROM OLD."context_mode"
		AND NEW."context_mode_version" IS NOT DISTINCT FROM OLD."context_mode_version"
		AND NEW."provenance" IS NOT DISTINCT FROM OLD."provenance"
		AND NEW."created_at" IS NOT DISTINCT FROM OLD."created_at"
		AND NEW."fixture_namespace" IS NOT DISTINCT FROM OLD."fixture_namespace"
		AND NEW."updated_at" >= OLD."updated_at"
	THEN
		RETURN NEW;
	END IF;

	IF thread_record."status" = 'active'
		AND current_segment_ordinal = OLD."continuity_epoch" + 1
		AND NEW."thread_id" IS NOT DISTINCT FROM OLD."thread_id"
		AND NEW."owner_user_id" IS NOT DISTINCT FROM OLD."owner_user_id"
		AND NEW."current_context_segment_id" IS DISTINCT FROM OLD."current_context_segment_id"
		AND NEW."continuity_epoch" = OLD."continuity_epoch" + 1
		AND NEW."eligibility_epoch" = OLD."eligibility_epoch" + 1
		AND NEW."last_trigger_ordinal" = 0
		AND NEW."authority_version" = OLD."authority_version" + 1
		AND NEW."lifecycle_version" = OLD."lifecycle_version" + 1
		AND NEW."correction_version" IS NOT DISTINCT FROM OLD."correction_version"
		AND NEW."safety_version" IS NOT DISTINCT FROM OLD."safety_version"
		AND NEW."context_mode" IS NOT DISTINCT FROM OLD."context_mode"
		AND NEW."context_mode_version" IS NOT DISTINCT FROM OLD."context_mode_version"
		AND NEW."provenance" IS NOT DISTINCT FROM OLD."provenance"
		AND NEW."created_at" IS NOT DISTINCT FROM OLD."created_at"
		AND NEW."fixture_namespace" IS NOT DISTINCT FROM OLD."fixture_namespace"
		AND NEW."updated_at" >= OLD."updated_at"
		AND EXISTS (
			SELECT 1
			FROM "operation_receipts" AS receipt
			WHERE receipt."fixture_namespace" = OLD."fixture_namespace"
				AND receipt."actor_user_id" = OLD."owner_user_id"
				AND receipt."command_type" = 'private_thread.reset_continuity'
				AND receipt."target_id" = OLD."thread_id"
				AND receipt."resulting_version" = thread_record."version" + 1
				AND receipt."committed_at" = NEW."updated_at"
		)
	THEN
		RETURN NEW;
	END IF;

	IF thread_record."status" = 'active'
		AND current_segment_ordinal = OLD."continuity_epoch" + 1
		AND OLD."context_mode" = 'ordinary'
		AND NEW."context_mode" = 'current_segment_only'
		AND NEW."context_mode_version" = OLD."context_mode_version" + 1
		AND NEW."thread_id" IS NOT DISTINCT FROM OLD."thread_id"
		AND NEW."owner_user_id" IS NOT DISTINCT FROM OLD."owner_user_id"
		AND NEW."current_context_segment_id" IS DISTINCT FROM OLD."current_context_segment_id"
		AND NEW."continuity_epoch" = OLD."continuity_epoch" + 1
		AND NEW."eligibility_epoch" = OLD."eligibility_epoch" + 1
		AND NEW."last_trigger_ordinal" = 0
		AND NEW."authority_version" = OLD."authority_version" + 1
		AND NEW."lifecycle_version" = OLD."lifecycle_version" + 1
		AND NEW."correction_version" IS NOT DISTINCT FROM OLD."correction_version"
		AND NEW."safety_version" IS NOT DISTINCT FROM OLD."safety_version"
		AND NEW."provenance" IS NOT DISTINCT FROM OLD."provenance"
		AND NEW."created_at" IS NOT DISTINCT FROM OLD."created_at"
		AND NEW."fixture_namespace" IS NOT DISTINCT FROM OLD."fixture_namespace"
		AND NEW."updated_at" >= OLD."updated_at"
		AND EXISTS (
			SELECT 1
			FROM "operation_receipts" AS receipt
			WHERE receipt."fixture_namespace" = OLD."fixture_namespace"
				AND receipt."actor_user_id" = OLD."owner_user_id"
				AND receipt."command_type" = 'private_thread.enter_current_segment_only'
				AND receipt."target_id" = OLD."thread_id"
				AND receipt."resulting_version" = thread_record."version" + 1
				AND receipt."committed_at" = NEW."updated_at"
		)
	THEN
		RETURN NEW;
	END IF;

	RAISE EXCEPTION 'ctx003a1_write_fence: unsupported private context authority transition';
END;
$$ LANGUAGE plpgsql;
