CREATE TYPE "public"."decision_core_initiator_type" AS ENUM('participant', 'server_policy');--> statement-breakpoint
ALTER TYPE "public"."ai_intervention_trigger_type" ADD VALUE 'clarify_fact_perspective_boundary';--> statement-breakpoint
ALTER TYPE "public"."ai_intervention_trigger_type" ADD VALUE 'offer_perspective_exchange';--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_authority_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" ALTER COLUMN "actor_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_interventions" ALTER COLUMN "direct_mention_message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_core_manifests" ALTER COLUMN "created_by_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "initiator_type" "decision_core_initiator_type" DEFAULT 'participant' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "trigger_candidate_key" text;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "boundary_message_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "boundary_room_version" bigint;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "boundary_eligible_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "decision_core_manifests" ADD COLUMN "initiator_type" "decision_core_initiator_type" DEFAULT 'participant' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_boundary_message_id_room_messages_id_fk" FOREIGN KEY ("boundary_message_id") REFERENCES "public"."room_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_interventions_trigger_candidate_unique" ON "ai_interventions" USING btree ("fixture_namespace","case_id","trigger_candidate_key") WHERE "ai_interventions"."trigger_candidate_key" is not null;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_authority_shape" CHECK ("ai_interventions"."task_id"::text = 'AI-SHR-INTERVENE-001'
        and "ai_interventions"."charter_version" > 0
        and (
          ("ai_interventions"."trigger_type"::text = 'direct_mention'
            and "ai_interventions"."initiator_type" = 'participant'
            and "ai_interventions"."actor_user_id" is not null
            and "ai_interventions"."direct_mention_message_id" is not null
            and "ai_interventions"."trigger_candidate_key" is null
            and "ai_interventions"."boundary_message_id" is null
            and "ai_interventions"."boundary_room_version" is null
            and "ai_interventions"."boundary_eligible_at" is null)
          or ("ai_interventions"."trigger_type"::text in ('clarify_fact_perspective_boundary', 'offer_perspective_exchange')
            and "ai_interventions"."initiator_type" = 'server_policy'
            and "ai_interventions"."actor_user_id" is null
            and "ai_interventions"."direct_mention_message_id" is null
            and "ai_interventions"."trigger_candidate_key" ~ '^[a-f0-9]{64}$'
            and "ai_interventions"."boundary_message_id" is not null
            and "ai_interventions"."boundary_room_version" > 0
            and "ai_interventions"."boundary_eligible_at" is not null)
        ));--> statement-breakpoint
ALTER TABLE "decision_core_manifests" ADD CONSTRAINT "decision_core_manifests_initiator_shape" CHECK (("decision_core_manifests"."initiator_type" = 'participant' and "decision_core_manifests"."created_by_user_id" is not null)
        or ("decision_core_manifests"."initiator_type" = 'server_policy' and "decision_core_manifests"."created_by_user_id" is null and "decision_core_manifests"."task_id"::text = 'AI-SHR-INTERVENE-001' and "decision_core_manifests"."charter_mode" = 'guide'));
