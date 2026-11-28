ALTER TYPE "public"."ai_intervention_execution_kind" ADD VALUE 'conversation_runtime';--> statement-breakpoint
CREATE TABLE "shared_runtime_operations" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"room_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"source_message_id" uuid NOT NULL,
	"execution_kind" "ai_intervention_execution_kind" NOT NULL,
	"participant_user_ids" jsonb NOT NULL,
	"trigger_seq" bigint NOT NULL,
	"trigger_revision" bigint NOT NULL,
	"trigger_eligibility_revision" bigint NOT NULL,
	"epoch" bigint NOT NULL,
	"history_policy_revision" text NOT NULL,
	"history_start_sequence" bigint NOT NULL,
	"runtime_revision" text NOT NULL,
	"policy_revision" text NOT NULL,
	"operation_key" text NOT NULL,
	"request_digest" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "shared_runtime_operations_identity_check" CHECK ("shared_runtime_operations"."execution_kind"::text = 'conversation_runtime'
        and char_length(btrim("shared_runtime_operations"."fixture_namespace")) > 0
        and "shared_runtime_operations"."trigger_seq" > 0
        and "shared_runtime_operations"."trigger_revision" > 0
        and "shared_runtime_operations"."trigger_eligibility_revision" > 0
        and "shared_runtime_operations"."epoch" > 0
        and "shared_runtime_operations"."history_start_sequence" > 0
        and "shared_runtime_operations"."history_start_sequence" <= "shared_runtime_operations"."trigger_seq"
        and "shared_runtime_operations"."history_policy_revision" = 'ecr_shared_history/1'
        and char_length(btrim("shared_runtime_operations"."runtime_revision")) > 0
        and char_length(btrim("shared_runtime_operations"."policy_revision")) > 0
        and "shared_runtime_operations"."operation_key" = 'shared_direct_mention:' || "shared_runtime_operations"."source_message_id"::text
        and "shared_runtime_operations"."request_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "shared_runtime_operations_participants_check" CHECK ((case
        when jsonb_typeof("shared_runtime_operations"."participant_user_ids") = 'array' then
          jsonb_array_length("shared_runtime_operations"."participant_user_ids") = 2
          and jsonb_typeof("shared_runtime_operations"."participant_user_ids" -> 0) = 'string'
          and jsonb_typeof("shared_runtime_operations"."participant_user_ids" -> 1) = 'string'
          and char_length(btrim("shared_runtime_operations"."participant_user_ids" ->> 0)) > 0
          and char_length(btrim("shared_runtime_operations"."participant_user_ids" ->> 1)) > 0
          and ("shared_runtime_operations"."participant_user_ids" ->> 0) < ("shared_runtime_operations"."participant_user_ids" ->> 1)
          and ("shared_runtime_operations"."actor_user_id"::text = "shared_runtime_operations"."participant_user_ids" ->> 0
            or "shared_runtime_operations"."actor_user_id"::text = "shared_runtime_operations"."participant_user_ids" ->> 1)
        else false
      end) is true)
);
--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_authority_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_execution_contract_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_result_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" ALTER COLUMN "manifest_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_interventions_shared_runtime_identity_unique" ON "ai_interventions" USING btree ("fixture_namespace","case_id","actor_user_id","direct_mention_message_id","execution_kind","id");--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD CONSTRAINT "shared_runtime_operations_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD CONSTRAINT "shared_runtime_operations_head_scope_fk" FOREIGN KEY ("fixture_namespace","room_id") REFERENCES "public"."shared_runtime_room_heads"("fixture_namespace","room_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD CONSTRAINT "shared_runtime_operations_intervention_identity_fk" FOREIGN KEY ("fixture_namespace","case_id","actor_user_id","source_message_id","execution_kind","operation_id") REFERENCES "public"."ai_interventions"("fixture_namespace","case_id","actor_user_id","direct_mention_message_id","execution_kind","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_operations_room_source_unique" ON "shared_runtime_operations" USING btree ("fixture_namespace","room_id","source_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_operations_room_key_unique" ON "shared_runtime_operations" USING btree ("fixture_namespace","room_id","operation_key");--> statement-breakpoint
CREATE INDEX "shared_runtime_operations_case_created_idx" ON "shared_runtime_operations" USING btree ("fixture_namespace","case_id","created_at");--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_manifest_shape" CHECK (("ai_interventions"."execution_kind"::text = 'conversation_runtime'
          and "ai_interventions"."manifest_id" is null)
        or ("ai_interventions"."execution_kind"::text in ('single_model', 'living_memory_two_stage')
          and "ai_interventions"."manifest_id" is not null));--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_conversation_runtime_shape" CHECK ("ai_interventions"."execution_kind"::text <> 'conversation_runtime'
        or (
          "ai_interventions"."source_time_compatibility_revision" is null
          and "ai_interventions"."source_time_selector_revision" is null
          and "ai_interventions"."source_time_source_set_digest" is null
          and "ai_interventions"."direct_mention_claim_runtime" is null
        ));--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_authority_shape" CHECK ("ai_interventions"."charter_version" > 0
        and (
          ("ai_interventions"."trigger_type"::text = 'direct_mention'
            and "ai_interventions"."initiator_type" = 'participant'
            and "ai_interventions"."actor_user_id" is not null
            and "ai_interventions"."direct_mention_message_id" is not null
            and "ai_interventions"."trigger_candidate_key" is null
            and "ai_interventions"."boundary_message_id" is null
            and "ai_interventions"."boundary_room_version" is null
            and "ai_interventions"."boundary_eligible_at" is null
            and (("ai_interventions"."execution_kind" = 'single_model'
                and "ai_interventions"."task_id"::text in ('AI-SHR-CONVERSE-001', 'AI-SHR-INTERVENE-001'))
              or ("ai_interventions"."execution_kind" = 'living_memory_two_stage'
                and "ai_interventions"."task_id" is null)
              or ("ai_interventions"."execution_kind"::text = 'conversation_runtime'
                and "ai_interventions"."task_id" is null)))
          or ("ai_interventions"."trigger_type"::text in ('clarify_fact_perspective_boundary', 'offer_perspective_exchange')
            and "ai_interventions"."execution_kind" = 'single_model'
            and "ai_interventions"."task_id"::text = 'AI-SHR-INTERVENE-001'
            and "ai_interventions"."initiator_type" = 'server_policy'
            and "ai_interventions"."actor_user_id" is null
            and "ai_interventions"."direct_mention_message_id" is null
            and "ai_interventions"."trigger_candidate_key" ~ '^[a-f0-9]{64}$'
            and "ai_interventions"."boundary_message_id" is not null
            and "ai_interventions"."boundary_room_version" > 0
            and "ai_interventions"."boundary_eligible_at" is not null)
          or ("ai_interventions"."trigger_type"::text = 'clarify_fact_perspective_boundary'
            and "ai_interventions"."execution_kind" = 'single_model'
            and "ai_interventions"."task_id"::text = 'AI-SHR-INTERVENE-001'
            and "ai_interventions"."initiator_type" = 'participant'
            and "ai_interventions"."actor_user_id" is not null
            and "ai_interventions"."trigger_candidate_key" ~ '^[a-f0-9]{64}$'
            and "ai_interventions"."boundary_message_id" is not null
            and "ai_interventions"."boundary_room_version" > 0
            and "ai_interventions"."boundary_eligible_at" is null)
        ));--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_execution_contract_shape" CHECK (("ai_interventions"."execution_kind" = 'single_model'
          and "ai_interventions"."task_id" is not null
          and "ai_interventions"."task_version" is not null
          and "ai_interventions"."prompt_version" is not null
          and "ai_interventions"."schema_version" is not null)
        or ("ai_interventions"."execution_kind" = 'living_memory_two_stage'
          and "ai_interventions"."task_id" is null
          and "ai_interventions"."task_version" is null
          and "ai_interventions"."prompt_version" is null
          and "ai_interventions"."schema_version" is null)
        or ("ai_interventions"."execution_kind"::text = 'conversation_runtime'
          and "ai_interventions"."task_id" is null
          and "ai_interventions"."task_version" is null
          and "ai_interventions"."prompt_version" is null
          and "ai_interventions"."schema_version" is null));--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_result_shape" CHECK (("ai_interventions"."status"::text = 'pending'
          and "ai_interventions"."output" is null
          and "ai_interventions"."failure_kind" is null
          and "ai_interventions"."returned_model" is null
          and "ai_interventions"."latency_ms" is null
          and "ai_interventions"."display_message_id" is null
          and "ai_interventions"."completed_at" is null
          and "ai_interventions"."invalidated_at" is null
          and "ai_interventions"."invalidated_by_operation_id" is null)
        or ("ai_interventions"."status"::text = 'displayed'
          and "ai_interventions"."output" is not null
          and "ai_interventions"."failure_kind" is null
          and (("ai_interventions"."execution_kind" = 'single_model'
              and "ai_interventions"."returned_model" is not null
              and "ai_interventions"."latency_ms" is not null)
            or ("ai_interventions"."execution_kind" = 'living_memory_two_stage'
              and "ai_interventions"."returned_model" is null
              and "ai_interventions"."latency_ms" is null)
            or ("ai_interventions"."execution_kind"::text = 'conversation_runtime'
              and "ai_interventions"."returned_model" is null
              and "ai_interventions"."latency_ms" is null))
          and "ai_interventions"."display_message_id" is not null
          and "ai_interventions"."completed_at" is not null
          and "ai_interventions"."invalidated_at" is null
          and "ai_interventions"."invalidated_by_operation_id" is null)
        or ("ai_interventions"."status"::text = 'invalidated'
          and "ai_interventions"."output" is not null
          and "ai_interventions"."failure_kind" is null
          and (("ai_interventions"."execution_kind" = 'single_model'
              and "ai_interventions"."returned_model" is not null
              and "ai_interventions"."latency_ms" is not null)
            or ("ai_interventions"."execution_kind" = 'living_memory_two_stage'
              and "ai_interventions"."returned_model" is null
              and "ai_interventions"."latency_ms" is null)
            or ("ai_interventions"."execution_kind"::text = 'conversation_runtime'
              and "ai_interventions"."returned_model" is null
              and "ai_interventions"."latency_ms" is null))
          and "ai_interventions"."display_message_id" is not null
          and "ai_interventions"."completed_at" is not null
          and "ai_interventions"."invalidated_at" is not null
          and "ai_interventions"."invalidated_by_operation_id" is not null)
        or ("ai_interventions"."status"::text = 'withheld'
          and "ai_interventions"."output" is null
          and "ai_interventions"."failure_kind" is not null
          and "ai_interventions"."returned_model" is null
          and "ai_interventions"."latency_ms" is null
          and "ai_interventions"."display_message_id" is null
          and "ai_interventions"."completed_at" is not null
          and (
            ("ai_interventions"."invalidated_at" is null
              and "ai_interventions"."invalidated_by_operation_id" is null)
            or ("ai_interventions"."failure_kind" = 'context_revoked'
              and "ai_interventions"."invalidated_at" is not null
              and "ai_interventions"."invalidated_by_operation_id" is not null)
          )));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ai_interventions_guard_source_time_authority"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."execution_kind"::text = 'conversation_runtime' THEN
      IF NEW."source_time_compatibility_revision" IS NULL
        AND NEW."source_time_selector_revision" IS NULL
        AND NEW."source_time_source_set_digest" IS NULL THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'ctx004a_write_fence: Native conversation runtime cannot carry legacy source-time authority';
    END IF;

    IF NEW."source_time_compatibility_revision" IS NULL
      OR NEW."source_time_selector_revision" IS NULL
      OR NEW."source_time_source_set_digest" IS NULL THEN
      RAISE EXCEPTION 'ctx004a_write_fence: New AI intervention source-time authority is required';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."source_time_compatibility_revision" IS DISTINCT FROM OLD."source_time_compatibility_revision"
    OR NEW."source_time_selector_revision" IS DISTINCT FROM OLD."source_time_selector_revision"
    OR NEW."source_time_source_set_digest" IS DISTINCT FROM OLD."source_time_source_set_digest"
  THEN
    RAISE EXCEPTION 'ctx004a_write_fence: AI intervention source-time authority is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION "shared_runtime_operations_guard_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."operation_id" IS DISTINCT FROM OLD."operation_id"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
    OR NEW."room_id" IS DISTINCT FROM OLD."room_id"
    OR NEW."case_id" IS DISTINCT FROM OLD."case_id"
    OR NEW."relationship_id" IS DISTINCT FROM OLD."relationship_id"
    OR NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id"
    OR NEW."source_message_id" IS DISTINCT FROM OLD."source_message_id"
    OR NEW."execution_kind" IS DISTINCT FROM OLD."execution_kind"
    OR NEW."participant_user_ids" IS DISTINCT FROM OLD."participant_user_ids"
    OR NEW."trigger_seq" IS DISTINCT FROM OLD."trigger_seq"
    OR NEW."trigger_revision" IS DISTINCT FROM OLD."trigger_revision"
    OR NEW."trigger_eligibility_revision" IS DISTINCT FROM OLD."trigger_eligibility_revision"
    OR NEW."epoch" IS DISTINCT FROM OLD."epoch"
    OR NEW."history_policy_revision" IS DISTINCT FROM OLD."history_policy_revision"
    OR NEW."history_start_sequence" IS DISTINCT FROM OLD."history_start_sequence"
    OR NEW."runtime_revision" IS DISTINCT FROM OLD."runtime_revision"
    OR NEW."policy_revision" IS DISTINCT FROM OLD."policy_revision"
    OR NEW."operation_key" IS DISTINCT FROM OLD."operation_key"
    OR NEW."request_digest" IS DISTINCT FROM OLD."request_digest"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'shared_runtime_operations_identity_immutable: operation identity is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "shared_runtime_operations_guard_immutable"
BEFORE UPDATE ON "shared_runtime_operations"
FOR EACH ROW
EXECUTE FUNCTION "shared_runtime_operations_guard_immutable"();
