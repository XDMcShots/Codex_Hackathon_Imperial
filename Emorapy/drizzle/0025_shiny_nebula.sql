ALTER TABLE "agreement_unresolved_records" DROP CONSTRAINT "agreement_unresolved_shape";--> statement-breakpoint
ALTER TABLE "agreements" DROP CONSTRAINT "agreements_version_shape";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_type_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_subject_check";--> statement-breakpoint
ALTER TABLE "agreements" ALTER COLUMN "latest_version" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "agreement_id" uuid;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_agreement_id_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."agreements"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_unresolved_records" ADD CONSTRAINT "agreement_unresolved_shape" CHECK (char_length("agreement_unresolved_records"."issue_text") between 1 and 1500
        and "agreement_unresolved_records"."source_frame_version" > 0
        and "agreement_unresolved_records"."source_manifest_hash" ~ '^[a-f0-9]{64}$'
        and (("agreement_unresolved_records"."agreement_version" is null and "agreement_unresolved_records"."resolution_kind" = 'skipped')
          or ("agreement_unresolved_records"."agreement_id" is not null and "agreement_unresolved_records"."agreement_version" is not null and "agreement_unresolved_records"."resolution_kind" in ('revision_requested', 'rejected'))));--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_version_shape" CHECK ("agreements"."latest_version" >= 0
        and ("agreements"."pending_version" is null or "agreements"."pending_version" between 1 and "agreements"."latest_version")
        and ("agreements"."active_version" is null or "agreements"."active_version" between 1 and "agreements"."latest_version")
        and ("agreements"."pending_version" is null or "agreements"."active_version" is null or "agreements"."pending_version" <> "agreements"."active_version"));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" in ('room_message.saved', 'room_charter.changed', 'room_shared_frame.changed', 'room_shared_source.invalidated', 'room_module.changed', 'room_agreement.changed'));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_subject_check" CHECK ((
        "room_domain_events"."event_type" = 'room_message.saved'
        and "room_domain_events"."message_id" is not null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_charter.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is not null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_frame.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is not null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_source.invalidated'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is not null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_module.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is not null
        and "room_domain_events"."agreement_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_agreement.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is not null
      ));