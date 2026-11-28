DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "room_message_retrospective_grants")
		OR EXISTS (SELECT 1 FROM "room_message_retrospective_grant_decisions") THEN
		RAISE EXCEPTION 'ctx004a_preflight: Retrospective grant participant snapshots cannot be inferred';
	END IF;
END;
$$;
--> statement-breakpoint
CREATE TABLE "room_message_retrospective_grant_participants" (
	"grant_id" uuid NOT NULL,
	"grant_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"participant_version" bigint NOT NULL,
	CONSTRAINT "room_message_retrospective_grant_participants_grant_id_grant_version_participant_user_id_pk" PRIMARY KEY("grant_id","grant_version","participant_user_id"),
	CONSTRAINT "room_message_retrospective_grant_participants_shape" CHECK ("room_message_retrospective_grant_participants"."grant_version" > 0 and "room_message_retrospective_grant_participants"."participant_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_result_shape";--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_participants" ADD CONSTRAINT "room_message_retrospective_grant_participants_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_participants" ADD CONSTRAINT "room_message_retrospective_grant_participants_grant_version_fk" FOREIGN KEY ("grant_id","grant_version") REFERENCES "public"."room_message_retrospective_grants"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "room_message_retrospective_grant_participants_user_idx" ON "room_message_retrospective_grant_participants" USING btree ("participant_user_id","grant_id","grant_version");--> statement-breakpoint
ALTER TABLE "room_message_retrospective_grant_decisions" ADD CONSTRAINT "room_message_retrospective_grant_decisions_participant_snapshot_fk" FOREIGN KEY ("grant_id","grant_version","participant_user_id") REFERENCES "public"."room_message_retrospective_grant_participants"("grant_id","grant_version","participant_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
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
          and (
            ("ai_interventions"."invalidated_at" is null
              and "ai_interventions"."invalidated_by_operation_id" is null)
            or ("ai_interventions"."failure_kind" = 'context_revoked'
              and "ai_interventions"."invalidated_at" is not null
              and "ai_interventions"."invalidated_by_operation_id" is not null)
          )));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_message_retrospective_grant_participants_guard"() RETURNS trigger AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant participant snapshots are append-only';
	END IF;

	PERFORM 1
	FROM "room_message_retrospective_grants" AS grant_record
	JOIN "relationship_rooms" AS room
		ON room."fixture_namespace" = grant_record."fixture_namespace"
		AND room."case_id" = grant_record."case_id"
		AND room."id" = grant_record."room_id"
	JOIN "relationships" AS relationship
		ON relationship."id" = room."relationship_id"
		AND relationship."fixture_namespace" = room."fixture_namespace"
	JOIN "relationship_participants" AS participant
		ON participant."relationship_id" = relationship."id"
		AND participant."fixture_namespace" = relationship."fixture_namespace"
	WHERE grant_record."id" = NEW."grant_id"
		AND grant_record."version" = NEW."grant_version"
		AND grant_record."status" = 'pending'
		AND relationship."status" = 'linked'
		AND relationship."version" = grant_record."participant_set_version"
		AND participant."user_id" = NEW."participant_user_id"
		AND participant."version" = NEW."participant_version"
		AND participant."access_ended_at" IS NULL
	FOR UPDATE OF grant_record;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant participant snapshot authority is mismatched';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "room_message_retrospective_grant_participants_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON "room_message_retrospective_grant_participants"
FOR EACH ROW
EXECUTE FUNCTION "room_message_retrospective_grant_participants_guard"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_message_retrospective_grant_decisions_guard"() RETURNS trigger AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant decisions are append-only';
	END IF;

	PERFORM 1
	FROM "room_message_retrospective_grants" AS grant_record
	JOIN "room_message_retrospective_grant_participants" AS participant
		ON participant."grant_id" = grant_record."id"
		AND participant."grant_version" = grant_record."version"
	WHERE grant_record."id" = NEW."grant_id"
		AND grant_record."version" = NEW."grant_version"
		AND grant_record."proposal_hash" = NEW."proposal_hash"
		AND grant_record."status" = 'pending'
		AND participant."participant_user_id" = NEW."participant_user_id"
		AND (
			SELECT count(*)
			FROM "room_message_retrospective_grant_participants" AS exact_participant
			WHERE exact_participant."grant_id" = grant_record."id"
				AND exact_participant."grant_version" = grant_record."version"
		) = 2
		AND (
			SELECT count(*)
			FROM "room_message_retrospective_grant_sources" AS source
			WHERE source."grant_id" = grant_record."id"
				AND source."grant_version" = grant_record."version"
		) = grant_record."source_count"
	FOR UPDATE OF grant_record;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant decision authority is mismatched';
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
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
		AND NEW."status" = 'effective'
		AND OLD."resolved_at" IS NULL
		AND NEW."resolved_at" IS NOT NULL THEN
		PERFORM 1
		FROM "relationship_rooms" AS room
		JOIN "relationships" AS relationship
			ON relationship."id" = room."relationship_id"
			AND relationship."fixture_namespace" = room."fixture_namespace"
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
			AND room."id" = NEW."room_id"
			AND relationship."status" = 'linked'
			AND relationship."version" = NEW."participant_set_version"
			AND NEW."expires_at" > NEW."resolved_at"
			AND (
				SELECT count(*)
				FROM "room_message_retrospective_grant_sources" AS source
				WHERE source."grant_id" = NEW."id"
					AND source."grant_version" = NEW."version"
			) = NEW."source_count"
			AND (
				SELECT count(*)
				FROM "relationship_participants" AS current_participant
				WHERE current_participant."relationship_id" = relationship."id"
					AND current_participant."fixture_namespace" = relationship."fixture_namespace"
			) = 2
			AND NOT EXISTS (
				SELECT 1
				FROM "relationship_participants" AS current_participant
				WHERE current_participant."relationship_id" = relationship."id"
					AND current_participant."fixture_namespace" = relationship."fixture_namespace"
					AND current_participant."access_ended_at" IS NOT NULL
			)
			AND (
				SELECT count(*)
				FROM "room_message_retrospective_grant_participants" AS snapshot
				WHERE snapshot."grant_id" = NEW."id"
					AND snapshot."grant_version" = NEW."version"
			) = 2
			AND NOT EXISTS (
				SELECT 1
				FROM "relationship_participants" AS current_participant
				WHERE current_participant."relationship_id" = relationship."id"
					AND current_participant."fixture_namespace" = relationship."fixture_namespace"
					AND NOT EXISTS (
						SELECT 1
						FROM "room_message_retrospective_grant_participants" AS snapshot
						WHERE snapshot."grant_id" = NEW."id"
							AND snapshot."grant_version" = NEW."version"
							AND snapshot."participant_user_id" = current_participant."user_id"
							AND snapshot."participant_version" = current_participant."version"
					)
			)
			AND NOT EXISTS (
				SELECT 1
				FROM "room_message_retrospective_grant_participants" AS snapshot
				WHERE snapshot."grant_id" = NEW."id"
					AND snapshot."grant_version" = NEW."version"
					AND NOT EXISTS (
						SELECT 1
						FROM "relationship_participants" AS current_participant
						WHERE current_participant."relationship_id" = relationship."id"
							AND current_participant."fixture_namespace" = relationship."fixture_namespace"
							AND current_participant."access_ended_at" IS NULL
							AND current_participant."user_id" = snapshot."participant_user_id"
							AND current_participant."version" = snapshot."participant_version"
					)
			)
			AND NOT EXISTS (
				SELECT 1
				FROM "room_message_retrospective_grant_participants" AS snapshot
				WHERE snapshot."grant_id" = NEW."id"
					AND snapshot."grant_version" = NEW."version"
					AND NOT EXISTS (
						SELECT 1
						FROM "room_message_retrospective_grant_decisions" AS decision
						WHERE decision."grant_id" = snapshot."grant_id"
							AND decision."grant_version" = snapshot."grant_version"
							AND decision."participant_user_id" = snapshot."participant_user_id"
							AND decision."proposal_hash" = NEW."proposal_hash"
							AND decision."decision" = 'approve'
					)
			);
		IF NOT FOUND THEN
			RAISE EXCEPTION 'ctx004a_write_fence: Retrospective grant activation authority is incomplete';
		END IF;
		RETURN NEW;
	END IF;

	IF OLD."status" = 'pending'
		AND NEW."status" IN ('rejected', 'expired', 'superseded')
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
