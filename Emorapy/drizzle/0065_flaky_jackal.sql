ALTER TABLE "room_messages" DROP CONSTRAINT "room_messages_source_time_shape";--> statement-breakpoint
ALTER TABLE "shared_ai_source_time_controls" DROP CONSTRAINT "shared_ai_source_time_controls_activation_shape";--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_decisions" DROP CONSTRAINT "room_message_retrospective_grant_decisions_grant_id_room_message_retrospective_grants_id_fk";
--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_sources" DROP CONSTRAINT "room_message_retrospective_grant_sources_grant_id_room_message_retrospective_grants_id_fk";
--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_sources" DROP CONSTRAINT "room_message_retrospective_grant_sources_message_id_room_messages_id_fk";
--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grants" DROP CONSTRAINT "room_message_retrospective_grants_room_id_relationship_rooms_id_fk";
--> statement-breakpoint
CREATE UNIQUE INDEX "room_message_retrospective_grants_id_version_unique" ON "room_message_retrospective_grants" USING btree ("id","version");--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_decisions" ADD CONSTRAINT "room_message_retrospective_grant_decisions_grant_version_fk" FOREIGN KEY ("grant_id","grant_version") REFERENCES "public"."room_message_retrospective_grants"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_sources" ADD CONSTRAINT "room_message_retrospective_grant_sources_grant_version_fk" FOREIGN KEY ("grant_id","grant_version") REFERENCES "public"."room_message_retrospective_grants"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_sources" ADD CONSTRAINT "room_message_retrospective_grant_sources_message_version_fk" FOREIGN KEY ("message_id","message_version") REFERENCES "public"."room_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grants" ADD CONSTRAINT "room_message_retrospective_grants_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_source_time_shape" CHECK ((
          "room_messages"."charter_version_at_creation" is null
          and "room_messages"."creation_shared_ai_use_class" is not null
          and "room_messages"."creation_shared_ai_use_class" = 'legacy_unknown'
          and "room_messages"."source_author_future_use_version" is not null
          and "room_messages"."source_author_future_use_version" = 0
          and "room_messages"."source_author_future_use_state" is not null
          and "room_messages"."source_author_future_use_state" = 'legacy_unknown'
          and "room_messages"."retrospective_grant_id" is null
          and "room_messages"."retrospective_grant_version" is null
          and "room_messages"."future_shared_ai_use_status" is not null
          and "room_messages"."future_shared_ai_use_status" = 'legacy_unknown'
          and "room_messages"."source_time_compatibility_revision" is not null
          and "room_messages"."source_time_compatibility_revision" = 0
          and "room_messages"."producing_model_compatibility_digest" is null
          and "room_messages"."source_time_migration_provenance" is not null
          and "room_messages"."source_time_migration_provenance" in ('legacy_backfill', 'legacy_writer')
          and "room_messages"."source_time_migrated_at" is not null
        ) or (
          "room_messages"."charter_version_at_creation" is not null
          and "room_messages"."charter_version_at_creation" > 0
          and "room_messages"."creation_shared_ai_use_class" is not null
          and "room_messages"."creation_shared_ai_use_class" in ('ordinary_allowed', 'ordinary_prohibited')
          and "room_messages"."source_author_future_use_version" is not null
          and "room_messages"."source_author_future_use_version" > 0
          and "room_messages"."source_author_future_use_state" is not null
          and "room_messages"."source_author_future_use_state" in ('eligible', 'withdrawn', 'deleted_or_ineligible')
          and "room_messages"."future_shared_ai_use_status" is not null
          and "room_messages"."source_time_compatibility_revision" is not null
          and "room_messages"."source_time_compatibility_revision" > 0
          and "room_messages"."source_time_migration_provenance" is not null
          and "room_messages"."source_time_migration_provenance" = 'new_write'
          and "room_messages"."source_time_migrated_at" is not null
          and (
            ("room_messages"."author_type" = 'human' and "room_messages"."producing_model_compatibility_digest" is null)
            or ("room_messages"."author_type" = 'shared_facilitator'
              and "room_messages"."producing_model_compatibility_digest" is not null
              and "room_messages"."producing_model_compatibility_digest" ~ '^[a-f0-9]{64}$')
          )
          and (
            ("room_messages"."source_author_future_use_state" <> 'eligible'
              and "room_messages"."future_shared_ai_use_status" = 'prohibited'
              and "room_messages"."retrospective_grant_id" is null
              and "room_messages"."retrospective_grant_version" is null)
            or ("room_messages"."source_author_future_use_state" = 'eligible'
              and "room_messages"."creation_shared_ai_use_class" = 'ordinary_allowed'
              and "room_messages"."future_shared_ai_use_status" = 'eligible'
              and "room_messages"."retrospective_grant_id" is null
              and "room_messages"."retrospective_grant_version" is null)
            or ("room_messages"."source_author_future_use_state" = 'eligible'
              and "room_messages"."creation_shared_ai_use_class" = 'ordinary_prohibited'
              and "room_messages"."future_shared_ai_use_status" = 'prohibited'
              and "room_messages"."retrospective_grant_id" is null
              and "room_messages"."retrospective_grant_version" is null)
            or ("room_messages"."source_author_future_use_state" = 'eligible'
              and "room_messages"."creation_shared_ai_use_class" = 'ordinary_prohibited'
              and "room_messages"."future_shared_ai_use_status" = 'eligible'
              and "room_messages"."retrospective_grant_id" is not null
              and "room_messages"."retrospective_grant_version" > 0)
          )
        ));--> statement-breakpoint
ALTER TABLE "shared_ai_source_time_controls" ADD CONSTRAINT "shared_ai_source_time_controls_activation_shape" CHECK (("shared_ai_source_time_controls"."execution_state" = 'disabled' and "shared_ai_source_time_controls"."activated_at" is null)
        or ("shared_ai_source_time_controls"."execution_state" = 'enforced' and "shared_ai_source_time_controls"."activated_at" is not null));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ai_interventions_guard_source_time_authority"() RETURNS trigger AS $$
BEGIN
  IF OLD."source_time_compatibility_revision" IS NOT NULL
    AND (
      NEW."source_time_compatibility_revision" IS DISTINCT FROM OLD."source_time_compatibility_revision"
      OR NEW."source_time_selector_revision" IS DISTINCT FROM OLD."source_time_selector_revision"
      OR NEW."source_time_source_set_digest" IS DISTINCT FROM OLD."source_time_source_set_digest"
    ) THEN
    RAISE EXCEPTION 'ctx004a_write_fence: AI intervention source-time authority is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "ai_interventions_guard_source_time_authority"
BEFORE UPDATE OF
  "source_time_compatibility_revision",
  "source_time_selector_revision",
  "source_time_source_set_digest"
ON "ai_interventions"
FOR EACH ROW
EXECUTE FUNCTION "ai_interventions_guard_source_time_authority"();
