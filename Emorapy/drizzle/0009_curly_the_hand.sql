CREATE TYPE "public"."case_invitation_decision" AS ENUM('join', 'decline');--> statement-breakpoint
CREATE TYPE "public"."case_invitation_reminder_delivery_status" AS ENUM('pending', 'sent', 'failed_retryable');--> statement-breakpoint
CREATE TYPE "public"."in_product_notification_kind" AS ENUM('initial', 'reminder');--> statement-breakpoint
ALTER TYPE "public"."in_product_notification_status" ADD VALUE 'pending' BEFORE 'sent';--> statement-breakpoint
CREATE TABLE "case_invitation_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"invitation_id" uuid NOT NULL,
	"invitation_version" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"decision" "case_invitation_decision" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_invitation_decisions_version_positive" CHECK ("case_invitation_decisions"."invitation_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "case_invitation_reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"invitation_id" uuid NOT NULL,
	"invitation_version" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"delivery_status" "case_invitation_reminder_delivery_status" NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_invitation_reminders_version_positive" CHECK ("case_invitation_reminders"."invitation_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "case_invitation_withdrawals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"invitation_id" uuid NOT NULL,
	"invitation_version" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_invitation_withdrawals_version_positive" CHECK ("case_invitation_withdrawals"."invitation_version" > 0)
);
--> statement-breakpoint
DROP INDEX "in_product_notifications_logical_unique";--> statement-breakpoint
ALTER TABLE "in_product_notifications" ADD COLUMN "kind" "in_product_notification_kind" DEFAULT 'initial' NOT NULL;--> statement-breakpoint
ALTER TABLE "case_invitation_decisions" ADD CONSTRAINT "case_invitation_decisions_invitation_id_case_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."case_invitations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitation_decisions" ADD CONSTRAINT "case_invitation_decisions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitation_reminders" ADD CONSTRAINT "case_invitation_reminders_invitation_id_case_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."case_invitations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitation_reminders" ADD CONSTRAINT "case_invitation_reminders_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitation_withdrawals" ADD CONSTRAINT "case_invitation_withdrawals_invitation_id_case_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."case_invitations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_invitation_withdrawals" ADD CONSTRAINT "case_invitation_withdrawals_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "case_invitation_decisions_exact_version_unique" ON "case_invitation_decisions" USING btree ("fixture_namespace","invitation_id","invitation_version");--> statement-breakpoint
CREATE UNIQUE INDEX "case_invitation_decisions_operation_unique" ON "case_invitation_decisions" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_invitation_reminders_exact_version_unique" ON "case_invitation_reminders" USING btree ("fixture_namespace","invitation_id","invitation_version");--> statement-breakpoint
CREATE UNIQUE INDEX "case_invitation_reminders_operation_unique" ON "case_invitation_reminders" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_invitation_withdrawals_exact_version_unique" ON "case_invitation_withdrawals" USING btree ("fixture_namespace","invitation_id","invitation_version");--> statement-breakpoint
CREATE UNIQUE INDEX "case_invitation_withdrawals_operation_unique" ON "case_invitation_withdrawals" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "in_product_notifications_logical_unique" ON "in_product_notifications" USING btree ("fixture_namespace","recipient_user_id","event_type","target_id","target_version","kind");