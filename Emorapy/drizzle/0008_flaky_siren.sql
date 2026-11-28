CREATE TYPE "public"."case_invitation_status" AS ENUM('sent', 'joined', 'declined', 'expired', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."in_product_notification_status" AS ENUM('sent', 'failed_retryable', 'failed_final', 'suppressed', 'expired');--> statement-breakpoint
CREATE TABLE "case_invitation_versions" (
	"invitation_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"neutral_topic" text NOT NULL,
	"process_copy_version" text NOT NULL,
	"privacy_copy_version" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "case_invitation_versions_invitation_id_version_pk" PRIMARY KEY("invitation_id","version"),
	CONSTRAINT "case_invitation_versions_version_positive" CHECK ("case_invitation_versions"."version" > 0),
	CONSTRAINT "case_invitation_versions_topic_length" CHECK (char_length("case_invitation_versions"."neutral_topic") between 1 and 120),
	CONSTRAINT "case_invitation_versions_copy_shape" CHECK (char_length("case_invitation_versions"."process_copy_version") between 1 and 80 and char_length("case_invitation_versions"."privacy_copy_version") between 1 and 80),
	CONSTRAINT "case_invitation_versions_expiry_shape" CHECK ("case_invitation_versions"."expires_at" > "case_invitation_versions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "case_invitations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"inviter_user_id" uuid NOT NULL,
	"intended_user_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"status" "case_invitation_status" DEFAULT 'sent' NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_invitations_distinct_principals" CHECK ("case_invitations"."inviter_user_id" <> "case_invitations"."intended_user_id"),
	CONSTRAINT "case_invitations_current_version_positive" CHECK ("case_invitations"."current_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "in_product_notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"recipient_user_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"target_version" bigint NOT NULL,
	"deep_link" text NOT NULL,
	"status" "in_product_notification_status" NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "in_product_notifications_target_version_positive" CHECK ("in_product_notifications"."target_version" > 0),
	CONSTRAINT "in_product_notifications_event_type" CHECK ("in_product_notifications"."event_type" = 'case_invitation'),
	CONSTRAINT "in_product_notifications_deep_link_shape" CHECK ("in_product_notifications"."deep_link" ~ '^/invites/[0-9a-f-]{36}$')
);
--> statement-breakpoint
ALTER TABLE "case_participants" ALTER COLUMN "joined_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "case_invitation_versions" ADD CONSTRAINT "case_invitation_versions_invitation_id_case_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."case_invitations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitation_versions" ADD CONSTRAINT "case_invitation_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitations" ADD CONSTRAINT "case_invitations_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitations" ADD CONSTRAINT "case_invitations_inviter_user_id_users_id_fk" FOREIGN KEY ("inviter_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitations" ADD CONSTRAINT "case_invitations_intended_user_id_users_id_fk" FOREIGN KEY ("intended_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "in_product_notifications" ADD CONSTRAINT "in_product_notifications_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "case_invitations_case_unique" ON "case_invitations" USING btree ("fixture_namespace","case_id");--> statement-breakpoint
CREATE INDEX "case_invitations_recipient_status_idx" ON "case_invitations" USING btree ("fixture_namespace","intended_user_id","status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "in_product_notifications_logical_unique" ON "in_product_notifications" USING btree ("fixture_namespace","recipient_user_id","event_type","target_id","target_version");--> statement-breakpoint
CREATE INDEX "in_product_notifications_recipient_idx" ON "in_product_notifications" USING btree ("fixture_namespace","recipient_user_id","created_at");