CREATE TYPE "public"."principal_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "application_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "application_sessions_environment_check" CHECK ("application_sessions"."environment" in ('local', 'test', 'preview', 'hosted_demo')),
	CONSTRAINT "application_sessions_expiry_after_issue" CHECK ("application_sessions"."expires_at" > "application_sessions"."issued_at")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"fixture_key" text,
	"display_name" text NOT NULL,
	"avatar_key" text NOT NULL,
	"status" "principal_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "users_version_positive" CHECK ("users"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "application_sessions" ADD CONSTRAINT "application_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_sessions_user_expiry_idx" ON "application_sessions" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE INDEX "application_sessions_fixture_namespace_idx" ON "application_sessions" USING btree ("fixture_namespace");--> statement-breakpoint
CREATE UNIQUE INDEX "users_fixture_namespace_key_unique" ON "users" USING btree ("fixture_namespace","fixture_key");