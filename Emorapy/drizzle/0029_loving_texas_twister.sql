CREATE TYPE "public"."activity_preference_kind" AS ENUM('select', 'maybe', 'decline', 'request_alternatives', 'skip_activity_stage');--> statement-breakpoint
CREATE TYPE "public"."activity_round_status" AS ENUM('open', 'awaiting_confirmation', 'no_plan', 'plan_active', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."repair_plan_status" AS ENUM('active', 'cancelled');--> statement-breakpoint
CREATE TABLE "activity_confirmations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"round_id" uuid NOT NULL,
	"round_version" bigint NOT NULL,
	"candidate_id" text NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "activity_confirmations_version_positive" CHECK ("activity_confirmations"."round_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "activity_preferences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"round_id" uuid NOT NULL,
	"round_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"preference" "activity_preference_kind" NOT NULL,
	"candidate_id" text,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "activity_preferences_shape" CHECK ("activity_preferences"."round_version" > 0
        and (("activity_preferences"."preference" in ('select', 'maybe') and "activity_preferences"."candidate_id" is not null)
          or ("activity_preferences"."preference" in ('decline', 'request_alternatives', 'skip_activity_stage') and "activity_preferences"."candidate_id" is null))
        and ("activity_preferences"."superseded_at" is null or "activity_preferences"."superseded_at" >= "activity_preferences"."created_at"))
);
--> statement-breakpoint
CREATE TABLE "activity_rounds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"catalog_version" text NOT NULL,
	"candidate_ids" jsonb NOT NULL,
	"status" "activity_round_status" NOT NULL,
	"matched_candidate_id" text,
	"plan_id" uuid,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "activity_rounds_shape" CHECK ("activity_rounds"."version" > 0
        and char_length("activity_rounds"."catalog_version") between 1 and 80
        and (
          ("activity_rounds"."status" = 'open' and "activity_rounds"."matched_candidate_id" is null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is null)
          or ("activity_rounds"."status" = 'awaiting_confirmation' and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is null)
          or ("activity_rounds"."status" = 'no_plan' and "activity_rounds"."matched_candidate_id" is null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is not null)
          or ("activity_rounds"."status" = 'plan_active' and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is not null and "activity_rounds"."resolved_at" is not null)
          or ("activity_rounds"."status" = 'cancelled' and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is not null and "activity_rounds"."resolved_at" is not null)
        ))
);
--> statement-breakpoint
CREATE TABLE "repair_plan_versions" (
	"plan_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"case_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"round_version" bigint NOT NULL,
	"catalog_version" text NOT NULL,
	"candidate_id" text NOT NULL,
	"status" "repair_plan_status" NOT NULL,
	"shared_timing" text,
	"shared_location_mode" text,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_versions_plan_id_version_pk" PRIMARY KEY("plan_id","version"),
	CONSTRAINT "repair_plan_versions_shape" CHECK ("repair_plan_versions"."version" > 0 and "repair_plan_versions"."round_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "repair_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"current_version" bigint NOT NULL,
	"current_status" "repair_plan_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plans_shape" CHECK ("repair_plans"."current_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_type_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_subject_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "activity_round_id" uuid;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "repair_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "activity_confirmations" ADD CONSTRAINT "activity_confirmations_round_id_activity_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."activity_rounds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_confirmations" ADD CONSTRAINT "activity_confirmations_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_confirmations" ADD CONSTRAINT "activity_confirmations_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_preferences" ADD CONSTRAINT "activity_preferences_round_id_activity_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."activity_rounds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_preferences" ADD CONSTRAINT "activity_preferences_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_preferences" ADD CONSTRAINT "activity_preferences_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_rounds" ADD CONSTRAINT "activity_rounds_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_rounds" ADD CONSTRAINT "activity_rounds_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD CONSTRAINT "repair_plan_versions_plan_id_repair_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."repair_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD CONSTRAINT "repair_plan_versions_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD CONSTRAINT "repair_plan_versions_round_id_activity_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."activity_rounds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_versions" ADD CONSTRAINT "repair_plan_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plans" ADD CONSTRAINT "repair_plans_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plans" ADD CONSTRAINT "repair_plans_round_id_activity_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."activity_rounds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_confirmations_actor_unique" ON "activity_confirmations" USING btree ("fixture_namespace","round_id","participant_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "activity_preferences_one_current_actor_unique" ON "activity_preferences" USING btree ("fixture_namespace","round_id","participant_user_id") WHERE "activity_preferences"."superseded_at" is null;--> statement-breakpoint
CREATE INDEX "activity_preferences_owner_idx" ON "activity_preferences" USING btree ("fixture_namespace","participant_user_id","round_id");--> statement-breakpoint
CREATE UNIQUE INDEX "activity_rounds_case_unique" ON "activity_rounds" USING btree ("fixture_namespace","case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_versions_operation_unique" ON "repair_plan_versions" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plans_round_unique" ON "repair_plans" USING btree ("fixture_namespace","round_id");--> statement-breakpoint
CREATE INDEX "repair_plans_case_status_idx" ON "repair_plans" USING btree ("fixture_namespace","case_id","current_status");--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_activity_round_id_activity_rounds_id_fk" FOREIGN KEY ("activity_round_id") REFERENCES "public"."activity_rounds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_repair_plan_id_repair_plans_id_fk" FOREIGN KEY ("repair_plan_id") REFERENCES "public"."repair_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" in ('room_message.saved', 'room_charter.changed', 'room_shared_frame.changed', 'room_shared_source.invalidated', 'room_module.changed', 'room_agreement.changed', 'room_activity.changed'));--> statement-breakpoint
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
      ));