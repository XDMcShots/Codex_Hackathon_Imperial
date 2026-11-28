ALTER TABLE "room_messages" DROP CONSTRAINT "room_messages_version_positive";--> statement-breakpoint
DROP INDEX "room_messages_case_created_idx";--> statement-breakpoint
ALTER TABLE "room_messages" ADD COLUMN "room_version" bigint;--> statement-breakpoint
WITH ranked_messages AS (
	SELECT
		"room_messages"."id",
		"repair_cases"."version" - count(*) OVER (PARTITION BY "room_messages"."case_id") + row_number() OVER (PARTITION BY "room_messages"."case_id" ORDER BY "room_messages"."created_at", "room_messages"."id") AS "derived_room_version"
	FROM "room_messages"
	INNER JOIN "repair_cases" ON "repair_cases"."id" = "room_messages"."case_id"
)
UPDATE "room_messages"
SET "room_version" = ranked_messages."derived_room_version"
FROM ranked_messages
WHERE "room_messages"."id" = ranked_messages."id";--> statement-breakpoint
ALTER TABLE "room_messages" ALTER COLUMN "room_version" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "room_messages_case_created_idx" ON "room_messages" USING btree ("fixture_namespace","case_id","room_version","id");--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_version_positive" CHECK ("room_messages"."version" > 0 and "room_messages"."room_version" > 0);
