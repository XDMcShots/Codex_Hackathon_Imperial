ALTER TYPE "public"."shared_memory_decision" ADD VALUE 'dispute' BEFORE 'dispute_and_store';--> statement-breakpoint
CREATE TABLE "decision_core_memory_manifest_items" (
	"manifest_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"source_id" text NOT NULL,
	"source_version" bigint NOT NULL,
	"source_user_id" uuid NOT NULL,
	"memory_item_id" uuid NOT NULL,
	"memory_item_version" bigint NOT NULL,
	"authority" "shared_memory_authority" NOT NULL,
	"content_hash" text NOT NULL,
	CONSTRAINT "decision_core_memory_manifest_items_manifest_id_ordinal_pk" PRIMARY KEY("manifest_id","ordinal"),
	CONSTRAINT "decision_core_memory_items_shape" CHECK ("decision_core_memory_manifest_items"."ordinal" >= 0
        and "decision_core_memory_manifest_items"."source_version" > 0
        and "decision_core_memory_manifest_items"."memory_item_version" = "decision_core_memory_manifest_items"."source_version"
        and "decision_core_memory_manifest_items"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "shared_frame_memory_dependencies" (
	"frame_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"item_version" bigint NOT NULL,
	"invalidated_at" timestamp with time zone,
	"invalidated_by_operation_id" uuid,
	CONSTRAINT "shared_frame_memory_dependencies_frame_id_ordinal_pk" PRIMARY KEY("frame_id","ordinal"),
	CONSTRAINT "shared_frame_memory_dependencies_shape" CHECK ("shared_frame_memory_dependencies"."ordinal" >= 0
        and "shared_frame_memory_dependencies"."item_version" > 0
        and (("shared_frame_memory_dependencies"."invalidated_at" is null and "shared_frame_memory_dependencies"."invalidated_by_operation_id" is null)
          or ("shared_frame_memory_dependencies"."invalidated_at" is not null and "shared_frame_memory_dependencies"."invalidated_by_operation_id" is not null)))
);
--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_type_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_subject_check";--> statement-breakpoint
ALTER TABLE "decision_core_memory_manifest_items" ADD CONSTRAINT "decision_core_memory_manifest_items_manifest_id_decision_core_manifests_id_fk" FOREIGN KEY ("manifest_id") REFERENCES "public"."decision_core_manifests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_core_memory_manifest_items" ADD CONSTRAINT "decision_core_memory_manifest_items_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_core_memory_manifest_items" ADD CONSTRAINT "decision_core_memory_items_item_version_fk" FOREIGN KEY ("memory_item_id","memory_item_version") REFERENCES "public"."shared_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_memory_dependencies" ADD CONSTRAINT "shared_frame_memory_dependencies_frame_id_shared_frames_id_fk" FOREIGN KEY ("frame_id") REFERENCES "public"."shared_frames"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_memory_dependencies" ADD CONSTRAINT "shared_frame_memory_dependencies_invalidated_by_operation_id_operation_receipts_id_fk" FOREIGN KEY ("invalidated_by_operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_frame_memory_dependencies" ADD CONSTRAINT "shared_frame_memory_dependencies_item_version_fk" FOREIGN KEY ("item_id","item_version") REFERENCES "public"."shared_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "decision_core_memory_items_source_unique" ON "decision_core_memory_manifest_items" USING btree ("manifest_id","source_id");--> statement-breakpoint
CREATE INDEX "shared_frame_memory_dependencies_item_idx" ON "shared_frame_memory_dependencies" USING btree ("item_id","item_version");--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" in ('room_message.saved', 'room_charter.changed', 'room_shared_frame.changed', 'room_shared_source.invalidated', 'room_shared_memory.changed', 'room_module.changed', 'room_agreement.changed', 'room_activity.changed'));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_subject_check" CHECK ((
        "room_domain_events"."event_type" = 'room_message.saved'
        and "room_domain_events"."message_id" is not null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_charter.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is not null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_frame.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is not null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_source.invalidated'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is not null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_memory.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is not null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_module.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is not null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_agreement.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and (("room_domain_events"."agreement_id" is not null and "room_domain_events"."agreement_unresolved_id" is null)
          or ("room_domain_events"."agreement_id" is null and "room_domain_events"."agreement_unresolved_id" is not null))
        and "room_domain_events"."activity_round_id" is null
        and "room_domain_events"."repair_plan_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_activity.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
        and "room_domain_events"."activity_round_id" is not null
      ));