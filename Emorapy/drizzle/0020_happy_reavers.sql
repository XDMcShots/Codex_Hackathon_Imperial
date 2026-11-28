CREATE TYPE "public"."room_message_author_type" AS ENUM('human', 'shared_facilitator');--> statement-breakpoint
CREATE TYPE "public"."ai_intervention_status" AS ENUM('pending', 'displayed', 'withheld');--> statement-breakpoint
CREATE TYPE "public"."ai_intervention_trigger_type" AS ENUM('direct_mention');--> statement-breakpoint
CREATE TYPE "public"."decision_core_subject_type" AS ENUM('shared_claim', 'room_message');--> statement-breakpoint
ALTER TYPE "public"."decision_core_authority" ADD VALUE 'shared_human_message';--> statement-breakpoint
ALTER TYPE "public"."decision_core_task" ADD VALUE 'AI-SHR-INTERVENE-001';--> statement-breakpoint
CREATE TABLE "ai_intervention_dependencies" (
	"intervention_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"claim_id" uuid NOT NULL,
	"claim_version" bigint NOT NULL,
	CONSTRAINT "ai_intervention_dependencies_intervention_id_ordinal_pk" PRIMARY KEY("intervention_id","ordinal"),
	CONSTRAINT "ai_intervention_dependencies_positive" CHECK ("ai_intervention_dependencies"."ordinal" >= 0 and "ai_intervention_dependencies"."claim_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "ai_interventions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"direct_mention_message_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"trigger_type" "ai_intervention_trigger_type" NOT NULL,
	"charter_version_id" uuid NOT NULL,
	"charter_version" bigint NOT NULL,
	"manifest_id" uuid NOT NULL,
	"task_id" "decision_core_task" NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"output" jsonb,
	"status" "ai_intervention_status" NOT NULL,
	"failure_kind" text,
	"returned_model" text,
	"latency_ms" bigint,
	"display_message_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "ai_interventions_key_length" CHECK (char_length("ai_interventions"."idempotency_key") between 8 and 128),
	CONSTRAINT "ai_interventions_fingerprint_shape" CHECK ("ai_interventions"."request_fingerprint" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "ai_interventions_authority_shape" CHECK ("ai_interventions"."task_id"::text = 'AI-SHR-INTERVENE-001'
        and "ai_interventions"."trigger_type" = 'direct_mention'
        and "ai_interventions"."charter_version" > 0),
	CONSTRAINT "ai_interventions_result_shape" CHECK (("ai_interventions"."status" = 'pending'
          and "ai_interventions"."output" is null
          and "ai_interventions"."failure_kind" is null
          and "ai_interventions"."returned_model" is null
          and "ai_interventions"."latency_ms" is null
          and "ai_interventions"."display_message_id" is null
          and "ai_interventions"."completed_at" is null)
        or ("ai_interventions"."status" = 'displayed'
          and "ai_interventions"."output" is not null
          and "ai_interventions"."failure_kind" is null
          and "ai_interventions"."returned_model" is not null
          and "ai_interventions"."latency_ms" is not null
          and "ai_interventions"."display_message_id" is not null
          and "ai_interventions"."completed_at" is not null)
        or ("ai_interventions"."status" = 'withheld'
          and "ai_interventions"."output" is null
          and "ai_interventions"."failure_kind" is not null
          and "ai_interventions"."returned_model" is null
          and "ai_interventions"."latency_ms" is null
          and "ai_interventions"."display_message_id" is null
          and "ai_interventions"."completed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "room_messages" DROP CONSTRAINT "room_messages_human_type";--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" DROP CONSTRAINT "decision_core_manifest_items_positive";--> statement-breakpoint
ALTER TABLE "room_messages" ALTER COLUMN "author_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "room_messages" ALTER COLUMN "client_message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ALTER COLUMN "claim_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ALTER COLUMN "claim_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "author_type" "room_message_author_type" DEFAULT 'human' NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD COLUMN "subject_type" "decision_core_subject_type" DEFAULT 'shared_claim' NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD COLUMN "room_message_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_intervention_dependencies" ADD CONSTRAINT "ai_intervention_dependencies_intervention_id_ai_interventions_id_fk" FOREIGN KEY ("intervention_id") REFERENCES "public"."ai_interventions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_intervention_dependencies" ADD CONSTRAINT "ai_intervention_dependencies_claim_version_fk" FOREIGN KEY ("claim_id","claim_version") REFERENCES "public"."shared_claim_versions"("claim_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_direct_mention_message_id_room_messages_id_fk" FOREIGN KEY ("direct_mention_message_id") REFERENCES "public"."room_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_charter_version_id_room_charter_versions_id_fk" FOREIGN KEY ("charter_version_id") REFERENCES "public"."room_charter_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_manifest_id_decision_core_manifests_id_fk" FOREIGN KEY ("manifest_id") REFERENCES "public"."decision_core_manifests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_display_message_id_room_messages_id_fk" FOREIGN KEY ("display_message_id") REFERENCES "public"."room_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_intervention_dependencies_claim_unique" ON "ai_intervention_dependencies" USING btree ("intervention_id","claim_id","claim_version");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_interventions_idempotency_unique" ON "ai_interventions" USING btree ("fixture_namespace","actor_user_id","case_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_interventions_direct_message_unique" ON "ai_interventions" USING btree ("fixture_namespace","case_id","direct_mention_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_interventions_display_message_unique" ON "ai_interventions" USING btree ("fixture_namespace","display_message_id");--> statement-breakpoint
CREATE INDEX "ai_interventions_case_idx" ON "ai_interventions" USING btree ("fixture_namespace","case_id","created_at");--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD CONSTRAINT "decision_core_manifest_items_room_message_id_room_messages_id_fk" FOREIGN KEY ("room_message_id") REFERENCES "public"."room_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_author_shape" CHECK ((
        "room_messages"."author_type" = 'human'
        and "room_messages"."author_user_id" is not null
        and "room_messages"."message_type" = 'human'
        and "room_messages"."client_message_id" is not null
      ) or (
        "room_messages"."author_type" = 'shared_facilitator'
        and "room_messages"."author_user_id" is null
        and "room_messages"."message_type" = 'facilitator_intervention'
        and "room_messages"."client_message_id" is null
      ));--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD CONSTRAINT "decision_core_manifest_items_subject_shape" CHECK ((
        "decision_core_manifest_items"."subject_type" = 'shared_claim'
        and "decision_core_manifest_items"."authority" = 'shared_perspective'
        and "decision_core_manifest_items"."claim_id" is not null
        and "decision_core_manifest_items"."claim_version" is not null
        and "decision_core_manifest_items"."room_message_id" is null
      ) or (
        "decision_core_manifest_items"."subject_type" = 'room_message'
        and "decision_core_manifest_items"."authority"::text = 'shared_human_message'
        and "decision_core_manifest_items"."claim_id" is null
        and "decision_core_manifest_items"."claim_version" is null
        and "decision_core_manifest_items"."room_message_id" is not null
      ));--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD CONSTRAINT "decision_core_manifest_items_positive" CHECK ("decision_core_manifest_items"."ordinal" >= 0 and "decision_core_manifest_items"."source_version" > 0 and ("decision_core_manifest_items"."claim_version" is null or "decision_core_manifest_items"."claim_version" > 0));--> statement-breakpoint
ALTER TABLE "shared_frame_runs" ADD CONSTRAINT "shared_frame_runs_task_shape" CHECK ("shared_frame_runs"."task_id" = 'AI-SHR-FRAME-001');
