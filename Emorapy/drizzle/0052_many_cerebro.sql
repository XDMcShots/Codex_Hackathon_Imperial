DO $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "repair_cases" AS c
		LEFT JOIN "case_private_preparations" AS p
			ON p."case_id" = c."id"
			AND p."owner_user_id" = c."created_by_user_id"
			AND p."fixture_namespace" = c."fixture_namespace"
		WHERE p."case_id" IS NULL
			OR p."started_at" IS NULL
			OR c."private_title" IS DISTINCT FROM p."private_title"
			OR c."incident_prompt_private" IS DISTINCT FROM p."incident_prompt_private"
			OR c."desired_outcome_private" IS DISTINCT FROM p."desired_outcome_private"
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: creator private preparation does not preserve the legacy Case root';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "repair_cases" AS c
		JOIN "relationships" AS r ON r."id" = c."relationship_id"
		WHERE r."fixture_namespace" <> c."fixture_namespace"
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: Case and Relationship namespaces do not match';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "repair_cases" AS c
		WHERE NOT EXISTS (
			SELECT 1
			FROM "case_participants" AS cp
			WHERE cp."case_id" = c."id"
				AND cp."user_id" = c."created_by_user_id"
				AND cp."fixture_namespace" = c."fixture_namespace"
		) OR NOT EXISTS (
			SELECT 1
			FROM "relationship_participants" AS rp
			WHERE rp."relationship_id" = c."relationship_id"
				AND rp."user_id" = c."created_by_user_id"
				AND rp."fixture_namespace" = c."fixture_namespace"
		)
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: Case creator is outside the Case or Relationship scope';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "case_participants" AS cp
		JOIN "repair_cases" AS c ON c."id" = cp."case_id"
		WHERE cp."fixture_namespace" <> c."fixture_namespace"
			OR NOT EXISTS (
				SELECT 1
				FROM "relationship_participants" AS rp
				WHERE rp."relationship_id" = c."relationship_id"
					AND rp."user_id" = cp."user_id"
					AND rp."fixture_namespace" = c."fixture_namespace"
			)
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: Case participant is outside the Relationship scope';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "relationship_participants"
		GROUP BY "fixture_namespace", "relationship_id"
		HAVING count(*) <> 2
	) OR EXISTS (
		SELECT 1
		FROM "case_participants"
		GROUP BY "fixture_namespace", "case_id"
		HAVING count(*) NOT BETWEEN 1 AND 2
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: participant cardinality is outside the one-to-one Room contract';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "case_invitations" AS invitation
		JOIN "repair_cases" AS c ON c."id" = invitation."case_id"
		WHERE invitation."fixture_namespace" <> c."fixture_namespace"
			OR NOT EXISTS (
				SELECT 1
				FROM "case_invitation_versions" AS version
				WHERE version."invitation_id" = invitation."id"
					AND version."version" = invitation."current_version"
			)
			OR NOT EXISTS (
				SELECT 1
				FROM "relationship_participants" AS rp
				WHERE rp."relationship_id" = c."relationship_id"
					AND rp."user_id" = invitation."inviter_user_id"
					AND rp."fixture_namespace" = c."fixture_namespace"
			)
			OR NOT EXISTS (
				SELECT 1
				FROM "relationship_participants" AS rp
				WHERE rp."relationship_id" = c."relationship_id"
					AND rp."user_id" = invitation."intended_user_id"
					AND rp."fixture_namespace" = c."fixture_namespace"
			)
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: invitation authority is incomplete or cross-scope';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "room_charter_versions" AS charter
		JOIN "repair_cases" AS c ON c."id" = charter."case_id"
		WHERE charter."fixture_namespace" <> c."fixture_namespace"
			OR NOT EXISTS (
				SELECT 1
				FROM "case_participants" AS cp
				WHERE cp."case_id" = c."id"
					AND cp."user_id" = charter."proposer_user_id"
					AND cp."fixture_namespace" = c."fixture_namespace"
			)
			OR EXISTS (
				SELECT 1
				FROM "room_charter_decisions" AS decision
				WHERE decision."charter_version_id" = charter."id"
					AND (
						decision."case_id" <> charter."case_id"
						OR decision."charter_version" <> charter."version"
						OR decision."fixture_namespace" <> charter."fixture_namespace"
						OR NOT EXISTS (
							SELECT 1
							FROM "case_participants" AS cp
							WHERE cp."case_id" = charter."case_id"
								AND cp."user_id" = decision."participant_user_id"
								AND cp."fixture_namespace" = charter."fixture_namespace"
						)
					)
			)
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: charter authority is incomplete or cross-scope';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "room_charter_versions" AS charter
		WHERE charter."status" = 'effective'
			AND charter."mode" IN ('mention', 'guide')
			AND charter."resolution_kind" NOT IN ('bilateral_approval', 'unilateral_reduction')
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: effective non-Human-Only charter lacks exact bilateral authority';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "room_charter_versions" AS charter
		WHERE charter."mode" IN ('mention', 'guide')
			AND charter."resolution_kind" = 'bilateral_approval'
			AND (
				(
					SELECT count(*)
					FROM "room_charter_decisions" AS decision
					WHERE decision."charter_version_id" = charter."id"
				) <> 2
				OR (
					SELECT count(*)
					FROM "room_charter_decisions" AS decision
					WHERE decision."charter_version_id" = charter."id"
						AND decision."decision" = 'approve'
				) <> 2
			)
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: bilateral non-Human-Only charter lacks two exact approvals';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "room_charter_versions" AS charter
		WHERE charter."mode" IN ('mention', 'guide')
			AND charter."resolution_kind" = 'unilateral_reduction'
			AND (
				(
					SELECT count(*)
					FROM "room_charter_decisions" AS decision
					WHERE decision."charter_version_id" = charter."id"
				) <> 1
				OR (
					SELECT count(*)
					FROM "room_charter_decisions" AS decision
					WHERE decision."charter_version_id" = charter."id"
						AND decision."decision" = 'approve'
						AND decision."participant_user_id" = charter."proposer_user_id"
				) <> 1
				OR NOT EXISTS (
					SELECT 1
					FROM "room_charter_versions" AS prior
					WHERE prior."case_id" = charter."case_id"
						AND prior."fixture_namespace" = charter."fixture_namespace"
						AND prior."status" = 'superseded'
						AND prior."resolution_kind" IN ('bilateral_approval', 'unilateral_reduction')
						AND prior."version" = (
							SELECT max(candidate."version")
							FROM "room_charter_versions" AS candidate
							WHERE candidate."case_id" = charter."case_id"
								AND candidate."fixture_namespace" = charter."fixture_namespace"
								AND candidate."version" < charter."version"
								AND candidate."status" = 'superseded'
								AND candidate."resolution_kind" IN ('bilateral_approval', 'unilateral_reduction')
						)
						AND (
							(charter."mode" = 'mention' AND prior."mode" = 'guide')
							OR (
								charter."mode" = 'guide'
								AND prior."mode" = 'guide'
								AND prior."trigger_set" @> charter."trigger_set"
								AND NOT charter."trigger_set" @> prior."trigger_set"
							)
						)
				)
			)
	) THEN
		RAISE EXCEPTION 'phase_b_preflight: unilateral non-Human-Only charter is not a strict reduction from current authority';
	END IF;
END;
$$;--> statement-breakpoint
CREATE TABLE "relationship_room_preferences" (
	"room_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"archived_at" timestamp with time zone,
	"version" bigint DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "relationship_room_preferences_fixture_namespace_room_id_user_id_pk" PRIMARY KEY("fixture_namespace","room_id","user_id"),
	CONSTRAINT "relationship_room_preferences_version_positive" CHECK ("relationship_room_preferences"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "relationship_rooms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"message_sequence" bigint DEFAULT 0 NOT NULL,
	"event_sequence" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "relationship_rooms_sequences_nonnegative" CHECK ("relationship_rooms"."message_sequence" >= 0 and "relationship_rooms"."event_sequence" >= 0)
);
--> statement-breakpoint
ALTER TABLE "room_messages" DROP CONSTRAINT "room_messages_version_positive";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_version_positive";--> statement-breakpoint
ALTER TABLE "repair_cases" ALTER COLUMN "private_title" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_cases" ALTER COLUMN "incident_prompt_private" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_cases" ALTER COLUMN "desired_outcome_private" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "case_invitation_versions" ADD COLUMN "bound_charter_version_id" uuid;--> statement-breakpoint
ALTER TABLE "room_charter_versions" ADD COLUMN "room_id" uuid;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "room_id" uuid;--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "message_sequence" bigint;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "room_id" uuid;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "event_sequence" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_cases_room_scope_unique" ON "repair_cases" USING btree ("fixture_namespace","id","relationship_id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_rooms_namespace_id_unique" ON "relationship_rooms" USING btree ("fixture_namespace","id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_rooms_case_unique" ON "relationship_rooms" USING btree ("fixture_namespace","case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_rooms_case_identity_unique" ON "relationship_rooms" USING btree ("fixture_namespace","case_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_rooms_case_scope_unique" ON "relationship_rooms" USING btree ("fixture_namespace","case_id","relationship_id","id");--> statement-breakpoint
CREATE INDEX "relationship_rooms_relationship_activity_idx" ON "relationship_rooms" USING btree ("fixture_namespace","relationship_id","updated_at");--> statement-breakpoint
INSERT INTO "relationship_rooms" (
	"id",
	"case_id",
	"relationship_id",
	"message_sequence",
	"event_sequence",
	"created_at",
	"updated_at",
	"fixture_namespace"
)
SELECT
	(
		substr(md5(c."fixture_namespace" || ':' || c."id"::text), 1, 8) || '-' ||
		substr(md5(c."fixture_namespace" || ':' || c."id"::text), 9, 4) || '-' ||
		'5' || substr(md5(c."fixture_namespace" || ':' || c."id"::text), 14, 3) || '-' ||
		'8' || substr(md5(c."fixture_namespace" || ':' || c."id"::text), 18, 3) || '-' ||
		substr(md5(c."fixture_namespace" || ':' || c."id"::text), 21, 12)
	)::uuid,
	c."id",
	c."relationship_id",
	0,
	0,
	c."created_at",
	c."updated_at",
	c."fixture_namespace"
FROM "repair_cases" AS c;--> statement-breakpoint
UPDATE "room_charter_versions" AS charter
SET "room_id" = room."id"
FROM "relationship_rooms" AS room
WHERE room."fixture_namespace" = charter."fixture_namespace"
	AND room."case_id" = charter."case_id";--> statement-breakpoint
WITH ranked_messages AS (
	SELECT
		message."id",
		room."id" AS "room_id",
		row_number() OVER (
			PARTITION BY message."fixture_namespace", message."case_id"
			ORDER BY message."room_version", message."created_at", message."id"
		) AS "message_sequence"
	FROM "room_messages" AS message
	JOIN "relationship_rooms" AS room
		ON room."fixture_namespace" = message."fixture_namespace"
		AND room."case_id" = message."case_id"
)
UPDATE "room_messages" AS message
SET
	"room_id" = ranked."room_id",
	"message_sequence" = ranked."message_sequence"
FROM ranked_messages AS ranked
WHERE message."id" = ranked."id";--> statement-breakpoint
WITH ranked_events AS (
	SELECT
		event."id",
		room."id" AS "room_id",
		row_number() OVER (
			PARTITION BY event."fixture_namespace", event."case_id"
			ORDER BY event."room_version", event."created_at", event."id"
		) AS "event_sequence"
	FROM "room_domain_events" AS event
	JOIN "relationship_rooms" AS room
		ON room."fixture_namespace" = event."fixture_namespace"
		AND room."case_id" = event."case_id"
)
UPDATE "room_domain_events" AS event
SET
	"room_id" = ranked."room_id",
	"event_sequence" = ranked."event_sequence"
FROM ranked_events AS ranked
WHERE event."id" = ranked."id";--> statement-breakpoint
UPDATE "relationship_rooms" AS room
SET "message_sequence" = COALESCE((
	SELECT max(message."message_sequence")
	FROM "room_messages" AS message
	WHERE message."fixture_namespace" = room."fixture_namespace"
		AND message."room_id" = room."id"
), 0);--> statement-breakpoint
UPDATE "relationship_rooms" AS room
SET "event_sequence" = COALESCE((
	SELECT max(event."event_sequence")
	FROM "room_domain_events" AS event
	WHERE event."fixture_namespace" = room."fixture_namespace"
		AND event."room_id" = room."id"
), 0);--> statement-breakpoint
ALTER TABLE "relationship_room_preferences" ADD CONSTRAINT "relationship_room_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_room_preferences" ADD CONSTRAINT "relationship_room_preferences_room_scope_fk" FOREIGN KEY ("fixture_namespace","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_rooms" ADD CONSTRAINT "relationship_rooms_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_rooms" ADD CONSTRAINT "relationship_rooms_case_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id") REFERENCES "public"."repair_cases"("fixture_namespace","id","relationship_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "relationship_room_preferences_user_archive_idx" ON "relationship_room_preferences" USING btree ("fixture_namespace","user_id","archived_at");--> statement-breakpoint
ALTER TABLE "case_invitation_versions" ADD CONSTRAINT "case_invitation_versions_bound_charter_version_id_room_charter_versions_id_fk" FOREIGN KEY ("bound_charter_version_id") REFERENCES "public"."room_charter_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_charter_versions" ADD CONSTRAINT "room_charter_versions_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_messages_room_sequence_unique" ON "room_messages" USING btree ("fixture_namespace","room_id","message_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "room_domain_events_room_sequence_unique" ON "room_domain_events" USING btree ("fixture_namespace","room_id","event_sequence");--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_version_positive" CHECK ("room_messages"."version" > 0
        and "room_messages"."room_version" > 0
        and (("room_messages"."room_id" is null and "room_messages"."message_sequence" is null)
          or ("room_messages"."room_id" is not null and "room_messages"."message_sequence" > 0)));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_version_positive" CHECK ("room_domain_events"."room_version" > 0
        and (("room_domain_events"."room_id" is null and "room_domain_events"."event_sequence" is null)
          or ("room_domain_events"."room_id" is not null and "room_domain_events"."event_sequence" > 0)));--> statement-breakpoint
CREATE FUNCTION "relationship_rooms_derive_id"("namespace_value" text, "case_value" uuid) RETURNS uuid AS $$
	SELECT (
		substr(md5("namespace_value" || ':' || "case_value"::text), 1, 8) || '-' ||
		substr(md5("namespace_value" || ':' || "case_value"::text), 9, 4) || '-' ||
		'5' || substr(md5("namespace_value" || ':' || "case_value"::text), 14, 3) || '-' ||
		'8' || substr(md5("namespace_value" || ':' || "case_value"::text), 18, 3) || '-' ||
		substr(md5("namespace_value" || ':' || "case_value"::text), 21, 12)
	)::uuid
$$ LANGUAGE sql IMMUTABLE STRICT;--> statement-breakpoint
CREATE FUNCTION "repair_cases_create_relationship_room"() RETURNS trigger AS $$
BEGIN
	INSERT INTO "relationship_rooms" (
		"id", "case_id", "relationship_id", "created_at", "updated_at", "fixture_namespace"
	) VALUES (
		"relationship_rooms_derive_id"(NEW."fixture_namespace", NEW."id"),
		NEW."id",
		NEW."relationship_id",
		NEW."created_at",
		NEW."updated_at",
		NEW."fixture_namespace"
	)
	ON CONFLICT ("fixture_namespace", "case_id") DO NOTHING;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "repair_cases_create_relationship_room_after_insert"
AFTER INSERT ON "repair_cases"
FOR EACH ROW
EXECUTE FUNCTION "repair_cases_create_relationship_room"();--> statement-breakpoint
CREATE FUNCTION "room_charter_versions_assign_room"() RETURNS trigger AS $$
BEGIN
	IF NEW."room_id" IS NULL THEN
		SELECT room."id" INTO NEW."room_id"
		FROM "relationship_rooms" AS room
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id";
	END IF;
	IF NEW."room_id" IS NULL THEN
		RAISE EXCEPTION 'relationship Room identity is missing for charter Case';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "room_charter_versions_assign_room_before_insert"
BEFORE INSERT ON "room_charter_versions"
FOR EACH ROW
EXECUTE FUNCTION "room_charter_versions_assign_room"();--> statement-breakpoint
CREATE FUNCTION "case_invitation_versions_validate_charter_scope"() RETURNS trigger AS $$
BEGIN
	IF NEW."bound_charter_version_id" IS NOT NULL AND NOT EXISTS (
		SELECT 1
		FROM "case_invitations" AS invitation
		JOIN "room_charter_versions" AS charter
			ON charter."id" = NEW."bound_charter_version_id"
		WHERE invitation."id" = NEW."invitation_id"
			AND charter."case_id" = invitation."case_id"
			AND charter."fixture_namespace" = invitation."fixture_namespace"
			AND charter."status" = 'pending'
			AND charter."mode" = 'mention'
	) THEN
		RAISE EXCEPTION 'bound invitation charter is outside the invitation Case scope';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "case_invitation_versions_validate_charter_scope_before_write"
BEFORE INSERT OR UPDATE OF "bound_charter_version_id", "invitation_id" ON "case_invitation_versions"
FOR EACH ROW
EXECUTE FUNCTION "case_invitation_versions_validate_charter_scope"();--> statement-breakpoint
CREATE FUNCTION "room_messages_assign_identity_sequence"() RETURNS trigger AS $$
BEGIN
	IF NEW."room_id" IS NULL OR NEW."message_sequence" IS NULL THEN
		UPDATE "relationship_rooms" AS room
		SET
			"message_sequence" = room."message_sequence" + 1,
			"updated_at" = GREATEST(room."updated_at", NEW."created_at")
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
		RETURNING room."id", room."message_sequence"
		INTO NEW."room_id", NEW."message_sequence";
	ELSE
		UPDATE "relationship_rooms" AS room
		SET
			"message_sequence" = GREATEST(room."message_sequence", NEW."message_sequence"),
			"updated_at" = GREATEST(room."updated_at", NEW."created_at")
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
			AND room."id" = NEW."room_id";
	END IF;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'relationship Room identity is missing or mismatched for message Case';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "room_messages_assign_identity_sequence_before_insert"
BEFORE INSERT ON "room_messages"
FOR EACH ROW
EXECUTE FUNCTION "room_messages_assign_identity_sequence"();--> statement-breakpoint
CREATE FUNCTION "room_domain_events_assign_identity_sequence"() RETURNS trigger AS $$
BEGIN
	IF NEW."room_id" IS NULL OR NEW."event_sequence" IS NULL THEN
		UPDATE "relationship_rooms" AS room
		SET
			"event_sequence" = room."event_sequence" + 1,
			"updated_at" = GREATEST(room."updated_at", NEW."created_at")
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
		RETURNING room."id", room."event_sequence"
		INTO NEW."room_id", NEW."event_sequence";
	ELSE
		UPDATE "relationship_rooms" AS room
		SET
			"event_sequence" = GREATEST(room."event_sequence", NEW."event_sequence"),
			"updated_at" = GREATEST(room."updated_at", NEW."created_at")
		WHERE room."fixture_namespace" = NEW."fixture_namespace"
			AND room."case_id" = NEW."case_id"
			AND room."id" = NEW."room_id";
	END IF;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'relationship Room identity is missing or mismatched for event Case';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "room_domain_events_assign_identity_sequence_before_insert"
BEFORE INSERT ON "room_domain_events"
FOR EACH ROW
EXECUTE FUNCTION "room_domain_events_assign_identity_sequence"();
