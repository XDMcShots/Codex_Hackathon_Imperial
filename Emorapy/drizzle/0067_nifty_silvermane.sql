DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "room_messages" AS message
    LEFT JOIN "room_message_retrospective_grants" AS grant_record
      ON grant_record."id" = message."retrospective_grant_id"
      AND grant_record."version" = message."retrospective_grant_version"
    WHERE message."retrospective_grant_id" IS NOT NULL
      AND grant_record."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'ctx004a_preflight: Room-message retrospective grant version mismatch';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_retrospective_grant_version_fk" FOREIGN KEY ("retrospective_grant_id","retrospective_grant_version") REFERENCES "public"."room_message_retrospective_grants"("id","version") ON DELETE restrict ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "room_messages" VALIDATE CONSTRAINT "room_messages_retrospective_grant_version_fk";
