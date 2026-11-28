CREATE TABLE "decision_core_manifest_seals" (
	"manifest_id" uuid PRIMARY KEY NOT NULL,
	"sealed_item_count" integer NOT NULL,
	"sealed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decision_core_manifest_seals_item_count_positive" CHECK ("decision_core_manifest_seals"."sealed_item_count" > 0)
);
--> statement-breakpoint
ALTER TABLE "decision_core_manifest_seals" ADD CONSTRAINT "decision_core_manifest_seals_manifest_id_decision_core_manifests_id_fk" FOREIGN KEY ("manifest_id") REFERENCES "public"."decision_core_manifests"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
LOCK TABLE
	"decision_core_manifests",
	"decision_core_manifest_items",
	"decision_core_memory_manifest_items",
	"decision_core_manifest_seals",
	"shared_frame_runs",
	"shared_frames",
	"ai_interventions",
	"agreement_draft_runs"
IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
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
INSERT INTO "decision_core_manifest_seals" (
	"manifest_id",
	"sealed_item_count"
)
SELECT
	referenced.manifest_id,
	count(item.ordinal)::integer
FROM referenced_manifests AS referenced
JOIN combined_items AS item
	ON item.manifest_id = referenced.manifest_id
GROUP BY referenced.manifest_id;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ctx004a_decision_core_manifest_seals_guard_append_only"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core manifest seals are append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ctx004a_manifest_depends_on_room_message"(
	root_manifest_id uuid,
	source_message_id uuid,
	source_message_version bigint,
	expected_fixture_namespace text,
	expected_case_id uuid
) RETURNS boolean AS $$
	WITH RECURSIVE manifest_closure(manifest_id, depth) AS (
		SELECT
			manifest.id,
			0
		FROM "decision_core_manifests" AS manifest
		WHERE manifest.id = $1
			AND manifest.fixture_namespace = $4
			AND manifest.case_id = $5

		UNION

		SELECT
			producer.manifest_id,
			closure.depth + 1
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
CREATE TRIGGER "decision_core_manifest_seals_guard_append_only"
BEFORE UPDATE OR DELETE
ON "decision_core_manifest_seals"
FOR EACH ROW
EXECUTE FUNCTION "ctx004a_decision_core_manifest_seals_guard_append_only"();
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
		SELECT 1
		FROM "decision_core_manifest_seals" AS seal
		WHERE seal."manifest_id" = NEW."manifest_id"
	) THEN
		RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core manifest item set is permanently sealed';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ctx004a_decision_core_consumer_guard_manifest_seal"() RETURNS trigger AS $$
DECLARE
	item_count bigint;
	distinct_ordinal_count bigint;
	first_ordinal integer;
	last_ordinal integer;
	sealed_item_count integer;
BEGIN
	IF TG_OP = 'UPDATE'
		AND NEW."manifest_id" IS DISTINCT FROM OLD."manifest_id"
	THEN
		RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core consumer manifest binding is immutable';
	END IF;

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

	INSERT INTO "decision_core_manifest_seals" (
		"manifest_id",
		"sealed_item_count"
	)
	VALUES (
		NEW."manifest_id",
		item_count::integer
	)
	ON CONFLICT (manifest_id) DO NOTHING;

	SELECT seal."sealed_item_count"
	INTO sealed_item_count
	FROM "decision_core_manifest_seals" AS seal
	WHERE seal."manifest_id" = NEW."manifest_id"
	FOR UPDATE OF seal;

	IF NOT FOUND OR sealed_item_count::bigint <> item_count THEN
		RAISE EXCEPTION 'ctx004a_manifest_seal: Decision Core sealed item count does not match the current item set';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
