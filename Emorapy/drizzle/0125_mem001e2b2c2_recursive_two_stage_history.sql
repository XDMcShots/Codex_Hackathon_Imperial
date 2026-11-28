DROP TRIGGER "room_message_exact_context_dependencies_guard_public_insert" ON "room_message_exact_context_dependencies";
--> statement-breakpoint
DROP FUNCTION "room_message_exact_context_dependencies_guard_public_insert_v2"();
--> statement-breakpoint
CREATE FUNCTION "room_message_exact_context_dependencies_guard_public_insert_v3"() RETURNS trigger AS $$
BEGIN
	IF NOT EXISTS (
		SELECT 1
		FROM "room_messages" AS dependent
		JOIN "room_messages" AS dependency
			ON dependency."fixture_namespace" = NEW."fixture_namespace"
			AND dependency."case_id" = NEW."case_id"
			AND dependency."room_id" = NEW."room_id"
			AND dependency."id" = NEW."dependency_message_id"
			AND dependency."version" = NEW."dependency_message_version"
			AND dependency."message_sequence" = NEW."dependency_message_sequence"
		LEFT JOIN "ai_interventions" AS dependent_producer
			ON dependent_producer."fixture_namespace" = NEW."fixture_namespace"
			AND dependent_producer."case_id" = NEW."case_id"
			AND dependent_producer."display_message_id" = NEW."dependent_message_id"
		LEFT JOIN "ai_interventions" AS dependency_producer
			ON dependency_producer."fixture_namespace" = NEW."fixture_namespace"
			AND dependency_producer."case_id" = NEW."case_id"
			AND dependency_producer."display_message_id" = NEW."dependency_message_id"
		LEFT JOIN "living_memory_public_response_runs" AS dependency_living_memory_run
			ON dependency_living_memory_run."fixture_namespace" = NEW."fixture_namespace"
			AND dependency_living_memory_run."case_id" = NEW."case_id"
			AND dependency_living_memory_run."room_id" = NEW."room_id"
			AND dependency_living_memory_run."intervention_id" = dependency_producer."id"
		WHERE dependent."fixture_namespace" = NEW."fixture_namespace"
			AND dependent."case_id" = NEW."case_id"
			AND dependent."room_id" = NEW."room_id"
			AND dependent."id" = NEW."dependent_message_id"
			AND dependent."version" = NEW."dependent_message_version"
			AND dependent."message_sequence" = NEW."dependent_message_sequence"
			AND (
				(
					dependent."author_type" = 'human'
					AND dependency."author_type" = 'human'
				)
				OR (
					dependent."author_type" = 'shared_facilitator'
					AND dependent."message_type" = 'facilitator_intervention'
					AND dependent."invalidated_at" IS NULL
					AND dependent_producer."execution_kind" = 'living_memory_two_stage'
					AND dependent_producer."status" = 'displayed'
					AND dependent_producer."invalidated_at" IS NULL
					AND (
						dependency."author_type" = 'human'
						OR (
							dependency."author_type" = 'shared_facilitator'
							AND dependency."message_type" = 'facilitator_intervention'
							AND dependency_producer."status" = 'displayed'
							AND dependency_producer."invalidated_at" IS NULL
							AND (
								dependency_producer."execution_kind" = 'single_model'
								OR (
									dependency_producer."execution_kind" = 'living_memory_two_stage'
									AND dependency_living_memory_run."state" = 'published'
									AND dependency_living_memory_run."published_at" IS NOT NULL
									AND dependency_living_memory_run."invalidated_at" IS NULL
								)
							)
						)
					)
					AND dependency."invalidated_at" IS NULL
				)
			)
	) THEN
		RAISE EXCEPTION 'mem001e2b2c_write_fence: Exact-context dependency edge is not an admitted Human or current public-producer edge';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "room_message_exact_context_dependencies_guard_public_insert"
BEFORE INSERT ON "room_message_exact_context_dependencies"
FOR EACH ROW
EXECUTE FUNCTION "room_message_exact_context_dependencies_guard_public_insert_v3"();
