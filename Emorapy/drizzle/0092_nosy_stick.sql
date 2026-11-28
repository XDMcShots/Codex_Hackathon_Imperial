ALTER TABLE "room_shared_long_history_charters" DROP CONSTRAINT "room_shared_long_history_charters_shape";--> statement-breakpoint
ALTER TABLE "room_shared_long_history_charters" ADD CONSTRAINT "room_shared_long_history_charters_shape" CHECK ("room_shared_long_history_charters"."version" > 0
        and "room_shared_long_history_charters"."purpose" = 'shared_conversation'
        and "room_shared_long_history_charters"."task_id" = 'AI-SHR-CONVERSE-001'
        and "room_shared_long_history_charters"."operation_class" = 'direct_mention'
        and "room_shared_long_history_charters"."participant_set_version" > 0
        and "room_shared_long_history_charters"."participant_set_digest" ~ '^[a-f0-9]{64}$'
        and "room_shared_long_history_charters"."proposal_hash" ~ '^[a-f0-9]{64}$'
        and "room_shared_long_history_charters"."capability_revision" > 0
        and "room_shared_long_history_charters"."expires_at" > "room_shared_long_history_charters"."created_at"
        and ("room_shared_long_history_charters"."review_at" is null
          or ("room_shared_long_history_charters"."review_at" > "room_shared_long_history_charters"."created_at"
            and "room_shared_long_history_charters"."review_at" <= "room_shared_long_history_charters"."expires_at"))
        and ((
          "room_shared_long_history_charters"."retrospective_grant_id" is null
          and "room_shared_long_history_charters"."retrospective_grant_version" is null
          and "room_shared_long_history_charters"."retrospective_from_sequence" is null
          and "room_shared_long_history_charters"."retrospective_through_sequence" is null
          and "room_shared_long_history_charters"."retrospective_source_set_digest" is null
          and "room_shared_long_history_charters"."retrospective_source_count" is null
        ) or (
          "room_shared_long_history_charters"."retrospective_grant_id" is not null
          and "room_shared_long_history_charters"."retrospective_grant_version" > 0
          and "room_shared_long_history_charters"."retrospective_from_sequence" > 0
          and "room_shared_long_history_charters"."retrospective_through_sequence" >= "room_shared_long_history_charters"."retrospective_from_sequence"
          and "room_shared_long_history_charters"."retrospective_source_set_digest" ~ '^[a-f0-9]{64}$'
          and "room_shared_long_history_charters"."retrospective_source_count" > 0
        ))
        and (("room_shared_long_history_charters"."status" = 'pending'
          and "room_shared_long_history_charters"."prospective_start_sequence" is null
          and "room_shared_long_history_charters"."effective_at" is null
          and "room_shared_long_history_charters"."ended_at" is null)
        or ("room_shared_long_history_charters"."status" = 'effective'
          and "room_shared_long_history_charters"."prospective_start_sequence" > 0
          and "room_shared_long_history_charters"."effective_at" is not null
          and "room_shared_long_history_charters"."ended_at" is null)
        or ("room_shared_long_history_charters"."status" = 'rejected'
          and "room_shared_long_history_charters"."prospective_start_sequence" is null
          and "room_shared_long_history_charters"."effective_at" is null
          and "room_shared_long_history_charters"."ended_at" is not null)
        or ("room_shared_long_history_charters"."status" = 'expired'
          and "room_shared_long_history_charters"."ended_at" is not null
          and (("room_shared_long_history_charters"."prospective_start_sequence" is null
            and "room_shared_long_history_charters"."effective_at" is null)
          or ("room_shared_long_history_charters"."prospective_start_sequence" > 0
            and "room_shared_long_history_charters"."effective_at" is not null)))
        or ("room_shared_long_history_charters"."status" = 'withdrawn'
          and "room_shared_long_history_charters"."prospective_start_sequence" > 0
          and "room_shared_long_history_charters"."effective_at" is not null
          and "room_shared_long_history_charters"."ended_at" is not null)));--> statement-breakpoint
CREATE FUNCTION "room_shared_long_history_charter_participants_guard"() RETURNS trigger AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		RAISE EXCEPTION 'ctx004b1_write_fence: Charter participant snapshots are append-only';
	END IF;

	PERFORM 1
	FROM "room_shared_long_history_charters" AS charter
	WHERE charter."id" = NEW."charter_id"
		AND charter."version" = NEW."charter_version"
		AND charter."status" = 'pending'
	FOR UPDATE OF charter;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'ctx004b1_write_fence: Charter participant scope is unavailable';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "room_shared_long_history_charter_participants_guard"
BEFORE INSERT OR UPDATE OR DELETE ON "room_shared_long_history_charter_participants"
FOR EACH ROW EXECUTE FUNCTION "room_shared_long_history_charter_participants_guard"();--> statement-breakpoint
CREATE FUNCTION "room_shared_long_history_charter_decisions_guard"() RETURNS trigger AS $$
BEGIN
	IF TG_OP <> 'INSERT' THEN
		RAISE EXCEPTION 'ctx004b1_write_fence: Charter decisions are append-only';
	END IF;

	PERFORM 1
	FROM "room_shared_long_history_charters" AS charter
	JOIN "room_shared_long_history_charter_participants" AS participant
		ON participant."charter_id" = charter."id"
		AND participant."charter_version" = charter."version"
	JOIN "operation_receipts" AS receipt
		ON receipt."id" = NEW."operation_id"
	WHERE charter."id" = NEW."charter_id"
		AND charter."version" = NEW."charter_version"
		AND charter."status" = 'pending'
		AND charter."proposal_hash" = NEW."proposal_hash"
		AND participant."participant_user_id" = NEW."participant_user_id"
		AND receipt."actor_user_id" = NEW."participant_user_id"
		AND receipt."command_type" = 'room.shared_long_history_charter.decide'
		AND receipt."target_id" = charter."id"
		AND receipt."resulting_version" = charter."version"
		AND receipt."fixture_namespace" = charter."fixture_namespace"
		AND (SELECT count(*) FROM "room_shared_long_history_charter_participants" AS exact_participant
			WHERE exact_participant."charter_id" = charter."id"
				AND exact_participant."charter_version" = charter."version") = 2
	FOR UPDATE OF charter, receipt;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'ctx004b1_write_fence: Charter decision authority or receipt is mismatched';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "room_shared_long_history_charter_decisions_guard"
BEFORE INSERT OR UPDATE OR DELETE ON "room_shared_long_history_charter_decisions"
FOR EACH ROW EXECUTE FUNCTION "room_shared_long_history_charter_decisions_guard"();--> statement-breakpoint
CREATE FUNCTION "room_shared_long_history_charters_guard"() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'ctx004b1_write_fence: Long-history charters are non-deletable';
	END IF;

	IF NEW."id" IS DISTINCT FROM OLD."id"
		OR NEW."case_id" IS DISTINCT FROM OLD."case_id"
		OR NEW."room_id" IS DISTINCT FROM OLD."room_id"
		OR NEW."version" IS DISTINCT FROM OLD."version"
		OR NEW."purpose" IS DISTINCT FROM OLD."purpose"
		OR NEW."task_id" IS DISTINCT FROM OLD."task_id"
		OR NEW."operation_class" IS DISTINCT FROM OLD."operation_class"
		OR NEW."retrospective_grant_id" IS DISTINCT FROM OLD."retrospective_grant_id"
		OR NEW."retrospective_grant_version" IS DISTINCT FROM OLD."retrospective_grant_version"
		OR NEW."retrospective_from_sequence" IS DISTINCT FROM OLD."retrospective_from_sequence"
		OR NEW."retrospective_through_sequence" IS DISTINCT FROM OLD."retrospective_through_sequence"
		OR NEW."retrospective_source_set_digest" IS DISTINCT FROM OLD."retrospective_source_set_digest"
		OR NEW."retrospective_source_count" IS DISTINCT FROM OLD."retrospective_source_count"
		OR NEW."participant_set_version" IS DISTINCT FROM OLD."participant_set_version"
		OR NEW."participant_set_digest" IS DISTINCT FROM OLD."participant_set_digest"
		OR NEW."proposal_hash" IS DISTINCT FROM OLD."proposal_hash"
		OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at"
		OR NEW."review_at" IS DISTINCT FROM OLD."review_at"
		OR NEW."created_by_user_id" IS DISTINCT FROM OLD."created_by_user_id"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
		OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace" THEN
		RAISE EXCEPTION 'ctx004b1_write_fence: Long-history charter proposal authority is immutable';
	END IF;

	IF NEW."status" = OLD."status"
		AND NEW."prospective_start_sequence" IS NOT DISTINCT FROM OLD."prospective_start_sequence"
		AND NEW."capability_revision" = OLD."capability_revision"
		AND NEW."effective_at" IS NOT DISTINCT FROM OLD."effective_at"
		AND NEW."ended_at" IS NOT DISTINCT FROM OLD."ended_at" THEN
		RETURN NEW;
	END IF;

	IF OLD."status" = 'pending' AND NEW."status" = 'effective'
		AND NEW."prospective_start_sequence" IS NOT NULL
		AND NEW."effective_at" IS NOT NULL AND NEW."ended_at" IS NULL
		AND NEW."capability_revision" = OLD."capability_revision" THEN
		PERFORM 1
		FROM "relationship_rooms" AS room
		JOIN "relationships" AS relationship
			ON relationship."id" = room."relationship_id"
			AND relationship."fixture_namespace" = room."fixture_namespace"
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id" AND room."id" = NEW."room_id"
			AND relationship."status" = 'linked'
			AND relationship."version" = NEW."participant_set_version"
			AND NEW."prospective_start_sequence" = room."message_sequence" + 1
			AND NEW."expires_at" > NEW."effective_at"
			AND (SELECT count(*) FROM "room_shared_long_history_charter_decisions" AS decision
				WHERE decision."charter_id" = NEW."id" AND decision."charter_version" = NEW."version"
					AND decision."proposal_hash" = NEW."proposal_hash" AND decision."decision" = 'approve') = 2
			AND (SELECT count(*) FROM "room_shared_long_history_charter_participants" AS participant
				WHERE participant."charter_id" = NEW."id" AND participant."charter_version" = NEW."version") = 2
			AND NOT EXISTS (
				SELECT 1 FROM "relationship_participants" AS current_participant
				WHERE current_participant."relationship_id" = relationship."id"
					AND current_participant."fixture_namespace" = relationship."fixture_namespace"
					AND (current_participant."access_ended_at" IS NOT NULL OR NOT EXISTS (
						SELECT 1 FROM "room_shared_long_history_charter_participants" AS snapshot
						WHERE snapshot."charter_id" = NEW."id" AND snapshot."charter_version" = NEW."version"
							AND snapshot."participant_user_id" = current_participant."user_id"
							AND snapshot."participant_version" = current_participant."version")))
			AND (NEW."retrospective_grant_id" IS NULL OR EXISTS (
				SELECT 1 FROM "room_message_retrospective_grants" AS grant_record
				WHERE grant_record."id" = NEW."retrospective_grant_id"
					AND grant_record."version" = NEW."retrospective_grant_version"
					AND grant_record."case_id" = NEW."case_id" AND grant_record."room_id" = NEW."room_id"
					AND grant_record."purpose" = NEW."purpose" AND grant_record."status" = 'effective'
					AND grant_record."expires_at" > NEW."effective_at"
					AND grant_record."participant_set_version" = NEW."participant_set_version"
					AND grant_record."participant_set_digest" = NEW."participant_set_digest"
					AND grant_record."from_sequence" = NEW."retrospective_from_sequence"
					AND grant_record."through_sequence" = NEW."retrospective_through_sequence"
					AND grant_record."source_set_digest" = NEW."retrospective_source_set_digest"
					AND grant_record."source_count" = NEW."retrospective_source_count"))
		FOR UPDATE OF room, relationship;
		IF FOUND THEN RETURN NEW; END IF;
	END IF;

	IF OLD."status" = 'pending' AND NEW."status" = 'rejected'
		AND NEW."prospective_start_sequence" IS NULL AND NEW."effective_at" IS NULL
		AND NEW."ended_at" IS NOT NULL AND NEW."capability_revision" = OLD."capability_revision"
		AND EXISTS (SELECT 1 FROM "room_shared_long_history_charter_decisions" AS decision
			WHERE decision."charter_id" = NEW."id" AND decision."charter_version" = NEW."version"
				AND decision."proposal_hash" = NEW."proposal_hash" AND decision."decision" = 'reject') THEN
		RETURN NEW;
	END IF;

	IF OLD."status" = 'pending' AND NEW."status" = 'expired'
		AND NEW."ended_at" IS NOT NULL AND NEW."effective_at" IS NULL
		AND NEW."prospective_start_sequence" IS NULL
		AND NEW."capability_revision" = OLD."capability_revision"
		AND NEW."expires_at" <= NEW."ended_at" THEN RETURN NEW;
	END IF;

	IF OLD."status" = 'effective' AND NEW."status" = 'expired'
		AND NEW."ended_at" IS NOT NULL
		AND NEW."capability_revision" = OLD."capability_revision" + 1
		AND NEW."expires_at" <= NEW."ended_at" THEN RETURN NEW;
	END IF;

	IF OLD."status" = 'effective' AND NEW."status" = 'withdrawn'
		AND NEW."ended_at" IS NOT NULL
		AND NEW."capability_revision" = OLD."capability_revision" + 1
		AND EXISTS (SELECT 1 FROM "operation_receipts" AS receipt
			JOIN "room_shared_long_history_charter_participants" AS participant
				ON participant."charter_id" = NEW."id" AND participant."charter_version" = NEW."version"
				AND participant."participant_user_id" = receipt."actor_user_id"
			WHERE receipt."command_type" = 'room.shared_long_history_charter.withdraw'
				AND receipt."target_id" = NEW."id" AND receipt."resulting_version" = NEW."version"
				AND receipt."fixture_namespace" = NEW."fixture_namespace"
				AND receipt."committed_at" = NEW."ended_at") THEN RETURN NEW;
	END IF;

	RAISE EXCEPTION 'ctx004b1_write_fence: Long-history charter transition is unauthorized';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "room_shared_long_history_charters_guard"
BEFORE UPDATE OR DELETE ON "room_shared_long_history_charters"
FOR EACH ROW EXECUTE FUNCTION "room_shared_long_history_charters_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "operation_receipts_guard_referenced_immutability"() RETURNS trigger AS $$
BEGIN
	IF EXISTS (SELECT 1 FROM "room_message_retrospective_grant_decisions" AS decision WHERE decision."operation_id" = OLD."id")
		OR EXISTS (SELECT 1 FROM "room_shared_long_history_charter_decisions" AS decision WHERE decision."operation_id" = OLD."id")
		OR OLD."command_type" IN (
			'room.shared_long_history_charter.propose',
			'room.shared_long_history_charter.decide',
			'room.shared_long_history_charter.withdraw'
		)
		OR EXISTS (SELECT 1 FROM "ai_interventions" AS intervention WHERE intervention."invalidated_by_operation_id" = OLD."id") THEN
		RAISE EXCEPTION 'ctx004a_write_fence: Referenced operation receipt is immutable';
	END IF;
	IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
