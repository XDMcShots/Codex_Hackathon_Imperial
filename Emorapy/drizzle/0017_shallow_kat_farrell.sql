CREATE TYPE "public"."decision_core_authority" AS ENUM('shared_perspective');--> statement-breakpoint
CREATE TYPE "public"."decision_core_task" AS ENUM('AI-SHR-FRAME-001');--> statement-breakpoint
CREATE TYPE "public"."shared_claim_status" AS ENUM('current', 'superseded', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."shared_frame_run_status" AS ENUM('pending', 'validated', 'withheld');--> statement-breakpoint
CREATE TYPE "public"."shared_frame_status" AS ENUM('current', 'invalidated');--> statement-breakpoint
CREATE TABLE "decision_core_manifest_items" (
	"manifest_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"source_id" text NOT NULL,
	"source_version" bigint NOT NULL,
	"source_user_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"claim_version" bigint NOT NULL,
	"authority" "decision_core_authority" NOT NULL,
	"content_hash" text NOT NULL,
	CONSTRAINT "decision_core_manifest_items_manifest_id_ordinal_pk" PRIMARY KEY("manifest_id","ordinal"),
	CONSTRAINT "decision_core_manifest_items_positive" CHECK ("decision_core_manifest_items"."ordinal" >= 0 and "decision_core_manifest_items"."source_version" > 0 and "decision_core_manifest_items"."claim_version" > 0),
	CONSTRAINT "decision_core_manifest_items_hash_shape" CHECK ("decision_core_manifest_items"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "decision_core_manifests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"task_id" "decision_core_task" NOT NULL,
	"room_version" bigint NOT NULL,
	"charter_version_id" uuid NOT NULL,
	"charter_version" bigint NOT NULL,
	"charter_mode" "room_charter_mode" NOT NULL,
	"manifest_hash" text NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "decision_core_manifests_positive" CHECK ("decision_core_manifests"."room_version" > 0 and "decision_core_manifests"."charter_version" > 0),
	CONSTRAINT "decision_core_manifests_hash_shape" CHECK ("decision_core_manifests"."manifest_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "decision_core_manifests_authority" CHECK ("decision_core_manifests"."charter_mode" in ('mention', 'guide'))
);
--> statement-breakpoint
CREATE TABLE "shared_claim_versions" (
	"claim_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"source_capsule_id" uuid NOT NULL,
	"source_capsule_version" bigint NOT NULL,
	"source_user_id" uuid NOT NULL,
	"claim_type" "capsule_claim_type" NOT NULL,
	"audience" "capsule_audience" NOT NULL,
	"purpose" "capsule_purpose" NOT NULL,
	"visibility_scope" "capsule_visibility_scope" NOT NULL,
	"duration" "capsule_duration" NOT NULL,
	"expected_effect" text NOT NULL,
	"content_hash" text NOT NULL,
	"status" "shared_claim_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_claim_versions_claim_id_version_pk" PRIMARY KEY("claim_id","version"),
	CONSTRAINT "shared_claim_versions_positive" CHECK ("shared_claim_versions"."version" > 0 and "shared_claim_versions"."source_capsule_version" > 0),
	CONSTRAINT "shared_claim_versions_hash_shape" CHECK ("shared_claim_versions"."content_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "shared_claim_versions_effect_length" CHECK (char_length("shared_claim_versions"."expected_effect") between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "shared_claims" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"source_user_id" uuid NOT NULL,
	"source_capsule_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_claims_version_positive" CHECK ("shared_claims"."current_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "shared_frame_dependencies" (
	"frame_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"claim_id" uuid NOT NULL,
	"claim_version" bigint NOT NULL,
	CONSTRAINT "shared_frame_dependencies_frame_id_ordinal_pk" PRIMARY KEY("frame_id","ordinal"),
	CONSTRAINT "shared_frame_dependencies_positive" CHECK ("shared_frame_dependencies"."ordinal" >= 0 and "shared_frame_dependencies"."claim_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "shared_frame_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"manifest_id" uuid NOT NULL,
	"task_id" "decision_core_task" NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"status" "shared_frame_run_status" NOT NULL,
	"failure_kind" text,
	"returned_model" text,
	"latency_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_frame_runs_key_length" CHECK (char_length("shared_frame_runs"."idempotency_key") between 8 and 128),
	CONSTRAINT "shared_frame_runs_fingerprint_shape" CHECK ("shared_frame_runs"."request_fingerprint" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "shared_frame_runs_result_shape" CHECK (("shared_frame_runs"."status" = 'pending' and "shared_frame_runs"."failure_kind" is null and "shared_frame_runs"."returned_model" is null and "shared_frame_runs"."latency_ms" is null and "shared_frame_runs"."completed_at" is null)
        or ("shared_frame_runs"."status" = 'validated' and "shared_frame_runs"."failure_kind" is null and "shared_frame_runs"."returned_model" is not null and "shared_frame_runs"."latency_ms" is not null and "shared_frame_runs"."completed_at" is not null)
        or ("shared_frame_runs"."status" = 'withheld' and "shared_frame_runs"."failure_kind" is not null and "shared_frame_runs"."returned_model" is null and "shared_frame_runs"."latency_ms" is null and "shared_frame_runs"."completed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "shared_frames" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"manifest_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"output" jsonb NOT NULL,
	"status" "shared_frame_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_frames_version_positive" CHECK ("shared_frames"."version" > 0),
	CONSTRAINT "shared_frames_status_shape" CHECK (("shared_frames"."status" = 'current' and "shared_frames"."invalidated_at" is null)
        or ("shared_frames"."status" = 'invalidated' and "shared_frames"."invalidated_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD CONSTRAINT "decision_core_manifest_items_manifest_id_decision_core_manifests_id_fk" FOREIGN KEY ("manifest_id") REFERENCES "public"."decision_core_manifests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD CONSTRAINT "decision_core_manifest_items_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD CONSTRAINT "decision_core_manifest_items_claim_version_fk" FOREIGN KEY ("claim_id","claim_version") REFERENCES "public"."shared_claim_versions"("claim_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_core_manifests" ADD CONSTRAINT "decision_core_manifests_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_core_manifests" ADD CONSTRAINT "decision_core_manifests_charter_version_id_room_charter_versions_id_fk" FOREIGN KEY ("charter_version_id") REFERENCES "public"."room_charter_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_core_manifests" ADD CONSTRAINT "decision_core_manifests_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_versions" ADD CONSTRAINT "shared_claim_versions_claim_id_shared_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."shared_claims"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_versions" ADD CONSTRAINT "shared_claim_versions_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_versions" ADD CONSTRAINT "shared_claim_versions_capsule_version_fk" FOREIGN KEY ("source_capsule_id","source_capsule_version") REFERENCES "public"."context_capsule_versions"("capsule_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claims" ADD CONSTRAINT "shared_claims_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claims" ADD CONSTRAINT "shared_claims_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claims" ADD CONSTRAINT "shared_claims_source_capsule_id_context_capsules_id_fk" FOREIGN KEY ("source_capsule_id") REFERENCES "public"."context_capsules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_dependencies" ADD CONSTRAINT "shared_frame_dependencies_frame_id_shared_frames_id_fk" FOREIGN KEY ("frame_id") REFERENCES "public"."shared_frames"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_dependencies" ADD CONSTRAINT "shared_frame_dependencies_claim_version_fk" FOREIGN KEY ("claim_id","claim_version") REFERENCES "public"."shared_claim_versions"("claim_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_runs" ADD CONSTRAINT "shared_frame_runs_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_runs" ADD CONSTRAINT "shared_frame_runs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_runs" ADD CONSTRAINT "shared_frame_runs_manifest_id_decision_core_manifests_id_fk" FOREIGN KEY ("manifest_id") REFERENCES "public"."decision_core_manifests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frames" ADD CONSTRAINT "shared_frames_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frames" ADD CONSTRAINT "shared_frames_manifest_id_decision_core_manifests_id_fk" FOREIGN KEY ("manifest_id") REFERENCES "public"."decision_core_manifests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frames" ADD CONSTRAINT "shared_frames_run_id_shared_frame_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."shared_frame_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "decision_core_manifest_items_source_unique" ON "decision_core_manifest_items" USING btree ("manifest_id","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "decision_core_manifests_operation_unique" ON "decision_core_manifests" USING btree ("fixture_namespace","case_id","operation_id");--> statement-breakpoint
CREATE INDEX "decision_core_manifests_case_idx" ON "decision_core_manifests" USING btree ("fixture_namespace","case_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_claim_versions_one_current_unique" ON "shared_claim_versions" USING btree ("fixture_namespace","claim_id") WHERE "shared_claim_versions"."status" = 'current';--> statement-breakpoint
CREATE INDEX "shared_claim_versions_source_idx" ON "shared_claim_versions" USING btree ("fixture_namespace","source_capsule_id","source_capsule_version");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_claims_capsule_unique" ON "shared_claims" USING btree ("fixture_namespace","case_id","source_capsule_id");--> statement-breakpoint
CREATE INDEX "shared_claims_case_owner_idx" ON "shared_claims" USING btree ("fixture_namespace","case_id","source_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_frame_dependencies_claim_unique" ON "shared_frame_dependencies" USING btree ("frame_id","claim_id","claim_version");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_frame_runs_idempotency_unique" ON "shared_frame_runs" USING btree ("fixture_namespace","actor_user_id","case_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "shared_frame_runs_case_idx" ON "shared_frame_runs" USING btree ("fixture_namespace","case_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_frames_case_version_unique" ON "shared_frames" USING btree ("fixture_namespace","case_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_frames_one_current_unique" ON "shared_frames" USING btree ("fixture_namespace","case_id") WHERE "shared_frames"."status" = 'current';