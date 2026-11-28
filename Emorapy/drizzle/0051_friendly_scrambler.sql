ALTER TABLE "private_messages" DROP CONSTRAINT "private_messages_version_positive";--> statement-breakpoint
DROP INDEX "private_messages_thread_order_idx";--> statement-breakpoint
ALTER TABLE "private_messages" ADD COLUMN "thread_sequence" bigint;--> statement-breakpoint
WITH ranked_messages AS (
	SELECT "id", row_number() OVER (
		PARTITION BY "fixture_namespace", "thread_id"
		ORDER BY "created_at", "id"
	) AS "sequence"
	FROM "private_messages"
)
UPDATE "private_messages"
SET "thread_sequence" = ranked_messages."sequence"
FROM ranked_messages
WHERE "private_messages"."id" = ranked_messages."id";--> statement-breakpoint
CREATE FUNCTION "private_messages_assign_thread_sequence"() RETURNS trigger AS $$
BEGIN
	IF NEW."thread_sequence" IS NULL THEN
		SELECT "version" INTO NEW."thread_sequence"
		FROM "private_threads"
		WHERE "id" = NEW."thread_id"
			AND "fixture_namespace" = NEW."fixture_namespace";
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_messages_assign_thread_sequence_before_insert"
BEFORE INSERT ON "private_messages"
FOR EACH ROW
EXECUTE FUNCTION "private_messages_assign_thread_sequence"();--> statement-breakpoint
ALTER TABLE "private_messages" ALTER COLUMN "thread_sequence" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "private_messages_thread_sequence_unique" ON "private_messages" USING btree ("fixture_namespace","thread_id","thread_sequence");--> statement-breakpoint
ALTER TABLE "private_messages" ADD CONSTRAINT "private_messages_version_positive" CHECK ("private_messages"."version" > 0 and "private_messages"."thread_sequence" > 0);
