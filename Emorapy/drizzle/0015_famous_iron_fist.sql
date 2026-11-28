CREATE TYPE "public"."room_charter_decision_value" AS ENUM('approve', 'reject');--> statement-breakpoint
CREATE TYPE "public"."room_charter_resolution_kind" AS ENUM('default', 'pending_bilateral', 'bilateral_approval', 'unilateral_reduction', 'rejected', 'replaced');--> statement-breakpoint
CREATE TABLE "room_charter_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"charter_version_id" uuid NOT NULL,
	"charter_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"decision" "room_charter_decision_value" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "room_charter_decisions_version_positive" CHECK ("room_charter_decisions"."charter_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "room_charter_versions" DROP CONSTRAINT "room_charter_versions_listen_shape";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_type_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" ALTER COLUMN "message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "room_charter_versions" ADD COLUMN "policy_version" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "room_charter_versions" ADD COLUMN "resolution_kind" "room_charter_resolution_kind" DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "charter_version_id" uuid;--> statement-breakpoint
ALTER TABLE "room_charter_decisions" ADD CONSTRAINT "room_charter_decisions_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_charter_decisions" ADD CONSTRAINT "room_charter_decisions_charter_version_id_room_charter_versions_id_fk" FOREIGN KEY ("charter_version_id") REFERENCES "public"."room_charter_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_charter_decisions" ADD CONSTRAINT "room_charter_decisions_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_charter_decisions_participant_unique" ON "room_charter_decisions" USING btree ("fixture_namespace","case_id","charter_version","participant_user_id");--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_charter_version_id_room_charter_versions_id_fk" FOREIGN KEY ("charter_version_id") REFERENCES "public"."room_charter_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_charter_versions_one_effective_unique" ON "room_charter_versions" USING btree ("fixture_namespace","case_id") WHERE "room_charter_versions"."status" = 'effective';--> statement-breakpoint
CREATE UNIQUE INDEX "room_charter_versions_one_pending_unique" ON "room_charter_versions" USING btree ("fixture_namespace","case_id") WHERE "room_charter_versions"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "room_domain_events_charter_type_unique" ON "room_domain_events" USING btree ("fixture_namespace","charter_version_id","event_type");--> statement-breakpoint
ALTER TABLE "room_charter_versions" ADD CONSTRAINT "room_charter_versions_mode_shape" CHECK ((
        "room_charter_versions"."mode" in ('listen', 'mention')
        and jsonb_array_length("room_charter_versions"."trigger_set") = 0
      ) or (
        "room_charter_versions"."mode" = 'guide'
        and jsonb_array_length("room_charter_versions"."trigger_set") between 1 and 2
      ));--> statement-breakpoint
ALTER TABLE "room_charter_versions" ADD CONSTRAINT "room_charter_versions_lifecycle_shape" CHECK (not ("room_charter_versions"."mode" = 'listen' and "room_charter_versions"."status" = 'pending')
        and ("room_charter_versions"."status" <> 'pending' or "room_charter_versions"."resolution_kind" = 'pending_bilateral')
        and ("room_charter_versions"."status" <> 'effective' or "room_charter_versions"."resolution_kind" in ('default', 'bilateral_approval', 'unilateral_reduction')));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_subject_check" CHECK ((
        "room_domain_events"."event_type" = 'room_message.saved'
        and "room_domain_events"."message_id" is not null
        and "room_domain_events"."charter_version_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_charter.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is not null
      ));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" in ('room_message.saved', 'room_charter.changed'));