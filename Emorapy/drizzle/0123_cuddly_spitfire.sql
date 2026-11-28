CREATE TYPE "public"."living_memory_public_response_candidate_kind" AS ENUM('clarification', 'reflection', 'neutral_question', 'wording_suggestion');--> statement-breakpoint
CREATE TABLE "living_memory_public_response_candidate_sources" (
	"run_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"source_ordinal" integer NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_candidate_sources_run_id_ordinal_pk" PRIMARY KEY("run_id","ordinal"),
	CONSTRAINT "living_memory_public_response_candidate_sources_shape" CHECK ("living_memory_public_response_candidate_sources"."ordinal" >= 0 and "living_memory_public_response_candidate_sources"."source_ordinal" >= 0)
);
--> statement-breakpoint
CREATE TABLE "living_memory_public_response_candidates" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"realization_attempt_id" uuid NOT NULL,
	"contract_version" text NOT NULL,
	"output_type" text NOT NULL,
	"response_kind" "living_memory_public_response_candidate_kind" NOT NULL,
	"user_visible_text" text NOT NULL,
	"reply_target_source_ordinal" integer NOT NULL,
	"semantic_preparation_digest" text NOT NULL,
	"semantic_plan_digest" text NOT NULL,
	"support_policy_decision_identity" text NOT NULL,
	"realization_preparation_digest" text NOT NULL,
	"public_realizer_request_digest" text NOT NULL,
	"public_realization_hash" text NOT NULL,
	"candidate_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_candidates_shape" CHECK ("living_memory_public_response_candidates"."contract_version" = 'living_memory_public_realizer.v1'
        and "living_memory_public_response_candidates"."output_type" = 'shared_public_response_candidate'
        and char_length("living_memory_public_response_candidates"."user_visible_text") between 1 and 1500
        and "living_memory_public_response_candidates"."reply_target_source_ordinal" >= 0
        and "living_memory_public_response_candidates"."semantic_preparation_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_candidates"."semantic_plan_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_candidates"."support_policy_decision_identity" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_candidates"."realization_preparation_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_candidates"."public_realizer_request_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_candidates"."public_realization_hash" ~ '^[a-f0-9]{64}$'
        and "living_memory_public_response_candidates"."candidate_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "living_memory_public_response_realizations" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"contract_version" text NOT NULL,
	"output" jsonb NOT NULL,
	"output_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_realizations_shape" CHECK ("living_memory_public_response_realizations"."contract_version" = 'living_memory_public_realizer.v1'
        and "living_memory_public_response_realizations"."output_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" DROP CONSTRAINT "living_memory_public_response_runs_shape";--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "public_realizer_request_digest" text;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "public_realizer_preparation_digest" text;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "public_realization_hash" text;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "candidate_hash" text;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "candidate_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_candidate_sources" ADD CONSTRAINT "living_memory_public_response_candidate_sources_candidate_fk" FOREIGN KEY ("run_id") REFERENCES "public"."living_memory_public_response_candidates"("run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_candidate_sources" ADD CONSTRAINT "living_memory_public_response_candidate_sources_source_fk" FOREIGN KEY ("run_id","source_ordinal") REFERENCES "public"."living_memory_public_response_sources"("run_id","ordinal") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_candidates" ADD CONSTRAINT "living_memory_public_response_candidates_attempt_fk" FOREIGN KEY ("realization_attempt_id","run_id") REFERENCES "public"."living_memory_public_response_stage_attempts"("id","run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_candidates" ADD CONSTRAINT "living_memory_public_response_candidates_reply_target_fk" FOREIGN KEY ("run_id","reply_target_source_ordinal") REFERENCES "public"."living_memory_public_response_sources"("run_id","ordinal") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_realizations" ADD CONSTRAINT "living_memory_public_response_realizations_attempt_fk" FOREIGN KEY ("attempt_id","run_id") REFERENCES "public"."living_memory_public_response_stage_attempts"("id","run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_candidate_sources_source_unique" ON "living_memory_public_response_candidate_sources" USING btree ("run_id","source_ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_candidates_attempt_unique" ON "living_memory_public_response_candidates" USING btree ("realization_attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_realizations_run_unique" ON "living_memory_public_response_realizations" USING btree ("run_id");--> statement-breakpoint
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
        and (("living_memory_public_response_runs"."state" = 'prepared'
            and "living_memory_public_response_runs"."semantic_plan_hash" is null
            and "living_memory_public_response_runs"."public_realizer_request_digest" is null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'semantic_plan_complete'
            and "living_memory_public_response_runs"."semantic_plan_hash" is not null
            and "living_memory_public_response_runs"."public_realizer_request_digest" is null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'candidate_complete_unpublished'
            and "living_memory_public_response_runs"."semantic_plan_hash" is not null
            and "living_memory_public_response_runs"."public_realizer_request_digest" is not null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" in ('terminal_failed', 'delivery_unknown')
            and "living_memory_public_response_runs"."public_realizer_request_digest" is null
            and "living_memory_public_response_runs"."terminal_reason" in ('executor_unavailable', 'invalid_output', 'deadline_exceeded', 'delivery_unknown')
            and "living_memory_public_response_runs"."terminal_at" is not null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'invalidated'
            and "living_memory_public_response_runs"."terminal_reason" = 'dependency_or_authority_stale'
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is not null)));