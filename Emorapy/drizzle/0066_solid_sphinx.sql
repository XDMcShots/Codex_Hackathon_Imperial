ALTER TABLE "room_messages" DROP CONSTRAINT "room_messages_source_time_shape";--> statement-breakpoint
ALTER TABLE "shared_ai_source_time_receipts" DROP CONSTRAINT "shared_ai_source_time_receipts_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_source_time_shape";--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_source_time_shape" CHECK (((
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
        )) is true);--> statement-breakpoint
ALTER TABLE "shared_ai_source_time_receipts" ADD CONSTRAINT "shared_ai_source_time_receipts_shape" CHECK ("shared_ai_source_time_receipts"."runtime_mode" in ('disabled', 'shadow', 'enforced')
        and "shared_ai_source_time_receipts"."selected_source_count" >= 0
        and "shared_ai_source_time_receipts"."omitted_source_count" >= 0
        and ("shared_ai_source_time_receipts"."compatibility_revision" is null or "shared_ai_source_time_receipts"."compatibility_revision" > 0)
        and ("shared_ai_source_time_receipts"."selector_revision" is null or "shared_ai_source_time_receipts"."selector_revision" = 'ctx004a.v1')
        and ("shared_ai_source_time_receipts"."source_set_digest" is null or "shared_ai_source_time_receipts"."source_set_digest" ~ '^[a-f0-9]{64}$')
        and (
          "shared_ai_source_time_receipts"."provider_handoff_allowed" = false
          or (
            "shared_ai_source_time_receipts"."provider_handoff_allowed" = true
            and "shared_ai_source_time_receipts"."runtime_mode" = 'enforced'
            and "shared_ai_source_time_receipts"."phase" = 'dispatch'
            and "shared_ai_source_time_receipts"."outcome" = 'allowed'
            and "shared_ai_source_time_receipts"."compatibility_revision" is not null
            and "shared_ai_source_time_receipts"."selector_revision" = 'ctx004a.v1'
            and "shared_ai_source_time_receipts"."source_set_digest" is not null
          )
        ));--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_source_time_shape" CHECK ((
          "ai_interventions"."source_time_compatibility_revision" is null
          and "ai_interventions"."source_time_selector_revision" is null
          and "ai_interventions"."source_time_source_set_digest" is null
        ) or (
          "ai_interventions"."source_time_compatibility_revision" is not null
          and "ai_interventions"."source_time_compatibility_revision" > 0
          and "ai_interventions"."source_time_selector_revision" is not null
          and "ai_interventions"."source_time_selector_revision" = 'ctx004a.v1'
          and "ai_interventions"."source_time_source_set_digest" is not null
          and "ai_interventions"."source_time_source_set_digest" ~ '^[a-f0-9]{64}$'
        ));