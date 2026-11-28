CREATE TABLE "repair_plan_design_fit_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"purpose" text NOT NULL,
	"disposition" text NOT NULL,
	"fit" jsonb,
	"public_effect_notice_version" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"authorized_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"superseded_by_operation_id" uuid,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_design_fit_versions_shape" CHECK ("repair_plan_design_fit_versions"."version" > 0
        and "repair_plan_design_fit_versions"."purpose" = 'repair_plan_candidate_fit_v1'
        and "repair_plan_design_fit_versions"."public_effect_notice_version" = 'repair_plan_fit_public_effect_notice_v1'
        and "repair_plan_design_fit_versions"."disposition" in ('use_fit', 'use_general_set')
        and (("repair_plan_design_fit_versions"."disposition" = 'use_fit' and jsonb_typeof("repair_plan_design_fit_versions"."fit") = 'object')
          or ("repair_plan_design_fit_versions"."disposition" = 'use_general_set' and "repair_plan_design_fit_versions"."fit" is null))
        and (("repair_plan_design_fit_versions"."superseded_at" is null and "repair_plan_design_fit_versions"."superseded_by_operation_id" is null)
          or ("repair_plan_design_fit_versions"."superseded_at" >= "repair_plan_design_fit_versions"."authorized_at" and "repair_plan_design_fit_versions"."superseded_by_operation_id" is not null)))
);
--> statement-breakpoint
CREATE TABLE "repair_plan_refinement_request_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"candidate_set_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"operation_id" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_refinement_request_versions_shape" CHECK ("repair_plan_refinement_request_versions"."version" > 0
        and "repair_plan_refinement_request_versions"."candidate_set_version" > 0
        and ("repair_plan_refinement_request_versions"."superseded_at" is null or "repair_plan_refinement_request_versions"."superseded_at" >= "repair_plan_refinement_request_versions"."requested_at"))
);
--> statement-breakpoint
ALTER TABLE "repair_plan_candidate_set_versions" DROP CONSTRAINT "repair_plan_candidate_set_versions_shape";--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" DROP CONSTRAINT "repair_plan_design_sessions_shape";--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ALTER COLUMN "current_candidate_set_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_plan_candidate_set_versions" ADD COLUMN "selection_registry_version" text DEFAULT 'activity_catalog_v1' NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_plan_candidate_set_versions" ADD COLUMN "registry_digest" text;--> statement-breakpoint
ALTER TABLE "repair_plan_candidate_set_versions" ADD COLUMN "policy_digest" text;--> statement-breakpoint
ALTER TABLE "repair_plan_candidate_set_versions" ADD COLUMN "portfolio_slot" text DEFAULT 'initial' NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD COLUMN "alternative_set_count" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_plan_design_fit_versions" ADD CONSTRAINT "repair_plan_design_fit_versions_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_design_fit_versions" ADD CONSTRAINT "repair_plan_design_fit_versions_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_design_fit_versions" ADD CONSTRAINT "repair_plan_design_fit_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_design_fit_versions" ADD CONSTRAINT "repair_plan_design_fit_versions_superseded_by_operation_id_operation_receipts_id_fk" FOREIGN KEY ("superseded_by_operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_refinement_request_versions" ADD CONSTRAINT "repair_plan_refinement_request_versions_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_refinement_request_versions" ADD CONSTRAINT "repair_plan_refinement_request_versions_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_refinement_request_versions" ADD CONSTRAINT "repair_plan_refinement_request_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_design_fit_versions_one_current_owner_unique" ON "repair_plan_design_fit_versions" USING btree ("fixture_namespace","session_id","participant_user_id") WHERE "repair_plan_design_fit_versions"."superseded_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_design_fit_versions_owner_version_unique" ON "repair_plan_design_fit_versions" USING btree ("fixture_namespace","session_id","participant_user_id","version");--> statement-breakpoint
CREATE INDEX "repair_plan_design_fit_versions_owner_read_idx" ON "repair_plan_design_fit_versions" USING btree ("fixture_namespace","participant_user_id","session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_refinement_requests_one_current_owner_unique" ON "repair_plan_refinement_request_versions" USING btree ("fixture_namespace","session_id","participant_user_id") WHERE "repair_plan_refinement_request_versions"."superseded_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_refinement_requests_owner_version_unique" ON "repair_plan_refinement_request_versions" USING btree ("fixture_namespace","session_id","participant_user_id","version");--> statement-breakpoint
CREATE INDEX "repair_plan_refinement_requests_owner_read_idx" ON "repair_plan_refinement_request_versions" USING btree ("fixture_namespace","participant_user_id","session_id");--> statement-breakpoint
ALTER TABLE "repair_plan_candidate_set_versions" ADD CONSTRAINT "repair_plan_candidate_set_versions_shape" CHECK ("repair_plan_candidate_set_versions"."version" > 0
        and "repair_plan_candidate_set_versions"."portfolio_slot" in ('initial', 'single_alternative')
        and (("repair_plan_candidate_set_versions"."selection_policy_version" = 'repair_plan_fixed_catalog_selection_v1'
          and "repair_plan_candidate_set_versions"."catalog_version" = 'activity_catalog_v1'
          and "repair_plan_candidate_set_versions"."selection_registry_version" = 'activity_catalog_v1'
          and "repair_plan_candidate_set_versions"."registry_digest" is null
          and "repair_plan_candidate_set_versions"."policy_digest" is null
          and "repair_plan_candidate_set_versions"."portfolio_slot" = 'initial'
          and "repair_plan_candidate_set_versions"."fallback_class" = 'reviewed_general_set'
          and jsonb_array_length("repair_plan_candidate_set_versions"."candidate_snapshots") = 3)
        or ("repair_plan_candidate_set_versions"."selection_policy_version" = 'repair_plan_contextual_selection_v1'
          and "repair_plan_candidate_set_versions"."catalog_version" in ('activity_catalog_v1', 'repair_mechanism_registry_v1')
          and "repair_plan_candidate_set_versions"."selection_registry_version" = 'repair_mechanism_registry_v1'
          and "repair_plan_candidate_set_versions"."registry_digest" ~ '^[a-f0-9]{64}$'
          and "repair_plan_candidate_set_versions"."policy_digest" ~ '^[a-f0-9]{64}$'
          and "repair_plan_candidate_set_versions"."fallback_class" in ('reviewed_general_set', 'contextual_candidate_set')
          and jsonb_array_length("repair_plan_candidate_set_versions"."candidate_snapshots") between 2 and 3))
        and jsonb_typeof("repair_plan_candidate_set_versions"."candidate_snapshots") = 'array'
        and "repair_plan_candidate_set_versions"."shared_source_manifest_digest" ~ '^[a-f0-9]{64}$'
        and "repair_plan_candidate_set_versions"."public_effect_dependency_digest" ~ '^[a-f0-9]{64}$');--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD CONSTRAINT "repair_plan_design_sessions_shape" CHECK ("repair_plan_design_sessions"."version" > 0
        and ("repair_plan_design_sessions"."current_candidate_set_version" is null or "repair_plan_design_sessions"."current_candidate_set_version" > 0)
        and "repair_plan_design_sessions"."alternative_set_count" between 0 and 1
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
        and (("repair_plan_design_sessions"."state" = 'repair_fit_open' and "repair_plan_design_sessions"."current_candidate_set_version" is null and "repair_plan_design_sessions"."current_draft_version" is null and "repair_plan_design_sessions"."activated_plan_id" is null)
          or ("repair_plan_design_sessions"."state" in ('ballot_open', 'overlap_resolved', 'refinement_requested') and "repair_plan_design_sessions"."current_candidate_set_version" > 0 and "repair_plan_design_sessions"."current_draft_version" is null and "repair_plan_design_sessions"."activated_plan_id" is null)
          or ("repair_plan_design_sessions"."state" in ('draft_open', 'awaiting_bilateral_confirmation') and "repair_plan_design_sessions"."current_candidate_set_version" > 0 and "repair_plan_design_sessions"."current_draft_version" is not null and "repair_plan_design_sessions"."activated_plan_id" is null)
          or ("repair_plan_design_sessions"."state" = 'activated' and "repair_plan_design_sessions"."current_candidate_set_version" > 0 and "repair_plan_design_sessions"."current_draft_version" is not null and "repair_plan_design_sessions"."activated_plan_id" is not null)
          or ("repair_plan_design_sessions"."state" in ('continued_without_plan', 'expired', 'invalidated') and "repair_plan_design_sessions"."activated_plan_id" is null))
        and (("repair_plan_design_sessions"."state" in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation') and "repair_plan_design_sessions"."resolved_at" is null)
          or ("repair_plan_design_sessions"."state" in ('activated', 'continued_without_plan', 'expired', 'invalidated') and "repair_plan_design_sessions"."resolved_at" is not null)));