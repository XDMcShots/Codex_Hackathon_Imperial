-- Generic manifest-item rows do not contain every task-specific envelope field.
-- This migration can validate the sealed item-set shape, but it cannot truthfully
-- reconstruct or repair a task-specific decision_core_manifests.manifest_hash.
LOCK TABLE
	"decision_core_manifests",
	"decision_core_manifest_items",
	"decision_core_memory_manifest_items",
	"shared_frame_runs",
	"shared_frames",
	"ai_interventions",
	"agreement_draft_runs"
IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
	invalid_manifest_id uuid;
BEGIN
	WITH referenced_manifests AS (
		SELECT manifest_id FROM shared_frame_runs
		UNION
		SELECT manifest_id FROM shared_frames
		UNION
		SELECT manifest_id FROM ai_interventions
		UNION
		SELECT manifest_id FROM agreement_draft_runs
	), combined_items AS (
		SELECT manifest_id, ordinal FROM decision_core_manifest_items
		UNION ALL
		SELECT manifest_id, ordinal FROM decision_core_memory_manifest_items
	)
	SELECT referenced.manifest_id
	INTO invalid_manifest_id
	FROM referenced_manifests AS referenced
	LEFT JOIN combined_items AS item
		ON item.manifest_id = referenced.manifest_id
	GROUP BY referenced.manifest_id
	HAVING count(item.ordinal) = 0
		OR min(item.ordinal) <> 0
		OR max(item.ordinal)::bigint <> count(item.ordinal) - 1
		OR count(DISTINCT item.ordinal) <> count(item.ordinal)
	ORDER BY referenced.manifest_id
	LIMIT 1;

	IF invalid_manifest_id IS NOT NULL THEN
		RAISE EXCEPTION 'ctx004a_manifest_seal_preflight: Referenced manifest % has no items or non-contiguous combined ordinals', invalid_manifest_id;
	END IF;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ctx004a_decision_core_manifests_guard_immutable"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core manifests are immutable';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "decision_core_manifests_guard_immutable"
BEFORE UPDATE OR DELETE
ON "decision_core_manifests"
FOR EACH ROW
EXECUTE FUNCTION "ctx004a_decision_core_manifests_guard_immutable"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ctx004a_decision_core_manifest_items_guard_sealed"() RETURNS trigger AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core manifest items are immutable';
	END IF;

	PERFORM 1
	FROM "decision_core_manifests" AS manifest
	WHERE manifest."id" = NEW."manifest_id"
	FOR UPDATE OF manifest;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core manifest does not exist';
	END IF;

	IF EXISTS (
		SELECT 1 FROM "shared_frame_runs" WHERE "manifest_id" = NEW."manifest_id"
	) OR EXISTS (
		SELECT 1 FROM "shared_frames" WHERE "manifest_id" = NEW."manifest_id"
	) OR EXISTS (
		SELECT 1 FROM "ai_interventions" WHERE "manifest_id" = NEW."manifest_id"
	) OR EXISTS (
		SELECT 1 FROM "agreement_draft_runs" WHERE "manifest_id" = NEW."manifest_id"
	) THEN
		RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core manifest already has a consumer';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "decision_core_manifest_items_guard_sealed"
BEFORE INSERT OR UPDATE OR DELETE
ON "decision_core_manifest_items"
FOR EACH ROW
EXECUTE FUNCTION "ctx004a_decision_core_manifest_items_guard_sealed"();
--> statement-breakpoint
CREATE TRIGGER "decision_core_memory_manifest_items_guard_sealed"
BEFORE INSERT OR UPDATE OR DELETE
ON "decision_core_memory_manifest_items"
FOR EACH ROW
EXECUTE FUNCTION "ctx004a_decision_core_manifest_items_guard_sealed"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ctx004a_decision_core_consumer_guard_manifest_seal"() RETURNS trigger AS $$
DECLARE
	item_count bigint;
	distinct_ordinal_count bigint;
	first_ordinal integer;
	last_ordinal integer;
BEGIN
	PERFORM 1
	FROM "decision_core_manifests" AS manifest
	WHERE manifest."id" = NEW."manifest_id"
	FOR UPDATE OF manifest;
	IF NOT FOUND THEN
		-- Preserve earlier task-specific authority errors and let the existing
		-- foreign key reject a consumer whose parent manifest does not exist.
		RETURN NEW;
	END IF;

	WITH combined_items AS (
		SELECT ordinal
		FROM "decision_core_manifest_items"
		WHERE "manifest_id" = NEW."manifest_id"
		UNION ALL
		SELECT ordinal
		FROM "decision_core_memory_manifest_items"
		WHERE "manifest_id" = NEW."manifest_id"
	)
	SELECT
		count(*),
		count(DISTINCT ordinal),
		min(ordinal),
		max(ordinal)
	INTO item_count, distinct_ordinal_count, first_ordinal, last_ordinal
	FROM combined_items;

	IF item_count = 0
		OR first_ordinal <> 0
		OR last_ordinal::bigint <> item_count - 1
		OR distinct_ordinal_count <> item_count
	THEN
		RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core consumer requires one non-empty 0-based contiguous combined item set';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "shared_frame_runs_guard_manifest_seal"
BEFORE INSERT OR UPDATE OF "manifest_id"
ON "shared_frame_runs"
FOR EACH ROW
EXECUTE FUNCTION "ctx004a_decision_core_consumer_guard_manifest_seal"();
--> statement-breakpoint
CREATE TRIGGER "shared_frames_guard_manifest_seal"
BEFORE INSERT OR UPDATE OF "manifest_id"
ON "shared_frames"
FOR EACH ROW
EXECUTE FUNCTION "ctx004a_decision_core_consumer_guard_manifest_seal"();
--> statement-breakpoint
CREATE TRIGGER "ai_interventions_guard_manifest_seal"
BEFORE INSERT OR UPDATE OF "manifest_id"
ON "ai_interventions"
FOR EACH ROW
EXECUTE FUNCTION "ctx004a_decision_core_consumer_guard_manifest_seal"();
--> statement-breakpoint
CREATE TRIGGER "agreement_draft_runs_guard_manifest_seal"
BEFORE INSERT OR UPDATE OF "manifest_id"
ON "agreement_draft_runs"
FOR EACH ROW
EXECUTE FUNCTION "ctx004a_decision_core_consumer_guard_manifest_seal"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ctx004a_manifest_depends_on_room_message"(
	root_manifest_id uuid,
	source_message_id uuid,
	source_message_version bigint,
	expected_fixture_namespace text,
	expected_case_id uuid
) RETURNS boolean AS $$
	WITH RECURSIVE manifest_closure(manifest_id, depth, path) AS (
		SELECT
			manifest.id,
			0,
			ARRAY[manifest.id]::uuid[]
		FROM "decision_core_manifests" AS manifest
		WHERE manifest.id = $1
			AND manifest.fixture_namespace = $4
			AND manifest.case_id = $5

		UNION ALL

		SELECT
			producer.manifest_id,
			closure.depth + 1,
			closure.path || producer.manifest_id
		FROM manifest_closure AS closure
		JOIN "decision_core_manifest_items" AS dependency
			ON dependency.manifest_id = closure.manifest_id
		JOIN "room_messages" AS historical_message
			ON historical_message.id = dependency.room_message_id
			AND historical_message.version = dependency.source_version
		JOIN "ai_interventions" AS producer
			ON producer.display_message_id = historical_message.id
			AND producer.fixture_namespace = $4
			AND producer.case_id = $5
		JOIN "decision_core_manifests" AS producer_manifest
			ON producer_manifest.id = producer.manifest_id
			AND producer_manifest.fixture_namespace = $4
			AND producer_manifest.case_id = $5
			AND producer_manifest.operation_id = producer.id
			AND producer_manifest.task_id = producer.task_id
		WHERE closure.depth < 8
			AND dependency.subject_type = 'room_message'
			AND dependency.authority = 'shared_ai_message_context'
			AND dependency.source_user_id IS NULL
			AND dependency.source_id = 'message:' || historical_message.id::text || ':v' || historical_message.version::text
			AND historical_message.fixture_namespace = $4
			AND historical_message.case_id = $5
			AND historical_message.author_type = 'shared_facilitator'
			AND NOT (producer.manifest_id = ANY(closure.path))
	)
	SELECT EXISTS (
		SELECT 1
		FROM manifest_closure AS closure
		JOIN "decision_core_manifest_items" AS dependency
			ON dependency.manifest_id = closure.manifest_id
		JOIN "room_messages" AS source_message
			ON source_message.id = dependency.room_message_id
			AND source_message.version = dependency.source_version
		WHERE source_message.id = $2
			AND source_message.version = $3
			AND source_message.fixture_namespace = $4
			AND source_message.case_id = $5
			AND source_message.author_type = 'human'
			AND source_message.author_user_id IS NOT NULL
			AND dependency.subject_type = 'room_message'
			AND dependency.authority = 'shared_human_message'
			AND dependency.source_user_id = source_message.author_user_id
			AND dependency.source_id = 'message:' || source_message.id::text || ':v' || source_message.version::text
	);
$$ LANGUAGE sql STABLE STRICT;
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
			AND "ctx004a_manifest_depends_on_room_message"(
				NEW."manifest_id",
				message."id",
				message."version",
				NEW."fixture_namespace",
				NEW."case_id"
			)
		FOR UPDATE OF receipt;
		IF NOT FOUND THEN
			RAISE EXCEPTION 'ctx004a_write_fence: Causal withdrawal receipt or exact dependency is mismatched';
		END IF;
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
