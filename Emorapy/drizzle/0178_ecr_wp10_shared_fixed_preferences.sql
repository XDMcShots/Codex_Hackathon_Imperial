CREATE TYPE "public"."shared_fixed_pacing" AS ENUM('one_step_at_a_time', 'standard', 'space_before_suggestions');--> statement-breakpoint
CREATE TYPE "public"."shared_fixed_question_style" AS ENUM('exploratory', 'practical', 'mixed');--> statement-breakpoint
CREATE TYPE "public"."shared_fixed_response_length" AS ENUM('concise', 'balanced', 'detailed');--> statement-breakpoint
CREATE TABLE "shared_fixed_preferences" (
	"fixture_namespace" text NOT NULL,
	"relationship_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"response_length" "shared_fixed_response_length",
	"question_style" "shared_fixed_question_style",
	"pacing" "shared_fixed_pacing",
	"current_version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_fixed_preferences_fixture_namespace_relationship_id_owner_user_id_pk" PRIMARY KEY("fixture_namespace","relationship_id","owner_user_id"),
	CONSTRAINT "shared_fixed_preferences_version_positive" CHECK ("shared_fixed_preferences"."current_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "shared_fixed_preferences" ADD CONSTRAINT "shared_fixed_preferences_participant_fk" FOREIGN KEY ("relationship_id","owner_user_id") REFERENCES "public"."relationship_participants"("relationship_id","user_id") ON DELETE restrict ON UPDATE no action;