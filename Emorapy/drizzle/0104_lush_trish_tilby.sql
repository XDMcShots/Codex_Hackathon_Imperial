ALTER TABLE "activity_rounds" DROP CONSTRAINT "activity_rounds_shape";--> statement-breakpoint
ALTER TYPE "public"."activity_round_status" RENAME TO "activity_round_status_0103";--> statement-breakpoint
CREATE TYPE "public"."activity_round_status" AS ENUM('open', 'awaiting_confirmation', 'no_plan', 'plan_active', 'cancelled', 'superseded_for_replacement');--> statement-breakpoint
ALTER TABLE "activity_rounds" ALTER COLUMN "status" TYPE "public"."activity_round_status" USING "status"::text::"public"."activity_round_status";--> statement-breakpoint
DROP TYPE "public"."activity_round_status_0103";--> statement-breakpoint
ALTER TYPE "public"."repair_plan_status" RENAME TO "repair_plan_status_0103";--> statement-breakpoint
CREATE TYPE "public"."repair_plan_status" AS ENUM('active', 'cancelled', 'superseded_for_replacement');--> statement-breakpoint
ALTER TABLE "repair_plans" ALTER COLUMN "current_status" TYPE "public"."repair_plan_status" USING "current_status"::text::"public"."repair_plan_status";--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ALTER COLUMN "status" TYPE "public"."repair_plan_status" USING "status"::text::"public"."repair_plan_status";--> statement-breakpoint
DROP TYPE "public"."repair_plan_status_0103";--> statement-breakpoint
CREATE TABLE "repair_plan_draft_confirmations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"draft_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_draft_confirmations_version_positive" CHECK ("repair_plan_draft_confirmations"."draft_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "repair_plan_draft_versions" (
	"session_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"candidate_set_version" bigint NOT NULL,
	"selected_candidate_id" text NOT NULL,
	"content" jsonb NOT NULL,
	"shared_source_manifest_digest" text NOT NULL,
	"public_effect_dependency_digest" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_draft_versions_session_id_version_pk" PRIMARY KEY("session_id","version"),
	CONSTRAINT "repair_plan_draft_versions_shape" CHECK ("repair_plan_draft_versions"."version" > 0
        and "repair_plan_draft_versions"."candidate_set_version" > 0
        and char_length("repair_plan_draft_versions"."selected_candidate_id") between 1 and 80
        and jsonb_typeof("repair_plan_draft_versions"."content") = 'object'
        and "repair_plan_draft_versions"."shared_source_manifest_digest" ~ '^[a-f0-9]{64}$'
        and "repair_plan_draft_versions"."public_effect_dependency_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "repair_plan_versions" DROP CONSTRAINT "repair_plan_versions_shape";--> statement-breakpoint
ALTER TABLE "repair_plans" DROP CONSTRAINT "repair_plans_shape";--> statement-breakpoint
ALTER TABLE "private_outcomes" DROP CONSTRAINT "private_outcomes_shape";--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" DROP CONSTRAINT "repair_plan_design_sessions_shape";--> statement-breakpoint
DROP INDEX "repair_plan_versions_operation_unique";--> statement-breakpoint
DROP INDEX "private_outcomes_case_owner_unique";--> statement-breakpoint
DROP INDEX "repair_plans_round_unique";--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ALTER COLUMN "round_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ALTER COLUMN "round_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ALTER COLUMN "catalog_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_plans" ALTER COLUMN "round_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "private_outcomes" ALTER COLUMN "source_round_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "private_outcomes" ALTER COLUMN "source_round_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD COLUMN "design_session_id" uuid;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD COLUMN "design_draft_version" bigint;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD COLUMN "candidate_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD COLUMN "structured_draft" jsonb;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD COLUMN "shared_source_manifest_digest" text;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD COLUMN "public_effect_dependency_digest" text;--> statement-breakpoint
ALTER TABLE "repair_plans" ADD COLUMN "design_session_id" uuid;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD COLUMN "current_draft_version" bigint;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD COLUMN "replaced_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD COLUMN "replaced_plan_version" bigint;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD COLUMN "activated_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "repair_plan_draft_confirmations" ADD CONSTRAINT "repair_plan_draft_confirmations_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_draft_confirmations" ADD CONSTRAINT "repair_plan_draft_confirmations_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_draft_confirmations" ADD CONSTRAINT "repair_plan_draft_confirmations_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_draft_confirmations" ADD CONSTRAINT "repair_plan_draft_confirmations_draft_fk" FOREIGN KEY ("session_id","draft_version") REFERENCES "public"."repair_plan_draft_versions"("session_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_draft_versions" ADD CONSTRAINT "repair_plan_draft_versions_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_draft_versions" ADD CONSTRAINT "repair_plan_draft_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_draft_confirmations_actor_unique" ON "repair_plan_draft_confirmations" USING btree ("fixture_namespace","session_id","draft_version","participant_user_id");--> statement-breakpoint
CREATE INDEX "repair_plan_draft_versions_session_idx" ON "repair_plan_draft_versions" USING btree ("fixture_namespace","session_id","version");--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD CONSTRAINT "repair_plan_versions_design_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("design_session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD CONSTRAINT "repair_plan_versions_design_draft_fk" FOREIGN KEY ("design_session_id","design_draft_version") REFERENCES "public"."repair_plan_draft_versions"("session_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plans" ADD CONSTRAINT "repair_plans_design_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("design_session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repair_plan_versions_operation_idx" ON "repair_plan_versions" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plans_design_session_unique" ON "repair_plans" USING btree ("fixture_namespace","design_session_id") WHERE "repair_plans"."design_session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plans_one_active_case_unique" ON "repair_plans" USING btree ("fixture_namespace","case_id") WHERE "repair_plans"."current_status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "private_outcomes_plan_owner_unique" ON "private_outcomes" USING btree ("fixture_namespace","source_plan_id","owner_user_id") WHERE "private_outcomes"."source_plan_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "private_outcomes_no_plan_round_owner_unique" ON "private_outcomes" USING btree ("fixture_namespace","source_round_id","owner_user_id") WHERE "private_outcomes"."source_plan_id" is null;--> statement-breakpoint
CREATE INDEX "private_outcomes_case_owner_created_idx" ON "private_outcomes" USING btree ("fixture_namespace","case_id","owner_user_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plans_round_unique" ON "repair_plans" USING btree ("fixture_namespace","round_id") WHERE "repair_plans"."round_id" is not null;--> statement-breakpoint
ALTER TABLE "activity_rounds" ADD CONSTRAINT "activity_rounds_shape" CHECK ("activity_rounds"."version" > 0
        and "activity_rounds"."source_agreement_latest_version" >= 0
        and (("activity_rounds"."source_agreement_active_version" is not null and "activity_rounds"."source_agreement_unresolved_id" is null)
          or ("activity_rounds"."source_agreement_active_version" is null and "activity_rounds"."source_agreement_unresolved_id" is not null))
        and char_length("activity_rounds"."catalog_version") between 1 and 80
        and (
          ("activity_rounds"."status" = 'open' and "activity_rounds"."matched_candidate_id" is null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is null)
          or ("activity_rounds"."status" = 'awaiting_confirmation' and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is null)
          or ("activity_rounds"."status" = 'no_plan' and "activity_rounds"."matched_candidate_id" is null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is not null)
          or ("activity_rounds"."status" = 'plan_active' and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is not null and "activity_rounds"."resolved_at" is not null)
          or ("activity_rounds"."status" in ('cancelled', 'superseded_for_replacement') and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is not null and "activity_rounds"."resolved_at" is not null)
        ));--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD CONSTRAINT "repair_plan_versions_shape" CHECK ("repair_plan_versions"."version" > 0
        and char_length("repair_plan_versions"."candidate_id") between 1 and 80
        and (("repair_plan_versions"."round_id" is not null
            and "repair_plan_versions"."round_version" > 0
            and "repair_plan_versions"."design_session_id" is null
            and "repair_plan_versions"."design_draft_version" is null
            and "repair_plan_versions"."catalog_version" is not null
            and "repair_plan_versions"."candidate_snapshot" is null
            and "repair_plan_versions"."structured_draft" is null
            and "repair_plan_versions"."shared_source_manifest_digest" is null
            and "repair_plan_versions"."public_effect_dependency_digest" is null)
          or ("repair_plan_versions"."round_id" is null
            and "repair_plan_versions"."round_version" is null
            and "repair_plan_versions"."design_session_id" is not null
            and "repair_plan_versions"."design_draft_version" > 0
            and "repair_plan_versions"."catalog_version" is null
            and jsonb_typeof("repair_plan_versions"."candidate_snapshot") = 'object'
            and jsonb_typeof("repair_plan_versions"."structured_draft") = 'object'
            and "repair_plan_versions"."shared_source_manifest_digest" ~ '^[a-f0-9]{64}$'
            and "repair_plan_versions"."public_effect_dependency_digest" ~ '^[a-f0-9]{64}$')));--> statement-breakpoint
ALTER TABLE "repair_plans" ADD CONSTRAINT "repair_plans_shape" CHECK ("repair_plans"."current_version" > 0
        and (("repair_plans"."round_id" is not null and "repair_plans"."design_session_id" is null)
          or ("repair_plans"."round_id" is null and "repair_plans"."design_session_id" is not null)));--> statement-breakpoint
ALTER TABLE "private_outcomes" ADD CONSTRAINT "private_outcomes_shape" CHECK ("private_outcomes"."current_version" > 0
        and (("private_outcomes"."source_round_id" is not null and "private_outcomes"."source_round_version" > 0)
          or ("private_outcomes"."source_round_id" is null and "private_outcomes"."source_round_version" is null and "private_outcomes"."source_plan_id" is not null))
        and "private_outcomes"."prompt_schema_version" = 'private_outcome_v1'
        and (("private_outcomes"."source_plan_id" is null and "private_outcomes"."source_plan_version" is null)
          or ("private_outcomes"."source_plan_id" is not null and "private_outcomes"."source_plan_version" is not null and "private_outcomes"."source_plan_version" > 0))
        and (("private_outcomes"."current_status" = 'submitted' and "private_outcomes"."submitted_at" is not null and "private_outcomes"."skipped_at" is null and "private_outcomes"."internal_classification" is not null)
          or ("private_outcomes"."current_status" = 'skipped' and "private_outcomes"."skipped_at" is not null and "private_outcomes"."submitted_at" is null and "private_outcomes"."internal_classification" = 'incomplete')
          or ("private_outcomes"."current_status" in ('awaiting_completion_report', 'available', 'draft') and "private_outcomes"."submitted_at" is null and "private_outcomes"."skipped_at" is null and "private_outcomes"."internal_classification" is null)));--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD CONSTRAINT "repair_plan_design_sessions_shape" CHECK ("repair_plan_design_sessions"."version" > 0
        and "repair_plan_design_sessions"."current_candidate_set_version" > 0
        and ("repair_plan_design_sessions"."current_draft_version" is null or "repair_plan_design_sessions"."current_draft_version" > 0)
        and (("repair_plan_design_sessions"."replaced_plan_id" is null and "repair_plan_design_sessions"."replaced_plan_version" is null)
          or ("repair_plan_design_sessions"."replaced_plan_id" is not null and "repair_plan_design_sessions"."replaced_plan_version" > 0))
        and "repair_plan_design_sessions"."source_agreement_latest_version" >= 0
        and (("repair_plan_design_sessions"."source_agreement_active_version" is not null and "repair_plan_design_sessions"."source_agreement_unresolved_id" is null)
          or ("repair_plan_design_sessions"."source_agreement_active_version" is null and "repair_plan_design_sessions"."source_agreement_unresolved_id" is not null))
        and "repair_plan_design_sessions"."readiness_policy_version" = 'repair_plan_design_readiness_v1'
        and jsonb_typeof("repair_plan_design_sessions"."participant_user_ids") = 'array'
        and jsonb_array_length("repair_plan_design_sessions"."participant_user_ids") = 2
        and ("repair_plan_design_sessions"."participant_user_ids" ->> 0) ~ '^[a-f0-9-]{36}$'
        and ("repair_plan_design_sessions"."participant_user_ids" ->> 1) ~ '^[a-f0-9-]{36}$'
        and ("repair_plan_design_sessions"."participant_user_ids" ->> 0) <> ("repair_plan_design_sessions"."participant_user_ids" ->> 1)
        and "repair_plan_design_sessions"."authority_fence_digest" ~ '^[a-f0-9]{64}$'
        and "repair_plan_design_sessions"."state" in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation', 'activated', 'continued_without_plan', 'expired', 'invalidated')
        and "repair_plan_design_sessions"."expires_at" > "repair_plan_design_sessions"."created_at"
        and "repair_plan_design_sessions"."updated_at" >= "repair_plan_design_sessions"."created_at"
        and (("repair_plan_design_sessions"."state" in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested') and "repair_plan_design_sessions"."current_draft_version" is null and "repair_plan_design_sessions"."activated_plan_id" is null)
          or ("repair_plan_design_sessions"."state" in ('draft_open', 'awaiting_bilateral_confirmation') and "repair_plan_design_sessions"."current_draft_version" is not null and "repair_plan_design_sessions"."activated_plan_id" is null)
          or ("repair_plan_design_sessions"."state" = 'activated' and "repair_plan_design_sessions"."current_draft_version" is not null and "repair_plan_design_sessions"."activated_plan_id" is not null)
          or ("repair_plan_design_sessions"."state" in ('continued_without_plan', 'expired', 'invalidated') and "repair_plan_design_sessions"."activated_plan_id" is null))
        and (("repair_plan_design_sessions"."state" in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation') and "repair_plan_design_sessions"."resolved_at" is null)
          or ("repair_plan_design_sessions"."state" in ('activated', 'continued_without_plan', 'expired', 'invalidated') and "repair_plan_design_sessions"."resolved_at" is not null)));
