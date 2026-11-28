ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_type_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_subject_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "shared_frame_id" uuid;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" in ('room_message.saved', 'room_charter.changed', 'room_shared_frame.changed'));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_subject_check" CHECK ((
        "room_domain_events"."event_type" = 'room_message.saved'
        and "room_domain_events"."message_id" is not null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_charter.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is not null
        and "room_domain_events"."shared_frame_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_frame.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is not null
      ));