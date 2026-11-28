CREATE UNIQUE INDEX "room_message_retrospective_grant_decisions_operation_unique" ON "room_message_retrospective_grant_decisions" USING btree ("operation_id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_message_retrospective_grant_sources_guard"() RETURNS trigger AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant sources are append-only';
	END IF;

	PERFORM 1
	FROM "room_message_retrospective_grants" AS grant_record
	JOIN "room_messages" AS message
		ON message."id" = NEW."message_id"
		AND message."version" = NEW."message_version"
	WHERE grant_record."id" = NEW."grant_id"
		AND grant_record."version" = NEW."grant_version"
		AND grant_record."status" = 'pending'
		AND grant_record."fixture_namespace" = message."fixture_namespace"
		AND grant_record."case_id" = message."case_id"
		AND grant_record."room_id" = message."room_id"
		AND NEW."message_sequence" = message."message_sequence"
		AND NEW."message_sequence" BETWEEN grant_record."from_sequence" AND grant_record."through_sequence"
		AND NEW."source_user_id" = message."author_user_id"
		AND NEW."source_author_future_use_version" = message."source_author_future_use_version"
		AND message."author_type" = 'human'
		AND message."creation_shared_ai_use_class" = 'ordinary_prohibited'
		AND message."source_author_future_use_state" = 'eligible'
		AND message."future_shared_ai_use_status" = 'prohibited'
		AND message."retrospective_grant_id" IS NULL
		AND message."retrospective_grant_version" IS NULL
	FOR UPDATE OF grant_record;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant source scope is mismatched';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_message_retrospective_grant_decisions_guard"() RETURNS trigger AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant decisions are append-only';
	END IF;

	PERFORM 1
	FROM "room_message_retrospective_grants" AS grant_record
	JOIN "room_message_retrospective_grant_participants" AS participant
		ON participant."grant_id" = grant_record."id"
		AND participant."grant_version" = grant_record."version"
	JOIN "operation_receipts" AS receipt
		ON receipt."id" = NEW."operation_id"
	WHERE grant_record."id" = NEW."grant_id"
		AND grant_record."version" = NEW."grant_version"
		AND grant_record."proposal_hash" = NEW."proposal_hash"
		AND grant_record."status" = 'pending'
		AND participant."participant_user_id" = NEW."participant_user_id"
		AND receipt."actor_user_id" = NEW."participant_user_id"
		AND receipt."command_type" = 'room_message.retrospective_grant.decide'
		AND receipt."target_id" = grant_record."id"
		AND receipt."resulting_version" = grant_record."version"
		AND receipt."fixture_namespace" = grant_record."fixture_namespace"
		AND (
			SELECT count(*)
			FROM "room_message_retrospective_grant_participants" AS exact_participant
			WHERE exact_participant."grant_id" = grant_record."id"
				AND exact_participant."grant_version" = grant_record."version"
		) = 2
		AND (
			SELECT count(*)
			FROM "room_message_retrospective_grant_sources" AS source
			WHERE source."grant_id" = grant_record."id"
				AND source."grant_version" = grant_record."version"
		) = grant_record."source_count"
	FOR UPDATE OF grant_record, receipt;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant decision authority or receipt is mismatched';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "operation_receipts_guard_referenced_immutability"() RETURNS trigger AS $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "room_message_retrospective_grant_decisions" AS decision
		WHERE decision."operation_id" = OLD."id"
	) OR EXISTS (
		SELECT 1
		FROM "ai_interventions" AS intervention
		WHERE intervention."invalidated_by_operation_id" = OLD."id"
	) THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Referenced operation receipt is immutable';
	END IF;

	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "operation_receipts_guard_referenced_immutability"
BEFORE UPDATE OR DELETE
ON "operation_receipts"
FOR EACH ROW
EXECUTE FUNCTION "operation_receipts_guard_referenced_immutability"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ai_interventions_guard_causal_withdrawal"() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."status" = 'withheld'
			AND NEW."failure_kind" = 'context_revoked'
			AND (NEW."invalidated_at" IS NOT NULL
				OR NEW."invalidated_by_operation_id" IS NOT NULL) THEN
			RAISE EXCEPTION 'ctx004a_write_fence: Causal AI intervention lineage must originate from a pending update';
		END IF;
		RETURN NEW;
	END IF;

	IF TG_OP = 'DELETE' THEN
		IF OLD."status" = 'withheld'
			AND OLD."failure_kind" = 'context_revoked'
			AND OLD."invalidated_at" IS NOT NULL
			AND OLD."invalidated_by_operation_id" IS NOT NULL THEN
			RAISE EXCEPTION 'ctx004a_write_fence: Causally withheld AI intervention is non-deletable';
		END IF;
		RETURN OLD;
	END IF;

	IF OLD."status" = 'withheld'
		AND OLD."failure_kind" = 'context_revoked'
		AND OLD."invalidated_at" IS NOT NULL
		AND OLD."invalidated_by_operation_id" IS NOT NULL THEN
		IF NEW IS DISTINCT FROM OLD THEN
			RAISE EXCEPTION 'ctx004a_write_fence: Causal AI intervention record is immutable';
		END IF;
		RETURN NEW;
	END IF;

	IF NEW."status" = 'withheld'
		AND (NEW."invalidated_at" IS NOT NULL
			OR NEW."invalidated_by_operation_id" IS NOT NULL) THEN
		IF OLD."status" <> 'pending'
			OR OLD."failure_kind" IS NOT NULL
			OR OLD."completed_at" IS NOT NULL
			OR OLD."invalidated_at" IS NOT NULL
			OR OLD."invalidated_by_operation_id" IS NOT NULL
			OR NEW."failure_kind" <> 'context_revoked'
			OR NEW."completed_at" IS NULL
			OR NEW."invalidated_at" IS NULL
			OR NEW."invalidated_by_operation_id" IS NULL
			OR NEW."id" IS DISTINCT FROM OLD."id"
			OR NEW."case_id" IS DISTINCT FROM OLD."case_id"
			OR NEW."manifest_id" IS DISTINCT FROM OLD."manifest_id"
			OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
		THEN
			RAISE EXCEPTION 'ctx004a_write_fence: Causal AI intervention transition must be atomic';
		END IF;

		PERFORM 1
		FROM "operation_receipts" AS receipt
		JOIN "room_messages" AS message
			ON message."id" = receipt."target_id"
			AND message."fixture_namespace" = receipt."fixture_namespace"
		JOIN "decision_core_manifest_items" AS dependency
			ON dependency."manifest_id" = NEW."manifest_id"
			AND dependency."room_message_id" = message."id"
			AND dependency."source_version" = message."version"
		WHERE receipt."id" = NEW."invalidated_by_operation_id"
			AND receipt."command_type" = 'room_message.future_ai_use.withdraw'
			AND receipt."fixture_namespace" = NEW."fixture_namespace"
			AND receipt."actor_user_id" = message."author_user_id"
			AND receipt."target_id" = message."id"
			AND receipt."resulting_version" = message."source_author_future_use_version"
			AND receipt."committed_at" = NEW."invalidated_at"
			AND NEW."completed_at" = NEW."invalidated_at"
			AND message."fixture_namespace" = NEW."fixture_namespace"
			AND message."case_id" = NEW."case_id"
			AND message."author_type" = 'human'
			AND message."author_user_id" IS NOT NULL
			AND message."source_author_future_use_state" = 'withdrawn'
			AND message."future_shared_ai_use_status" = 'prohibited'
			AND message."retrospective_grant_id" IS NULL
			AND message."retrospective_grant_version" IS NULL
			AND message."invalidated_at" IS NULL
			AND dependency."subject_type" = 'room_message'
			AND dependency."authority" = 'shared_human_message'
			AND dependency."source_user_id" = message."author_user_id"
			AND dependency."source_id" = 'message:' || message."id"::text || ':v' || message."version"::text
		FOR UPDATE OF receipt;
		IF NOT FOUND THEN
			RAISE EXCEPTION 'ctx004a_write_fence: Causal withdrawal receipt or exact dependency is mismatched';
		END IF;
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "ai_interventions_guard_causal_withdrawal"
BEFORE INSERT OR UPDATE OR DELETE
ON "ai_interventions"
FOR EACH ROW
EXECUTE FUNCTION "ai_interventions_guard_causal_withdrawal"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "shared_ai_source_time_receipts_guard_append_only"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'ctx004a_write_fence: Shared AI source-time receipts are append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "shared_ai_source_time_receipts_guard_append_only"
BEFORE UPDATE OR DELETE
ON "shared_ai_source_time_receipts"
FOR EACH ROW
EXECUTE FUNCTION "shared_ai_source_time_receipts_guard_append_only"();
