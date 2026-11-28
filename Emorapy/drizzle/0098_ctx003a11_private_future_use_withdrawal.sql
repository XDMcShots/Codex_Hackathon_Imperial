CREATE FUNCTION "private_messages_guard_future_use_withdrawal_v1"() RETURNS trigger AS $$
BEGIN
	IF OLD."future_model_use_state" <> 'eligible'
		OR NEW."future_model_use_state" <> 'withdrawn'
		OR NEW."future_model_use_version" <> OLD."future_model_use_version" + 1
		OR NEW."id" IS DISTINCT FROM OLD."id"
		OR NEW."thread_id" IS DISTINCT FROM OLD."thread_id"
		OR NEW."owner_user_id" IS DISTINCT FROM OLD."owner_user_id"
		OR NEW."author_type" IS DISTINCT FROM OLD."author_type"
		OR NEW."content" IS DISTINCT FROM OLD."content"
		OR NEW."client_message_id" IS DISTINCT FROM OLD."client_message_id"
		OR NEW."model_run_id" IS DISTINCT FROM OLD."model_run_id"
		OR NEW."status" IS DISTINCT FROM OLD."status"
		OR NEW."thread_sequence" IS DISTINCT FROM OLD."thread_sequence"
		OR NEW."context_segment_id" IS DISTINCT FROM OLD."context_segment_id"
		OR NEW."continuity_epoch" IS DISTINCT FROM OLD."continuity_epoch"
		OR NEW."trigger_ordinal" IS DISTINCT FROM OLD."trigger_ordinal"
		OR NEW."reply_to_trigger_ordinal" IS DISTINCT FROM OLD."reply_to_trigger_ordinal"
		OR NEW."context_authority_provenance" IS DISTINCT FROM OLD."context_authority_provenance"
		OR NEW."context_authority_recorded_at" IS DISTINCT FROM OLD."context_authority_recorded_at"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
		OR NEW."version" IS DISTINCT FROM OLD."version"
		OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
		OR NEW."future_model_use_version" > 9007199254740991
		OR NOT EXISTS (
			SELECT 1
			FROM "operation_receipts" AS receipt
			WHERE receipt."fixture_namespace" = OLD."fixture_namespace"
				AND receipt."actor_user_id" = OLD."owner_user_id"
				AND receipt."command_type" = 'private_message.withdraw_future_use'
				AND receipt."target_id" = OLD."id"
				AND receipt."resulting_version" = NEW."future_model_use_version"
		)
	THEN
		RAISE EXCEPTION 'ctx003a11_write_fence: unsupported private message future-use transition';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER "private_messages_guard_context_authority_immutable" ON "private_messages";--> statement-breakpoint
CREATE TRIGGER "private_messages_guard_context_authority_immutable"
BEFORE UPDATE ON "private_messages"
FOR EACH ROW
WHEN (NOT (
	OLD."future_model_use_state" = 'eligible'
	AND NEW."future_model_use_state" = 'withdrawn'
	AND NEW."future_model_use_version" = OLD."future_model_use_version" + 1
))
EXECUTE FUNCTION "private_messages_guard_context_authority_immutable_v1"();--> statement-breakpoint
CREATE TRIGGER "private_messages_guard_future_use_withdrawal"
BEFORE UPDATE ON "private_messages"
FOR EACH ROW
WHEN (
	OLD."future_model_use_state" = 'eligible'
	AND NEW."future_model_use_state" = 'withdrawn'
	AND NEW."future_model_use_version" = OLD."future_model_use_version" + 1
)
EXECUTE FUNCTION "private_messages_guard_future_use_withdrawal_v1"();--> statement-breakpoint
CREATE FUNCTION "private_thread_context_authorities_guard_future_use_withdrawal_v1"() RETURNS trigger AS $$
BEGIN
	IF NEW."thread_id" IS DISTINCT FROM OLD."thread_id"
		OR NEW."owner_user_id" IS DISTINCT FROM OLD."owner_user_id"
		OR NEW."current_context_segment_id" IS DISTINCT FROM OLD."current_context_segment_id"
		OR NEW."continuity_epoch" IS DISTINCT FROM OLD."continuity_epoch"
		OR NEW."eligibility_epoch" <> OLD."eligibility_epoch" + 1
		OR NEW."last_trigger_ordinal" IS DISTINCT FROM OLD."last_trigger_ordinal"
		OR NEW."authority_version" <> OLD."authority_version" + 1
		OR NEW."lifecycle_version" IS DISTINCT FROM OLD."lifecycle_version"
		OR NEW."correction_version" IS DISTINCT FROM OLD."correction_version"
		OR NEW."safety_version" IS DISTINCT FROM OLD."safety_version"
		OR NEW."context_mode" IS DISTINCT FROM OLD."context_mode"
		OR NEW."context_mode_version" IS DISTINCT FROM OLD."context_mode_version"
		OR NEW."provenance" IS DISTINCT FROM OLD."provenance"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
		OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
		OR NEW."updated_at" < OLD."updated_at"
		OR NEW."eligibility_epoch" > 9007199254740991
		OR NEW."authority_version" > 9007199254740991
		OR NOT EXISTS (
			SELECT 1
			FROM "operation_receipts" AS receipt
			JOIN "private_messages" AS message
				ON message."id" = receipt."target_id"
				AND message."owner_user_id" = receipt."actor_user_id"
				AND message."fixture_namespace" = receipt."fixture_namespace"
			WHERE receipt."fixture_namespace" = OLD."fixture_namespace"
				AND receipt."actor_user_id" = OLD."owner_user_id"
				AND receipt."command_type" = 'private_message.withdraw_future_use'
				AND receipt."committed_at" = NEW."updated_at"
				AND receipt."resulting_version" = message."future_model_use_version"
				AND message."thread_id" = OLD."thread_id"
				AND message."future_model_use_state" = 'withdrawn'
		)
	THEN
		RAISE EXCEPTION 'ctx003a11_write_fence: unsupported private withdrawal authority transition';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER "private_thread_context_authorities_guard_a1" ON "private_thread_context_authorities";--> statement-breakpoint
CREATE TRIGGER "private_thread_context_authorities_guard_a1"
BEFORE UPDATE ON "private_thread_context_authorities"
FOR EACH ROW
WHEN (NOT (
	NEW."eligibility_epoch" = OLD."eligibility_epoch" + 1
	AND NEW."authority_version" = OLD."authority_version" + 1
	AND NEW."lifecycle_version" IS NOT DISTINCT FROM OLD."lifecycle_version"
	AND NEW."continuity_epoch" IS NOT DISTINCT FROM OLD."continuity_epoch"
	AND NEW."current_context_segment_id" IS NOT DISTINCT FROM OLD."current_context_segment_id"
))
EXECUTE FUNCTION "private_thread_context_authorities_guard_a1_v1"();--> statement-breakpoint
CREATE TRIGGER "private_thread_context_authorities_guard_delete"
BEFORE DELETE ON "private_thread_context_authorities"
FOR EACH ROW
EXECUTE FUNCTION "private_thread_context_authorities_guard_a1_v1"();--> statement-breakpoint
CREATE TRIGGER "private_thread_context_authorities_guard_future_use_withdrawal"
BEFORE UPDATE ON "private_thread_context_authorities"
FOR EACH ROW
WHEN (
	NEW."eligibility_epoch" = OLD."eligibility_epoch" + 1
	AND NEW."authority_version" = OLD."authority_version" + 1
	AND NEW."lifecycle_version" IS NOT DISTINCT FROM OLD."lifecycle_version"
	AND NEW."continuity_epoch" IS NOT DISTINCT FROM OLD."continuity_epoch"
	AND NEW."current_context_segment_id" IS NOT DISTINCT FROM OLD."current_context_segment_id"
)
EXECUTE FUNCTION "private_thread_context_authorities_guard_future_use_withdrawal_v1"();
