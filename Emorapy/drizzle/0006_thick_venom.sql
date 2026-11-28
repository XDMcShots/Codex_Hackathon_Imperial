CREATE TYPE "public"."capsule_audience" AS ENUM('case_participants');--> statement-breakpoint
CREATE TYPE "public"."capsule_author_type" AS ENUM('private_ai', 'owner');--> statement-breakpoint
CREATE TYPE "public"."capsule_claim_type" AS ENUM('observation', 'perspective', 'feeling', 'need', 'boundary', 'request', 'constraint', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."capsule_decision" AS ENUM('source_approve', 'reject', 'withdraw');--> statement-breakpoint
CREATE TYPE "public"."capsule_duration" AS ENUM('until_case_closure');--> statement-breakpoint
CREATE TYPE "public"."capsule_purpose" AS ENUM('repair_conversation');--> statement-breakpoint
CREATE TYPE "public"."capsule_run_status" AS ENUM('validated', 'withheld');--> statement-breakpoint
CREATE TYPE "public"."capsule_version_initial_status" AS ENUM('proposed_for_share');--> statement-breakpoint
CREATE TYPE "public"."capsule_visibility_scope" AS ENUM('current_case');--> statement-breakpoint
CREATE TABLE "capsule_consent_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"capsule_id" uuid NOT NULL,
	"capsule_version" bigint NOT NULL,
	"source_user_id" uuid NOT NULL,
	"decision" "capsule_decision" NOT NULL,
	"audience" "capsule_audience" NOT NULL,
	"purpose" "capsule_purpose" NOT NULL,
	"visibility_scope" "capsule_visibility_scope" NOT NULL,
	"duration" "capsule_duration" NOT NULL,
	"expected_effect" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "capsule_consent_records_version_positive" CHECK ("capsule_consent_records"."capsule_version" > 0),
	CONSTRAINT "capsule_consent_records_effect_length" CHECK (char_length("capsule_consent_records"."expected_effect") between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "context_capsule_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"source_user_id" uuid NOT NULL,
	"source_case_version" bigint NOT NULL,
	"task_id" text NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"configuration_version" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"input_manifest_hash" text NOT NULL,
	"requested_effect_hash" text NOT NULL,
	"status" "capsule_run_status" NOT NULL,
	"failure_kind" text,
	"returned_model" text,
	"latency_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "context_capsule_runs_source_version_positive" CHECK ("context_capsule_runs"."source_case_version" > 0),
	CONSTRAINT "context_capsule_runs_hash_shape" CHECK ("context_capsule_runs"."input_manifest_hash" ~ '^[a-f0-9]{64}$' and "context_capsule_runs"."requested_effect_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "context_capsule_runs_idempotency_key_length" CHECK (char_length("context_capsule_runs"."idempotency_key") between 8 and 128),
	CONSTRAINT "context_capsule_runs_result_shape" CHECK (("context_capsule_runs"."status" = 'validated' and "context_capsule_runs"."failure_kind" is null and "context_capsule_runs"."returned_model" is not null and "context_capsule_runs"."latency_ms" is not null)
        or ("context_capsule_runs"."status" = 'withheld' and "context_capsule_runs"."failure_kind" is not null and "context_capsule_runs"."returned_model" is null and "context_capsule_runs"."latency_ms" is null))
);
--> statement-breakpoint
CREATE TABLE "context_capsule_version_sources" (
	"capsule_id" uuid NOT NULL,
	"capsule_version" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"structured_item_id" uuid NOT NULL,
	"structured_item_version" bigint NOT NULL,
	CONSTRAINT "context_capsule_version_sources_capsule_id_capsule_version_ordinal_pk" PRIMARY KEY("capsule_id","capsule_version","ordinal"),
	CONSTRAINT "context_capsule_version_sources_positive" CHECK ("context_capsule_version_sources"."capsule_version" > 0 and "context_capsule_version_sources"."structured_item_version" > 0 and "context_capsule_version_sources"."ordinal" >= 0)
);
--> statement-breakpoint
CREATE TABLE "context_capsule_versions" (
	"capsule_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"exact_text" text NOT NULL,
	"claim_type" "capsule_claim_type" NOT NULL,
	"audience" "capsule_audience" NOT NULL,
	"purpose" "capsule_purpose" NOT NULL,
	"visibility_scope" "capsule_visibility_scope" NOT NULL,
	"duration" "capsule_duration" NOT NULL,
	"expected_effect" text NOT NULL,
	"initial_status" "capsule_version_initial_status" DEFAULT 'proposed_for_share' NOT NULL,
	"author_type" "capsule_author_type" NOT NULL,
	"model_run_id" uuid,
	"supersedes_version" bigint,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_capsule_versions_capsule_id_version_pk" PRIMARY KEY("capsule_id","version"),
	CONSTRAINT "context_capsule_versions_version_positive" CHECK ("context_capsule_versions"."version" > 0),
	CONSTRAINT "context_capsule_versions_text_length" CHECK (char_length("context_capsule_versions"."exact_text") between 1 and 1500),
	CONSTRAINT "context_capsule_versions_effect_length" CHECK (char_length("context_capsule_versions"."expected_effect") between 1 and 300),
	CONSTRAINT "context_capsule_versions_supersedes_shape" CHECK (("context_capsule_versions"."version" = 1 and "context_capsule_versions"."supersedes_version" is null)
        or ("context_capsule_versions"."version" > 1 and "context_capsule_versions"."supersedes_version" = "context_capsule_versions"."version" - 1)),
	CONSTRAINT "context_capsule_versions_author_shape" CHECK (("context_capsule_versions"."author_type" = 'private_ai' and "context_capsule_versions"."model_run_id" is not null)
        or ("context_capsule_versions"."author_type" = 'owner' and "context_capsule_versions"."model_run_id" is null))
);
--> statement-breakpoint
CREATE TABLE "context_capsules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"source_user_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"display_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "context_capsules_current_version_positive" CHECK ("context_capsules"."current_version" > 0),
	CONSTRAINT "context_capsules_display_order_nonnegative" CHECK ("context_capsules"."display_order" >= 0)
);
--> statement-breakpoint
ALTER TABLE "capsule_consent_records" ADD CONSTRAINT "capsule_consent_records_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capsule_consent_records" ADD CONSTRAINT "capsule_consent_records_capsule_version_fk" FOREIGN KEY ("capsule_id","capsule_version") REFERENCES "public"."context_capsule_versions"("capsule_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsule_runs" ADD CONSTRAINT "context_capsule_runs_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsule_runs" ADD CONSTRAINT "context_capsule_runs_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsule_version_sources" ADD CONSTRAINT "context_capsule_version_sources_capsule_version_fk" FOREIGN KEY ("capsule_id","capsule_version") REFERENCES "public"."context_capsule_versions"("capsule_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsule_version_sources" ADD CONSTRAINT "context_capsule_version_sources_structured_item_version_fk" FOREIGN KEY ("structured_item_id","structured_item_version") REFERENCES "public"."structured_reflection_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsule_versions" ADD CONSTRAINT "context_capsule_versions_capsule_id_context_capsules_id_fk" FOREIGN KEY ("capsule_id") REFERENCES "public"."context_capsules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsule_versions" ADD CONSTRAINT "context_capsule_versions_model_run_id_context_capsule_runs_id_fk" FOREIGN KEY ("model_run_id") REFERENCES "public"."context_capsule_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsule_versions" ADD CONSTRAINT "context_capsule_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsules" ADD CONSTRAINT "context_capsules_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_capsules" ADD CONSTRAINT "context_capsules_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "capsule_consent_records_exact_decision_unique" ON "capsule_consent_records" USING btree ("fixture_namespace","source_user_id","capsule_id","capsule_version","decision");--> statement-breakpoint
CREATE UNIQUE INDEX "capsule_consent_records_operation_unique" ON "capsule_consent_records" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE INDEX "capsule_consent_records_capsule_idx" ON "capsule_consent_records" USING btree ("fixture_namespace","source_user_id","capsule_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "context_capsule_runs_operation_key_unique" ON "context_capsule_runs" USING btree ("fixture_namespace","source_user_id","case_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "context_capsule_runs_validated_manifest_unique" ON "context_capsule_runs" USING btree ("fixture_namespace","source_user_id","case_id","input_manifest_hash","requested_effect_hash") WHERE "context_capsule_runs"."status" = 'validated';--> statement-breakpoint
CREATE INDEX "context_capsule_runs_case_idx" ON "context_capsule_runs" USING btree ("fixture_namespace","source_user_id","case_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "context_capsule_version_sources_exact_unique" ON "context_capsule_version_sources" USING btree ("capsule_id","capsule_version","structured_item_id","structured_item_version");--> statement-breakpoint
CREATE UNIQUE INDEX "context_capsules_case_order_unique" ON "context_capsules" USING btree ("fixture_namespace","source_user_id","case_id","display_order");--> statement-breakpoint
CREATE INDEX "context_capsules_case_idx" ON "context_capsules" USING btree ("fixture_namespace","source_user_id","case_id","id");