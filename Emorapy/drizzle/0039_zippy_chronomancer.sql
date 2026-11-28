CREATE TYPE "public"."safety_hold_action" AS ENUM('check_opened', 'hold_activated', 'check_dismissed', 'check_superseded');--> statement-breakpoint
CREATE TYPE "public"."safety_hold_source_type" AS ENUM('participant_requested', 'private_model_check_requested');--> statement-breakpoint
CREATE TYPE "public"."safety_hold_status" AS ENUM('private_check', 'active_hold', 'dismissed', 'superseded');--> statement-breakpoint
CREATE TABLE "safety_hold_versions" (
	"hold_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"status" "safety_hold_status" NOT NULL,
	"action" "safety_hold_action" NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"source_type" "safety_hold_source_type" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "safety_hold_versions_hold_id_version_pk" PRIMARY KEY("hold_id","version"),
	CONSTRAINT "safety_hold_versions_version_positive" CHECK ("safety_hold_versions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "safety_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"current_status" "safety_hold_status" DEFAULT 'private_check' NOT NULL,
	"source_type" "safety_hold_source_type" NOT NULL,
	"source_id" text,
	"held_from_case_status" "repair_case_status",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "safety_holds_version_positive" CHECK ("safety_holds"."current_version" > 0),
	CONSTRAINT "safety_holds_source_shape" CHECK (("safety_holds"."source_type" = 'participant_requested' and "safety_holds"."source_id" is null)
        or ("safety_holds"."source_type" = 'private_model_check_requested'
          and char_length("safety_holds"."source_id") between 1 and 128)),
	CONSTRAINT "safety_holds_state_shape" CHECK (("safety_holds"."current_status" = 'private_check'
          and "safety_holds"."held_from_case_status" is null
          and "safety_holds"."activated_at" is null
          and "safety_holds"."resolved_at" is null)
        or ("safety_holds"."current_status" = 'active_hold'
          and "safety_holds"."held_from_case_status" is not null
          and "safety_holds"."held_from_case_status" <> 'safety_hold'
          and "safety_holds"."activated_at" is not null
          and "safety_holds"."resolved_at" is null)
        or ("safety_holds"."current_status" in ('dismissed', 'superseded')
          and "safety_holds"."activated_at" is null
          and "safety_holds"."resolved_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "safety_hold_versions" ADD CONSTRAINT "safety_hold_versions_hold_id_safety_holds_id_fk" FOREIGN KEY ("hold_id") REFERENCES "public"."safety_holds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safety_hold_versions" ADD CONSTRAINT "safety_hold_versions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safety_hold_versions" ADD CONSTRAINT "safety_hold_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safety_holds" ADD CONSTRAINT "safety_holds_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safety_holds" ADD CONSTRAINT "safety_holds_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "safety_holds" ADD CONSTRAINT "safety_holds_participant_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "safety_hold_versions_operation_idx" ON "safety_hold_versions" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "safety_holds_one_unresolved_owner_unique" ON "safety_holds" USING btree ("fixture_namespace","case_id","owner_user_id") WHERE "safety_holds"."current_status" in ('private_check', 'active_hold');--> statement-breakpoint
CREATE UNIQUE INDEX "safety_holds_one_active_case_unique" ON "safety_holds" USING btree ("fixture_namespace","case_id") WHERE "safety_holds"."current_status" = 'active_hold';--> statement-breakpoint
CREATE UNIQUE INDEX "safety_holds_private_model_source_unique" ON "safety_holds" USING btree ("fixture_namespace","owner_user_id","source_type","source_id") WHERE "safety_holds"."source_id" is not null;--> statement-breakpoint
CREATE INDEX "safety_holds_case_status_idx" ON "safety_holds" USING btree ("fixture_namespace","case_id","current_status");