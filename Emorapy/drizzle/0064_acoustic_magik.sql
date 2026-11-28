CREATE TYPE "public"."room_message_creation_shared_ai_use_class" AS ENUM('ordinary_allowed', 'ordinary_prohibited', 'legacy_unknown');--> statement-breakpoint
CREATE TYPE "public"."room_message_future_shared_ai_use_status" AS ENUM('eligible', 'prohibited', 'legacy_unknown');--> statement-breakpoint
CREATE TYPE "public"."room_message_source_author_future_use_state" AS ENUM('eligible', 'withdrawn', 'deleted_or_ineligible', 'legacy_unknown');--> statement-breakpoint
CREATE TYPE "public"."shared_ai_retrospective_grant_decision_value" AS ENUM('approve', 'reject');--> statement-breakpoint
CREATE TYPE "public"."shared_ai_retrospective_grant_purpose" AS ENUM('shared_conversation', 'facilitator_intervention');--> statement-breakpoint
CREATE TYPE "public"."shared_ai_retrospective_grant_status" AS ENUM('pending', 'effective', 'rejected', 'expired', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."shared_ai_source_time_execution_state" AS ENUM('disabled', 'enforced');--> statement-breakpoint
CREATE TYPE "public"."shared_ai_source_time_receipt_outcome" AS ENUM('allowed', 'denied');--> statement-breakpoint
CREATE TYPE "public"."shared_ai_source_time_receipt_phase" AS ENUM('selection', 'dispatch', 'publication');--> statement-breakpoint
CREATE TABLE "room_message_retrospective_grant_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"grant_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"proposal_hash" text NOT NULL,
	"decision" "shared_ai_retrospective_grant_decision_value" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_message_retrospective_grant_decisions_shape" CHECK ("room_message_retrospective_grant_decisions"."grant_version" > 0 and "room_message_retrospective_grant_decisions"."proposal_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "room_message_retrospective_grant_sources" (
	"grant_id" uuid NOT NULL,
	"grant_version" bigint NOT NULL,
	"message_id" uuid NOT NULL,
	"message_version" bigint NOT NULL,
	"message_sequence" bigint NOT NULL,
	"source_user_id" uuid NOT NULL,
	"source_author_future_use_version" bigint NOT NULL,
	"content_hash" text NOT NULL,
	CONSTRAINT "room_message_retrospective_grant_sources_grant_id_grant_version_message_id_pk" PRIMARY KEY("grant_id","grant_version","message_id"),
	CONSTRAINT "room_message_retrospective_grant_sources_shape" CHECK ("room_message_retrospective_grant_sources"."grant_version" > 0
        and "room_message_retrospective_grant_sources"."message_version" > 0
        and "room_message_retrospective_grant_sources"."message_sequence" > 0
        and "room_message_retrospective_grant_sources"."source_author_future_use_version" > 0
        and "room_message_retrospective_grant_sources"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "room_message_retrospective_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"purpose" "shared_ai_retrospective_grant_purpose" NOT NULL,
	"from_sequence" bigint NOT NULL,
	"through_sequence" bigint NOT NULL,
	"source_set_digest" text NOT NULL,
	"source_count" integer NOT NULL,
	"participant_set_version" bigint NOT NULL,
	"participant_set_digest" text NOT NULL,
	"proposal_hash" text NOT NULL,
	"status" "shared_ai_retrospective_grant_status" DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "room_message_retrospective_grants_shape" CHECK ("room_message_retrospective_grants"."version" > 0
        and "room_message_retrospective_grants"."from_sequence" > 0
        and "room_message_retrospective_grants"."through_sequence" >= "room_message_retrospective_grants"."from_sequence"
        and "room_message_retrospective_grants"."source_count" > 0
        and "room_message_retrospective_grants"."participant_set_version" > 0
        and "room_message_retrospective_grants"."source_set_digest" ~ '^[a-f0-9]{64}$'
        and "room_message_retrospective_grants"."participant_set_digest" ~ '^[a-f0-9]{64}$'
        and "room_message_retrospective_grants"."proposal_hash" ~ '^[a-f0-9]{64}$'
        and "room_message_retrospective_grants"."expires_at" > "room_message_retrospective_grants"."created_at"
        and (("room_message_retrospective_grants"."status" = 'pending' and "room_message_retrospective_grants"."resolved_at" is null)
          or ("room_message_retrospective_grants"."status" <> 'pending' and "room_message_retrospective_grants"."resolved_at" is not null)))
);
--> statement-breakpoint
CREATE TABLE "shared_ai_source_time_controls" (
	"fixture_namespace" text PRIMARY KEY NOT NULL,
	"compatibility_revision" bigint DEFAULT 1 NOT NULL,
	"selector_revision" text DEFAULT 'ctx004a.v1' NOT NULL,
	"execution_state" "shared_ai_source_time_execution_state" DEFAULT 'disabled' NOT NULL,
	"activated_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_ai_source_time_controls_revision_positive" CHECK ("shared_ai_source_time_controls"."compatibility_revision" > 0),
	CONSTRAINT "shared_ai_source_time_controls_selector_revision" CHECK ("shared_ai_source_time_controls"."selector_revision" = 'ctx004a.v1'),
	CONSTRAINT "shared_ai_source_time_controls_activation_shape" CHECK (("shared_ai_source_time_controls"."execution_state" = 'disabled')
        or ("shared_ai_source_time_controls"."execution_state" = 'enforced' and "shared_ai_source_time_controls"."activated_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "shared_ai_source_time_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"operation_id" uuid,
	"case_id" uuid,
	"task_id" text NOT NULL,
	"purpose" text NOT NULL,
	"phase" "shared_ai_source_time_receipt_phase" NOT NULL,
	"runtime_mode" text NOT NULL,
	"compatibility_revision" bigint,
	"selector_revision" text,
	"selected_source_count" integer DEFAULT 0 NOT NULL,
	"omitted_source_count" integer DEFAULT 0 NOT NULL,
	"source_set_digest" text,
	"outcome" "shared_ai_source_time_receipt_outcome" NOT NULL,
	"reason_code" text NOT NULL,
	"provider_handoff_allowed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_ai_source_time_receipts_shape" CHECK ("shared_ai_source_time_receipts"."runtime_mode" in ('disabled', 'shadow', 'enforced')
        and "shared_ai_source_time_receipts"."selected_source_count" >= 0
        and "shared_ai_source_time_receipts"."omitted_source_count" >= 0
        and ("shared_ai_source_time_receipts"."compatibility_revision" is null or "shared_ai_source_time_receipts"."compatibility_revision" > 0)
        and ("shared_ai_source_time_receipts"."selector_revision" is null or "shared_ai_source_time_receipts"."selector_revision" = 'ctx004a.v1')
        and ("shared_ai_source_time_receipts"."source_set_digest" is null or "shared_ai_source_time_receipts"."source_set_digest" ~ '^[a-f0-9]{64}$')
        and ("shared_ai_source_time_receipts"."provider_handoff_allowed" = false or "shared_ai_source_time_receipts"."outcome" = 'allowed'))
);
--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "charter_version_at_creation" bigint;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "creation_shared_ai_use_class" "room_message_creation_shared_ai_use_class";--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "source_author_future_use_version" bigint;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "source_author_future_use_state" "room_message_source_author_future_use_state";--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "retrospective_grant_id" uuid;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "retrospective_grant_version" bigint;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "future_shared_ai_use_status" "room_message_future_shared_ai_use_status";--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "source_time_compatibility_revision" bigint;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "producing_model_compatibility_digest" text;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "source_time_migration_provenance" text;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "source_time_migrated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "source_time_compatibility_revision" bigint;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "source_time_selector_revision" text;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "source_time_source_set_digest" text;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_decisions" ADD CONSTRAINT "room_message_retrospective_grant_decisions_grant_id_room_message_retrospective_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."room_message_retrospective_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_decisions" ADD CONSTRAINT "room_message_retrospective_grant_decisions_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_decisions" ADD CONSTRAINT "room_message_retrospective_grant_decisions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_sources" ADD CONSTRAINT "room_message_retrospective_grant_sources_grant_id_room_message_retrospective_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."room_message_retrospective_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_sources" ADD CONSTRAINT "room_message_retrospective_grant_sources_message_id_room_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."room_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_sources" ADD CONSTRAINT "room_message_retrospective_grant_sources_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grants" ADD CONSTRAINT "room_message_retrospective_grants_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grants" ADD CONSTRAINT "room_message_retrospective_grants_room_id_relationship_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."relationship_rooms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grants" ADD CONSTRAINT "room_message_retrospective_grants_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_ai_source_time_receipts" ADD CONSTRAINT "shared_ai_source_time_receipts_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_message_retrospective_grant_decisions_actor_unique" ON "room_message_retrospective_grant_decisions" USING btree ("grant_id","grant_version","participant_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "room_message_retrospective_grant_sources_message_unique" ON "room_message_retrospective_grant_sources" USING btree ("grant_id","grant_version","message_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "room_message_retrospective_grants_room_version_unique" ON "room_message_retrospective_grants" USING btree ("fixture_namespace","room_id","version");--> statement-breakpoint
CREATE INDEX "room_message_retrospective_grants_range_idx" ON "room_message_retrospective_grants" USING btree ("fixture_namespace","room_id","from_sequence","through_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_ai_source_time_receipts_operation_phase_unique" ON "shared_ai_source_time_receipts" USING btree ("fixture_namespace","operation_id","phase") WHERE "shared_ai_source_time_receipts"."operation_id" is not null;--> statement-breakpoint
CREATE INDEX "shared_ai_source_time_receipts_outcome_idx" ON "shared_ai_source_time_receipts" USING btree ("fixture_namespace","outcome","reason_code","created_at");--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_creation_charter_version_fk" FOREIGN KEY ("fixture_namespace","case_id","charter_version_at_creation") REFERENCES "public"."room_charter_versions"("fixture_namespace","case_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_messages_id_version_unique" ON "room_messages" USING btree ("id","version");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "decision_core_manifest_items" AS item
    LEFT JOIN "room_messages" AS message
      ON message."id" = item."room_message_id"
      AND message."version" = item."source_version"
    WHERE item."subject_type" = 'room_message'
      AND (
        item."room_message_id" IS NULL
        OR message."id" IS NULL
      )
  ) THEN
    RAISE EXCEPTION 'ctx004a_preflight: Decision Core Room-message source version mismatch';
  END IF;
END;
$$;--> statement-breakpoint
ALTER TABLE "decision_core_manifest_items" ADD CONSTRAINT "decision_core_manifest_items_room_message_version_fk" FOREIGN KEY ("room_message_id","source_version") REFERENCES "public"."room_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "room_messages_source_time_selection_idx" ON "room_messages" USING btree ("fixture_namespace","room_id","future_shared_ai_use_status","message_sequence");--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_source_time_shape" CHECK ((
          "room_messages"."charter_version_at_creation" is null
          and "room_messages"."creation_shared_ai_use_class" is null
          and "room_messages"."source_author_future_use_version" is null
          and "room_messages"."source_author_future_use_state" is null
          and "room_messages"."retrospective_grant_id" is null
          and "room_messages"."retrospective_grant_version" is null
          and "room_messages"."future_shared_ai_use_status" is null
          and "room_messages"."source_time_compatibility_revision" is null
          and "room_messages"."producing_model_compatibility_digest" is null
          and "room_messages"."source_time_migration_provenance" is null
          and "room_messages"."source_time_migrated_at" is null
        ) or (
          "room_messages"."creation_shared_ai_use_class" = 'legacy_unknown'
          and "room_messages"."source_author_future_use_version" = 0
          and "room_messages"."source_author_future_use_state" = 'legacy_unknown'
          and "room_messages"."retrospective_grant_id" is null
          and "room_messages"."retrospective_grant_version" is null
          and "room_messages"."future_shared_ai_use_status" = 'legacy_unknown'
          and "room_messages"."source_time_compatibility_revision" = 0
          and "room_messages"."producing_model_compatibility_digest" is null
          and "room_messages"."source_time_migration_provenance" in ('legacy_backfill', 'legacy_writer')
          and "room_messages"."source_time_migrated_at" is not null
        ) or (
          "room_messages"."charter_version_at_creation" > 0
          and "room_messages"."creation_shared_ai_use_class" in ('ordinary_allowed', 'ordinary_prohibited')
          and "room_messages"."source_author_future_use_version" > 0
          and "room_messages"."source_author_future_use_state" in ('eligible', 'withdrawn', 'deleted_or_ineligible')
          and "room_messages"."source_time_compatibility_revision" > 0
          and "room_messages"."source_time_migration_provenance" = 'new_write'
          and "room_messages"."source_time_migrated_at" is not null
          and (
            ("room_messages"."author_type" = 'human' and "room_messages"."producing_model_compatibility_digest" is null)
            or ("room_messages"."author_type" = 'shared_facilitator' and "room_messages"."producing_model_compatibility_digest" ~ '^[a-f0-9]{64}$')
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
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_source_time_shape" CHECK ((
          "ai_interventions"."source_time_compatibility_revision" is null
          and "ai_interventions"."source_time_selector_revision" is null
          and "ai_interventions"."source_time_source_set_digest" is null
        ) or (
          "ai_interventions"."source_time_compatibility_revision" > 0
          and "ai_interventions"."source_time_selector_revision" = 'ctx004a.v1'
          and "ai_interventions"."source_time_source_set_digest" ~ '^[a-f0-9]{64}$'
        ));
--> statement-breakpoint
INSERT INTO "shared_ai_source_time_controls" (
  "fixture_namespace",
  "compatibility_revision",
  "selector_revision",
  "execution_state",
  "updated_at"
)
SELECT DISTINCT
  "fixture_namespace",
  1,
  'ctx004a.v1',
  'disabled'::"shared_ai_source_time_execution_state",
  now()
FROM "repair_cases"
ON CONFLICT ("fixture_namespace") DO NOTHING;
--> statement-breakpoint
UPDATE "room_messages"
SET
  "creation_shared_ai_use_class" = 'legacy_unknown',
  "source_author_future_use_version" = 0,
  "source_author_future_use_state" = 'legacy_unknown',
  "future_shared_ai_use_status" = 'legacy_unknown',
  "source_time_compatibility_revision" = 0,
  "source_time_migration_provenance" = 'legacy_backfill',
  "source_time_migrated_at" = now()
WHERE "charter_version_at_creation" IS NULL
  AND "creation_shared_ai_use_class" IS NULL
  AND "source_author_future_use_version" IS NULL
  AND "source_author_future_use_state" IS NULL
  AND "retrospective_grant_id" IS NULL
  AND "retrospective_grant_version" IS NULL
  AND "future_shared_ai_use_status" IS NULL
  AND "source_time_compatibility_revision" IS NULL
  AND "producing_model_compatibility_digest" IS NULL
  AND "source_time_migration_provenance" IS NULL
  AND "source_time_migrated_at" IS NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "room_messages"
    WHERE "source_time_compatibility_revision" IS NULL
      OR "creation_shared_ai_use_class" IS NULL
      OR "source_author_future_use_state" IS NULL
      OR "future_shared_ai_use_status" IS NULL
  ) THEN
    RAISE EXCEPTION 'ctx004a_backfill: Room message source-time authority remains partial';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "room_messages"
    WHERE "source_time_migration_provenance" = 'legacy_backfill'
      AND "future_shared_ai_use_status" <> 'legacy_unknown'
  ) THEN
    RAISE EXCEPTION 'ctx004a_backfill: Legacy Room message became model eligible';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_messages_assign_identity_sequence"() RETURNS trigger AS $$
BEGIN
	IF NEW."room_id" IS NULL AND NEW."message_sequence" IS NULL THEN
		UPDATE "relationship_rooms" AS room
		SET
			"message_sequence" = room."message_sequence" + 1,
			"updated_at" = GREATEST(room."updated_at", NEW."created_at")
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
		RETURNING room."id", room."message_sequence"
		INTO NEW."room_id", NEW."message_sequence";
	ELSIF NEW."room_id" IS NOT NULL AND NEW."message_sequence" IS NULL THEN
		UPDATE "relationship_rooms" AS room
		SET
			"message_sequence" = room."message_sequence" + 1,
			"updated_at" = GREATEST(room."updated_at", NEW."created_at")
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
			AND room."id" = NEW."room_id"
		RETURNING room."message_sequence"
		INTO NEW."message_sequence";
	ELSE
		RAISE EXCEPTION 'relationship Room message sequence is server allocated';
	END IF;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'relationship Room identity is missing or mismatched for message Case';
	END IF;

	IF NEW."charter_version_at_creation" IS NULL
		AND NEW."creation_shared_ai_use_class" IS NULL
		AND NEW."source_author_future_use_version" IS NULL
		AND NEW."source_author_future_use_state" IS NULL
		AND NEW."retrospective_grant_id" IS NULL
		AND NEW."retrospective_grant_version" IS NULL
		AND NEW."future_shared_ai_use_status" IS NULL
		AND NEW."source_time_compatibility_revision" IS NULL
		AND NEW."producing_model_compatibility_digest" IS NULL
		AND NEW."source_time_migration_provenance" IS NULL
		AND NEW."source_time_migrated_at" IS NULL THEN
		NEW."creation_shared_ai_use_class" := 'legacy_unknown';
		NEW."source_author_future_use_version" := 0;
		NEW."source_author_future_use_state" := 'legacy_unknown';
		NEW."future_shared_ai_use_status" := 'legacy_unknown';
		NEW."source_time_compatibility_revision" := 0;
		NEW."source_time_migration_provenance" := 'legacy_writer';
		NEW."source_time_migrated_at" := now();
	ELSIF NEW."charter_version_at_creation" IS NULL
		OR NEW."creation_shared_ai_use_class" IS NULL
		OR NEW."source_author_future_use_version" IS NULL
		OR NEW."source_author_future_use_state" IS NULL
		OR NEW."future_shared_ai_use_status" IS NULL
		OR NEW."source_time_compatibility_revision" IS NULL
		OR NEW."source_time_migration_provenance" IS NULL
		OR NEW."source_time_migrated_at" IS NULL THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Room message source-time authority is partial';
	ELSIF NEW."source_time_migration_provenance" <> 'new_write' THEN
		RAISE EXCEPTION 'ctx004a_write_fence: New Room message provenance is invalid';
	ELSE
		PERFORM 1
		FROM "room_charter_versions" AS charter
		WHERE charter."fixture_namespace" = NEW."fixture_namespace"
			AND charter."case_id" = NEW."case_id"
			AND charter."version" = NEW."charter_version_at_creation"
			AND charter."status" = 'effective'
			AND (
				(charter."mode" = 'listen' AND NEW."creation_shared_ai_use_class" = 'ordinary_prohibited')
				OR (charter."mode" IN ('mention', 'guide') AND NEW."creation_shared_ai_use_class" = 'ordinary_allowed')
			);
		IF NOT FOUND THEN
			RAISE EXCEPTION 'ctx004a_write_fence: Creation charter snapshot is not current and exact';
		END IF;
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
