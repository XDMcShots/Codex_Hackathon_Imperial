CREATE TYPE "public"."living_memory_public_response_required_atom_kind" AS ENUM('current_request', 'safety_boundary', 'governed_state', 'capability_boundary', 'required_action');--> statement-breakpoint
CREATE TYPE "public"."living_memory_public_response_run_state" AS ENUM('prepared', 'semantic_plan_complete', 'candidate_complete_unpublished', 'published', 'terminal_failed', 'delivery_unknown', 'invalidated');--> statement-breakpoint
CREATE TYPE "public"."living_memory_public_response_source_authority" AS ENUM('shared_human_message', 'shared_ai_message_context', 'shared_fact', 'shared_perspective', 'shared_dispute', 'shared_agreement', 'shared_unknown');--> statement-breakpoint
CREATE TYPE "public"."living_memory_public_response_source_lane" AS ENUM('visible_transcript', 'governed_shared');--> statement-breakpoint
CREATE TYPE "public"."living_memory_public_response_speaker_slot" AS ENUM('participant_01', 'participant_02', 'joint', 'shared_facilitator');--> statement-breakpoint
CREATE TYPE "public"."ai_intervention_execution_kind" AS ENUM('single_model', 'living_memory_two_stage');--> statement-breakpoint
CREATE TABLE "living_memory_public_response_required_atom_sources" (
	"run_id" uuid NOT NULL,
	"atom_ordinal" integer NOT NULL,
	"source_ordinal" integer NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_required_atom_sources_run_id_atom_ordinal_source_ordinal_pk" PRIMARY KEY("run_id","atom_ordinal","source_ordinal"),
	CONSTRAINT "living_memory_public_response_atom_sources_shape" CHECK ("living_memory_public_response_required_atom_sources"."atom_ordinal" >= 0 and "living_memory_public_response_required_atom_sources"."source_ordinal" >= 0)
);
--> statement-breakpoint
CREATE TABLE "living_memory_public_response_required_atoms" (
	"run_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"atom_alias" text NOT NULL,
	"atom_id" text NOT NULL,
	"atom_version" bigint NOT NULL,
	"atom_content_hash" text NOT NULL,
	"kind" "living_memory_public_response_required_atom_kind" NOT NULL,
	"atom_order" integer NOT NULL,
	"source_set_digest" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_required_atoms_run_id_ordinal_pk" PRIMARY KEY("run_id","ordinal"),
	CONSTRAINT "living_memory_public_response_atoms_shape" CHECK ("living_memory_public_response_required_atoms"."ordinal" >= 0
        and "living_memory_public_response_required_atoms"."atom_order" >= 0
        and "living_memory_public_response_required_atoms"."atom_version" > 0
        and "living_memory_public_response_required_atoms"."atom_alias" ~ '^required_atom_0[1-8]$'
        and char_length("living_memory_public_response_required_atoms"."atom_id") between 1 and 96
        and "living_memory_public_response_required_atoms"."atom_content_hash" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_required_atoms"."source_set_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "living_memory_public_response_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"intervention_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"relationship_version" bigint NOT NULL,
	"case_id" uuid NOT NULL,
	"case_version_at_target" bigint NOT NULL,
	"room_id" uuid NOT NULL,
	"direct_mention_message_id" uuid NOT NULL,
	"direct_mention_message_version" bigint NOT NULL,
	"direct_mention_message_sequence" bigint NOT NULL,
	"direct_mention_content_hash" text NOT NULL,
	"charter_version_id" uuid NOT NULL,
	"charter_version" bigint NOT NULL,
	"run_contract_version" text NOT NULL,
	"semantic_plan_contract_version" text NOT NULL,
	"public_realizer_contract_version" text NOT NULL,
	"semantic_preparation_digest" text NOT NULL,
	"semantic_request_digest" text NOT NULL,
	"source_set_digest" text NOT NULL,
	"required_atom_set_digest" text NOT NULL,
	"support_policy_decision_identity" text NOT NULL,
	"support_policy_hash" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"state" "living_memory_public_response_run_state" DEFAULT 'prepared' NOT NULL,
	"terminal_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_runs_shape" CHECK ("living_memory_public_response_runs"."relationship_version" > 0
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
        and (("living_memory_public_response_runs"."state" = 'prepared'
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'invalidated'
            and char_length("living_memory_public_response_runs"."terminal_reason") between 1 and 80
            and "living_memory_public_response_runs"."invalidated_at" is not null)))
);
--> statement-breakpoint
CREATE TABLE "living_memory_public_response_sources" (
	"run_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"source_alias" text NOT NULL,
	"source_id" text NOT NULL,
	"source_version" bigint NOT NULL,
	"source_content_hash" text NOT NULL,
	"lane" "living_memory_public_response_source_lane" NOT NULL,
	"speaker_slot" "living_memory_public_response_speaker_slot" NOT NULL,
	"authority" "living_memory_public_response_source_authority" NOT NULL,
	"source_order" integer NOT NULL,
	"current_reply_target" boolean DEFAULT false NOT NULL,
	"room_message_id" uuid,
	"shared_memory_item_id" uuid,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_sources_run_id_ordinal_pk" PRIMARY KEY("run_id","ordinal"),
	CONSTRAINT "living_memory_public_response_sources_shape" CHECK ("living_memory_public_response_sources"."ordinal" >= 0
        and "living_memory_public_response_sources"."source_order" >= 0
        and "living_memory_public_response_sources"."source_version" > 0
        and "living_memory_public_response_sources"."source_alias" ~ '^shared_source_(0[1-9]|1[0-9]|2[0-4])$'
        and "living_memory_public_response_sources"."source_content_hash" ~ '^[a-f0-9]{64}$'
        and (("living_memory_public_response_sources"."lane" = 'visible_transcript'
            and "living_memory_public_response_sources"."authority" in ('shared_human_message', 'shared_ai_message_context')
            and "living_memory_public_response_sources"."room_message_id" is not null
            and "living_memory_public_response_sources"."shared_memory_item_id" is null)
          or ("living_memory_public_response_sources"."lane" = 'governed_shared'
            and "living_memory_public_response_sources"."authority" not in ('shared_human_message', 'shared_ai_message_context')
            and "living_memory_public_response_sources"."room_message_id" is null
            and "living_memory_public_response_sources"."shared_memory_item_id" is not null))
        and (not "living_memory_public_response_sources"."current_reply_target"
          or ("living_memory_public_response_sources"."lane" = 'visible_transcript'
            and "living_memory_public_response_sources"."authority" = 'shared_human_message')))
);
--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_authority_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_result_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" ALTER COLUMN "task_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_interventions" ALTER COLUMN "task_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_interventions" ALTER COLUMN "prompt_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_interventions" ALTER COLUMN "schema_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "execution_kind" "ai_intervention_execution_kind" DEFAULT 'single_model' NOT NULL;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_required_atom_sources" ADD CONSTRAINT "living_memory_public_response_atom_sources_atom_fk" FOREIGN KEY ("run_id","atom_ordinal") REFERENCES "public"."living_memory_public_response_required_atoms"("run_id","ordinal") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_required_atom_sources" ADD CONSTRAINT "living_memory_public_response_atom_sources_source_fk" FOREIGN KEY ("run_id","source_ordinal") REFERENCES "public"."living_memory_public_response_sources"("run_id","ordinal") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_required_atoms" ADD CONSTRAINT "living_memory_public_response_required_atoms_run_id_living_memory_public_response_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."living_memory_public_response_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD CONSTRAINT "living_memory_public_response_runs_intervention_id_ai_interventions_id_fk" FOREIGN KEY ("intervention_id") REFERENCES "public"."ai_interventions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD CONSTRAINT "living_memory_public_response_runs_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD CONSTRAINT "living_memory_public_response_runs_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD CONSTRAINT "living_memory_public_response_runs_charter_version_id_room_charter_versions_id_fk" FOREIGN KEY ("charter_version_id") REFERENCES "public"."room_charter_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD CONSTRAINT "living_memory_public_response_runs_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD CONSTRAINT "living_memory_public_response_runs_target_version_fk" FOREIGN KEY ("direct_mention_message_id","direct_mention_message_version") REFERENCES "public"."room_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_sources" ADD CONSTRAINT "living_memory_public_response_sources_run_id_living_memory_public_response_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."living_memory_public_response_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_sources" ADD CONSTRAINT "living_memory_public_response_sources_message_version_fk" FOREIGN KEY ("room_message_id","source_version") REFERENCES "public"."room_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_sources" ADD CONSTRAINT "living_memory_public_response_sources_memory_version_fk" FOREIGN KEY ("shared_memory_item_id","source_version") REFERENCES "public"."shared_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_atoms_alias_unique" ON "living_memory_public_response_required_atoms" USING btree ("run_id","atom_alias");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_atoms_identity_unique" ON "living_memory_public_response_required_atoms" USING btree ("run_id","atom_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_runs_intervention_unique" ON "living_memory_public_response_runs" USING btree ("intervention_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_runs_namespace_id_unique" ON "living_memory_public_response_runs" USING btree ("fixture_namespace","id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_runs_exact_scope_unique" ON "living_memory_public_response_runs" USING btree ("fixture_namespace","id","relationship_id","case_id","room_id");--> statement-breakpoint
CREATE INDEX "living_memory_public_response_runs_relationship_created_idx" ON "living_memory_public_response_runs" USING btree ("fixture_namespace","relationship_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_sources_alias_unique" ON "living_memory_public_response_sources" USING btree ("run_id","source_alias");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_sources_identity_unique" ON "living_memory_public_response_sources" USING btree ("run_id","source_id");--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_execution_contract_shape" CHECK (("ai_interventions"."execution_kind" = 'single_model'
          and "ai_interventions"."task_id" is not null
          and "ai_interventions"."task_version" is not null
          and "ai_interventions"."prompt_version" is not null
          and "ai_interventions"."schema_version" is not null)
        or ("ai_interventions"."execution_kind" = 'living_memory_two_stage'
          and "ai_interventions"."task_id" is null
          and "ai_interventions"."task_version" is null
          and "ai_interventions"."prompt_version" is null
          and "ai_interventions"."schema_version" is null));--> statement-breakpoint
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