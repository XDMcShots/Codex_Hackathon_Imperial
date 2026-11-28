CREATE TYPE "public"."shared_living_memory_run_status" AS ENUM('pending', 'validated', 'withheld');--> statement-breakpoint
CREATE TYPE "public"."shared_living_memory_candidate_decision" AS ENUM('materialized', 'rejected');--> statement-breakpoint
ALTER TYPE "public"."living_memory_version_origin_kind" ADD VALUE 'shared_model_extracted';--> statement-breakpoint
CREATE TABLE "shared_living_memory_run_sources" (
	"run_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"message_id" uuid NOT NULL,
	"message_version" bigint NOT NULL,
	"message_sequence" bigint NOT NULL,
	"source_user_id" uuid NOT NULL,
	"source_author_future_use_version" bigint NOT NULL,
	"content_hash" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_living_memory_run_sources_run_id_ordinal_pk" PRIMARY KEY("run_id","ordinal"),
	CONSTRAINT "shared_living_memory_run_sources_shape" CHECK ("shared_living_memory_run_sources"."ordinal" between 0 and 7
        and "shared_living_memory_run_sources"."message_version" > 0
        and "shared_living_memory_run_sources"."message_sequence" > 0
        and "shared_living_memory_run_sources"."source_author_future_use_version" > 0
        and "shared_living_memory_run_sources"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "shared_living_memory_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"relationship_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"checkpoint_message_id" uuid NOT NULL,
	"checkpoint_message_version" bigint NOT NULL,
	"checkpoint_message_sequence" bigint NOT NULL,
	"relationship_version" bigint NOT NULL,
	"participant_set_digest" text NOT NULL,
	"memory_authority_set_digest" text NOT NULL,
	"task_id" text NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"input_manifest_hash" text NOT NULL,
	"status" "shared_living_memory_run_status" DEFAULT 'pending' NOT NULL,
	"failure_kind" text,
	"returned_model" text,
	"latency_ms" bigint,
	"output_hash" text,
	"candidate_count" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_living_memory_runs_shape" CHECK ("shared_living_memory_runs"."checkpoint_message_version" > 0
        and "shared_living_memory_runs"."checkpoint_message_sequence" > 0
        and "shared_living_memory_runs"."relationship_version" > 0
        and "shared_living_memory_runs"."task_id" = 'AI-SHR-MEMORY-001'
        and "shared_living_memory_runs"."task_version" = '1.0.0'
        and "shared_living_memory_runs"."prompt_version" = 'p1'
        and "shared_living_memory_runs"."schema_version" = '1'
        and "shared_living_memory_runs"."idempotency_key" ~ '^[A-Za-z0-9_-]{8,128}$'
        and "shared_living_memory_runs"."request_fingerprint" ~ '^[a-f0-9]{64}$'
        and "shared_living_memory_runs"."input_manifest_hash" ~ '^[a-f0-9]{64}$'
        and "shared_living_memory_runs"."participant_set_digest" ~ '^[a-f0-9]{64}$'
        and "shared_living_memory_runs"."memory_authority_set_digest" ~ '^[a-f0-9]{64}$'
        and (
          ("shared_living_memory_runs"."status" = 'pending'
            and "shared_living_memory_runs"."failure_kind" = 'pending_execution'
            and "shared_living_memory_runs"."returned_model" is null
            and "shared_living_memory_runs"."latency_ms" is null
            and "shared_living_memory_runs"."output_hash" is null
            and "shared_living_memory_runs"."candidate_count" is null
            and "shared_living_memory_runs"."completed_at" is null)
          or ("shared_living_memory_runs"."status" = 'validated'
            and "shared_living_memory_runs"."failure_kind" is null
            and "shared_living_memory_runs"."returned_model" is not null
            and "shared_living_memory_runs"."latency_ms" >= 0
            and "shared_living_memory_runs"."output_hash" ~ '^[a-f0-9]{64}$'
            and "shared_living_memory_runs"."candidate_count" between 0 and 1
            and "shared_living_memory_runs"."completed_at" is not null)
          or ("shared_living_memory_runs"."status" = 'withheld'
            and "shared_living_memory_runs"."failure_kind" is not null
            and "shared_living_memory_runs"."failure_kind" <> 'pending_execution'
            and "shared_living_memory_runs"."returned_model" is null
            and "shared_living_memory_runs"."latency_ms" is null
            and "shared_living_memory_runs"."output_hash" ~ '^[a-f0-9]{64}$'
            and "shared_living_memory_runs"."candidate_count" = 0
            and "shared_living_memory_runs"."completed_at" is not null)
        ))
);
--> statement-breakpoint
CREATE TABLE "shared_living_memory_candidates" (
	"run_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"relationship_id" uuid NOT NULL,
	"statement" text NOT NULL,
	"support_implication" text NOT NULL,
	"source_ids" jsonb NOT NULL,
	"subject_kind" text NOT NULL,
	"sensitivity" text NOT NULL,
	"stability" text NOT NULL,
	"conflict_status" text NOT NULL,
	"confidence_band" text NOT NULL,
	"decision" "shared_living_memory_candidate_decision" NOT NULL,
	"decision_reason" text NOT NULL,
	"resulting_item_id" uuid,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_living_memory_candidates_run_id_ordinal_pk" PRIMARY KEY("run_id","ordinal"),
	CONSTRAINT "shared_living_memory_candidates_shape" CHECK ("shared_living_memory_candidates"."ordinal" = 0
        and char_length("shared_living_memory_candidates"."statement") between 1 and 1500
        and char_length("shared_living_memory_candidates"."support_implication") between 1 and 600
        and jsonb_array_length("shared_living_memory_candidates"."source_ids") between 2 and 8
        and "shared_living_memory_candidates"."subject_kind" in ('relationship_process', 'participant_trait')
        and "shared_living_memory_candidates"."sensitivity" in ('low', 'moderate', 'high', 'restricted')
        and "shared_living_memory_candidates"."stability" in ('stable', 'temporary', 'uncertain')
        and "shared_living_memory_candidates"."conflict_status" in ('none', 'possible', 'known')
        and "shared_living_memory_candidates"."confidence_band" in ('low', 'medium', 'high')
        and "shared_living_memory_candidates"."decision_reason" in ('materialized', 'unsupported_sources', 'participant_attributed', 'unstable', 'conflicting', 'sensitive', 'low_confidence', 'duplicate_identity')
        and "shared_living_memory_candidates"."content_hash" ~ '^[a-f0-9]{64}$'
        and (
          ("shared_living_memory_candidates"."decision" = 'materialized'
            and "shared_living_memory_candidates"."decision_reason" = 'materialized'
            and "shared_living_memory_candidates"."resulting_item_id" is not null)
          or ("shared_living_memory_candidates"."decision" = 'rejected'
            and "shared_living_memory_candidates"."decision_reason" <> 'materialized'
            and "shared_living_memory_candidates"."resulting_item_id" is null)
        ))
);
--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" DROP CONSTRAINT "living_memory_item_versions_shape";--> statement-breakpoint
ALTER TABLE "model_execution_receipts" DROP CONSTRAINT "model_execution_receipts_task_check";--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD COLUMN "origin_shared_model_run_id" uuid;--> statement-breakpoint
ALTER TABLE "shared_living_memory_run_sources" ADD CONSTRAINT "shared_living_memory_run_sources_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."shared_living_memory_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_run_sources" ADD CONSTRAINT "shared_living_memory_run_sources_message_fk" FOREIGN KEY ("message_id","message_version") REFERENCES "public"."room_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_runs" ADD CONSTRAINT "shared_living_memory_runs_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_runs" ADD CONSTRAINT "shared_living_memory_runs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_runs" ADD CONSTRAINT "shared_living_memory_runs_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_runs" ADD CONSTRAINT "shared_living_memory_runs_actor_participant_fk" FOREIGN KEY ("relationship_id","actor_user_id") REFERENCES "public"."relationship_participants"("relationship_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_runs" ADD CONSTRAINT "shared_living_memory_runs_checkpoint_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id","checkpoint_message_id","checkpoint_message_version","checkpoint_message_sequence") REFERENCES "public"."room_messages"("fixture_namespace","case_id","room_id","id","version","message_sequence") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_candidates" ADD CONSTRAINT "shared_living_memory_candidates_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_candidates" ADD CONSTRAINT "shared_living_memory_candidates_resulting_item_id_living_memory_items_id_fk" FOREIGN KEY ("resulting_item_id") REFERENCES "public"."living_memory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_candidates" ADD CONSTRAINT "shared_living_memory_candidates_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."shared_living_memory_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_living_memory_run_sources_message_unique" ON "shared_living_memory_run_sources" USING btree ("run_id","message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_living_memory_runs_operation_unique" ON "shared_living_memory_runs" USING btree ("fixture_namespace","relationship_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_living_memory_runs_exact_origin_unique" ON "shared_living_memory_runs" USING btree ("fixture_namespace","id","relationship_id");--> statement-breakpoint
CREATE INDEX "shared_living_memory_runs_relationship_created_idx" ON "shared_living_memory_runs" USING btree ("fixture_namespace","relationship_id","created_at");--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD CONSTRAINT "living_memory_item_versions_origin_shared_model_run_id_shared_living_memory_runs_id_fk" FOREIGN KEY ("origin_shared_model_run_id") REFERENCES "public"."shared_living_memory_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD CONSTRAINT "living_memory_item_versions_shape" CHECK ("living_memory_item_versions"."version" > 0
        and char_length("living_memory_item_versions"."statement") between 1 and 1500
        and char_length("living_memory_item_versions"."support_implication") between 1 and 600
        and "living_memory_item_versions"."confidence_permille" between 0 and 1000
        and "living_memory_item_versions"."source_diversity" between 1 and 100
        and "living_memory_item_versions"."content_hash" ~ '^[a-f0-9]{64}$'
        and (
          ("living_memory_item_versions"."scope" = 'owner_private' and "living_memory_item_versions"."owner_user_id" is not null and "living_memory_item_versions"."subject_user_id" = "living_memory_item_versions"."owner_user_id" and "living_memory_item_versions"."relationship_id" is null)
          or ("living_memory_item_versions"."scope" = 'relationship' and "living_memory_item_versions"."owner_user_id" is null and "living_memory_item_versions"."relationship_id" is not null)
        )
        and (
          ("living_memory_item_versions"."version" = 1 and "living_memory_item_versions"."operation" = 'create')
          or ("living_memory_item_versions"."version" > 1 and "living_memory_item_versions"."operation" in ('correct', 'promote', 'reject', 'withdraw', 'invalidate', 'expire'))
        )
        and (
          ("living_memory_item_versions"."operation" in ('create', 'correct') and "living_memory_item_versions"."state" in ('active', 'provisional'))
          or ("living_memory_item_versions"."operation" = 'promote' and "living_memory_item_versions"."state" = 'active')
          or ("living_memory_item_versions"."operation" = 'reject' and "living_memory_item_versions"."state" = 'rejected')
          or ("living_memory_item_versions"."operation" = 'withdraw' and "living_memory_item_versions"."state" = 'withdrawn')
          or ("living_memory_item_versions"."operation" = 'invalidate' and "living_memory_item_versions"."state" = 'invalidated')
          or ("living_memory_item_versions"."operation" = 'expire' and "living_memory_item_versions"."state" = 'expired')
        )
        and (
          ("living_memory_item_versions"."version_origin_kind" = 'owner_direct' and "living_memory_item_versions"."created_by_user_id" is not null and "living_memory_item_versions"."origin_private_model_run_id" is null and "living_memory_item_versions"."origin_shared_model_run_id" is null)
          or ("living_memory_item_versions"."version_origin_kind" = 'private_model_extracted' and "living_memory_item_versions"."scope" = 'owner_private' and "living_memory_item_versions"."created_by_user_id" is null and "living_memory_item_versions"."origin_private_model_run_id" is not null and "living_memory_item_versions"."origin_shared_model_run_id" is null)
          or ("living_memory_item_versions"."version_origin_kind" = 'shared_model_extracted' and "living_memory_item_versions"."scope" = 'relationship' and "living_memory_item_versions"."created_by_user_id" is null and "living_memory_item_versions"."origin_private_model_run_id" is null and "living_memory_item_versions"."origin_shared_model_run_id" is not null)
        )
        and (
          "living_memory_item_versions"."expires_at" is null
          or "living_memory_item_versions"."operation" in ('reject', 'withdraw', 'invalidate', 'expire')
          or "living_memory_item_versions"."expires_at" > "living_memory_item_versions"."created_at"
        ));--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD CONSTRAINT "model_execution_receipts_task_check" CHECK ("model_execution_receipts"."task_id" in ('AI-PRI-REFLECT-001', 'AI-PRI-CONVERSE-001', 'AI-PRI-CAPSULE-001', 'AI-SHR-FRAME-001', 'AI-SHR-CONVERSE-001', 'AI-SHR-INTERVENE-001', 'AI-SHR-AGREEMENT-001', 'AI-SHR-ACTIVITY-001', 'AI-PRI-LEARNING-001', 'AI-PRI-MEMORY-001', 'AI-SHR-MEMORY-001'));