CREATE TABLE "shared_runtime_room_heads" (
	"fixture_namespace" text NOT NULL,
	"room_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"history_policy_revision" text NOT NULL,
	"history_start_sequence" bigint NOT NULL,
	"continuity_epoch" bigint NOT NULL,
	"fence" bigint NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "shared_runtime_room_heads_pk" PRIMARY KEY("fixture_namespace","room_id"),
	CONSTRAINT "shared_runtime_room_heads_policy_revision_check" CHECK ("shared_runtime_room_heads"."history_policy_revision" = 'ecr_shared_history/1'),
	CONSTRAINT "shared_runtime_room_heads_identity_check" CHECK ("shared_runtime_room_heads"."history_start_sequence" > 0
        and "shared_runtime_room_heads"."continuity_epoch" > 0
        and "shared_runtime_room_heads"."fence" >= 0)
);
--> statement-breakpoint
ALTER TABLE "shared_runtime_room_heads" ADD CONSTRAINT "shared_runtime_room_heads_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION "shared_runtime_room_heads_guard_immutable_v1"() RETURNS trigger AS $$
BEGIN
  IF NEW.fixture_namespace IS DISTINCT FROM OLD.fixture_namespace
    OR NEW.room_id IS DISTINCT FROM OLD.room_id
    OR NEW.case_id IS DISTINCT FROM OLD.case_id
    OR NEW.relationship_id IS DISTINCT FROM OLD.relationship_id
    OR NEW.history_policy_revision IS DISTINCT FROM OLD.history_policy_revision
    OR NEW.history_start_sequence IS DISTINCT FROM OLD.history_start_sequence
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'shared_runtime_room_history_identity_immutable';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "shared_runtime_room_heads_guard_immutable"
BEFORE UPDATE ON "shared_runtime_room_heads"
FOR EACH ROW EXECUTE FUNCTION "shared_runtime_room_heads_guard_immutable_v1"();
