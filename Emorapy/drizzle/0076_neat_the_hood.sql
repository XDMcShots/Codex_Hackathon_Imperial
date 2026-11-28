ALTER TABLE "provider_budget_reservations" DROP CONSTRAINT "provider_budget_reservations_state_check";--> statement-breakpoint
ALTER TABLE "provider_budget_reservations" DROP CONSTRAINT "provider_budget_reservations_amount_check";--> statement-breakpoint
ALTER TABLE "provider_budget_reservations" ADD CONSTRAINT "provider_budget_reservations_state_check" CHECK ("provider_budget_reservations"."state" in ('denied', 'reserved', 'retained_unknown', 'overrun', 'settled', 'released'));--> statement-breakpoint
ALTER TABLE "provider_budget_reservations" ADD CONSTRAINT "provider_budget_reservations_amount_check" CHECK ("provider_budget_reservations"."reserved_input_tokens" >= 0
        and "provider_budget_reservations"."reserved_output_tokens" >= 0
        and "provider_budget_reservations"."reserved_nano_usd" >= 0
        and "provider_budget_reservations"."committed_input_tokens" >= 0
        and "provider_budget_reservations"."committed_output_tokens" >= 0
        and "provider_budget_reservations"."committed_nano_usd" >= 0
        and "provider_budget_reservations"."actual_input_tokens" >= 0
        and "provider_budget_reservations"."actual_output_tokens" >= 0
        and "provider_budget_reservations"."actual_nano_usd" >= 0
        and "provider_budget_reservations"."committed_input_tokens" <= "provider_budget_reservations"."reserved_input_tokens"
        and "provider_budget_reservations"."committed_output_tokens" <= "provider_budget_reservations"."reserved_output_tokens"
        and "provider_budget_reservations"."committed_nano_usd" <= "provider_budget_reservations"."reserved_nano_usd");
--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts"
ADD CONSTRAINT "provider_exposure_attempts_scoped_node_fk"
FOREIGN KEY ("fixture_namespace", "graph_id", "node_id")
REFERENCES "provider_operation_nodes" ("fixture_namespace", "graph_id", "node_id")
ON DELETE RESTRICT;
--> statement-breakpoint
CREATE FUNCTION "provider_operation_immutable_record_v1"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'provider_operation_immutable_record';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_operation_graphs_immutable"
BEFORE UPDATE OR DELETE ON "provider_operation_graphs"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_operation_nodes_immutable"
BEFORE UPDATE OR DELETE ON "provider_operation_nodes"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_operation_branch_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_operation_branch_delete_forbidden';
  END IF;
  IF NEW."branch_id" IS DISTINCT FROM OLD."branch_id"
    OR NEW."graph_id" IS DISTINCT FROM OLD."graph_id"
    OR NEW."branch_group_key" IS DISTINCT FROM OLD."branch_group_key"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'provider_operation_branch_identity_immutable';
  END IF;
  IF OLD."state" <> 'pending'
    OR NEW."state" NOT IN ('primary_selected', 'fallback_selected', 'terminated')
    OR NEW."version" <> OLD."version" + 1 THEN
    RAISE EXCEPTION 'provider_operation_branch_transition_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_operation_branches_transition"
BEFORE UPDATE OR DELETE ON "provider_operation_branches"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_branch_transition_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_budget_reservation_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_budget_reservation_delete_forbidden';
  END IF;
  IF NEW."reservation_id" IS DISTINCT FROM OLD."reservation_id"
    OR NEW."graph_id" IS DISTINCT FROM OLD."graph_id"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
    OR NEW."reserved_input_tokens" IS DISTINCT FROM OLD."reserved_input_tokens"
    OR NEW."reserved_output_tokens" IS DISTINCT FROM OLD."reserved_output_tokens"
    OR NEW."reserved_nano_usd" IS DISTINCT FROM OLD."reserved_nano_usd"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'provider_budget_reservation_identity_immutable';
  END IF;
  IF NEW."revision" <> OLD."revision" + 1
    OR NEW."committed_input_tokens" < OLD."committed_input_tokens"
    OR NEW."committed_output_tokens" < OLD."committed_output_tokens"
    OR NEW."committed_nano_usd" < OLD."committed_nano_usd"
    OR NEW."actual_input_tokens" < OLD."actual_input_tokens"
    OR NEW."actual_output_tokens" < OLD."actual_output_tokens"
    OR NEW."actual_nano_usd" < OLD."actual_nano_usd" THEN
    RAISE EXCEPTION 'provider_budget_reservation_transition_invalid';
  END IF;
  IF OLD."state" IN ('retained_unknown', 'overrun', 'settled', 'released')
    AND NEW."state" <> OLD."state" THEN
    RAISE EXCEPTION 'provider_budget_reservation_state_terminal';
  END IF;
  IF OLD."state" = 'denied' AND NEW."state" <> 'denied' THEN
    RAISE EXCEPTION 'provider_budget_reservation_denial_terminal';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_budget_reservations_transition"
BEFORE UPDATE OR DELETE ON "provider_budget_reservations"
FOR EACH ROW EXECUTE FUNCTION "provider_budget_reservation_transition_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_exposure_attempt_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_exposure_attempt_delete_forbidden';
  END IF;
  IF NEW."attempt_id" IS DISTINCT FROM OLD."attempt_id"
    OR NEW."graph_id" IS DISTINCT FROM OLD."graph_id"
    OR NEW."node_id" IS DISTINCT FROM OLD."node_id"
    OR NEW."client_request_id" IS DISTINCT FROM OLD."client_request_id"
    OR NEW."dispatched_at" IS DISTINCT FROM OLD."dispatched_at"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace" THEN
    RAISE EXCEPTION 'provider_exposure_attempt_identity_immutable';
  END IF;
  IF OLD."provider_outcome" <> 'dispatched'
    AND (NEW."provider_outcome" IS DISTINCT FROM OLD."provider_outcome"
      OR NEW."provider_request_id" IS DISTINCT FROM OLD."provider_request_id"
      OR NEW."provider_terminal_at" IS DISTINCT FROM OLD."provider_terminal_at"
      OR NEW."failure_class" IS DISTINCT FROM OLD."failure_class"
      OR NEW."actual_input_tokens" IS DISTINCT FROM OLD."actual_input_tokens"
      OR NEW."actual_output_tokens" IS DISTINCT FROM OLD."actual_output_tokens"
      OR NEW."actual_nano_usd" IS DISTINCT FROM OLD."actual_nano_usd") THEN
    RAISE EXCEPTION 'provider_exposure_attempt_provider_terminal';
  END IF;
  IF OLD."provider_outcome" = 'dispatched'
    AND NEW."provider_outcome" NOT IN ('dispatched', 'completed', 'failed', 'delivery_unknown') THEN
    RAISE EXCEPTION 'provider_exposure_attempt_provider_transition_invalid';
  END IF;
  IF OLD."validation_outcome" <> 'pending'
    AND (NEW."validation_outcome" IS DISTINCT FROM OLD."validation_outcome"
      OR NEW."validation_outcome_code" IS DISTINCT FROM OLD."validation_outcome_code"
      OR NEW."validated_at" IS DISTINCT FROM OLD."validated_at") THEN
    RAISE EXCEPTION 'provider_exposure_attempt_validation_terminal';
  END IF;
  IF OLD."publication_outcome" = 'published'
    AND (NEW."publication_outcome" IS DISTINCT FROM OLD."publication_outcome"
      OR NEW."published_at" IS DISTINCT FROM OLD."published_at") THEN
    RAISE EXCEPTION 'provider_exposure_attempt_publication_terminal';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_transition"
BEFORE UPDATE OR DELETE ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_exposure_attempt_transition_v1"();
