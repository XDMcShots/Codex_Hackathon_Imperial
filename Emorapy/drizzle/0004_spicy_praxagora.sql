CREATE TYPE "public"."case_participant_status" AS ENUM('invited', 'joined', 'preparing', 'ready', 'paused', 'declined', 'withdrawn', 'complete');--> statement-breakpoint
CREATE TYPE "public"."private_case_readiness" AS ENUM('drafting', 'ready_for_structure');--> statement-breakpoint
CREATE TYPE "public"."repair_case_status" AS ENUM('private_draft', 'awaiting_partner', 'partner_preparing', 'room_ready', 'room_active', 'paused', 'safety_hold', 'declined', 'expired', 'withdrawn', 'closed');--> statement-breakpoint
CREATE TABLE "case_participants" (
	"case_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "case_participant_status" NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"paused_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"version" bigint DEFAULT 1 NOT NULL,
	"next_action_code" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_participants_case_id_user_id_pk" PRIMARY KEY("case_id","user_id"),
	CONSTRAINT "case_participants_version_positive" CHECK ("case_participants"."version" > 0),
	CONSTRAINT "case_participants_next_action_length" CHECK (char_length("case_participants"."next_action_code") between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "repair_cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"relationship_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"neutral_topic" text NOT NULL,
	"private_title" text NOT NULL,
	"incident_prompt_private" text NOT NULL,
	"desired_outcome_private" text NOT NULL,
	"readiness" "private_case_readiness" DEFAULT 'drafting' NOT NULL,
	"status" "repair_case_status" DEFAULT 'private_draft' NOT NULL,
	"public_status_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"version" bigint DEFAULT 1 NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_cases_private_title_length" CHECK (char_length("repair_cases"."private_title") between 1 and 120),
	CONSTRAINT "repair_cases_neutral_topic_length" CHECK (char_length("repair_cases"."neutral_topic") between 1 and 120),
	CONSTRAINT "repair_cases_incident_prompt_length" CHECK (char_length("repair_cases"."incident_prompt_private") between 1 and 4000),
	CONSTRAINT "repair_cases_desired_outcome_length" CHECK (char_length("repair_cases"."desired_outcome_private") between 1 and 1000),
	CONSTRAINT "repair_cases_version_positive" CHECK ("repair_cases"."version" > 0),
	CONSTRAINT "repair_cases_closed_shape" CHECK (("repair_cases"."status" = 'withdrawn' and "repair_cases"."closed_at" is not null)
        or ("repair_cases"."status" <> 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "case_participants" ADD CONSTRAINT "case_participants_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participants" ADD CONSTRAINT "case_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_cases" ADD CONSTRAINT "repair_cases_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_cases" ADD CONSTRAINT "repair_cases_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_participants_user_status_idx" ON "case_participants" USING btree ("fixture_namespace","user_id","status");--> statement-breakpoint
CREATE INDEX "repair_cases_owner_status_updated_idx" ON "repair_cases" USING btree ("fixture_namespace","created_by_user_id","status","updated_at");--> statement-breakpoint
CREATE INDEX "repair_cases_relationship_status_updated_idx" ON "repair_cases" USING btree ("fixture_namespace","relationship_id","status","updated_at");