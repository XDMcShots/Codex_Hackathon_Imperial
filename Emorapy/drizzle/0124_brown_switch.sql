ALTER TABLE "living_memory_public_response_runs" DROP CONSTRAINT "living_memory_public_response_runs_shape";--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD CONSTRAINT "living_memory_public_response_runs_shape" CHECK ("living_memory_public_response_runs"."relationship_version" > 0
        and "living_memory_public_response_runs"."case_version_at_target" > 0
        and "living_memory_public_response_runs"."direct_mention_message_version" > 0
        and "living_memory_public_response_runs"."direct_mention_message_sequence" > 0
        and "living_memory_public_response_runs"."charter_version" > 0
        and "living_memory_public_response_runs"."run_contract_version" = 'living_memory_public_response_run.v1'
        and "living_memory_public_response_runs"."semantic_plan_contract_version" = 'living_memory_shared_semantic_plan.v1'
        and "living_memory_public_response_runs"."public_realizer_contract_version" = 'living_memory_public_realizer.v1'
        and "living_memory_public_response_runs"."direct_mention_content_hash" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_runs"."semantic_preparation_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_runs"."semantic_request_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_runs"."source_set_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_runs"."required_atom_set_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_runs"."support_policy_decision_identity" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_runs"."support_policy_hash" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_runs"."request_fingerprint" ~ '^[a-f0-9]{64}$'
        and (("living_memory_public_response_runs"."semantic_plan_hash" is null and "living_memory_public_response_runs"."semantic_plan_completed_at" is null)
          or ("living_memory_public_response_runs"."semantic_plan_hash" ~ '^[a-f0-9]{64}$' and "living_memory_public_response_runs"."semantic_plan_completed_at" is not null))
        and (("living_memory_public_response_runs"."public_realizer_request_digest" is null
            and "living_memory_public_response_runs"."public_realizer_preparation_digest" is null
            and "living_memory_public_response_runs"."public_realization_hash" is null
            and "living_memory_public_response_runs"."candidate_hash" is null
            and "living_memory_public_response_runs"."candidate_completed_at" is null)
          or ("living_memory_public_response_runs"."public_realizer_request_digest" ~ '^[a-f0-9]{64}$'
            and "living_memory_public_response_runs"."public_realizer_preparation_digest" ~ '^[a-f0-9]{64}$'
            and "living_memory_public_response_runs"."public_realization_hash" ~ '^[a-f0-9]{64}$'
            and "living_memory_public_response_runs"."candidate_hash" ~ '^[a-f0-9]{64}$'
            and "living_memory_public_response_runs"."candidate_completed_at" is not null))
        and ("living_memory_public_response_runs"."published_at" is null
          or ("living_memory_public_response_runs"."candidate_completed_at" is not null
            and "living_memory_public_response_runs"."published_at" >= "living_memory_public_response_runs"."candidate_completed_at"))
        and (("living_memory_public_response_runs"."state" = 'prepared'
            and "living_memory_public_response_runs"."semantic_plan_hash" is null
            and "living_memory_public_response_runs"."public_realizer_request_digest" is null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."published_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'semantic_plan_complete'
            and "living_memory_public_response_runs"."semantic_plan_hash" is not null
            and "living_memory_public_response_runs"."public_realizer_request_digest" is null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."published_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'candidate_complete_unpublished'
            and "living_memory_public_response_runs"."semantic_plan_hash" is not null
            and "living_memory_public_response_runs"."public_realizer_request_digest" is not null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."published_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'published'
            and "living_memory_public_response_runs"."semantic_plan_hash" is not null
            and "living_memory_public_response_runs"."public_realizer_request_digest" is not null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."published_at" is not null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" in ('terminal_failed', 'delivery_unknown')
            and "living_memory_public_response_runs"."public_realizer_request_digest" is null
            and "living_memory_public_response_runs"."terminal_reason" in ('executor_unavailable', 'invalid_output', 'deadline_exceeded', 'delivery_unknown')
            and "living_memory_public_response_runs"."terminal_at" is not null
            and "living_memory_public_response_runs"."published_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'invalidated'
            and "living_memory_public_response_runs"."terminal_reason" = 'dependency_or_authority_stale'
            and "living_memory_public_response_runs"."terminal_at" is null
            and ("living_memory_public_response_runs"."published_at" is null
              or ("living_memory_public_response_runs"."semantic_plan_hash" is not null
                and "living_memory_public_response_runs"."public_realizer_request_digest" is not null))
            and "living_memory_public_response_runs"."invalidated_at" is not null)));
--> statement-breakpoint
DROP TRIGGER "room_message_exact_context_dependencies_guard_human_insert" ON "room_message_exact_context_dependencies";
--> statement-breakpoint
DROP FUNCTION "room_message_exact_context_dependencies_guard_human_insert_v1"();
--> statement-breakpoint
CREATE FUNCTION "room_message_exact_context_dependencies_guard_public_insert_v2"() RETURNS trigger AS $$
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
							AND dependency_producer."execution_kind" = 'single_model'
							AND dependency_producer."status" = 'displayed'
							AND dependency_producer."invalidated_at" IS NULL
						)
					)
					AND dependency."invalidated_at" IS NULL
				)
			)
	) THEN
		RAISE EXCEPTION 'mem001e2b2c_write_fence: Exact-context dependency edge is not an admitted Human or composed-publication edge';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "room_message_exact_context_dependencies_guard_public_insert"
BEFORE INSERT ON "room_message_exact_context_dependencies"
FOR EACH ROW
EXECUTE FUNCTION "room_message_exact_context_dependencies_guard_public_insert_v2"();
