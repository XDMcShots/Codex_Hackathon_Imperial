CREATE TYPE "public"."living_memory_public_response_attempt_state" AS ENUM('reserved', 'dispatch_authorized', 'dispatched', 'completed', 'failed_before_dispatch', 'failed_after_dispatch', 'delivery_unknown');--> statement-breakpoint
CREATE TYPE "public"."living_memory_public_response_stage_role" AS ENUM('semantic_plan', 'public_realization');--> statement-breakpoint
CREATE TYPE "public"."living_memory_public_response_terminal_reason" AS ENUM('executor_unavailable', 'invalid_output', 'authority_stale', 'dependency_stale', 'deadline_exceeded', 'delivery_unknown');--> statement-breakpoint
CREATE TABLE "living_memory_public_response_semantic_plans" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"contract_version" text NOT NULL,
	"output" jsonb NOT NULL,
	"output_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_semantic_plans_shape" CHECK ("living_memory_public_response_semantic_plans"."contract_version" = 'living_memory_shared_semantic_plan.v1'
        and "living_memory_public_response_semantic_plans"."output_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "living_memory_public_response_stage_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"stage_role" "living_memory_public_response_stage_role" NOT NULL,
	"task_id" text NOT NULL,
	"contract_version" text NOT NULL,
	"request_digest" text NOT NULL,
	"state" "living_memory_public_response_attempt_state" DEFAULT 'reserved' NOT NULL,
	"client_request_id_digest" text,
	"output_hash" text,
	"terminal_reason" "living_memory_public_response_terminal_reason",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_at" timestamp with time zone,
	"resolution_deadline_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_public_response_attempts_shape" CHECK ("living_memory_public_response_stage_attempts"."request_digest" ~ '^[a-f0-9]{64}$'
        and (("living_memory_public_response_stage_attempts"."stage_role" = 'semantic_plan'
            and "living_memory_public_response_stage_attempts"."task_id" = 'shared_only_semantic_planner'
            and "living_memory_public_response_stage_attempts"."contract_version" = 'living_memory_shared_semantic_plan.v1')
          or ("living_memory_public_response_stage_attempts"."stage_role" = 'public_realization'
            and "living_memory_public_response_stage_attempts"."task_id" = 'actor_free_public_realizer'
            and "living_memory_public_response_stage_attempts"."contract_version" = 'living_memory_public_realizer.v1'))
        and ("living_memory_public_response_stage_attempts"."client_request_id_digest" is null or "living_memory_public_response_stage_attempts"."client_request_id_digest" ~ '^[a-f0-9]{64}$')
        and ("living_memory_public_response_stage_attempts"."output_hash" is null or "living_memory_public_response_stage_attempts"."output_hash" ~ '^[a-f0-9]{64}$')
        and (("living_memory_public_response_stage_attempts"."state" in ('reserved', 'dispatch_authorized')
            and "living_memory_public_response_stage_attempts"."client_request_id_digest" is null
            and "living_memory_public_response_stage_attempts"."output_hash" is null
            and "living_memory_public_response_stage_attempts"."terminal_reason" is null
            and "living_memory_public_response_stage_attempts"."dispatched_at" is null
            and "living_memory_public_response_stage_attempts"."resolution_deadline_at" is null
            and "living_memory_public_response_stage_attempts"."completed_at" is null)
          or ("living_memory_public_response_stage_attempts"."state" = 'dispatched'
            and "living_memory_public_response_stage_attempts"."client_request_id_digest" is not null
            and "living_memory_public_response_stage_attempts"."output_hash" is null
            and "living_memory_public_response_stage_attempts"."terminal_reason" is null
            and "living_memory_public_response_stage_attempts"."dispatched_at" is not null
            and "living_memory_public_response_stage_attempts"."resolution_deadline_at" > "living_memory_public_response_stage_attempts"."dispatched_at"
            and "living_memory_public_response_stage_attempts"."completed_at" is null)
          or ("living_memory_public_response_stage_attempts"."state" = 'completed'
            and "living_memory_public_response_stage_attempts"."client_request_id_digest" is not null
            and "living_memory_public_response_stage_attempts"."output_hash" is not null
            and "living_memory_public_response_stage_attempts"."terminal_reason" is null
            and "living_memory_public_response_stage_attempts"."dispatched_at" is not null
            and "living_memory_public_response_stage_attempts"."resolution_deadline_at" > "living_memory_public_response_stage_attempts"."dispatched_at"
            and "living_memory_public_response_stage_attempts"."completed_at" is not null
            and "living_memory_public_response_stage_attempts"."completed_at" < "living_memory_public_response_stage_attempts"."resolution_deadline_at")
          or ("living_memory_public_response_stage_attempts"."state" = 'failed_before_dispatch'
            and "living_memory_public_response_stage_attempts"."client_request_id_digest" is null
            and "living_memory_public_response_stage_attempts"."output_hash" is null
            and "living_memory_public_response_stage_attempts"."terminal_reason" in ('authority_stale', 'dependency_stale')
            and "living_memory_public_response_stage_attempts"."dispatched_at" is null
            and "living_memory_public_response_stage_attempts"."resolution_deadline_at" is null
            and "living_memory_public_response_stage_attempts"."completed_at" is not null)
          or ("living_memory_public_response_stage_attempts"."state" = 'failed_after_dispatch'
            and "living_memory_public_response_stage_attempts"."client_request_id_digest" is not null
            and "living_memory_public_response_stage_attempts"."output_hash" is null
            and "living_memory_public_response_stage_attempts"."terminal_reason" in ('executor_unavailable', 'invalid_output', 'authority_stale', 'dependency_stale', 'deadline_exceeded')
            and "living_memory_public_response_stage_attempts"."dispatched_at" is not null
            and "living_memory_public_response_stage_attempts"."resolution_deadline_at" > "living_memory_public_response_stage_attempts"."dispatched_at"
            and "living_memory_public_response_stage_attempts"."completed_at" is not null
            and "living_memory_public_response_stage_attempts"."completed_at" < "living_memory_public_response_stage_attempts"."resolution_deadline_at")
          or ("living_memory_public_response_stage_attempts"."state" = 'delivery_unknown'
            and "living_memory_public_response_stage_attempts"."client_request_id_digest" is not null
            and "living_memory_public_response_stage_attempts"."output_hash" is null
            and "living_memory_public_response_stage_attempts"."terminal_reason" = 'delivery_unknown'
            and "living_memory_public_response_stage_attempts"."dispatched_at" is not null
            and "living_memory_public_response_stage_attempts"."resolution_deadline_at" > "living_memory_public_response_stage_attempts"."dispatched_at"
            and "living_memory_public_response_stage_attempts"."completed_at" is not null)))
);
--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" DROP CONSTRAINT "living_memory_public_response_runs_shape";--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "semantic_plan_hash" text;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "semantic_plan_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_runs" ADD COLUMN "terminal_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_attempts_exact_run_unique" ON "living_memory_public_response_stage_attempts" USING btree ("id","run_id");--> statement-breakpoint
ALTER TABLE "living_memory_public_response_semantic_plans" ADD CONSTRAINT "living_memory_public_response_semantic_plans_attempt_fk" FOREIGN KEY ("attempt_id","run_id") REFERENCES "public"."living_memory_public_response_stage_attempts"("id","run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_public_response_stage_attempts" ADD CONSTRAINT "living_memory_public_response_stage_attempts_run_id_living_memory_public_response_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."living_memory_public_response_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_semantic_plans_run_unique" ON "living_memory_public_response_semantic_plans" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_public_response_attempts_run_role_unique" ON "living_memory_public_response_stage_attempts" USING btree ("run_id","stage_role");--> statement-breakpoint
CREATE INDEX "living_memory_public_response_attempts_state_deadline_idx" ON "living_memory_public_response_stage_attempts" USING btree ("fixture_namespace","state","resolution_deadline_at");--> statement-breakpoint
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
        and (("living_memory_public_response_runs"."state" = 'prepared'
            and "living_memory_public_response_runs"."semantic_plan_hash" is null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'semantic_plan_complete'
            and "living_memory_public_response_runs"."semantic_plan_hash" is not null
            and "living_memory_public_response_runs"."terminal_reason" is null
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" in ('terminal_failed', 'delivery_unknown')
            and "living_memory_public_response_runs"."terminal_reason" in ('executor_unavailable', 'invalid_output', 'deadline_exceeded', 'delivery_unknown')
            and "living_memory_public_response_runs"."terminal_at" is not null
            and "living_memory_public_response_runs"."invalidated_at" is null)
          or ("living_memory_public_response_runs"."state" = 'invalidated'
            and "living_memory_public_response_runs"."terminal_reason" = 'dependency_or_authority_stale'
            and "living_memory_public_response_runs"."terminal_at" is null
            and "living_memory_public_response_runs"."invalidated_at" is not null)));
