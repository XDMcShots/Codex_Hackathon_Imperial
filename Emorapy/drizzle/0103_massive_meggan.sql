ALTER TABLE "repair_plan_candidate_set_versions" DROP CONSTRAINT "repair_plan_candidate_set_versions_shape";--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" DROP CONSTRAINT "repair_plan_design_sessions_shape";--> statement-breakpoint
ALTER TABLE "repair_plan_overlap_resolutions" DROP CONSTRAINT "repair_plan_overlap_resolutions_shape";--> statement-breakpoint
ALTER TABLE "repair_plan_candidate_set_versions" ADD CONSTRAINT "repair_plan_candidate_set_versions_shape" CHECK ("repair_plan_candidate_set_versions"."version" > 0
        and "repair_plan_candidate_set_versions"."catalog_version" = 'activity_catalog_v1'
        and "repair_plan_candidate_set_versions"."selection_policy_version" = 'repair_plan_fixed_catalog_selection_v1'
        and "repair_plan_candidate_set_versions"."fallback_class" = 'reviewed_general_set'
        and jsonb_typeof("repair_plan_candidate_set_versions"."candidate_snapshots") = 'array'
        and jsonb_array_length("repair_plan_candidate_set_versions"."candidate_snapshots") = 3
        and "repair_plan_candidate_set_versions"."shared_source_manifest_digest" ~ '^[a-f0-9]{64}$'
        and "repair_plan_candidate_set_versions"."public_effect_dependency_digest" ~ '^[a-f0-9]{64}$');--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD CONSTRAINT "repair_plan_design_sessions_shape" CHECK ("repair_plan_design_sessions"."version" > 0
        and "repair_plan_design_sessions"."current_candidate_set_version" > 0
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
        and (("repair_plan_design_sessions"."state" in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation') and "repair_plan_design_sessions"."resolved_at" is null)
          or ("repair_plan_design_sessions"."state" in ('activated', 'continued_without_plan', 'expired', 'invalidated') and "repair_plan_design_sessions"."resolved_at" is not null)));--> statement-breakpoint
ALTER TABLE "repair_plan_overlap_resolutions" ADD CONSTRAINT "repair_plan_overlap_resolutions_shape" CHECK ("repair_plan_overlap_resolutions"."candidate_set_version" > 0
        and "repair_plan_overlap_resolutions"."resolution_class" in ('overlap', 'no_overlap')
        and jsonb_typeof("repair_plan_overlap_resolutions"."candidate_ids") = 'array'
        and jsonb_array_length("repair_plan_overlap_resolutions"."candidate_ids") <= 3
        and (("repair_plan_overlap_resolutions"."resolution_class" = 'overlap' and jsonb_array_length("repair_plan_overlap_resolutions"."candidate_ids") > 0)
          or ("repair_plan_overlap_resolutions"."resolution_class" = 'no_overlap' and jsonb_array_length("repair_plan_overlap_resolutions"."candidate_ids") = 0)));