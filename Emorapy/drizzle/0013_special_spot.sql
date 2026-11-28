CREATE TYPE "public"."room_charter_mode" AS ENUM('listen', 'mention', 'guide');--> statement-breakpoint
CREATE TYPE "public"."room_charter_status" AS ENUM('effective', 'pending', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."room_message_status" AS ENUM('saved');--> statement-breakpoint
CREATE TABLE "room_charter_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"mode" "room_charter_mode" NOT NULL,
	"trigger_set" jsonb NOT NULL,
	"status" "room_charter_status" NOT NULL,
	"proposer_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "room_charter_versions_version_positive" CHECK ("room_charter_versions"."version" > 0),
	CONSTRAINT "room_charter_versions_listen_shape" CHECK ("room_charter_versions"."mode" <> 'listen' or ("room_charter_versions"."status" = 'effective' and jsonb_array_length("room_charter_versions"."trigger_set") = 0))
);
--> statement-breakpoint
CREATE TABLE "room_domain_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"room_version" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" = 'room_message.saved'),
	CONSTRAINT "room_domain_events_version_positive" CHECK ("room_domain_events"."room_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "room_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"message_type" text DEFAULT 'human' NOT NULL,
	"display_content" text NOT NULL,
	"client_message_id" uuid NOT NULL,
	"status" "room_message_status" DEFAULT 'saved' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_at" timestamp with time zone,
	"version" bigint DEFAULT 1 NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "room_messages_human_type" CHECK ("room_messages"."message_type" = 'human'),
	CONSTRAINT "room_messages_content_length" CHECK (char_length("room_messages"."display_content") between 1 and 4000),
	CONSTRAINT "room_messages_version_positive" CHECK ("room_messages"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "room_charter_versions" ADD CONSTRAINT "room_charter_versions_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_charter_versions" ADD CONSTRAINT "room_charter_versions_proposer_user_id_users_id_fk" FOREIGN KEY ("proposer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_message_id_room_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."room_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_charter_versions_case_version_unique" ON "room_charter_versions" USING btree ("fixture_namespace","case_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "room_domain_events_message_type_unique" ON "room_domain_events" USING btree ("fixture_namespace","message_id","event_type");--> statement-breakpoint
CREATE INDEX "room_domain_events_case_created_idx" ON "room_domain_events" USING btree ("fixture_namespace","case_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "room_messages_case_author_client_unique" ON "room_messages" USING btree ("fixture_namespace","case_id","author_user_id","client_message_id");--> statement-breakpoint
CREATE INDEX "room_messages_case_created_idx" ON "room_messages" USING btree ("fixture_namespace","case_id","created_at","id");