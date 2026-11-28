DROP INDEX "provider_availability_gates_identity_unique";--> statement-breakpoint
ALTER TABLE "provider_availability_gates" ADD CONSTRAINT "provider_availability_gates_identity_unique" UNIQUE("fixture_namespace","gate_id");--> statement-breakpoint
ALTER TABLE "provider_operation_availability_bindings" ADD CONSTRAINT "provider_operation_availability_bindings_gate_fk" FOREIGN KEY ("fixture_namespace","gate_id") REFERENCES "public"."provider_availability_gates"("fixture_namespace","gate_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION "provider_exposure_attempt_availability_admission_v1"() RETURNS trigger AS $$
DECLARE
  bound_gate_id uuid;
  bound_revision bigint;
  current_state text;
  current_revision bigint;
  current_not_before timestamptz;
BEGIN
  SELECT gate_id, observed_revision
    INTO bound_gate_id, bound_revision
  FROM "provider_operation_availability_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "node_id" = NEW."node_id";

  IF FOUND THEN
    IF NEW."availability_gate_id" IS DISTINCT FROM bound_gate_id
      OR NEW."availability_revision" IS DISTINCT FROM bound_revision THEN
      RAISE EXCEPTION 'provider_exposure_attempt_availability_binding_required';
    END IF;

    SELECT state, revision, not_before
      INTO current_state, current_revision, current_not_before
    FROM "provider_availability_gates"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "gate_id" = bound_gate_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'provider_exposure_attempt_availability_gate_missing';
    END IF;
    IF current_revision IS DISTINCT FROM bound_revision THEN
      RAISE EXCEPTION 'provider_exposure_attempt_availability_revision_stale';
    END IF;
    IF current_state <> 'available' THEN
      RAISE EXCEPTION 'provider_exposure_attempt_availability_blocked';
    END IF;
    IF current_not_before IS NOT NULL AND current_not_before > current_timestamp THEN
      RAISE EXCEPTION 'provider_exposure_attempt_availability_not_before';
    END IF;
  ELSIF NEW."availability_gate_id" IS NOT NULL
    OR NEW."availability_revision" IS NOT NULL THEN
    RAISE EXCEPTION 'provider_exposure_attempt_availability_unexpected';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_availability_admission"
BEFORE INSERT ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_exposure_attempt_availability_admission_v1"();
