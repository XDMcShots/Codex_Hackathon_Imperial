ALTER TYPE "public"."decision_core_authority" ADD VALUE 'shared_ai_message_context';--> statement-breakpoint
ALTER TYPE "public"."decision_core_task" ADD VALUE 'AI-SHR-CONVERSE-001' BEFORE 'AI-SHR-INTERVENE-001';--> statement-breakpoint
CREATE TABLE "private_model_message_dependencies" (
	"run_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"message_version" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"content_hash" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_model_message_dependencies_run_id_ordinal_pk" PRIMARY KEY("run_id","ordinal"),
	CONSTRAINT "private_model_message_dependencies_shape" CHECK ("private_model_message_dependencies"."ordinal" >= 0
        and "private_model_message_dependencies"."message_version" > 0
        and "private_model_message_dependencies"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "model_execution_receipts" DROP CONSTRAINT "model_execution_receipts_task_check";--> statement-breakpoint
ALTER TABLE "room_messages" DROP CONSTRAINT "room_messages_author_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_authority_shape";--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" DROP CONSTRAINT "decision_core_manifest_items_subject_shape";--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ALTER COLUMN "source_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "facilitator_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "private_messages_id_version_unique" ON "private_messages" USING btree ("id","version");--> statement-breakpoint
ALTER TABLE "private_model_message_dependencies" ADD CONSTRAINT "private_model_message_dependencies_run_id_private_model_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."private_model_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_model_message_dependencies" ADD CONSTRAINT "private_model_message_dependencies_message_version_fk" FOREIGN KEY ("message_id","message_version") REFERENCES "public"."private_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_model_message_dependencies_message_unique" ON "private_model_message_dependencies" USING btree ("run_id","message_id","message_version");--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD CONSTRAINT "model_execution_receipts_task_check" CHECK ("model_execution_receipts"."task_id" in ('AI-PRI-REFLECT-001', 'AI-PRI-CONVERSE-001', 'AI-PRI-CAPSULE-001', 'AI-SHR-FRAME-001', 'AI-SHR-CONVERSE-001', 'AI-SHR-INTERVENE-001', 'AI-SHR-AGREEMENT-001', 'AI-SHR-ACTIVITY-001', 'AI-PRI-LEARNING-001'));--> statement-breakpoint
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
        and "room_messages"."facilitator_requested" = false
      ));--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_authority_shape" CHECK ("ai_interventions"."charter_version" > 0
        and (
          ("ai_interventions"."trigger_type"::text = 'direct_mention'
            and "ai_interventions"."task_id"::text in ('AI-SHR-CONVERSE-001', 'AI-SHR-INTERVENE-001')
            and "ai_interventions"."initiator_type" = 'participant'
            and "ai_interventions"."actor_user_id" is not null
            and "ai_interventions"."direct_mention_message_id" is not null
            and "ai_interventions"."trigger_candidate_key" is null
            and "ai_interventions"."boundary_message_id" is null
            and "ai_interventions"."boundary_room_version" is null
            and "ai_interventions"."boundary_eligible_at" is null)
          or ("ai_interventions"."trigger_type"::text in ('clarify_fact_perspective_boundary', 'offer_perspective_exchange')
            and "ai_interventions"."task_id"::text = 'AI-SHR-INTERVENE-001'
            and "ai_interventions"."initiator_type" = 'server_policy'
            and "ai_interventions"."actor_user_id" is null
            and "ai_interventions"."direct_mention_message_id" is null
            and "ai_interventions"."trigger_candidate_key" ~ '^[a-f0-9]{64}$'
            and "ai_interventions"."boundary_message_id" is not null
            and "ai_interventions"."boundary_room_version" > 0
            and "ai_interventions"."boundary_eligible_at" is not null)
        ));--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD CONSTRAINT "decision_core_manifest_items_subject_shape" CHECK ((
        "decision_core_manifest_items"."subject_type" = 'shared_claim'
        and "decision_core_manifest_items"."authority" = 'shared_perspective'
        and "decision_core_manifest_items"."source_user_id" is not null
        and "decision_core_manifest_items"."claim_id" is not null
        and "decision_core_manifest_items"."claim_version" is not null
        and "decision_core_manifest_items"."room_message_id" is null
      ) or (
        "decision_core_manifest_items"."subject_type" = 'room_message'
        and (("decision_core_manifest_items"."authority"::text = 'shared_human_message' and "decision_core_manifest_items"."source_user_id" is not null)
          or ("decision_core_manifest_items"."authority"::text = 'shared_ai_message_context' and "decision_core_manifest_items"."source_user_id" is null))
        and "decision_core_manifest_items"."claim_id" is null
        and "decision_core_manifest_items"."claim_version" is null
        and "decision_core_manifest_items"."room_message_id" is not null
      ));
