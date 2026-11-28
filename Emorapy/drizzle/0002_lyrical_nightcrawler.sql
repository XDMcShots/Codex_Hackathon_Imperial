CREATE TYPE "public"."private_message_author" AS ENUM('human', 'private_ai');--> statement-breakpoint
CREATE TYPE "public"."private_message_status" AS ENUM('committed', 'invalidated');--> statement-breakpoint
CREATE TYPE "public"."private_model_run_status" AS ENUM('validated', 'withheld');--> statement-breakpoint
CREATE TYPE "public"."private_thread_purpose" AS ENUM('daily_reflection');--> statement-breakpoint
CREATE TYPE "public"."private_thread_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TABLE "private_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"author_type" "private_message_author" NOT NULL,
	"content" text NOT NULL,
	"client_message_id" text,
	"model_run_id" uuid,
	"status" "private_message_status" DEFAULT 'committed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_messages_content_length" CHECK (char_length("private_messages"."content") between 1 and 4000),
	CONSTRAINT "private_messages_version_positive" CHECK ("private_messages"."version" > 0),
	CONSTRAINT "private_messages_source_shape" CHECK (("private_messages"."author_type" = 'human' and "private_messages"."client_message_id" is not null and "private_messages"."model_run_id" is null)
        or ("private_messages"."author_type" = 'private_ai' and "private_messages"."client_message_id" is null and "private_messages"."model_run_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "private_model_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"source_message_id" uuid NOT NULL,
	"task_id" text NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"input_manifest_hash" text NOT NULL,
	"status" "private_model_run_status" NOT NULL,
	"failure_kind" text,
	"returned_model" text,
	"latency_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_model_runs_manifest_hash_shape" CHECK ("private_model_runs"."input_manifest_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "private_model_runs_result_shape" CHECK (("private_model_runs"."status" = 'validated' and "private_model_runs"."failure_kind" is null and "private_model_runs"."returned_model" is not null and "private_model_runs"."latency_ms" is not null)
        or ("private_model_runs"."status" = 'withheld' and "private_model_runs"."failure_kind" is not null and "private_model_runs"."returned_model" is null and "private_model_runs"."latency_ms" is null))
);
--> statement-breakpoint
CREATE TABLE "private_threads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"purpose" "private_thread_purpose" NOT NULL,
	"status" "private_thread_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_threads_version_positive" CHECK ("private_threads"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "private_messages" ADD CONSTRAINT "private_messages_thread_id_private_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."private_threads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_messages" ADD CONSTRAINT "private_messages_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_messages" ADD CONSTRAINT "private_messages_model_run_id_private_model_runs_id_fk" FOREIGN KEY ("model_run_id") REFERENCES "public"."private_model_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_model_runs" ADD CONSTRAINT "private_model_runs_thread_id_private_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."private_threads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_model_runs" ADD CONSTRAINT "private_model_runs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_model_runs" ADD CONSTRAINT "private_model_runs_source_message_id_private_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."private_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_threads" ADD CONSTRAINT "private_threads_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_messages_client_message_unique" ON "private_messages" USING btree ("fixture_namespace","owner_user_id","thread_id","client_message_id") WHERE "private_messages"."client_message_id" is not null;--> statement-breakpoint
CREATE INDEX "private_messages_thread_order_idx" ON "private_messages" USING btree ("fixture_namespace","thread_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_model_runs_source_task_unique" ON "private_model_runs" USING btree ("fixture_namespace","owner_user_id","source_message_id","task_id");--> statement-breakpoint
CREATE INDEX "private_model_runs_thread_idx" ON "private_model_runs" USING btree ("fixture_namespace","thread_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "private_threads_active_owner_purpose_unique" ON "private_threads" USING btree ("fixture_namespace","owner_user_id","purpose") WHERE "private_threads"."status" = 'active';