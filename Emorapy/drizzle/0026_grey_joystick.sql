ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_subject_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "agreement_unresolved_id" uuid;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_agreement_unresolved_id_agreement_unresolved_records_id_fk" FOREIGN KEY ("agreement_unresolved_id") REFERENCES "public"."agreement_unresolved_records"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_subject_check" CHECK ((
        "room_domain_events"."event_type" = 'room_message.saved'
        and "room_domain_events"."message_id" is not null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_charter.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is not null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_frame.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is not null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_source.invalidated'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is not null
        and "room_domain_events"."protocol_module_id" is null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_module.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is not null
        and "room_domain_events"."agreement_id" is null
        and "room_domain_events"."agreement_unresolved_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_agreement.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
        and (("room_domain_events"."agreement_id" is not null and "room_domain_events"."agreement_unresolved_id" is null)
          or ("room_domain_events"."agreement_id" is null and "room_domain_events"."agreement_unresolved_id" is not null))
      ));