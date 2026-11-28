CREATE TYPE "public"."structured_reflection_confirmation_status" AS ENUM('proposed', 'confirmed', 'uncertain', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."structured_reflection_decision_actor" AS ENUM('private_ai', 'owner');--> statement-breakpoint
CREATE TYPE "public"."structured_reflection_item_type" AS ENUM('observation', 'interpretation', 'feeling', 'need', 'goal', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."structured_reflection_run_status" AS ENUM('validated', 'withheld');--> statement-breakpoint
CREATE TYPE "public"."structured_reflection_source_type" AS ENUM('ai_suggested', 'owner_written', 'owner_correction');--> statement-breakpoint
CREATE TYPE "public"."structured_reflection_uncertainty_label" AS ENUM('direct', 'tentative', 'unknown');--> statement-breakpoint
CREATE TABLE "structured_reflection_item_versions" (
	"item_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"source_entity_type" text NOT NULL,
	"source_entity_id" uuid NOT NULL,
	"source_entity_version" bigint NOT NULL,
	"item_type" "structured_reflection_item_type" NOT NULL,
	"content" text NOT NULL,
	"source_type" "structured_reflection_source_type" NOT NULL,
	"confirmation_status" "structured_reflection_confirmation_status" NOT NULL,
	"uncertainty_label" "structured_reflection_uncertainty_label" NOT NULL,
	"model_run_id" uuid,
	"supersedes_version" bigint,
	"decision_actor" "structured_reflection_decision_actor" NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "structured_reflection_item_versions_item_id_version_pk" PRIMARY KEY("item_id","version"),
	CONSTRAINT "structured_reflection_item_versions_version_positive" CHECK ("structured_reflection_item_versions"."version" > 0 and "structured_reflection_item_versions"."source_entity_version" > 0),
	CONSTRAINT "structured_reflection_item_versions_source_entity_type" CHECK ("structured_reflection_item_versions"."source_entity_type" = 'private_case_incident'),
	CONSTRAINT "structured_reflection_item_versions_content_length" CHECK (char_length("structured_reflection_item_versions"."content") between 1 and 1000),
	CONSTRAINT "structured_reflection_item_versions_supersedes_shape" CHECK (("structured_reflection_item_versions"."version" = 1 and "structured_reflection_item_versions"."supersedes_version" is null)
        or ("structured_reflection_item_versions"."version" > 1 and "structured_reflection_item_versions"."supersedes_version" = "structured_reflection_item_versions"."version" - 1)),
	CONSTRAINT "structured_reflection_item_versions_actor_shape" CHECK (("structured_reflection_item_versions"."decision_actor" = 'private_ai' and "structured_reflection_item_versions"."created_by_user_id" is null and "structured_reflection_item_versions"."source_type" = 'ai_suggested' and "structured_reflection_item_versions"."confirmation_status" = 'proposed' and "structured_reflection_item_versions"."model_run_id" is not null)
        or ("structured_reflection_item_versions"."decision_actor" = 'owner' and "structured_reflection_item_versions"."created_by_user_id" is not null and "structured_reflection_item_versions"."source_type" in ('owner_written', 'owner_correction') and "structured_reflection_item_versions"."confirmation_status" in ('confirmed', 'uncertain', 'rejected')))
);
--> statement-breakpoint
CREATE TABLE "structured_reflection_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"display_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "structured_reflection_items_current_version_positive" CHECK ("structured_reflection_items"."current_version" > 0),
	CONSTRAINT "structured_reflection_items_display_order_nonnegative" CHECK ("structured_reflection_items"."display_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "structured_reflection_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"source_case_version" bigint NOT NULL,
	"task_id" text NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"configuration_version" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"input_manifest_hash" text NOT NULL,
	"status" "structured_reflection_run_status" NOT NULL,
	"failure_kind" text,
	"returned_model" text,
	"latency_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "structured_reflection_runs_source_version_positive" CHECK ("structured_reflection_runs"."source_case_version" > 0),
	CONSTRAINT "structured_reflection_runs_manifest_hash_shape" CHECK ("structured_reflection_runs"."input_manifest_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "structured_reflection_runs_idempotency_key_length" CHECK (char_length("structured_reflection_runs"."idempotency_key") between 8 and 128),
	CONSTRAINT "structured_reflection_runs_result_shape" CHECK (("structured_reflection_runs"."status" = 'validated' and "structured_reflection_runs"."failure_kind" is null and "structured_reflection_runs"."returned_model" is not null and "structured_reflection_runs"."latency_ms" is not null)
        or ("structured_reflection_runs"."status" = 'withheld' and "structured_reflection_runs"."failure_kind" is not null and "structured_reflection_runs"."returned_model" is null and "structured_reflection_runs"."latency_ms" is null))
);
--> statement-breakpoint
ALTER TABLE "structured_reflection_item_versions" ADD CONSTRAINT "structured_reflection_item_versions_item_id_structured_reflection_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."structured_reflection_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structured_reflection_item_versions" ADD CONSTRAINT "structured_reflection_item_versions_model_run_id_structured_reflection_runs_id_fk" FOREIGN KEY ("model_run_id") REFERENCES "public"."structured_reflection_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structured_reflection_item_versions" ADD CONSTRAINT "structured_reflection_item_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structured_reflection_items" ADD CONSTRAINT "structured_reflection_items_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structured_reflection_items" ADD CONSTRAINT "structured_reflection_items_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structured_reflection_runs" ADD CONSTRAINT "structured_reflection_runs_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structured_reflection_runs" ADD CONSTRAINT "structured_reflection_runs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "structured_reflection_item_versions_source_idx" ON "structured_reflection_item_versions" USING btree ("source_entity_type","source_entity_id","source_entity_version");--> statement-breakpoint
CREATE UNIQUE INDEX "structured_reflection_items_case_order_unique" ON "structured_reflection_items" USING btree ("fixture_namespace","owner_user_id","case_id","display_order");--> statement-breakpoint
CREATE INDEX "structured_reflection_items_case_idx" ON "structured_reflection_items" USING btree ("fixture_namespace","owner_user_id","case_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "structured_reflection_runs_source_key_unique" ON "structured_reflection_runs" USING btree ("fixture_namespace","owner_user_id","case_id","source_case_version","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "structured_reflection_runs_validated_source_unique" ON "structured_reflection_runs" USING btree ("fixture_namespace","owner_user_id","case_id","source_case_version") WHERE "structured_reflection_runs"."status" = 'validated';--> statement-breakpoint
CREATE INDEX "structured_reflection_runs_case_idx" ON "structured_reflection_runs" USING btree ("fixture_namespace","owner_user_id","case_id","created_at");