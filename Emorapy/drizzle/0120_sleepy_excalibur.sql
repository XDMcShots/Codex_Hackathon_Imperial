ALTER TYPE "public"."living_memory_envelope_generation_attempt_state" ADD VALUE 'failed_after_dispatch' BEFORE 'failed_before_dispatch';--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_attempts" DROP CONSTRAINT "living_memory_envelope_attempts_shape";--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_attempts" ADD COLUMN "resolution_deadline_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_attempts" ADD CONSTRAINT "living_memory_envelope_attempts_shape" CHECK ("living_memory_envelope_generation_attempts"."ordinal" > 0
        and "living_memory_envelope_generation_attempts"."task_id" in ('participant_support_envelope_advisor', 'relationship_support_envelope_advisor')
        and "living_memory_envelope_generation_attempts"."advisor_contract_version" = 'living_memory_support_envelope_advisor.v1'
        and "living_memory_envelope_generation_attempts"."request_digest" ~ '^[a-f0-9]{64}$'
        and ("living_memory_envelope_generation_attempts"."client_request_id_digest" is null or "living_memory_envelope_generation_attempts"."client_request_id_digest" ~ '^[a-f0-9]{64}$')
        and ("living_memory_envelope_generation_attempts"."output_hash" is null or "living_memory_envelope_generation_attempts"."output_hash" ~ '^[a-f0-9]{64}$')
        and (
          ("living_memory_envelope_generation_attempts"."state" in ('reserved', 'dispatch_authorized')
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is null
            and "living_memory_envelope_generation_attempts"."output_hash" is null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is null
            and "living_memory_envelope_generation_attempts"."resolution_deadline_at" is null
            and "living_memory_envelope_generation_attempts"."completed_at" is null)
          or ("living_memory_envelope_generation_attempts"."state" = 'dispatched'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is not null
            and "living_memory_envelope_generation_attempts"."output_hash" is null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is not null
            and "living_memory_envelope_generation_attempts"."resolution_deadline_at" > "living_memory_envelope_generation_attempts"."dispatched_at"
            and "living_memory_envelope_generation_attempts"."completed_at" is null)
          or ("living_memory_envelope_generation_attempts"."state" = 'completed'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is not null
            and "living_memory_envelope_generation_attempts"."output_hash" is not null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is not null
            and "living_memory_envelope_generation_attempts"."resolution_deadline_at" > "living_memory_envelope_generation_attempts"."dispatched_at"
            and "living_memory_envelope_generation_attempts"."completed_at" is not null
            and "living_memory_envelope_generation_attempts"."completed_at" < "living_memory_envelope_generation_attempts"."resolution_deadline_at")
          or ("living_memory_envelope_generation_attempts"."state" = 'failed_after_dispatch'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is not null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is not null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is not null
            and "living_memory_envelope_generation_attempts"."resolution_deadline_at" > "living_memory_envelope_generation_attempts"."dispatched_at"
            and "living_memory_envelope_generation_attempts"."completed_at" is not null
            and "living_memory_envelope_generation_attempts"."completed_at" < "living_memory_envelope_generation_attempts"."resolution_deadline_at")
          or ("living_memory_envelope_generation_attempts"."state" = 'failed_before_dispatch'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is null
            and "living_memory_envelope_generation_attempts"."output_hash" is null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is not null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is null
            and "living_memory_envelope_generation_attempts"."resolution_deadline_at" is null
            and "living_memory_envelope_generation_attempts"."completed_at" is not null)
          or ("living_memory_envelope_generation_attempts"."state" = 'delivery_unknown'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is not null
            and "living_memory_envelope_generation_attempts"."output_hash" is null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is not null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is not null
            and "living_memory_envelope_generation_attempts"."resolution_deadline_at" > "living_memory_envelope_generation_attempts"."dispatched_at"
            and "living_memory_envelope_generation_attempts"."completed_at" is not null)
        ));--> statement-breakpoint
CREATE FUNCTION "living_memory_envelope_attempt_transition_guard_v1"() RETURNS trigger AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.generation_set_id <> OLD.generation_set_id
     OR NEW.lane_id <> OLD.lane_id
     OR NEW.ordinal <> OLD.ordinal
     OR NEW.task_id <> OLD.task_id
     OR NEW.advisor_contract_version <> OLD.advisor_contract_version
     OR NEW.request_digest <> OLD.request_digest
     OR NEW.created_at <> OLD.created_at
     OR NEW.fixture_namespace <> OLD.fixture_namespace THEN
    RAISE EXCEPTION 'living memory envelope attempt identity is immutable';
  END IF;

  IF OLD.state = NEW.state THEN
    RAISE EXCEPTION 'living memory envelope attempt transition must advance state';
  END IF;

  IF NOT (
    (OLD.state = 'reserved' AND NEW.state IN ('dispatch_authorized', 'failed_before_dispatch'))
    OR (OLD.state = 'dispatch_authorized' AND NEW.state IN ('dispatched', 'failed_before_dispatch'))
    OR (OLD.state = 'dispatched' AND NEW.state IN ('completed', 'failed_after_dispatch', 'delivery_unknown'))
  ) THEN
    RAISE EXCEPTION 'invalid living memory envelope attempt transition';
  END IF;

  IF OLD.client_request_id_digest IS NOT NULL
     AND NEW.client_request_id_digest IS DISTINCT FROM OLD.client_request_id_digest THEN
    RAISE EXCEPTION 'living memory envelope client request identity is immutable';
  END IF;
  IF OLD.dispatched_at IS NOT NULL
     AND NEW.dispatched_at IS DISTINCT FROM OLD.dispatched_at THEN
    RAISE EXCEPTION 'living memory envelope dispatch time is immutable';
  END IF;
  IF OLD.resolution_deadline_at IS NOT NULL
     AND NEW.resolution_deadline_at IS DISTINCT FROM OLD.resolution_deadline_at THEN
    RAISE EXCEPTION 'living memory envelope resolution deadline is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "living_memory_envelope_attempt_transition_guard"
BEFORE UPDATE ON "living_memory_envelope_generation_attempts"
FOR EACH ROW EXECUTE FUNCTION "living_memory_envelope_attempt_transition_guard_v1"();--> statement-breakpoint
CREATE FUNCTION "living_memory_envelope_lane_transition_guard_v1"() RETURNS trigger AS $$
BEGIN
  IF OLD.state = NEW.state THEN
    RAISE EXCEPTION 'living memory envelope lane transition must advance state';
  END IF;
  IF NOT (
    (OLD.state = 'pending' AND NEW.state IN ('generated_complete', 'terminal_failed', 'delivery_unknown'))
    OR (OLD.state = 'generated_complete' AND NEW.state = 'terminal_failed')
  ) THEN
    RAISE EXCEPTION 'invalid living memory envelope lane transition';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "living_memory_envelope_lane_transition_guard"
BEFORE UPDATE ON "living_memory_envelope_generation_lanes"
FOR EACH ROW EXECUTE FUNCTION "living_memory_envelope_lane_transition_guard_v1"();--> statement-breakpoint
CREATE FUNCTION "living_memory_envelope_set_transition_guard_v1"() RETURNS trigger AS $$
BEGIN
  IF OLD.state = NEW.state THEN
    RETURN NEW;
  END IF;
  IF NOT (
    (OLD.state = 'preparing' AND NEW.state IN ('complete_unpublished', 'terminal_failed', 'delivery_unknown'))
    OR (OLD.state = 'complete_unpublished' AND NEW.state IN ('published', 'terminal_failed'))
  ) THEN
    RAISE EXCEPTION 'invalid living memory envelope set transition';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "living_memory_envelope_set_transition_guard"
BEFORE UPDATE ON "living_memory_envelope_generation_sets"
FOR EACH ROW EXECUTE FUNCTION "living_memory_envelope_set_transition_guard_v1"();--> statement-breakpoint
CREATE FUNCTION "living_memory_envelope_generation_envelopes_immutable_v1"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'living_memory_envelope_generation_envelopes are immutable';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "living_memory_envelope_generation_envelopes_immutable"
BEFORE UPDATE ON "living_memory_envelope_generation_envelopes"
FOR EACH ROW EXECUTE FUNCTION "living_memory_envelope_generation_envelopes_immutable_v1"();
