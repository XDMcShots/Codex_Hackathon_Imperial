CREATE TYPE "public"."shared_long_history_charter_decision_value" AS ENUM('approve', 'reject');--> statement-breakpoint
CREATE TYPE "public"."shared_long_history_charter_status" AS ENUM('pending', 'effective', 'rejected', 'expired', 'withdrawn');--> statement-breakpoint
CREATE TABLE "room_shared_long_history_charter_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"charter_id" uuid NOT NULL,
	"charter_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"proposal_hash" text NOT NULL,
	"decision" "shared_long_history_charter_decision_value" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_shared_long_history_charter_decisions_shape" CHECK ("room_shared_long_history_charter_decisions"."charter_version" > 0
        and "room_shared_long_history_charter_decisions"."proposal_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "room_shared_long_history_charter_participants" (
	"charter_id" uuid NOT NULL,
	"charter_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"participant_version" bigint NOT NULL,
	"participant_slot" text NOT NULL,
	CONSTRAINT "room_shared_long_history_charter_participants_charter_id_charter_version_participant_user_id_pk" PRIMARY KEY("charter_id","charter_version","participant_user_id"),
	CONSTRAINT "room_shared_long_history_charter_participants_shape" CHECK ("room_shared_long_history_charter_participants"."charter_version" > 0
        and "room_shared_long_history_charter_participants"."participant_version" > 0
        and "room_shared_long_history_charter_participants"."participant_slot" in ('participant_slot_1', 'participant_slot_2'))
);
--> statement-breakpoint
CREATE TABLE "room_shared_long_history_charters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"purpose" "shared_ai_retrospective_grant_purpose" NOT NULL,
	"task_id" text NOT NULL,
	"operation_class" text NOT NULL,
	"retrospective_grant_id" uuid,
	"retrospective_grant_version" bigint,
	"retrospective_from_sequence" bigint,
	"retrospective_through_sequence" bigint,
	"retrospective_source_set_digest" text,
	"retrospective_source_count" integer,
	"participant_set_version" bigint NOT NULL,
	"participant_set_digest" text NOT NULL,
	"proposal_hash" text NOT NULL,
	"status" "shared_long_history_charter_status" DEFAULT 'pending' NOT NULL,
	"prospective_start_sequence" bigint,
	"capability_revision" bigint DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"review_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "room_shared_long_history_charters_shape" CHECK ("room_shared_long_history_charters"."version" > 0
        and "room_shared_long_history_charters"."purpose" = 'shared_conversation'
        and "room_shared_long_history_charters"."task_id" = 'AI-SHR-CONVERSE-001'
        and "room_shared_long_history_charters"."operation_class" = 'direct_mention'
        and "room_shared_long_history_charters"."participant_set_version" > 0
        and "room_shared_long_history_charters"."participant_set_digest" ~ '^[a-f0-9]{64}$'
        and "room_shared_long_history_charters"."proposal_hash" ~ '^[a-f0-9]{64}$'
        and "room_shared_long_history_charters"."capability_revision" > 0
        and "room_shared_long_history_charters"."expires_at" > "room_shared_long_history_charters"."created_at"
        and ("room_shared_long_history_charters"."review_at" is null
          or ("room_shared_long_history_charters"."review_at" > "room_shared_long_history_charters"."created_at"
            and "room_shared_long_history_charters"."review_at" <= "room_shared_long_history_charters"."expires_at"))
        and ((
          "room_shared_long_history_charters"."retrospective_grant_id" is null
          and "room_shared_long_history_charters"."retrospective_grant_version" is null
          and "room_shared_long_history_charters"."retrospective_from_sequence" is null
          and "room_shared_long_history_charters"."retrospective_through_sequence" is null
          and "room_shared_long_history_charters"."retrospective_source_set_digest" is null
          and "room_shared_long_history_charters"."retrospective_source_count" is null
        ) or (
          "room_shared_long_history_charters"."retrospective_grant_id" is not null
          and "room_shared_long_history_charters"."retrospective_grant_version" > 0
          and "room_shared_long_history_charters"."retrospective_from_sequence" > 0
          and "room_shared_long_history_charters"."retrospective_through_sequence" >= "room_shared_long_history_charters"."retrospective_from_sequence"
          and "room_shared_long_history_charters"."retrospective_source_set_digest" ~ '^[a-f0-9]{64}$'
          and "room_shared_long_history_charters"."retrospective_source_count" > 0
        ))
        and (("room_shared_long_history_charters"."status" = 'pending'
          and "room_shared_long_history_charters"."prospective_start_sequence" is null
          and "room_shared_long_history_charters"."effective_at" is null
          and "room_shared_long_history_charters"."ended_at" is null)
        or ("room_shared_long_history_charters"."status" = 'effective'
          and "room_shared_long_history_charters"."prospective_start_sequence" > 0
          and "room_shared_long_history_charters"."effective_at" is not null
          and "room_shared_long_history_charters"."ended_at" is null)
        or ("room_shared_long_history_charters"."status" = 'rejected'
          and "room_shared_long_history_charters"."prospective_start_sequence" is null
          and "room_shared_long_history_charters"."effective_at" is null
          and "room_shared_long_history_charters"."ended_at" is not null)
        or ("room_shared_long_history_charters"."status" in ('expired', 'withdrawn')
          and "room_shared_long_history_charters"."prospective_start_sequence" > 0
          and "room_shared_long_history_charters"."effective_at" is not null
          and "room_shared_long_history_charters"."ended_at" is not null)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "room_shared_long_history_charters_room_version_unique" ON "room_shared_long_history_charters" USING btree ("fixture_namespace","room_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "room_shared_long_history_charters_id_version_unique" ON "room_shared_long_history_charters" USING btree ("id","version");--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charter_decisions" ADD CONSTRAINT "room_shared_long_history_charter_decisions_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charter_decisions" ADD CONSTRAINT "room_shared_long_history_charter_decisions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charter_decisions" ADD CONSTRAINT "room_shared_long_history_decisions_charter_fk" FOREIGN KEY ("charter_id","charter_version") REFERENCES "public"."room_shared_long_history_charters"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charter_decisions" ADD CONSTRAINT "room_shared_long_history_decisions_participant_fk" FOREIGN KEY ("charter_id","charter_version","participant_user_id") REFERENCES "public"."room_shared_long_history_charter_participants"("charter_id","charter_version","participant_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charter_participants" ADD CONSTRAINT "room_shared_long_history_charter_participants_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charter_participants" ADD CONSTRAINT "room_shared_long_history_participants_charter_fk" FOREIGN KEY ("charter_id","charter_version") REFERENCES "public"."room_shared_long_history_charters"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charters" ADD CONSTRAINT "room_shared_long_history_charters_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charters" ADD CONSTRAINT "room_shared_long_history_charters_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charters" ADD CONSTRAINT "room_shared_long_history_charters_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charters" ADD CONSTRAINT "room_shared_long_history_charters_retrospective_grant_fk" FOREIGN KEY ("retrospective_grant_id","retrospective_grant_version") REFERENCES "public"."room_message_retrospective_grants"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_shared_long_history_decisions_actor_unique" ON "room_shared_long_history_charter_decisions" USING btree ("charter_id","charter_version","participant_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "room_shared_long_history_decisions_operation_unique" ON "room_shared_long_history_charter_decisions" USING btree ("operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "room_shared_long_history_participants_slot_unique" ON "room_shared_long_history_charter_participants" USING btree ("charter_id","charter_version","participant_slot");--> statement-breakpoint
CREATE UNIQUE INDEX "room_shared_long_history_charters_open_unique" ON "room_shared_long_history_charters" USING btree ("fixture_namespace","room_id") WHERE "room_shared_long_history_charters"."status" in ('pending', 'effective');--> statement-breakpoint
CREATE INDEX "room_shared_long_history_charters_status_idx" ON "room_shared_long_history_charters" USING btree ("fixture_namespace","room_id","status");
