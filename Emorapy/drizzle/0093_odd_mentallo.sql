CREATE TYPE "public"."shared_exact_context_dependency_kind" AS ENUM('correction', 'dispute', 'reply', 'quote', 'referent');--> statement-breakpoint
CREATE TABLE "room_message_exact_context_dependencies" (
	"fixture_namespace" text NOT NULL,
	"case_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"dependent_message_id" uuid NOT NULL,
	"dependent_message_version" bigint NOT NULL,
	"dependent_message_sequence" bigint NOT NULL,
	"dependency_message_id" uuid NOT NULL,
	"dependency_message_version" bigint NOT NULL,
	"dependency_message_sequence" bigint NOT NULL,
	"dependency_kind" "shared_exact_context_dependency_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_message_exact_context_dependencies_fixture_namespace_dependent_message_id_dependent_message_version_dependency_message_id_dependency_message_version_pk" PRIMARY KEY("fixture_namespace","dependent_message_id","dependent_message_version","dependency_message_id","dependency_message_version"),
	CONSTRAINT "room_message_exact_context_dependencies_shape" CHECK ("room_message_exact_context_dependencies"."dependent_message_version" > 0
        and "room_message_exact_context_dependencies"."dependency_message_version" > 0
        and "room_message_exact_context_dependencies"."dependent_message_id" <> "room_message_exact_context_dependencies"."dependency_message_id"
        and "room_message_exact_context_dependencies"."dependency_message_sequence" > 0
        and "room_message_exact_context_dependencies"."dependency_message_sequence" < "room_message_exact_context_dependencies"."dependent_message_sequence")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "room_messages_exact_context_identity_unique" ON "room_messages" USING btree ("fixture_namespace","case_id","room_id","id","version","message_sequence");--> statement-breakpoint
ALTER TABLE "room_message_exact_context_dependencies" ADD CONSTRAINT "room_message_exact_context_dependencies_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_exact_context_dependencies" ADD CONSTRAINT "room_message_exact_context_dependencies_dependent_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id","dependent_message_id","dependent_message_version","dependent_message_sequence") REFERENCES "public"."room_messages"("fixture_namespace","case_id","room_id","id","version","message_sequence") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_message_exact_context_dependencies" ADD CONSTRAINT "room_message_exact_context_dependencies_dependency_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id","dependency_message_id","dependency_message_version","dependency_message_sequence") REFERENCES "public"."room_messages"("fixture_namespace","case_id","room_id","id","version","message_sequence") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "room_message_exact_context_dependencies_dependent_idx" ON "room_message_exact_context_dependencies" USING btree ("fixture_namespace","room_id","dependent_message_sequence","dependent_message_id");--> statement-breakpoint
CREATE FUNCTION "room_message_exact_context_dependencies_guard_human_insert_v1"() RETURNS trigger AS $$
BEGIN
	IF NOT EXISTS (
		SELECT 1
		FROM "room_messages" AS dependent
		JOIN "room_messages" AS dependency
			ON dependency."fixture_namespace" = NEW."fixture_namespace"
			AND dependency."case_id" = NEW."case_id"
			AND dependency."room_id" = NEW."room_id"
			AND dependency."id" = NEW."dependency_message_id"
			AND dependency."version" = NEW."dependency_message_version"
			AND dependency."message_sequence" = NEW."dependency_message_sequence"
		WHERE dependent."fixture_namespace" = NEW."fixture_namespace"
			AND dependent."case_id" = NEW."case_id"
			AND dependent."room_id" = NEW."room_id"
			AND dependent."id" = NEW."dependent_message_id"
			AND dependent."version" = NEW."dependent_message_version"
			AND dependent."message_sequence" = NEW."dependent_message_sequence"
			AND dependent."author_type" = 'human'
			AND dependency."author_type" = 'human'
	) THEN
		RAISE EXCEPTION 'ctx004b2_write_fence: Shared exact-context dependency endpoints must be Human messages';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "room_message_exact_context_dependencies_guard_human_insert"
BEFORE INSERT ON "room_message_exact_context_dependencies"
FOR EACH ROW
EXECUTE FUNCTION "room_message_exact_context_dependencies_guard_human_insert_v1"();--> statement-breakpoint
CREATE FUNCTION "room_message_exact_context_dependencies_guard_append_only_v1"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'ctx004b2_write_fence: Shared exact-context dependency edges are append-only';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "room_message_exact_context_dependencies_guard_append_only"
BEFORE UPDATE OR DELETE ON "room_message_exact_context_dependencies"
FOR EACH ROW
EXECUTE FUNCTION "room_message_exact_context_dependencies_guard_append_only_v1"();
