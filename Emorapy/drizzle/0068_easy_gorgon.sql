ALTER TABLE "shared_ai_source_time_receipts" DROP CONSTRAINT "shared_ai_source_time_receipts_shape";--> statement-breakpoint
ALTER TABLE "shared_ai_source_time_receipts" ADD CONSTRAINT "shared_ai_source_time_receipts_shape" CHECK (((
        "shared_ai_source_time_receipts"."runtime_mode" in ('disabled', 'shadow', 'enforced')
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
        )
      )) is true);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_messages_guard_source_time_immutability"() RETURNS trigger AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."case_id" IS DISTINCT FROM OLD."case_id"
    OR NEW."room_id" IS DISTINCT FROM OLD."room_id"
    OR NEW."author_type" IS DISTINCT FROM OLD."author_type"
    OR NEW."author_user_id" IS DISTINCT FROM OLD."author_user_id"
    OR NEW."message_type" IS DISTINCT FROM OLD."message_type"
    OR NEW."display_content" IS DISTINCT FROM OLD."display_content"
    OR NEW."client_message_id" IS DISTINCT FROM OLD."client_message_id"
    OR NEW."facilitator_requested" IS DISTINCT FROM OLD."facilitator_requested"
    OR NEW."message_sequence" IS DISTINCT FROM OLD."message_sequence"
    OR NEW."room_version" IS DISTINCT FROM OLD."room_version"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
    OR NEW."version" IS DISTINCT FROM OLD."version"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
    OR NEW."charter_version_at_creation" IS DISTINCT FROM OLD."charter_version_at_creation"
    OR NEW."creation_shared_ai_use_class" IS DISTINCT FROM OLD."creation_shared_ai_use_class"
    OR NEW."source_time_compatibility_revision" IS DISTINCT FROM OLD."source_time_compatibility_revision"
    OR NEW."producing_model_compatibility_digest" IS DISTINCT FROM OLD."producing_model_compatibility_digest"
    OR NEW."source_time_migration_provenance" IS DISTINCT FROM OLD."source_time_migration_provenance"
    OR NEW."source_time_migrated_at" IS DISTINCT FROM OLD."source_time_migrated_at"
  THEN
    RAISE EXCEPTION 'ctx004a_write_fence: Room message source-time snapshot is immutable';
  END IF;

  IF NEW."source_author_future_use_version" IS DISTINCT FROM OLD."source_author_future_use_version"
    OR NEW."source_author_future_use_state" IS DISTINCT FROM OLD."source_author_future_use_state"
    OR NEW."retrospective_grant_id" IS DISTINCT FROM OLD."retrospective_grant_id"
    OR NEW."retrospective_grant_version" IS DISTINCT FROM OLD."retrospective_grant_version"
    OR NEW."future_shared_ai_use_status" IS DISTINCT FROM OLD."future_shared_ai_use_status"
  THEN
    IF OLD."source_author_future_use_state" = 'eligible'
      AND NEW."source_author_future_use_state" = 'eligible'
      AND NEW."source_author_future_use_version" = OLD."source_author_future_use_version" THEN
      NULL;
    ELSIF OLD."source_author_future_use_state" = 'eligible'
      AND NEW."source_author_future_use_state" IN ('withdrawn', 'deleted_or_ineligible')
      AND NEW."source_author_future_use_version" = OLD."source_author_future_use_version" + 1
      AND NEW."retrospective_grant_id" IS NULL
      AND NEW."retrospective_grant_version" IS NULL
      AND NEW."future_shared_ai_use_status" = 'prohibited' THEN
      NULL;
    ELSIF OLD."source_author_future_use_state" = 'withdrawn'
      AND NEW."source_author_future_use_state" = 'deleted_or_ineligible'
      AND NEW."source_author_future_use_version" = OLD."source_author_future_use_version" + 1
      AND NEW."retrospective_grant_id" IS NULL
      AND NEW."retrospective_grant_version" IS NULL
      AND NEW."future_shared_ai_use_status" = 'prohibited' THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'ctx004a_write_fence: Room message future-use transition is invalid';
    END IF;
  END IF;

  IF NEW."retrospective_grant_id" IS NOT NULL THEN
    PERFORM 1
    FROM "room_message_retrospective_grant_sources" AS source
    JOIN "room_message_retrospective_grants" AS grant_record
      ON grant_record."id" = source."grant_id"
      AND grant_record."version" = source."grant_version"
    WHERE source."grant_id" = NEW."retrospective_grant_id"
      AND source."grant_version" = NEW."retrospective_grant_version"
      AND source."message_id" = NEW."id"
      AND source."message_version" = NEW."version"
      AND source."message_sequence" = NEW."message_sequence"
      AND source."source_user_id" = NEW."author_user_id"
      AND source."source_author_future_use_version" = NEW."source_author_future_use_version"
      AND grant_record."fixture_namespace" = NEW."fixture_namespace"
      AND grant_record."case_id" = NEW."case_id"
      AND grant_record."room_id" = NEW."room_id"
      AND NEW."message_sequence" BETWEEN grant_record."from_sequence" AND grant_record."through_sequence"
      AND grant_record."status" = 'effective';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ctx004a_write_fence: Room message retrospective grant source is mismatched';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "room_messages_guard_source_time_immutability"
BEFORE UPDATE OF
  "id",
  "case_id",
  "room_id",
  "author_type",
  "author_user_id",
  "message_type",
  "display_content",
  "client_message_id",
  "facilitator_requested",
  "message_sequence",
  "room_version",
  "created_at",
  "version",
  "fixture_namespace",
  "charter_version_at_creation",
  "creation_shared_ai_use_class",
  "source_author_future_use_version",
  "source_author_future_use_state",
  "retrospective_grant_id",
  "retrospective_grant_version",
  "future_shared_ai_use_status",
  "source_time_compatibility_revision",
  "producing_model_compatibility_digest",
  "source_time_migration_provenance",
  "source_time_migrated_at"
ON "room_messages"
FOR EACH ROW
EXECUTE FUNCTION "room_messages_guard_source_time_immutability"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_message_retrospective_grant_sources_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant sources are append-only';
  END IF;

  PERFORM 1
  FROM "room_message_retrospective_grants" AS grant_record
  JOIN "room_messages" AS message
    ON message."id" = NEW."message_id"
    AND message."version" = NEW."message_version"
  WHERE grant_record."id" = NEW."grant_id"
    AND grant_record."version" = NEW."grant_version"
    AND grant_record."status" = 'pending'
    AND grant_record."fixture_namespace" = message."fixture_namespace"
    AND grant_record."case_id" = message."case_id"
    AND grant_record."room_id" = message."room_id"
    AND NEW."message_sequence" = message."message_sequence"
    AND NEW."message_sequence" BETWEEN grant_record."from_sequence" AND grant_record."through_sequence"
    AND NEW."source_user_id" = message."author_user_id"
    AND NEW."source_author_future_use_version" = message."source_author_future_use_version"
    AND message."author_type" = 'human'
    AND message."creation_shared_ai_use_class" = 'ordinary_prohibited'
    AND message."source_author_future_use_state" = 'eligible'
    AND message."future_shared_ai_use_status" = 'prohibited'
    AND message."retrospective_grant_id" IS NULL
    AND message."retrospective_grant_version" IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant source scope is mismatched';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "room_message_retrospective_grant_sources_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON "room_message_retrospective_grant_sources"
FOR EACH ROW
EXECUTE FUNCTION "room_message_retrospective_grant_sources_guard"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_message_retrospective_grants_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grants are non-deletable';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."case_id" IS DISTINCT FROM OLD."case_id"
    OR NEW."room_id" IS DISTINCT FROM OLD."room_id"
    OR NEW."version" IS DISTINCT FROM OLD."version"
    OR NEW."purpose" IS DISTINCT FROM OLD."purpose"
    OR NEW."from_sequence" IS DISTINCT FROM OLD."from_sequence"
    OR NEW."through_sequence" IS DISTINCT FROM OLD."through_sequence"
    OR NEW."source_set_digest" IS DISTINCT FROM OLD."source_set_digest"
    OR NEW."source_count" IS DISTINCT FROM OLD."source_count"
    OR NEW."participant_set_version" IS DISTINCT FROM OLD."participant_set_version"
    OR NEW."participant_set_digest" IS DISTINCT FROM OLD."participant_set_digest"
    OR NEW."proposal_hash" IS DISTINCT FROM OLD."proposal_hash"
    OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at"
    OR NEW."created_by_user_id" IS DISTINCT FROM OLD."created_by_user_id"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
  THEN
    RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant authority is immutable';
  END IF;

  IF NEW."status" = OLD."status"
    AND NEW."resolved_at" IS NOT DISTINCT FROM OLD."resolved_at" THEN
    RETURN NEW;
  END IF;
  IF OLD."status" = 'pending'
    AND NEW."status" IN ('effective', 'rejected', 'expired', 'superseded')
    AND OLD."resolved_at" IS NULL
    AND NEW."resolved_at" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF OLD."status" = 'effective'
    AND NEW."status" IN ('expired', 'superseded')
    AND NEW."resolved_at" IS NOT DISTINCT FROM OLD."resolved_at" THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant status transition is invalid';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "room_message_retrospective_grants_guard"
BEFORE UPDATE OR DELETE
ON "room_message_retrospective_grants"
FOR EACH ROW
EXECUTE FUNCTION "room_message_retrospective_grants_guard"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_message_retrospective_grant_decisions_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant decisions are append-only';
  END IF;

  PERFORM 1
  FROM "room_message_retrospective_grants" AS grant_record
  WHERE grant_record."id" = NEW."grant_id"
    AND grant_record."version" = NEW."grant_version"
    AND grant_record."proposal_hash" = NEW."proposal_hash"
    AND grant_record."status" = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant decision authority is mismatched';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "room_message_retrospective_grant_decisions_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON "room_message_retrospective_grant_decisions"
FOR EACH ROW
EXECUTE FUNCTION "room_message_retrospective_grant_decisions_guard"();
