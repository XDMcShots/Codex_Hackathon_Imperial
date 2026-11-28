DO $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "relationship_participants" AS participant
		JOIN "relationships" AS relationship
			ON relationship."id" = participant."relationship_id"
		WHERE participant."fixture_namespace" <> relationship."fixture_namespace"
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: Relationship participant namespace does not match parent Relationship';
	END IF;
END;
$$;--> statement-breakpoint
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
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "room_domain_events_assign_identity_sequence"() RETURNS trigger AS $$
BEGIN
	IF NEW."room_id" IS NULL AND NEW."event_sequence" IS NULL THEN
		UPDATE "relationship_rooms" AS room
		SET
			"event_sequence" = room."event_sequence" + 1,
			"updated_at" = GREATEST(room."updated_at", NEW."created_at")
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
		RETURNING room."id", room."event_sequence"
		INTO NEW."room_id", NEW."event_sequence";
	ELSIF NEW."room_id" IS NOT NULL AND NEW."event_sequence" IS NULL THEN
		UPDATE "relationship_rooms" AS room
		SET
			"event_sequence" = room."event_sequence" + 1,
			"updated_at" = GREATEST(room."updated_at", NEW."created_at")
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
			AND room."id" = NEW."room_id"
		RETURNING room."event_sequence"
		INTO NEW."event_sequence";
	ELSE
		RAISE EXCEPTION 'relationship Room event sequence is server allocated';
	END IF;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'relationship Room identity is missing or mismatched for event Case';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
