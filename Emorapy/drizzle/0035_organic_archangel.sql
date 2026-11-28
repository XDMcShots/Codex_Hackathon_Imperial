CREATE TYPE "public"."private_learning_proposal_status" AS ENUM('draft', 'approved', 'rejected', 'invalidated');--> statement-breakpoint
CREATE TYPE "public"."private_learning_run_status" AS ENUM('validated', 'withheld');--> statement-breakpoint
CREATE TYPE "public"."private_memory_claim_type" AS ENUM('observation', 'interpretation', 'feeling', 'need', 'goal', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."private_memory_status" AS ENUM('active', 'withdrawn', 'invalidated');--> statement-breakpoint
CREATE TABLE "private_learning_proposal_versions" (
	"proposal_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"source_outcome_version" bigint NOT NULL,
	"status" "private_learning_proposal_status" NOT NULL,
	"exact_text" text NOT NULL,
	"claim_type" "private_memory_claim_type" NOT NULL,
	"proposed_target" text NOT NULL,
	"audience" text NOT NULL,
	"purpose" text NOT NULL,
	"visibility_scope" text NOT NULL,
	"duration" text NOT NULL,
	"expected_effect" text NOT NULL,
	"author_type" text NOT NULL,
	"model_run_id" uuid,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_learning_proposal_versions_proposal_id_version_pk" PRIMARY KEY("proposal_id","version"),
	CONSTRAINT "private_learning_proposal_versions_shape" CHECK ("private_learning_proposal_versions"."version" > 0
        and "private_learning_proposal_versions"."source_outcome_version" > 0
        and char_length("private_learning_proposal_versions"."exact_text") between 1 and 1500
        and "private_learning_proposal_versions"."proposed_target" = 'private_profile'
        and "private_learning_proposal_versions"."audience" = 'self'
        and "private_learning_proposal_versions"."purpose" = 'future_private_support'
        and "private_learning_proposal_versions"."visibility_scope" = 'private_profile'
        and "private_learning_proposal_versions"."duration" = 'until_owner_withdraws'
        and "private_learning_proposal_versions"."expected_effect" = 'May inform future owner-private reflections after approval.'
        and (("private_learning_proposal_versions"."author_type" = 'private_ai' and "private_learning_proposal_versions"."model_run_id" is not null)
          or ("private_learning_proposal_versions"."author_type" = 'owner' and "private_learning_proposal_versions"."model_run_id" is null)))
);
--> statement-breakpoint
CREATE TABLE "private_learning_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"source_outcome_id" uuid NOT NULL,
	"source_outcome_version" bigint NOT NULL,
	"current_version" bigint NOT NULL,
	"current_status" "private_learning_proposal_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_learning_proposals_shape" CHECK ("private_learning_proposals"."source_outcome_version" > 0 and "private_learning_proposals"."current_version" > 0
        and (("private_learning_proposals"."current_status" = 'draft' and "private_learning_proposals"."resolved_at" is null)
          or ("private_learning_proposals"."current_status" in ('approved', 'rejected', 'invalidated') and "private_learning_proposals"."resolved_at" is not null)))
);
--> statement-breakpoint
CREATE TABLE "private_learning_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"source_outcome_id" uuid NOT NULL,
	"source_outcome_version" bigint NOT NULL,
	"task_id" text NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"input_manifest_hash" text NOT NULL,
	"requested_effect_hash" text NOT NULL,
	"status" "private_learning_run_status" NOT NULL,
	"failure_kind" text,
	"returned_model" text,
	"latency_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_learning_runs_shape" CHECK ("private_learning_runs"."source_outcome_version" > 0
        and "private_learning_runs"."task_id" = 'AI-PRI-LEARNING-001'
        and "private_learning_runs"."input_manifest_hash" ~ '^[a-f0-9]{64}$'
        and "private_learning_runs"."requested_effect_hash" ~ '^[a-f0-9]{64}$'
        and char_length("private_learning_runs"."idempotency_key") between 8 and 128
        and (("private_learning_runs"."status" = 'validated' and "private_learning_runs"."failure_kind" is null and "private_learning_runs"."returned_model" is not null and "private_learning_runs"."latency_ms" is not null)
          or ("private_learning_runs"."status" = 'withheld' and "private_learning_runs"."failure_kind" is not null and "private_learning_runs"."returned_model" is null and "private_learning_runs"."latency_ms" is null)))
);
--> statement-breakpoint
CREATE TABLE "private_memory_item_versions" (
	"item_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"source_outcome_version" bigint NOT NULL,
	"status" "private_memory_status" NOT NULL,
	"exact_text" text NOT NULL,
	"claim_type" "private_memory_claim_type" NOT NULL,
	"purpose" text NOT NULL,
	"duration" text NOT NULL,
	"expected_effect" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_memory_item_versions_item_id_version_pk" PRIMARY KEY("item_id","version"),
	CONSTRAINT "private_memory_item_versions_shape" CHECK ("private_memory_item_versions"."version" > 0 and "private_memory_item_versions"."proposal_version" > 0 and "private_memory_item_versions"."source_outcome_version" > 0
        and char_length("private_memory_item_versions"."exact_text") between 1 and 1500
        and "private_memory_item_versions"."purpose" = 'future_private_support'
        and "private_memory_item_versions"."duration" = 'until_owner_withdraws'
        and "private_memory_item_versions"."expected_effect" = 'May inform future owner-private reflections after approval.')
);
--> statement-breakpoint
CREATE TABLE "private_memory_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"source_outcome_id" uuid NOT NULL,
	"source_outcome_version" bigint NOT NULL,
	"current_version" bigint NOT NULL,
	"current_status" "private_memory_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_memory_items_shape" CHECK ("private_memory_items"."proposal_version" > 0 and "private_memory_items"."source_outcome_version" > 0 and "private_memory_items"."current_version" > 0
        and (("private_memory_items"."current_status" = 'active' and "private_memory_items"."withdrawn_at" is null and "private_memory_items"."invalidated_at" is null)
          or ("private_memory_items"."current_status" = 'withdrawn' and "private_memory_items"."withdrawn_at" is not null and "private_memory_items"."invalidated_at" is null)
          or ("private_memory_items"."current_status" = 'invalidated' and "private_memory_items"."invalidated_at" is not null and "private_memory_items"."withdrawn_at" is null)))
);
--> statement-breakpoint
CREATE TABLE "private_model_memory_dependencies" (
	"run_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"item_version" bigint NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_model_memory_dependencies_run_id_item_id_pk" PRIMARY KEY("run_id","item_id"),
	CONSTRAINT "private_model_memory_dependencies_version_positive" CHECK ("private_model_memory_dependencies"."item_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "private_learning_proposal_versions" ADD CONSTRAINT "private_learning_proposal_versions_proposal_id_private_learning_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."private_learning_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_proposal_versions" ADD CONSTRAINT "private_learning_proposal_versions_model_run_id_private_learning_runs_id_fk" FOREIGN KEY ("model_run_id") REFERENCES "public"."private_learning_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_proposal_versions" ADD CONSTRAINT "private_learning_proposal_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_proposals" ADD CONSTRAINT "private_learning_proposals_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_proposals" ADD CONSTRAINT "private_learning_proposals_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_proposals" ADD CONSTRAINT "private_learning_proposals_source_outcome_id_private_outcomes_id_fk" FOREIGN KEY ("source_outcome_id") REFERENCES "public"."private_outcomes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_proposals" ADD CONSTRAINT "private_learning_proposals_participant_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_runs" ADD CONSTRAINT "private_learning_runs_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_runs" ADD CONSTRAINT "private_learning_runs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_runs" ADD CONSTRAINT "private_learning_runs_source_outcome_id_private_outcomes_id_fk" FOREIGN KEY ("source_outcome_id") REFERENCES "public"."private_outcomes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_learning_runs" ADD CONSTRAINT "private_learning_runs_participant_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_memory_item_versions" ADD CONSTRAINT "private_memory_item_versions_item_id_private_memory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."private_memory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_memory_item_versions" ADD CONSTRAINT "private_memory_item_versions_proposal_id_private_learning_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."private_learning_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_memory_item_versions" ADD CONSTRAINT "private_memory_item_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_memory_items" ADD CONSTRAINT "private_memory_items_proposal_id_private_learning_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."private_learning_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_memory_items" ADD CONSTRAINT "private_memory_items_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_memory_items" ADD CONSTRAINT "private_memory_items_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_memory_items" ADD CONSTRAINT "private_memory_items_source_outcome_id_private_outcomes_id_fk" FOREIGN KEY ("source_outcome_id") REFERENCES "public"."private_outcomes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_memory_items" ADD CONSTRAINT "private_memory_items_participant_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_model_memory_dependencies" ADD CONSTRAINT "private_model_memory_dependencies_run_id_private_model_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."private_model_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_model_memory_dependencies" ADD CONSTRAINT "private_model_memory_dependencies_item_version_fk" FOREIGN KEY ("item_id","item_version") REFERENCES "public"."private_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_learning_proposals_source_unique" ON "private_learning_proposals" USING btree ("fixture_namespace","source_outcome_id");--> statement-breakpoint
CREATE INDEX "private_learning_proposals_owner_case_idx" ON "private_learning_proposals" USING btree ("fixture_namespace","owner_user_id","case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_learning_runs_owner_key_unique" ON "private_learning_runs" USING btree ("fixture_namespace","owner_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "private_learning_runs_owner_case_idx" ON "private_learning_runs" USING btree ("fixture_namespace","owner_user_id","case_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "private_memory_items_proposal_unique" ON "private_memory_items" USING btree ("fixture_namespace","proposal_id");--> statement-breakpoint
CREATE INDEX "private_memory_items_owner_status_idx" ON "private_memory_items" USING btree ("fixture_namespace","owner_user_id","current_status");
