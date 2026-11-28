CREATE TYPE "public"."shared_claim_transition_action" AS ENUM('correct', 'withdraw');--> statement-breakpoint
ALTER TYPE "public"."ai_intervention_status" ADD VALUE 'invalidated' BEFORE 'withheld';--> statement-breakpoint
CREATE TABLE "shared_claim_transitions" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"source_user_id" uuid NOT NULL,
	"action" "shared_claim_transition_action" NOT NULL,
	"from_claim_version" bigint NOT NULL,
	"to_claim_version" bigint NOT NULL,
	"source_capsule_id" uuid NOT NULL,
	"from_source_capsule_version" bigint NOT NULL,
	"to_source_capsule_version" bigint NOT NULL,
	"room_version" bigint NOT NULL,
	"invalidated_frame_count" integer NOT NULL,
	"invalidated_intervention_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_claim_transitions_shape" CHECK ("shared_claim_transitions"."from_claim_version" > 0
        and "shared_claim_transitions"."to_claim_version" = "shared_claim_transitions"."from_claim_version" + 1
        and "shared_claim_transitions"."from_source_capsule_version" > 0
        and "shared_claim_transitions"."to_source_capsule_version" > 0
        and "shared_claim_transitions"."room_version" > 0
        and "shared_claim_transitions"."invalidated_frame_count" >= 0
        and "shared_claim_transitions"."invalidated_intervention_count" >= 0
        and (
          ("shared_claim_transitions"."action" = 'correct' and "shared_claim_transitions"."to_source_capsule_version" = "shared_claim_transitions"."from_source_capsule_version" + 1)
          or ("shared_claim_transitions"."action" = 'withdraw' and "shared_claim_transitions"."to_source_capsule_version" = "shared_claim_transitions"."from_source_capsule_version")
        ))
);
--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_result_shape";--> statement-breakpoint
ALTER TABLE "shared_frames" DROP CONSTRAINT "shared_frames_status_shape";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_type_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_subject_check";--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "invalidated_by_operation_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_intervention_dependencies" ADD COLUMN "invalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_intervention_dependencies" ADD COLUMN "invalidated_by_operation_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "invalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "invalidated_by_operation_id" uuid;--> statement-breakpoint
ALTER TABLE "shared_frame_dependencies" ADD COLUMN "invalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shared_frame_dependencies" ADD COLUMN "invalidated_by_operation_id" uuid;--> statement-breakpoint
ALTER TABLE "shared_frames" ADD COLUMN "invalidated_by_operation_id" uuid;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "invalidation_operation_id" uuid;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_claim_id_shared_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."shared_claims"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_source_capsule_id_context_capsules_id_fk" FOREIGN KEY ("source_capsule_id") REFERENCES "public"."context_capsules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_from_claim_version_fk" FOREIGN KEY ("claim_id","from_claim_version") REFERENCES "public"."shared_claim_versions"("claim_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_to_claim_version_fk" FOREIGN KEY ("claim_id","to_claim_version") REFERENCES "public"."shared_claim_versions"("claim_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_from_capsule_version_fk" FOREIGN KEY ("source_capsule_id","from_source_capsule_version") REFERENCES "public"."context_capsule_versions"("capsule_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_claim_transitions" ADD CONSTRAINT "shared_claim_transitions_to_capsule_version_fk" FOREIGN KEY ("source_capsule_id","to_source_capsule_version") REFERENCES "public"."context_capsule_versions"("capsule_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_claim_transitions_source_version_unique" ON "shared_claim_transitions" USING btree ("fixture_namespace","claim_id","from_claim_version");--> statement-breakpoint
CREATE INDEX "shared_claim_transitions_case_idx" ON "shared_claim_transitions" USING btree ("fixture_namespace","case_id","created_at");--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_invalidated_by_operation_id_operation_receipts_id_fk" FOREIGN KEY ("invalidated_by_operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_intervention_dependencies" ADD CONSTRAINT "ai_intervention_dependencies_invalidated_by_operation_id_operation_receipts_id_fk" FOREIGN KEY ("invalidated_by_operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_invalidated_by_operation_id_operation_receipts_id_fk" FOREIGN KEY ("invalidated_by_operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_dependencies" ADD CONSTRAINT "shared_frame_dependencies_invalidated_by_operation_id_operation_receipts_id_fk" FOREIGN KEY ("invalidated_by_operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frames" ADD CONSTRAINT "shared_frames_invalidated_by_operation_id_operation_receipts_id_fk" FOREIGN KEY ("invalidated_by_operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_invalidation_operation_id_operation_receipts_id_fk" FOREIGN KEY ("invalidation_operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_invalidation_shape" CHECK (("room_messages"."invalidated_at" is null and "room_messages"."invalidated_by_operation_id" is null)
        or ("room_messages"."author_type" = 'shared_facilitator' and "room_messages"."invalidated_at" is not null and "room_messages"."invalidated_by_operation_id" is not null));--> statement-breakpoint
ALTER TABLE "ai_intervention_dependencies" ADD CONSTRAINT "ai_intervention_dependencies_invalidation_shape" CHECK (("ai_intervention_dependencies"."invalidated_at" is null and "ai_intervention_dependencies"."invalidated_by_operation_id" is null)
        or ("ai_intervention_dependencies"."invalidated_at" is not null and "ai_intervention_dependencies"."invalidated_by_operation_id" is not null));--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_result_shape" CHECK (("ai_interventions"."status"::text = 'pending'
          and "ai_interventions"."output" is null
          and "ai_interventions"."failure_kind" is null
          and "ai_interventions"."returned_model" is null
          and "ai_interventions"."latency_ms" is null
          and "ai_interventions"."display_message_id" is null
          and "ai_interventions"."completed_at" is null
          and "ai_interventions"."invalidated_at" is null
          and "ai_interventions"."invalidated_by_operation_id" is null)
        or ("ai_interventions"."status"::text = 'displayed'
          and "ai_interventions"."output" is not null
          and "ai_interventions"."failure_kind" is null
          and "ai_interventions"."returned_model" is not null
          and "ai_interventions"."latency_ms" is not null
          and "ai_interventions"."display_message_id" is not null
          and "ai_interventions"."completed_at" is not null
          and "ai_interventions"."invalidated_at" is null
          and "ai_interventions"."invalidated_by_operation_id" is null)
        or ("ai_interventions"."status"::text = 'invalidated'
          and "ai_interventions"."output" is not null
          and "ai_interventions"."failure_kind" is null
          and "ai_interventions"."returned_model" is not null
          and "ai_interventions"."latency_ms" is not null
          and "ai_interventions"."display_message_id" is not null
          and "ai_interventions"."completed_at" is not null
          and "ai_interventions"."invalidated_at" is not null
          and "ai_interventions"."invalidated_by_operation_id" is not null)
        or ("ai_interventions"."status"::text = 'withheld'
          and "ai_interventions"."output" is null
          and "ai_interventions"."failure_kind" is not null
          and "ai_interventions"."returned_model" is null
          and "ai_interventions"."latency_ms" is null
          and "ai_interventions"."display_message_id" is null
          and "ai_interventions"."completed_at" is not null
          and "ai_interventions"."invalidated_at" is null
          and "ai_interventions"."invalidated_by_operation_id" is null));--> statement-breakpoint
ALTER TABLE "shared_frame_dependencies" ADD CONSTRAINT "shared_frame_dependencies_invalidation_shape" CHECK (("shared_frame_dependencies"."invalidated_at" is null and "shared_frame_dependencies"."invalidated_by_operation_id" is null)
        or ("shared_frame_dependencies"."invalidated_at" is not null and "shared_frame_dependencies"."invalidated_by_operation_id" is not null));--> statement-breakpoint
ALTER TABLE "shared_frames" ADD CONSTRAINT "shared_frames_status_shape" CHECK (("shared_frames"."status" = 'current' and "shared_frames"."invalidated_at" is null and "shared_frames"."invalidated_by_operation_id" is null)
        or ("shared_frames"."status" = 'invalidated' and "shared_frames"."invalidated_at" is not null and "shared_frames"."invalidated_by_operation_id" is not null));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" in ('room_message.saved', 'room_charter.changed', 'room_shared_frame.changed', 'room_shared_source.invalidated'));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_subject_check" CHECK ((
        "room_domain_events"."event_type" = 'room_message.saved'
        and "room_domain_events"."message_id" is not null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_charter.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is not null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_frame.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is not null
        and "room_domain_events"."invalidation_operation_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_source.invalidated'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is not null
      ));
