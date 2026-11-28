CREATE TYPE "public"."living_memory_envelope_publication_invalidation_reason" AS ENUM('projection_replaced', 'authority_stale', 'relationship_unavailable', 'validity_expired', 'current_drift');--> statement-breakpoint
CREATE TYPE "public"."living_memory_envelope_publication_pointer_state" AS ENUM('current', 'invalidated');--> statement-breakpoint
CREATE TYPE "public"."living_memory_envelope_publication_version_kind" AS ENUM('published', 'invalidated');--> statement-breakpoint
ALTER TYPE "public"."living_memory_envelope_generation_set_state" ADD VALUE 'published' BEFORE 'terminal_failed';--> statement-breakpoint
CREATE TABLE "living_memory_envelope_publication_pointers" (
	"relationship_id" uuid PRIMARY KEY NOT NULL,
	"publication_version_id" uuid NOT NULL,
	"publication_version" bigint NOT NULL,
	"generation_set_id" uuid NOT NULL,
	"state" "living_memory_envelope_publication_pointer_state" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_envelope_pointer_shape" CHECK ("living_memory_envelope_publication_pointers"."publication_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "living_memory_envelope_publication_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"relationship_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"previous_version_id" uuid,
	"generation_set_id" uuid NOT NULL,
	"kind" "living_memory_envelope_publication_version_kind" NOT NULL,
	"invalidation_reason" "living_memory_envelope_publication_invalidation_reason",
	"idempotency_key" text,
	"request_fingerprint" text,
	"policy_version" text,
	"role" text,
	"pacing" text,
	"acknowledgement_order" text,
	"question_load" text,
	"resolution_pressure" text,
	"wording_directness" text,
	"policy_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_envelope_publication_version_shape" CHECK ("living_memory_envelope_publication_versions"."version" > 0
        and ("living_memory_envelope_publication_versions"."previous_version_id" is null or "living_memory_envelope_publication_versions"."previous_version_id" <> "living_memory_envelope_publication_versions"."id")
        and (
          ("living_memory_envelope_publication_versions"."version" = 1 and "living_memory_envelope_publication_versions"."previous_version_id" is null)
          or ("living_memory_envelope_publication_versions"."version" > 1 and "living_memory_envelope_publication_versions"."previous_version_id" is not null)
        )
        and (
          ("living_memory_envelope_publication_versions"."kind" = 'published'
            and "living_memory_envelope_publication_versions"."invalidation_reason" is null
            and "living_memory_envelope_publication_versions"."idempotency_key" ~ '^[A-Za-z0-9_-]{8,128}$'
            and "living_memory_envelope_publication_versions"."request_fingerprint" ~ '^[a-f0-9]{64}$'
            and "living_memory_envelope_publication_versions"."policy_version" = 'living_memory_room_support_policy.v1'
            and "living_memory_envelope_publication_versions"."role" = 'actor_free_non_evidence_room_policy'
            and "living_memory_envelope_publication_versions"."pacing" in ('standard', 'one_step')
            and "living_memory_envelope_publication_versions"."acknowledgement_order" in ('standard', 'impact_before_explanation')
            and "living_memory_envelope_publication_versions"."question_load" in ('standard', 'at_most_one')
            and "living_memory_envelope_publication_versions"."resolution_pressure" in ('standard', 'no_immediate_resolution')
            and "living_memory_envelope_publication_versions"."wording_directness" in ('balanced', 'gentle')
            and "living_memory_envelope_publication_versions"."policy_hash" ~ '^[a-f0-9]{64}$')
          or ("living_memory_envelope_publication_versions"."kind" = 'invalidated'
            and "living_memory_envelope_publication_versions"."invalidation_reason" is not null
            and "living_memory_envelope_publication_versions"."idempotency_key" is null
            and "living_memory_envelope_publication_versions"."request_fingerprint" is null
            and "living_memory_envelope_publication_versions"."policy_version" is null
            and "living_memory_envelope_publication_versions"."role" is null
            and "living_memory_envelope_publication_versions"."pacing" is null
            and "living_memory_envelope_publication_versions"."acknowledgement_order" is null
            and "living_memory_envelope_publication_versions"."question_load" is null
            and "living_memory_envelope_publication_versions"."resolution_pressure" is null
            and "living_memory_envelope_publication_versions"."wording_directness" is null
            and "living_memory_envelope_publication_versions"."policy_hash" is null)
        ))
);
--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_sets" DROP CONSTRAINT "living_memory_envelope_sets_shape";--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_pointer_namespace_relationship_unique" ON "living_memory_envelope_publication_pointers" USING btree ("fixture_namespace","relationship_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_publication_version_unique" ON "living_memory_envelope_publication_versions" USING btree ("fixture_namespace","relationship_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_publication_namespace_id_unique" ON "living_memory_envelope_publication_versions" USING btree ("fixture_namespace","id","relationship_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_publication_set_unique" ON "living_memory_envelope_publication_versions" USING btree ("fixture_namespace","generation_set_id") WHERE "living_memory_envelope_publication_versions"."kind" = 'published';--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_publication_idempotency_unique" ON "living_memory_envelope_publication_versions" USING btree ("fixture_namespace","relationship_id","idempotency_key") WHERE "living_memory_envelope_publication_versions"."kind" = 'published';--> statement-breakpoint
CREATE INDEX "living_memory_envelope_publication_generation_idx" ON "living_memory_envelope_publication_versions" USING btree ("fixture_namespace","generation_set_id","kind");--> statement-breakpoint
ALTER TABLE "living_memory_envelope_publication_pointers" ADD CONSTRAINT "living_memory_envelope_publication_pointers_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_publication_pointers" ADD CONSTRAINT "living_memory_envelope_pointer_publication_fk" FOREIGN KEY ("fixture_namespace","publication_version_id","relationship_id") REFERENCES "public"."living_memory_envelope_publication_versions"("fixture_namespace","id","relationship_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_publication_pointers" ADD CONSTRAINT "living_memory_envelope_pointer_generation_fk" FOREIGN KEY ("fixture_namespace","generation_set_id","relationship_id") REFERENCES "public"."living_memory_envelope_generation_sets"("fixture_namespace","id","relationship_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_publication_versions" ADD CONSTRAINT "living_memory_envelope_publication_versions_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_publication_versions" ADD CONSTRAINT "living_memory_envelope_publication_generation_fk" FOREIGN KEY ("fixture_namespace","generation_set_id","relationship_id") REFERENCES "public"."living_memory_envelope_generation_sets"("fixture_namespace","id","relationship_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_sets" ADD CONSTRAINT "living_memory_envelope_sets_shape" CHECK ("living_memory_envelope_generation_sets"."relationship_version" > 0
        and "living_memory_envelope_generation_sets"."authority_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_envelope_generation_sets"."source_policy_version" = 'living_memory_support_envelope_source.v1'
        and "living_memory_envelope_generation_sets"."advisor_contract_version" = 'living_memory_support_envelope_advisor.v1'
        and "living_memory_envelope_generation_sets"."envelope_policy_version" = 'living_memory_support_envelope.v1'
        and "living_memory_envelope_generation_sets"."generation_set_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_envelope_generation_sets"."idempotency_key" ~ '^[A-Za-z0-9_-]{8,128}$'
        and "living_memory_envelope_generation_sets"."request_fingerprint" ~ '^[a-f0-9]{64}$'
        and ("living_memory_envelope_generation_sets"."valid_through" is null or "living_memory_envelope_generation_sets"."valid_through" > "living_memory_envelope_generation_sets"."created_at")
        and (
          ("living_memory_envelope_generation_sets"."state" = 'preparing'
            and "living_memory_envelope_generation_sets"."terminal_reason" is null
            and "living_memory_envelope_generation_sets"."completed_at" is null)
          or ("living_memory_envelope_generation_sets"."state" = 'complete_unpublished'
            and "living_memory_envelope_generation_sets"."terminal_reason" is null
            and "living_memory_envelope_generation_sets"."completed_at" is not null)
          or ("living_memory_envelope_generation_sets"."state" = 'published'
            and "living_memory_envelope_generation_sets"."terminal_reason" is null
            and "living_memory_envelope_generation_sets"."completed_at" is not null)
          or ("living_memory_envelope_generation_sets"."state" in ('terminal_failed', 'delivery_unknown')
            and "living_memory_envelope_generation_sets"."terminal_reason" is not null
            and "living_memory_envelope_generation_sets"."completed_at" is not null)
        ));--> statement-breakpoint
CREATE FUNCTION "living_memory_envelope_publication_versions_immutable_v1"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'living_memory_envelope_publication_versions are append-only';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "living_memory_envelope_publication_versions_immutable"
BEFORE UPDATE OR DELETE ON "living_memory_envelope_publication_versions"
FOR EACH ROW EXECUTE FUNCTION "living_memory_envelope_publication_versions_immutable_v1"();--> statement-breakpoint
CREATE FUNCTION "living_memory_envelope_publication_pointer_guard_v1"() RETURNS trigger AS $$
DECLARE
  event_kind living_memory_envelope_publication_version_kind;
  event_version bigint;
  event_generation_set_id uuid;
BEGIN
  SELECT kind, version, generation_set_id
    INTO event_kind, event_version, event_generation_set_id
    FROM living_memory_envelope_publication_versions
   WHERE fixture_namespace = NEW.fixture_namespace
     AND relationship_id = NEW.relationship_id
     AND id = NEW.publication_version_id;
  IF NOT FOUND
     OR event_version <> NEW.publication_version
     OR event_generation_set_id <> NEW.generation_set_id
     OR (NEW.state = 'current' AND event_kind <> 'published')
     OR (NEW.state = 'invalidated' AND event_kind <> 'invalidated') THEN
    RAISE EXCEPTION 'living memory envelope publication pointer does not match its exact event';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "living_memory_envelope_publication_pointer_guard"
BEFORE INSERT OR UPDATE ON "living_memory_envelope_publication_pointers"
FOR EACH ROW EXECUTE FUNCTION "living_memory_envelope_publication_pointer_guard_v1"();--> statement-breakpoint
CREATE FUNCTION "living_memory_envelope_generation_publish_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF NEW.state = 'published' AND OLD.state <> 'complete_unpublished' THEN
    RAISE EXCEPTION 'only a complete unpublished generation set may publish';
  END IF;
  IF OLD.state = 'published' AND NEW.state <> 'published' THEN
    RAISE EXCEPTION 'a published generation set cannot return to preparation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "living_memory_envelope_generation_publish_transition"
BEFORE UPDATE ON "living_memory_envelope_generation_sets"
FOR EACH ROW EXECUTE FUNCTION "living_memory_envelope_generation_publish_transition_v1"();
