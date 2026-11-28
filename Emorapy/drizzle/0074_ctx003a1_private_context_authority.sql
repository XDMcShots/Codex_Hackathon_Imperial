CREATE TYPE "public"."private_context_authority_provenance" AS ENUM('legacy_backfill', 'legacy_writer', 'new_write');--> statement-breakpoint
CREATE TYPE "public"."private_message_future_model_use_state" AS ENUM('eligible', 'withdrawn', 'deleted_or_ineligible', 'legacy_unknown');--> statement-breakpoint
CREATE TABLE "private_context_segments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"segment_ordinal" bigint NOT NULL,
	"provenance" "private_context_authority_provenance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_context_segments_ordinal_safe" CHECK ("private_context_segments"."segment_ordinal" > 0 and "private_context_segments"."segment_ordinal" <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "private_thread_context_authorities" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"current_context_segment_id" uuid NOT NULL,
	"continuity_epoch" bigint DEFAULT 1 NOT NULL,
	"eligibility_epoch" bigint DEFAULT 1 NOT NULL,
	"last_trigger_ordinal" bigint DEFAULT 0 NOT NULL,
	"authority_version" bigint DEFAULT 1 NOT NULL,
	"lifecycle_version" bigint DEFAULT 1 NOT NULL,
	"correction_version" bigint DEFAULT 0 NOT NULL,
	"safety_version" bigint DEFAULT 0 NOT NULL,
	"provenance" "private_context_authority_provenance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_thread_context_authorities_versions_safe" CHECK ("private_thread_context_authorities"."continuity_epoch" > 0
        and "private_thread_context_authorities"."eligibility_epoch" > 0
        and "private_thread_context_authorities"."last_trigger_ordinal" >= 0
        and "private_thread_context_authorities"."authority_version" > 0
        and "private_thread_context_authorities"."lifecycle_version" > 0
        and "private_thread_context_authorities"."correction_version" >= 0
        and "private_thread_context_authorities"."safety_version" >= 0
        and "private_thread_context_authorities"."continuity_epoch" <= 9007199254740991
        and "private_thread_context_authorities"."eligibility_epoch" <= 9007199254740991
        and "private_thread_context_authorities"."last_trigger_ordinal" <= 9007199254740991
        and "private_thread_context_authorities"."authority_version" <= 9007199254740991
        and "private_thread_context_authorities"."lifecycle_version" <= 9007199254740991
        and "private_thread_context_authorities"."correction_version" <= 9007199254740991
        and "private_thread_context_authorities"."safety_version" <= 9007199254740991)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "private_threads_scope_unique" ON "private_threads" USING btree ("fixture_namespace","owner_user_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_context_segments_thread_ordinal_unique" ON "private_context_segments" USING btree ("fixture_namespace","thread_id","segment_ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "private_context_segments_scope_unique" ON "private_context_segments" USING btree ("fixture_namespace","owner_user_id","thread_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_thread_context_authorities_scope_unique" ON "private_thread_context_authorities" USING btree ("fixture_namespace","owner_user_id","thread_id");--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "context_segment_id" uuid;--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "continuity_epoch" bigint;--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "trigger_ordinal" bigint;--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "reply_to_trigger_ordinal" bigint;--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "future_model_use_state" "private_message_future_model_use_state";--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "future_model_use_version" bigint;--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "context_authority_provenance" "private_context_authority_provenance";--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "context_authority_recorded_at" timestamp with time zone;--> statement-breakpoint
LOCK TABLE
	"private_threads",
	"private_messages",
	"private_model_runs"
IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
DO $$
DECLARE
	bad_id uuid;
BEGIN
	SELECT message."id"
	INTO bad_id
	FROM "private_messages" AS message
	LEFT JOIN "private_threads" AS thread
		ON thread."id" = message."thread_id"
	WHERE thread."id" IS NULL
		OR message."owner_user_id" IS DISTINCT FROM thread."owner_user_id"
		OR message."fixture_namespace" IS DISTINCT FROM thread."fixture_namespace"
	LIMIT 1;
	IF bad_id IS NOT NULL THEN
		RAISE EXCEPTION 'ctx003a1_preflight: private message % has mismatched thread scope', bad_id;
	END IF;

	bad_id := NULL;
	SELECT run."id"
	INTO bad_id
	FROM "private_model_runs" AS run
	LEFT JOIN "private_threads" AS thread
		ON thread."id" = run."thread_id"
	LEFT JOIN "private_messages" AS source
		ON source."id" = run."source_message_id"
	WHERE thread."id" IS NULL
		OR source."id" IS NULL
		OR source."author_type" <> 'human'
		OR run."owner_user_id" IS DISTINCT FROM thread."owner_user_id"
		OR run."fixture_namespace" IS DISTINCT FROM thread."fixture_namespace"
		OR source."thread_id" IS DISTINCT FROM run."thread_id"
		OR source."owner_user_id" IS DISTINCT FROM run."owner_user_id"
		OR source."fixture_namespace" IS DISTINCT FROM run."fixture_namespace"
	LIMIT 1;
	IF bad_id IS NOT NULL THEN
		RAISE EXCEPTION 'ctx003a1_preflight: private model run % has invalid source lineage', bad_id;
	END IF;

	bad_id := NULL;
	SELECT ai."id"
	INTO bad_id
	FROM "private_messages" AS ai
	LEFT JOIN "private_model_runs" AS run
		ON run."id" = ai."model_run_id"
	LEFT JOIN "private_messages" AS source
		ON source."id" = run."source_message_id"
	WHERE ai."author_type" = 'private_ai'
		AND (
			run."id" IS NULL
			OR source."id" IS NULL
			OR source."author_type" <> 'human'
			OR run."status" <> 'validated'
			OR run."thread_id" IS DISTINCT FROM ai."thread_id"
			OR run."owner_user_id" IS DISTINCT FROM ai."owner_user_id"
			OR run."fixture_namespace" IS DISTINCT FROM ai."fixture_namespace"
			OR source."thread_id" IS DISTINCT FROM ai."thread_id"
			OR source."owner_user_id" IS DISTINCT FROM ai."owner_user_id"
			OR source."fixture_namespace" IS DISTINCT FROM ai."fixture_namespace"
			OR source."thread_sequence" >= ai."thread_sequence"
		)
	LIMIT 1;
	IF bad_id IS NOT NULL THEN
		RAISE EXCEPTION 'ctx003a1_preflight: private AI message % has invalid producing lineage', bad_id;
	END IF;

	bad_id := NULL;
	SELECT ai."id"
	INTO bad_id
	FROM "private_messages" AS ai
	JOIN (
		SELECT duplicate."fixture_namespace", duplicate."model_run_id"
		FROM "private_messages" AS duplicate
		WHERE duplicate."author_type" = 'private_ai'
		GROUP BY duplicate."fixture_namespace", duplicate."model_run_id"
		HAVING count(*) > 1
	) AS duplicated_run
		ON duplicated_run."fixture_namespace" = ai."fixture_namespace"
		AND duplicated_run."model_run_id" = ai."model_run_id"
	ORDER BY ai."fixture_namespace", ai."model_run_id", ai."id"
	LIMIT 1;
	IF bad_id IS NOT NULL THEN
		RAISE EXCEPTION 'ctx003a1_preflight: private model run has multiple AI message materializations including %', bad_id;
	END IF;

	bad_id := NULL;
	SELECT message."thread_id"
	INTO bad_id
	FROM "private_messages" AS message
	WHERE message."author_type" = 'human'
	GROUP BY message."fixture_namespace", message."thread_id"
	HAVING count(*) > 9007199254740991
	LIMIT 1;
	IF bad_id IS NOT NULL THEN
		RAISE EXCEPTION 'ctx003a1_preflight: private thread % exceeds safe trigger ordinal', bad_id;
	END IF;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "private_context_segment_id_v1"(
	"namespace_value" text,
	"thread_value" uuid,
	"ordinal_value" bigint
) RETURNS uuid AS $$
	SELECT (
		substr(hash_value, 1, 8) || '-' ||
		substr(hash_value, 9, 4) || '-' ||
		'5' || substr(hash_value, 14, 3) || '-' ||
		'8' || substr(hash_value, 18, 3) || '-' ||
		substr(hash_value, 21, 12)
	)::uuid
	FROM (
		SELECT md5(
			'ctx003a1|private-context-segment|v1|' ||
			octet_length("namespace_value")::text || ':' ||
			"namespace_value" || '|' ||
			"thread_value"::text || '|' ||
			"ordinal_value"::text
		) AS hash_value
	) AS digest
$$ LANGUAGE sql IMMUTABLE STRICT;--> statement-breakpoint
INSERT INTO "private_context_segments" (
	"id",
	"thread_id",
	"owner_user_id",
	"segment_ordinal",
	"provenance",
	"created_at",
	"fixture_namespace"
)
SELECT
	"private_context_segment_id_v1"(thread."fixture_namespace", thread."id", 1),
	thread."id",
	thread."owner_user_id",
	1,
	'legacy_backfill',
	current_timestamp,
	thread."fixture_namespace"
FROM "private_threads" AS thread;--> statement-breakpoint
INSERT INTO "private_thread_context_authorities" (
	"thread_id",
	"owner_user_id",
	"current_context_segment_id",
	"continuity_epoch",
	"eligibility_epoch",
	"last_trigger_ordinal",
	"authority_version",
	"lifecycle_version",
	"correction_version",
	"safety_version",
	"provenance",
	"created_at",
	"updated_at",
	"fixture_namespace"
)
SELECT
	thread."id",
	thread."owner_user_id",
	"private_context_segment_id_v1"(thread."fixture_namespace", thread."id", 1),
	1,
	1,
	count(message."id") FILTER (WHERE message."author_type" = 'human'),
	1,
	1,
	0,
	0,
	'legacy_backfill',
	current_timestamp,
	current_timestamp,
	thread."fixture_namespace"
FROM "private_threads" AS thread
LEFT JOIN "private_messages" AS message
	ON message."thread_id" = thread."id"
	AND message."fixture_namespace" = thread."fixture_namespace"
GROUP BY
	thread."id",
	thread."owner_user_id",
	thread."fixture_namespace";--> statement-breakpoint
UPDATE "private_messages" AS message
SET
	"context_segment_id" = "private_context_segment_id_v1"(
		message."fixture_namespace",
		message."thread_id",
		1
	),
	"continuity_epoch" = 1,
	"future_model_use_state" = CASE
		WHEN message."status" = 'invalidated'
			THEN 'deleted_or_ineligible'::"private_message_future_model_use_state"
		ELSE 'legacy_unknown'::"private_message_future_model_use_state"
	END,
	"future_model_use_version" = CASE
		WHEN message."status" = 'invalidated' THEN 1
		ELSE 0
	END,
	"context_authority_provenance" = 'legacy_backfill',
	"context_authority_recorded_at" = current_timestamp;--> statement-breakpoint
WITH ranked_human AS (
	SELECT
		message."id",
		row_number() OVER (
			PARTITION BY message."fixture_namespace", message."thread_id"
			ORDER BY message."thread_sequence", message."id"
		) AS trigger_ordinal
	FROM "private_messages" AS message
	WHERE message."author_type" = 'human'
)
UPDATE "private_messages" AS message
SET
	"trigger_ordinal" = ranked_human.trigger_ordinal,
	"reply_to_trigger_ordinal" = NULL
FROM ranked_human
WHERE message."id" = ranked_human."id";--> statement-breakpoint
UPDATE "private_messages" AS ai
SET
	"trigger_ordinal" = NULL,
	"reply_to_trigger_ordinal" = source."trigger_ordinal",
	"context_segment_id" = source."context_segment_id",
	"continuity_epoch" = source."continuity_epoch"
FROM "private_model_runs" AS run
JOIN "private_messages" AS source
	ON source."id" = run."source_message_id"
	AND source."author_type" = 'human'
WHERE ai."author_type" = 'private_ai'
	AND ai."model_run_id" = run."id"
	AND ai."thread_id" = run."thread_id"
	AND ai."owner_user_id" = run."owner_user_id"
	AND ai."fixture_namespace" = run."fixture_namespace";--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "private_threads" AS thread
		LEFT JOIN "private_thread_context_authorities" AS authority
			ON authority."thread_id" = thread."id"
			AND authority."owner_user_id" = thread."owner_user_id"
			AND authority."fixture_namespace" = thread."fixture_namespace"
		LEFT JOIN "private_context_segments" AS segment
			ON segment."id" = authority."current_context_segment_id"
			AND segment."thread_id" = thread."id"
			AND segment."owner_user_id" = thread."owner_user_id"
			AND segment."fixture_namespace" = thread."fixture_namespace"
		WHERE authority."thread_id" IS NULL
			OR segment."id" IS NULL
			OR authority."continuity_epoch" <> 1
			OR authority."eligibility_epoch" <> 1
	) THEN
		RAISE EXCEPTION 'ctx003a1_reconciliation: thread authority or segment identity is incomplete';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "private_messages" AS message
		WHERE message."context_segment_id" IS NULL
			OR message."continuity_epoch" IS NULL
			OR message."future_model_use_state" IS NULL
			OR message."future_model_use_version" IS NULL
			OR message."context_authority_provenance" IS NULL
			OR message."context_authority_recorded_at" IS NULL
			OR (
				message."author_type" = 'human'
				AND (message."trigger_ordinal" IS NULL OR message."reply_to_trigger_ordinal" IS NOT NULL)
			)
			OR (
				message."author_type" = 'private_ai'
				AND (message."trigger_ordinal" IS NOT NULL OR message."reply_to_trigger_ordinal" IS NULL)
			)
	) THEN
		RAISE EXCEPTION 'ctx003a1_reconciliation: private message authority shape is incomplete';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM (
			SELECT
				message."trigger_ordinal",
				row_number() OVER (
					PARTITION BY message."fixture_namespace", message."thread_id"
					ORDER BY message."thread_sequence", message."id"
				) AS expected_ordinal
			FROM "private_messages" AS message
			WHERE message."author_type" = 'human'
		) AS ranked
		WHERE ranked."trigger_ordinal" IS DISTINCT FROM ranked.expected_ordinal
	) THEN
		RAISE EXCEPTION 'ctx003a1_reconciliation: human trigger ordinals are not deterministic and contiguous';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "private_messages" AS ai
		JOIN "private_model_runs" AS run
			ON run."id" = ai."model_run_id"
		JOIN "private_messages" AS source
			ON source."id" = run."source_message_id"
		WHERE ai."author_type" = 'private_ai'
			AND (
				run."status" <> 'validated'
				OR source."author_type" <> 'human'
				OR ai."reply_to_trigger_ordinal" IS DISTINCT FROM source."trigger_ordinal"
				OR ai."context_segment_id" IS DISTINCT FROM source."context_segment_id"
				OR ai."continuity_epoch" IS DISTINCT FROM source."continuity_epoch"
				OR ai."thread_id" IS DISTINCT FROM source."thread_id"
				OR ai."owner_user_id" IS DISTINCT FROM source."owner_user_id"
				OR ai."fixture_namespace" IS DISTINCT FROM source."fixture_namespace"
				OR source."thread_sequence" >= ai."thread_sequence"
			)
	) THEN
		RAISE EXCEPTION 'ctx003a1_reconciliation: private AI reply anchor is not exact';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "private_thread_context_authorities" AS authority
		WHERE authority."last_trigger_ordinal" IS DISTINCT FROM (
			SELECT count(*)
			FROM "private_messages" AS message
			WHERE message."fixture_namespace" = authority."fixture_namespace"
				AND message."thread_id" = authority."thread_id"
				AND message."author_type" = 'human'
				AND message."continuity_epoch" = authority."continuity_epoch"
		)
	) THEN
		RAISE EXCEPTION 'ctx003a1_reconciliation: thread trigger allocator does not match human history';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "private_messages" AS message
		WHERE message."context_authority_provenance" = 'legacy_backfill'
			AND (
				(message."status" = 'committed'
					AND (message."future_model_use_state" <> 'legacy_unknown'
						OR message."future_model_use_version" <> 0))
				OR (message."status" = 'invalidated'
					AND (message."future_model_use_state" <> 'deleted_or_ineligible'
						OR message."future_model_use_version" <> 1))
			)
	) THEN
		RAISE EXCEPTION 'ctx003a1_reconciliation: legacy future-use authority was inferred';
	END IF;
END;
$$;--> statement-breakpoint
ALTER TABLE "private_messages" ALTER COLUMN "context_segment_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "private_messages" ALTER COLUMN "continuity_epoch" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "private_messages" ALTER COLUMN "future_model_use_state" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "private_messages" ALTER COLUMN "future_model_use_version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "private_messages" ALTER COLUMN "context_authority_provenance" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "private_messages" ALTER COLUMN "context_authority_recorded_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "private_context_segments" ADD CONSTRAINT "private_context_segments_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_context_segments" ADD CONSTRAINT "private_context_segments_thread_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id") REFERENCES "public"."private_threads"("fixture_namespace","owner_user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_thread_context_authorities" ADD CONSTRAINT "private_thread_context_authorities_thread_id_private_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."private_threads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_thread_context_authorities" ADD CONSTRAINT "private_thread_context_authorities_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_thread_context_authorities" ADD CONSTRAINT "private_thread_context_authorities_thread_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id") REFERENCES "public"."private_threads"("fixture_namespace","owner_user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_thread_context_authorities" ADD CONSTRAINT "private_thread_context_authorities_current_segment_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","current_context_segment_id") REFERENCES "public"."private_context_segments"("fixture_namespace","owner_user_id","thread_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_messages" ADD CONSTRAINT "private_messages_context_segment_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","context_segment_id") REFERENCES "public"."private_context_segments"("fixture_namespace","owner_user_id","thread_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_messages_human_trigger_ordinal_unique" ON "private_messages" USING btree ("fixture_namespace","thread_id","continuity_epoch","trigger_ordinal") WHERE "private_messages"."author_type" = 'human';--> statement-breakpoint
CREATE INDEX "private_messages_ai_reply_trigger_idx" ON "private_messages" USING btree ("fixture_namespace","thread_id","continuity_epoch","reply_to_trigger_ordinal","thread_sequence") WHERE "private_messages"."author_type" = 'private_ai';--> statement-breakpoint
CREATE UNIQUE INDEX "private_messages_ai_model_run_unique" ON "private_messages" USING btree ("fixture_namespace","model_run_id") WHERE "private_messages"."author_type" = 'private_ai';--> statement-breakpoint
CREATE INDEX "private_messages_context_authority_selector_idx" ON "private_messages" USING btree ("fixture_namespace","owner_user_id","thread_id","continuity_epoch","context_segment_id","thread_sequence");--> statement-breakpoint
ALTER TABLE "private_messages" ADD CONSTRAINT "private_messages_context_causal_shape" CHECK ("private_messages"."continuity_epoch" > 0
        and "private_messages"."continuity_epoch" <= 9007199254740991
        and (
          ("private_messages"."author_type" = 'human'
            and "private_messages"."trigger_ordinal" > 0
            and "private_messages"."trigger_ordinal" <= 9007199254740991
            and "private_messages"."reply_to_trigger_ordinal" is null)
          or ("private_messages"."author_type" = 'private_ai'
            and "private_messages"."trigger_ordinal" is null
            and "private_messages"."reply_to_trigger_ordinal" > 0
            and "private_messages"."reply_to_trigger_ordinal" <= 9007199254740991)
        ));--> statement-breakpoint
ALTER TABLE "private_messages" ADD CONSTRAINT "private_messages_future_model_use_shape" CHECK ("private_messages"."future_model_use_version" >= 0
        and "private_messages"."future_model_use_version" <= 9007199254740991
        and ("private_messages"."status" <> 'invalidated'
          or "private_messages"."future_model_use_state" = 'deleted_or_ineligible')
        and (
          ("private_messages"."future_model_use_state" = 'legacy_unknown'
            and "private_messages"."future_model_use_version" = 0)
          or ("private_messages"."future_model_use_state" in ('eligible', 'withdrawn', 'deleted_or_ineligible')
            and "private_messages"."future_model_use_version" > 0)
        )
        and (
          ("private_messages"."context_authority_provenance" in ('legacy_backfill', 'legacy_writer')
            and "private_messages"."future_model_use_state" in ('legacy_unknown', 'deleted_or_ineligible'))
          or ("private_messages"."context_authority_provenance" = 'new_write'
            and (
              ("private_messages"."author_type" = 'human'
                and "private_messages"."future_model_use_state" in ('eligible', 'withdrawn', 'deleted_or_ineligible'))
              or ("private_messages"."author_type" = 'private_ai'
                and "private_messages"."future_model_use_state" in ('legacy_unknown', 'withdrawn', 'deleted_or_ineligible'))
            ))
        ));--> statement-breakpoint
CREATE FUNCTION "private_threads_create_context_authority_v1"() RETURNS trigger AS $$
DECLARE
	segment_id uuid;
BEGIN
	segment_id := "private_context_segment_id_v1"(
		NEW."fixture_namespace",
		NEW."id",
		1
	);

	INSERT INTO "private_context_segments" (
		"id",
		"thread_id",
		"owner_user_id",
		"segment_ordinal",
		"provenance",
		"created_at",
		"fixture_namespace"
	) VALUES (
		segment_id,
		NEW."id",
		NEW."owner_user_id",
		1,
		'new_write',
		NEW."created_at",
		NEW."fixture_namespace"
	);

	INSERT INTO "private_thread_context_authorities" (
		"thread_id",
		"owner_user_id",
		"current_context_segment_id",
		"continuity_epoch",
		"eligibility_epoch",
		"last_trigger_ordinal",
		"authority_version",
		"lifecycle_version",
		"correction_version",
		"safety_version",
		"provenance",
		"created_at",
		"updated_at",
		"fixture_namespace"
	) VALUES (
		NEW."id",
		NEW."owner_user_id",
		segment_id,
		1,
		1,
		0,
		1,
		1,
		0,
		0,
		'new_write',
		NEW."created_at",
		NEW."updated_at",
		NEW."fixture_namespace"
	);

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_threads_create_context_authority_after_insert"
AFTER INSERT ON "private_threads"
FOR EACH ROW
EXECUTE FUNCTION "private_threads_create_context_authority_v1"();--> statement-breakpoint
CREATE FUNCTION "private_context_segments_guard_immutable_v1"() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."segment_ordinal" <> 1
			OR NEW."provenance" <> 'new_write'
			OR NEW."id" <> "private_context_segment_id_v1"(
				NEW."fixture_namespace",
				NEW."thread_id",
				1
			)
			OR EXISTS (
				SELECT 1
				FROM "private_context_segments" AS segment
				WHERE segment."fixture_namespace" = NEW."fixture_namespace"
					AND segment."owner_user_id" = NEW."owner_user_id"
					AND segment."thread_id" = NEW."thread_id"
			)
			OR EXISTS (
				SELECT 1
				FROM "private_thread_context_authorities" AS authority
				WHERE authority."fixture_namespace" = NEW."fixture_namespace"
					AND authority."owner_user_id" = NEW."owner_user_id"
					AND authority."thread_id" = NEW."thread_id"
			)
		THEN
			RAISE EXCEPTION 'ctx003a1_write_fence: unsupported private context segment insertion';
		END IF;
		RETURN NEW;
	END IF;

	RAISE EXCEPTION 'ctx003a1_write_fence: private context segments are immutable';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_context_segments_guard_immutable"
BEFORE INSERT OR UPDATE OR DELETE ON "private_context_segments"
FOR EACH ROW
EXECUTE FUNCTION "private_context_segments_guard_immutable_v1"();--> statement-breakpoint
CREATE FUNCTION "private_thread_context_authorities_guard_a1_v1"() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: private context authority deletion is unavailable';
	END IF;

	IF NEW."thread_id" IS DISTINCT FROM OLD."thread_id"
		OR NEW."owner_user_id" IS DISTINCT FROM OLD."owner_user_id"
		OR NEW."current_context_segment_id" IS DISTINCT FROM OLD."current_context_segment_id"
		OR NEW."continuity_epoch" IS DISTINCT FROM OLD."continuity_epoch"
		OR NEW."eligibility_epoch" IS DISTINCT FROM OLD."eligibility_epoch"
		OR NEW."authority_version" IS DISTINCT FROM OLD."authority_version"
		OR NEW."lifecycle_version" IS DISTINCT FROM OLD."lifecycle_version"
		OR NEW."correction_version" IS DISTINCT FROM OLD."correction_version"
		OR NEW."safety_version" IS DISTINCT FROM OLD."safety_version"
		OR NEW."provenance" IS DISTINCT FROM OLD."provenance"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
		OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
		OR NEW."last_trigger_ordinal" <> OLD."last_trigger_ordinal" + 1
		OR NEW."updated_at" < OLD."updated_at"
	THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: unsupported private context authority transition';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_thread_context_authorities_guard_a1"
BEFORE UPDATE OR DELETE ON "private_thread_context_authorities"
FOR EACH ROW
EXECUTE FUNCTION "private_thread_context_authorities_guard_a1_v1"();--> statement-breakpoint
CREATE FUNCTION "private_messages_assign_context_authority_v1"() RETURNS trigger AS $$
DECLARE
	thread_record "private_threads"%ROWTYPE;
	authority_record "private_thread_context_authorities"%ROWTYPE;
	source_record record;
	legacy_writer boolean;
	allocated_trigger bigint;
BEGIN
	SELECT thread.*
	INTO thread_record
	FROM "private_threads" AS thread
	WHERE thread."id" = NEW."thread_id"
		AND thread."owner_user_id" = NEW."owner_user_id"
		AND thread."fixture_namespace" = NEW."fixture_namespace"
	FOR UPDATE OF thread;
	IF NOT FOUND OR thread_record."status" <> 'active' THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: active exact-scope private thread is required';
	END IF;

	SELECT authority.*
	INTO authority_record
	FROM "private_thread_context_authorities" AS authority
	WHERE authority."thread_id" = NEW."thread_id"
		AND authority."owner_user_id" = NEW."owner_user_id"
		AND authority."fixture_namespace" = NEW."fixture_namespace"
	FOR UPDATE OF authority;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: private context authority row is missing';
	END IF;

	legacy_writer := NEW."context_segment_id" IS NULL
		AND NEW."continuity_epoch" IS NULL
		AND NEW."trigger_ordinal" IS NULL
		AND NEW."reply_to_trigger_ordinal" IS NULL
		AND NEW."future_model_use_state" IS NULL
		AND NEW."future_model_use_version" IS NULL
		AND NEW."context_authority_provenance" IS NULL
		AND NEW."context_authority_recorded_at" IS NULL;

	IF NEW."status" <> 'committed' THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: new private messages must be committed';
	END IF;
	IF NEW."thread_sequence" IS NULL THEN
		NEW."thread_sequence" := thread_record."version";
	ELSIF NEW."thread_sequence" IS DISTINCT FROM thread_record."version" THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: private message sequence is not the current thread position';
	END IF;
	IF NOT legacy_writer
		AND NEW."context_authority_provenance" IS DISTINCT FROM 'new_write'
	THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: private message context authority is partial or has invalid provenance';
	END IF;

	IF NEW."author_type" = 'human' THEN
		IF legacy_writer THEN
			NEW."context_segment_id" := authority_record."current_context_segment_id";
			NEW."continuity_epoch" := authority_record."continuity_epoch";
			NEW."future_model_use_state" := 'legacy_unknown';
			NEW."future_model_use_version" := 0;
			NEW."context_authority_provenance" := 'legacy_writer';
			NEW."context_authority_recorded_at" := current_timestamp;
		ELSIF NEW."context_segment_id" IS DISTINCT FROM authority_record."current_context_segment_id"
			OR NEW."continuity_epoch" IS DISTINCT FROM authority_record."continuity_epoch"
			OR NEW."trigger_ordinal" IS NOT NULL
			OR NEW."reply_to_trigger_ordinal" IS NOT NULL
			OR NEW."future_model_use_state" IS DISTINCT FROM 'eligible'
			OR NEW."future_model_use_version" IS DISTINCT FROM 1
			OR NEW."context_authority_recorded_at" IS NULL
			OR NEW."context_authority_recorded_at" IS DISTINCT FROM NEW."created_at"
		THEN
			RAISE EXCEPTION 'ctx003a1_write_fence: new human context authority is not current and exact';
		END IF;

		UPDATE "private_thread_context_authorities" AS authority
		SET
			"last_trigger_ordinal" = authority."last_trigger_ordinal" + 1,
			"updated_at" = GREATEST(
				authority."updated_at",
				NEW."context_authority_recorded_at"
			)
		WHERE authority."thread_id" = authority_record."thread_id"
			AND authority."last_trigger_ordinal" < 9007199254740991
		RETURNING authority."last_trigger_ordinal"
		INTO allocated_trigger;
		IF allocated_trigger IS NULL THEN
			RAISE EXCEPTION 'ctx003a1_write_fence: private trigger ordinal is exhausted';
		END IF;
		NEW."trigger_ordinal" := allocated_trigger;
		NEW."reply_to_trigger_ordinal" := NULL;
	ELSIF NEW."author_type" = 'private_ai' THEN
		SELECT
			source."trigger_ordinal" AS trigger_ordinal,
			source."context_segment_id" AS context_segment_id,
			source."continuity_epoch" AS continuity_epoch,
			source."thread_sequence" AS thread_sequence
		INTO source_record
		FROM "private_model_runs" AS run
		JOIN "private_messages" AS source
			ON source."id" = run."source_message_id"
			AND source."author_type" = 'human'
			AND source."status" = 'committed'
		WHERE run."id" = NEW."model_run_id"
			AND run."thread_id" = NEW."thread_id"
			AND run."owner_user_id" = NEW."owner_user_id"
			AND run."fixture_namespace" = NEW."fixture_namespace"
			AND run."status" = 'validated'
			AND source."thread_id" = NEW."thread_id"
			AND source."owner_user_id" = NEW."owner_user_id"
			AND source."fixture_namespace" = NEW."fixture_namespace"
		FOR UPDATE OF run
		FOR SHARE OF source;
		IF NOT FOUND OR source_record.trigger_ordinal IS NULL THEN
			RAISE EXCEPTION 'ctx003a1_write_fence: private AI producing lineage is invalid';
		END IF;
		IF source_record.thread_sequence >= NEW."thread_sequence" THEN
			RAISE EXCEPTION 'ctx003a1_write_fence: private AI source must physically precede its reply';
		END IF;
		IF source_record.context_segment_id IS DISTINCT FROM authority_record."current_context_segment_id"
			OR source_record.continuity_epoch IS DISTINCT FROM authority_record."continuity_epoch"
		THEN
			RAISE EXCEPTION 'ctx003a1_write_fence: private AI source authority is stale';
		END IF;

		IF legacy_writer THEN
			NEW."context_segment_id" := source_record.context_segment_id;
			NEW."continuity_epoch" := source_record.continuity_epoch;
			NEW."reply_to_trigger_ordinal" := source_record.trigger_ordinal;
			NEW."future_model_use_state" := 'legacy_unknown';
			NEW."future_model_use_version" := 0;
			NEW."context_authority_provenance" := 'legacy_writer';
			NEW."context_authority_recorded_at" := current_timestamp;
		ELSIF NEW."context_segment_id" IS DISTINCT FROM source_record.context_segment_id
			OR NEW."continuity_epoch" IS DISTINCT FROM source_record.continuity_epoch
			OR NEW."trigger_ordinal" IS NOT NULL
			OR NEW."reply_to_trigger_ordinal" IS DISTINCT FROM source_record.trigger_ordinal
			OR NEW."future_model_use_state" IS DISTINCT FROM 'legacy_unknown'
			OR NEW."future_model_use_version" IS DISTINCT FROM 0
			OR NEW."context_authority_recorded_at" IS NULL
			OR NEW."context_authority_recorded_at" IS DISTINCT FROM NEW."created_at"
		THEN
			RAISE EXCEPTION 'ctx003a1_write_fence: new private AI causal authority is not exact';
		END IF;
	ELSE
		RAISE EXCEPTION 'ctx003a1_write_fence: unsupported private message author';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_messages_assign_context_authority_before_insert"
BEFORE INSERT ON "private_messages"
FOR EACH ROW
EXECUTE FUNCTION "private_messages_assign_context_authority_v1"();--> statement-breakpoint
CREATE FUNCTION "private_messages_guard_context_authority_immutable_v1"() RETURNS trigger AS $$
BEGIN
	IF ROW(
		NEW."id",
		NEW."thread_id",
		NEW."owner_user_id",
		NEW."author_type",
		NEW."client_message_id",
		NEW."model_run_id",
		NEW."thread_sequence",
		NEW."created_at",
		NEW."fixture_namespace",
		NEW."context_segment_id",
		NEW."continuity_epoch",
		NEW."trigger_ordinal",
		NEW."reply_to_trigger_ordinal",
		NEW."future_model_use_state",
		NEW."future_model_use_version",
		NEW."context_authority_provenance",
		NEW."context_authority_recorded_at"
	) IS DISTINCT FROM ROW(
		OLD."id",
		OLD."thread_id",
		OLD."owner_user_id",
		OLD."author_type",
		OLD."client_message_id",
		OLD."model_run_id",
		OLD."thread_sequence",
		OLD."created_at",
		OLD."fixture_namespace",
		OLD."context_segment_id",
		OLD."continuity_epoch",
		OLD."trigger_ordinal",
		OLD."reply_to_trigger_ordinal",
		OLD."future_model_use_state",
		OLD."future_model_use_version",
		OLD."context_authority_provenance",
		OLD."context_authority_recorded_at"
	) THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: private message context authority is immutable';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_messages_guard_context_authority_immutable"
BEFORE UPDATE ON "private_messages"
FOR EACH ROW
EXECUTE FUNCTION "private_messages_guard_context_authority_immutable_v1"();--> statement-breakpoint
CREATE FUNCTION "private_model_runs_guard_source_binding_immutable_v1"() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NOT EXISTS (
			SELECT 1
			FROM "private_messages" AS source
			WHERE source."id" = NEW."source_message_id"
				AND source."thread_id" = NEW."thread_id"
				AND source."owner_user_id" = NEW."owner_user_id"
				AND source."fixture_namespace" = NEW."fixture_namespace"
				AND source."author_type" = 'human'
				AND source."status" = 'committed'
			FOR SHARE
		) THEN
			RAISE EXCEPTION 'ctx003a1_write_fence: private model run requires an exact committed human source';
		END IF;
		RETURN NEW;
	END IF;

	IF NEW."id" IS DISTINCT FROM OLD."id"
		OR NEW."thread_id" IS DISTINCT FROM OLD."thread_id"
		OR NEW."owner_user_id" IS DISTINCT FROM OLD."owner_user_id"
		OR NEW."source_message_id" IS DISTINCT FROM OLD."source_message_id"
		OR NEW."task_id" IS DISTINCT FROM OLD."task_id"
		OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
	THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: private model run source binding is immutable';
	END IF;

	IF OLD."status" = 'validated' AND NEW IS DISTINCT FROM OLD THEN
		RAISE EXCEPTION 'ctx003a1_write_fence: validated private model run is immutable';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_model_runs_guard_source_binding_immutable"
BEFORE INSERT OR UPDATE ON "private_model_runs"
FOR EACH ROW
EXECUTE FUNCTION "private_model_runs_guard_source_binding_immutable_v1"();
