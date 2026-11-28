CREATE TABLE "repair_plan_ballot_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"candidate_set_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"preferred_candidate_id" text NOT NULL,
	"open_to_candidate_id" text,
	"operation_id" uuid NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_ballot_versions_shape" CHECK ("repair_plan_ballot_versions"."version" > 0
        and "repair_plan_ballot_versions"."candidate_set_version" > 0
        and char_length("repair_plan_ballot_versions"."preferred_candidate_id") between 1 and 80
        and ("repair_plan_ballot_versions"."open_to_candidate_id" is null or (char_length("repair_plan_ballot_versions"."open_to_candidate_id") between 1 and 80 and "repair_plan_ballot_versions"."open_to_candidate_id" <> "repair_plan_ballot_versions"."preferred_candidate_id"))
        and ("repair_plan_ballot_versions"."superseded_at" is null or "repair_plan_ballot_versions"."superseded_at" >= "repair_plan_ballot_versions"."submitted_at"))
);
--> statement-breakpoint
CREATE TABLE "repair_plan_candidate_set_versions" (
	"session_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"catalog_version" text NOT NULL,
	"selection_policy_version" text NOT NULL,
	"candidate_snapshots" jsonb NOT NULL,
	"shared_source_manifest_digest" text NOT NULL,
	"public_effect_dependency_digest" text NOT NULL,
	"fallback_class" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_candidate_set_versions_session_id_version_pk" PRIMARY KEY("session_id","version"),
	CONSTRAINT "repair_plan_candidate_set_versions_shape" CHECK ("repair_plan_candidate_set_versions"."version" > 0
        and "repair_plan_candidate_set_versions"."catalog_version" = 'activity_catalog_v1'
        and "repair_plan_candidate_set_versions"."selection_policy_version" = 'repair_plan_fixed_catalog_selection_v1'
        and "repair_plan_candidate_set_versions"."fallback_class" = 'reviewed_general_set'
        and "repair_plan_candidate_set_versions"."shared_source_manifest_digest" ~ '^[a-f0-9]{64}$'
        and "repair_plan_candidate_set_versions"."public_effect_dependency_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "repair_plan_design_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"readiness_policy_version" text NOT NULL,
	"source_agreement_latest_version" bigint NOT NULL,
	"source_agreement_active_version" bigint,
	"source_agreement_unresolved_id" uuid,
	"participant_user_ids" jsonb NOT NULL,
	"authority_fence_digest" text NOT NULL,
	"state" text NOT NULL,
	"current_candidate_set_version" bigint NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_design_sessions_shape" CHECK ("repair_plan_design_sessions"."version" > 0
        and "repair_plan_design_sessions"."current_candidate_set_version" > 0
        and "repair_plan_design_sessions"."source_agreement_latest_version" >= 0
        and (("repair_plan_design_sessions"."source_agreement_active_version" is not null and "repair_plan_design_sessions"."source_agreement_unresolved_id" is null)
          or ("repair_plan_design_sessions"."source_agreement_active_version" is null and "repair_plan_design_sessions"."source_agreement_unresolved_id" is not null))
        and "repair_plan_design_sessions"."readiness_policy_version" = 'repair_plan_design_readiness_v1'
        and jsonb_array_length("repair_plan_design_sessions"."participant_user_ids") = 2
        and "repair_plan_design_sessions"."authority_fence_digest" ~ '^[a-f0-9]{64}$'
        and "repair_plan_design_sessions"."state" in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation', 'activated', 'continued_without_plan', 'expired', 'invalidated')
        and "repair_plan_design_sessions"."expires_at" > "repair_plan_design_sessions"."created_at"
        and "repair_plan_design_sessions"."updated_at" >= "repair_plan_design_sessions"."created_at"
        and (("repair_plan_design_sessions"."state" in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation') and "repair_plan_design_sessions"."resolved_at" is null)
          or ("repair_plan_design_sessions"."state" in ('activated', 'continued_without_plan', 'expired', 'invalidated') and "repair_plan_design_sessions"."resolved_at" is not null)))
);
--> statement-breakpoint
CREATE TABLE "repair_plan_overlap_resolutions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"candidate_set_version" bigint NOT NULL,
	"candidate_ids" jsonb NOT NULL,
	"resolution_class" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_overlap_resolutions_shape" CHECK ("repair_plan_overlap_resolutions"."candidate_set_version" > 0
        and "repair_plan_overlap_resolutions"."resolution_class" in ('overlap', 'no_overlap')
        and (("repair_plan_overlap_resolutions"."resolution_class" = 'overlap' and jsonb_array_length("repair_plan_overlap_resolutions"."candidate_ids") > 0)
          or ("repair_plan_overlap_resolutions"."resolution_class" = 'no_overlap' and jsonb_array_length("repair_plan_overlap_resolutions"."candidate_ids") = 0)))
);
--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_type_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_subject_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "repair_plan_design_session_id" uuid;--> statement-breakpoint
ALTER TABLE "repair_plan_ballot_versions" ADD CONSTRAINT "repair_plan_ballot_versions_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_ballot_versions" ADD CONSTRAINT "repair_plan_ballot_versions_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_ballot_versions" ADD CONSTRAINT "repair_plan_ballot_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_candidate_set_versions" ADD CONSTRAINT "repair_plan_candidate_set_versions_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD CONSTRAINT "repair_plan_design_sessions_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD CONSTRAINT "repair_plan_design_sessions_room_id_relationship_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."relationship_rooms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD CONSTRAINT "repair_plan_design_sessions_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD CONSTRAINT "repair_plan_design_sessions_source_agreement_unresolved_id_agreement_unresolved_records_id_fk" FOREIGN KEY ("source_agreement_unresolved_id") REFERENCES "public"."agreement_unresolved_records"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_design_sessions" ADD CONSTRAINT "repair_plan_design_sessions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_overlap_resolutions" ADD CONSTRAINT "repair_plan_overlap_resolutions_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_overlap_resolutions" ADD CONSTRAINT "repair_plan_overlap_resolutions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_ballot_versions_one_current_owner_unique" ON "repair_plan_ballot_versions" USING btree ("fixture_namespace","session_id","participant_user_id") WHERE "repair_plan_ballot_versions"."superseded_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_ballot_versions_owner_version_unique" ON "repair_plan_ballot_versions" USING btree ("fixture_namespace","session_id","participant_user_id","version");--> statement-breakpoint
CREATE INDEX "repair_plan_ballot_versions_owner_read_idx" ON "repair_plan_ballot_versions" USING btree ("fixture_namespace","participant_user_id","session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_design_sessions_one_current_case_unique" ON "repair_plan_design_sessions" USING btree ("fixture_namespace","case_id") WHERE "repair_plan_design_sessions"."state" in ('repair_fit_open', 'ballot_open', 'overlap_resolved', 'refinement_requested', 'draft_open', 'awaiting_bilateral_confirmation');--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_design_sessions_namespace_id_unique" ON "repair_plan_design_sessions" USING btree ("fixture_namespace","id");--> statement-breakpoint
CREATE INDEX "repair_plan_design_sessions_case_history_idx" ON "repair_plan_design_sessions" USING btree ("fixture_namespace","case_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_overlap_resolutions_set_unique" ON "repair_plan_overlap_resolutions" USING btree ("fixture_namespace","session_id","candidate_set_version");--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_repair_plan_design_session_id_repair_plan_design_sessions_id_fk" FOREIGN KEY ("repair_plan_design_session_id") REFERENCES "public"."repair_plan_design_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" in ('room_message.saved', 'room_charter.changed', 'room_shared_frame.changed', 'room_shared_source.invalidated', 'room_shared_memory.changed', 'room_module.changed', 'room_agreement.changed', 'room_activity.changed', 'room_repair_plan.changed'));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_subject_check" CHECK ((
        "room_domain_events"."event_type" = 'room_message.saved'
        and "room_domain_events"."message_id" is not null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
        and "room_domain_events"."repair_plan_design_session_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_charter.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is not null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
        and "room_domain_events"."repair_plan_design_session_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_frame.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is not null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
        and "room_domain_events"."repair_plan_design_session_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_source.invalidated'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is not null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
        and "room_domain_events"."repair_plan_design_session_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_memory.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is not null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
        and "room_domain_events"."repair_plan_design_session_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_module.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is not null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
        and "room_domain_events"."repair_plan_design_session_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_agreement.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and (("room_domain_events"."agreement_id" is not null and "room_domain_events"."agreement_unresolved_id" is null)
          or ("room_domain_events"."agreement_id" is null and "room_domain_events"."agreement_unresolved_id" is not null))
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
        and "room_domain_events"."repair_plan_design_session_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_activity.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is not null
        and "room_domain_events"."repair_plan_design_session_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_repair_plan.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
        and "room_domain_events"."repair_plan_design_session_id" is not null
      ));