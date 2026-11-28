CREATE TABLE "provider_count_admission_bindings" (
	"binding_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"count_node_id" uuid NOT NULL,
	"primary_node_id" uuid NOT NULL,
	"fallback_node_id" uuid,
	"branch_group_key" text NOT NULL,
	"admission_profile_digest" text NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"reconciliation_profile_digest" text NOT NULL,
	"pre_count_decision_digest" text NOT NULL,
	"qualification_evidence_digest" text NOT NULL,
	"count_exposure_reserve_nano_usd" bigint NOT NULL,
	"primary_projection_digest" text NOT NULL,
	"fallback_projection_digest" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_count_admission_bindings_identity_check" CHECK ("provider_count_admission_bindings"."admission_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_admission_bindings"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_admission_bindings"."reconciliation_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_admission_bindings"."pre_count_decision_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_admission_bindings"."qualification_evidence_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_admission_bindings"."primary_projection_digest" ~ '^[a-f0-9]{64}$'
        and ("provider_count_admission_bindings"."fallback_projection_digest" is null or "provider_count_admission_bindings"."fallback_projection_digest" ~ '^[a-f0-9]{64}$')
        and "provider_count_admission_bindings"."count_exposure_reserve_nano_usd" > 0
        and "provider_count_admission_bindings"."count_exposure_reserve_nano_usd" <= 9007199254740991),
	CONSTRAINT "provider_count_admission_bindings_fallback_shape_check" CHECK (("provider_count_admission_bindings"."fallback_node_id" is null and "provider_count_admission_bindings"."fallback_projection_digest" is null)
        or ("provider_count_admission_bindings"."fallback_node_id" is not null and "provider_count_admission_bindings"."fallback_projection_digest" is not null))
);
--> statement-breakpoint
CREATE TABLE "provider_count_admission_receipts" (
	"decision_id" uuid PRIMARY KEY NOT NULL,
	"binding_id" uuid NOT NULL,
	"graph_id" uuid NOT NULL,
	"count_attempt_id" uuid,
	"branch_group_key" text NOT NULL,
	"admission_profile_digest" text NOT NULL,
	"fit_decision" text NOT NULL,
	"branch_state" text NOT NULL,
	"outcome_code" text NOT NULL,
	"counted_input_tokens" bigint,
	"reserved_output_tokens" bigint,
	"effective_input_limit" bigint,
	"pricing_tier_key" text,
	"maximum_cost_nano_usd" bigint,
	"selected_node_id" uuid,
	"selected_projection_digest" text,
	"decision_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_count_admission_receipts_decision_check" CHECK ("provider_count_admission_receipts"."fit_decision" in ('validated_fit', 'validated_over_limit', 'not_evaluated')
        and "provider_count_admission_receipts"."branch_state" in ('primary_selected', 'fallback_selected', 'terminated')
        and "provider_count_admission_receipts"."outcome_code" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_count_admission_receipts"."outcome_code") <= 64),
	CONSTRAINT "provider_count_admission_receipts_identity_check" CHECK ("provider_count_admission_receipts"."admission_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_admission_receipts"."decision_digest" ~ '^[a-f0-9]{64}$'
        and ("provider_count_admission_receipts"."selected_projection_digest" is null or "provider_count_admission_receipts"."selected_projection_digest" ~ '^[a-f0-9]{64}$')),
	CONSTRAINT "provider_count_admission_receipts_amount_check" CHECK (("provider_count_admission_receipts"."counted_input_tokens" is null or ("provider_count_admission_receipts"."counted_input_tokens" >= 0 and "provider_count_admission_receipts"."counted_input_tokens" <= 9007199254740991))
        and ("provider_count_admission_receipts"."reserved_output_tokens" is null or ("provider_count_admission_receipts"."reserved_output_tokens" > 0 and "provider_count_admission_receipts"."reserved_output_tokens" <= 9007199254740991))
        and ("provider_count_admission_receipts"."effective_input_limit" is null or ("provider_count_admission_receipts"."effective_input_limit" >= 0 and "provider_count_admission_receipts"."effective_input_limit" <= 9007199254740991))
        and ("provider_count_admission_receipts"."maximum_cost_nano_usd" is null or ("provider_count_admission_receipts"."maximum_cost_nano_usd" >= 0 and "provider_count_admission_receipts"."maximum_cost_nano_usd" <= 9007199254740991))),
	CONSTRAINT "provider_count_admission_receipts_shape_check" CHECK (("provider_count_admission_receipts"."fit_decision" = 'not_evaluated'
          and "provider_count_admission_receipts"."branch_state" = 'terminated'
          and "provider_count_admission_receipts"."count_attempt_id" is null
          and "provider_count_admission_receipts"."counted_input_tokens" is null
          and "provider_count_admission_receipts"."reserved_output_tokens" is null
          and "provider_count_admission_receipts"."effective_input_limit" is null
          and "provider_count_admission_receipts"."pricing_tier_key" is null
          and "provider_count_admission_receipts"."maximum_cost_nano_usd" is null
          and "provider_count_admission_receipts"."selected_node_id" is null
          and "provider_count_admission_receipts"."selected_projection_digest" is null)
        or ("provider_count_admission_receipts"."fit_decision" in ('validated_fit', 'validated_over_limit')
          and "provider_count_admission_receipts"."count_attempt_id" is not null
          and "provider_count_admission_receipts"."counted_input_tokens" is not null
          and "provider_count_admission_receipts"."reserved_output_tokens" is not null
          and "provider_count_admission_receipts"."effective_input_limit" is not null
          and "provider_count_admission_receipts"."pricing_tier_key" is not null
          and "provider_count_admission_receipts"."maximum_cost_nano_usd" is not null
          and (("provider_count_admission_receipts"."branch_state" in ('primary_selected', 'fallback_selected')
              and "provider_count_admission_receipts"."selected_node_id" is not null
              and "provider_count_admission_receipts"."selected_projection_digest" is not null)
            or ("provider_count_admission_receipts"."branch_state" = 'terminated'
              and "provider_count_admission_receipts"."selected_node_id" is null
              and "provider_count_admission_receipts"."selected_projection_digest" is null))))
);
--> statement-breakpoint
CREATE TABLE "provider_node_budget_truth" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"state" text NOT NULL,
	"revision" bigint NOT NULL,
	"cost_posture" text NOT NULL,
	"reserved_input_tokens" bigint NOT NULL,
	"reserved_output_tokens" bigint NOT NULL,
	"reserved_nano_usd" bigint NOT NULL,
	"actual_input_tokens" bigint,
	"actual_output_tokens" bigint,
	"actual_nano_usd" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_node_budget_truth_state_check" CHECK ("provider_node_budget_truth"."state" in ('reserved', 'committed', 'retained_unknown', 'settled', 'released', 'overrun')),
	CONSTRAINT "provider_node_budget_truth_posture_check" CHECK ("provider_node_budget_truth"."cost_posture" in ('reserved', 'actual_known', 'retained_unknown', 'released')),
	CONSTRAINT "provider_node_budget_truth_revision_check" CHECK ("provider_node_budget_truth"."revision" > 0 and "provider_node_budget_truth"."revision" <= 9007199254740991),
	CONSTRAINT "provider_node_budget_truth_amount_check" CHECK ("provider_node_budget_truth"."reserved_input_tokens" >= 0
        and "provider_node_budget_truth"."reserved_output_tokens" >= 0
        and "provider_node_budget_truth"."reserved_nano_usd" > 0
        and "provider_node_budget_truth"."reserved_input_tokens" <= 9007199254740991
        and "provider_node_budget_truth"."reserved_output_tokens" <= 9007199254740991
        and "provider_node_budget_truth"."reserved_nano_usd" <= 9007199254740991
        and ("provider_node_budget_truth"."actual_input_tokens" is null or ("provider_node_budget_truth"."actual_input_tokens" >= 0 and "provider_node_budget_truth"."actual_input_tokens" <= 9007199254740991))
        and ("provider_node_budget_truth"."actual_output_tokens" is null or ("provider_node_budget_truth"."actual_output_tokens" >= 0 and "provider_node_budget_truth"."actual_output_tokens" <= 9007199254740991))
        and ("provider_node_budget_truth"."actual_nano_usd" is null or ("provider_node_budget_truth"."actual_nano_usd" >= 0 and "provider_node_budget_truth"."actual_nano_usd" <= 9007199254740991))),
	CONSTRAINT "provider_node_budget_truth_shape_check" CHECK (((("provider_node_budget_truth"."state" in ('reserved', 'committed') and "provider_node_budget_truth"."cost_posture" = 'reserved')
          or ("provider_node_budget_truth"."state" = 'retained_unknown' and "provider_node_budget_truth"."cost_posture" = 'retained_unknown')
          or ("provider_node_budget_truth"."state" in ('settled', 'overrun') and "provider_node_budget_truth"."cost_posture" = 'actual_known')
          or ("provider_node_budget_truth"."state" = 'released' and "provider_node_budget_truth"."cost_posture" = 'released'))
        and (("provider_node_budget_truth"."cost_posture" in ('reserved', 'retained_unknown', 'released')
          and "provider_node_budget_truth"."actual_input_tokens" is null
          and "provider_node_budget_truth"."actual_output_tokens" is null
          and "provider_node_budget_truth"."actual_nano_usd" is null)
        or ("provider_node_budget_truth"."cost_posture" = 'actual_known'
          and "provider_node_budget_truth"."actual_input_tokens" is not null
          and "provider_node_budget_truth"."actual_output_tokens" is not null
          and "provider_node_budget_truth"."actual_nano_usd" is not null))))
);
--> statement-breakpoint
ALTER TABLE "provider_count_admission_bindings" ADD CONSTRAINT "provider_count_admission_bindings_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_admission_bindings" ADD CONSTRAINT "provider_count_admission_bindings_count_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","count_node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_admission_bindings" ADD CONSTRAINT "provider_count_admission_bindings_primary_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","primary_node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_admission_bindings" ADD CONSTRAINT "provider_count_admission_bindings_fallback_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","fallback_node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_admission_receipts" ADD CONSTRAINT "provider_count_admission_receipts_binding_id_provider_count_admission_bindings_binding_id_fk" FOREIGN KEY ("binding_id") REFERENCES "public"."provider_count_admission_bindings"("binding_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_admission_receipts" ADD CONSTRAINT "provider_count_admission_receipts_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_admission_receipts" ADD CONSTRAINT "provider_count_admission_receipts_count_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("count_attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_admission_receipts" ADD CONSTRAINT "provider_count_admission_receipts_selected_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","selected_node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_node_budget_truth" ADD CONSTRAINT "provider_node_budget_truth_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_node_budget_truth" ADD CONSTRAINT "provider_node_budget_truth_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_count_admission_bindings_scope_unique" ON "provider_count_admission_bindings" USING btree ("fixture_namespace","graph_id","branch_group_key");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_count_admission_bindings_identity_unique" ON "provider_count_admission_bindings" USING btree ("fixture_namespace","graph_id","binding_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_count_admission_bindings_count_unique" ON "provider_count_admission_bindings" USING btree ("fixture_namespace","graph_id","count_node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_count_admission_receipts_scope_unique" ON "provider_count_admission_receipts" USING btree ("fixture_namespace","graph_id","branch_group_key");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_node_budget_truth_scope_unique" ON "provider_node_budget_truth" USING btree ("fixture_namespace","graph_id","node_id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_counted_generation_binding_admission_v1"() RETURNS trigger AS $$
DECLARE
  generation_node provider_operation_nodes%ROWTYPE;
  count_node provider_operation_nodes%ROWTYPE;
  breaker provider_count_reconciliation_breakers%ROWTYPE;
  base_binding provider_operation_semantic_bindings%ROWTYPE;
BEGIN
  SELECT * INTO generation_node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."node_id";
  SELECT * INTO count_node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."count_node_id";
  SELECT * INTO breaker FROM "provider_count_reconciliation_breakers"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "breaker_id" = NEW."breaker_id";
  SELECT * INTO base_binding FROM "provider_operation_semantic_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."node_id";
  IF generation_node."endpoint_class" IS DISTINCT FROM 'responses'
    OR generation_node."purpose" IS DISTINCT FROM 'reconciliation_generation'
    OR generation_node."projection_hash" IS DISTINCT FROM NEW."generation_projection_digest"
    OR generation_node."predecessor_node_id" IS DISTINCT FROM NEW."count_node_id"
    OR NOT (
      (generation_node."allowed_predecessor_outcome" = 'validated_count'
        AND generation_node."branch_group_key" IS NULL)
      OR (generation_node."allowed_predecessor_outcome" = 'validated_fit'
        AND generation_node."branch_group_key" IS NOT NULL)
    )
    OR count_node."endpoint_class" IS DISTINCT FROM 'input_tokens'
    OR count_node."purpose" IS DISTINCT FROM 'admission_count'
    OR count_node."projection_hash" IS DISTINCT FROM NEW."count_projection_digest"
    OR breaker."state" IS DISTINCT FROM 'closed'
    OR breaker."revision" IS DISTINCT FROM NEW."observed_revision"
    OR breaker."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest"
    OR base_binding."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest" THEN
    RAISE EXCEPTION 'provider_counted_generation_binding_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION "provider_count_admission_binding_admission_v1"() RETURNS trigger AS $$
DECLARE
  count_node provider_operation_nodes%ROWTYPE;
  primary_node provider_operation_nodes%ROWTYPE;
  fallback_node provider_operation_nodes%ROWTYPE;
  branch provider_operation_branches%ROWTYPE;
  counted_binding provider_counted_generation_bindings%ROWTYPE;
  breaker provider_count_reconciliation_breakers%ROWTYPE;
BEGIN
  SELECT * INTO count_node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."count_node_id";
  SELECT * INTO primary_node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."primary_node_id";
  IF NEW."fallback_node_id" IS NOT NULL THEN
    SELECT * INTO fallback_node FROM "provider_operation_nodes"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."fallback_node_id";
  END IF;
  SELECT * INTO branch FROM "provider_operation_branches"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "branch_group_key" = NEW."branch_group_key";
  SELECT * INTO counted_binding FROM "provider_counted_generation_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."primary_node_id";
  SELECT * INTO breaker FROM "provider_count_reconciliation_breakers"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "breaker_id" = counted_binding."breaker_id";

  IF count_node."endpoint_class" IS DISTINCT FROM 'input_tokens'
    OR count_node."purpose" IS DISTINCT FROM 'admission_count'
    OR count_node."branch_group_key" IS NOT NULL
    OR primary_node."endpoint_class" IS DISTINCT FROM 'responses'
    OR primary_node."purpose" IS DISTINCT FROM 'reconciliation_generation'
    OR primary_node."predecessor_node_id" IS DISTINCT FROM NEW."count_node_id"
    OR primary_node."allowed_predecessor_outcome" IS DISTINCT FROM 'validated_fit'
    OR primary_node."branch_group_key" IS DISTINCT FROM NEW."branch_group_key"
    OR primary_node."projection_hash" IS DISTINCT FROM NEW."primary_projection_digest"
    OR branch."state" IS DISTINCT FROM 'pending'
    OR counted_binding."count_node_id" IS DISTINCT FROM NEW."count_node_id"
    OR counted_binding."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest"
    OR breaker."state" IS DISTINCT FROM 'closed'
    OR breaker."revision" IS DISTINCT FROM counted_binding."observed_revision"
    OR breaker."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest"
    OR breaker."reconciliation_profile_digest" IS DISTINCT FROM NEW."reconciliation_profile_digest"
    OR NOT EXISTS (
      SELECT 1 FROM "provider_count_reconciliation_receipts" qualification
      WHERE qualification."fixture_namespace" = NEW."fixture_namespace"
        AND qualification."evidence_digest" = NEW."qualification_evidence_digest"
        AND qualification."provider_execution_profile_digest" = NEW."provider_execution_profile_digest"
        AND qualification."decision" = 'reconciled_equal'
        AND qualification."resulting_breaker_revision" = breaker."revision"
    )
    OR (
      NEW."fallback_node_id" IS NOT NULL
      AND (
        fallback_node."endpoint_class" IS DISTINCT FROM 'responses'
        OR fallback_node."purpose" IS DISTINCT FROM 'generation'
        OR fallback_node."predecessor_node_id" IS DISTINCT FROM NEW."count_node_id"
        OR fallback_node."allowed_predecessor_outcome" IS DISTINCT FROM 'validated_over_limit'
        OR fallback_node."branch_group_key" IS DISTINCT FROM NEW."branch_group_key"
        OR fallback_node."projection_hash" IS DISTINCT FROM NEW."fallback_projection_digest"
      )
    ) THEN
    RAISE EXCEPTION 'provider_count_admission_binding_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_count_admission_bindings_admission"
BEFORE INSERT ON "provider_count_admission_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_count_admission_binding_admission_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_count_admission_bindings_immutable"
BEFORE UPDATE OR DELETE ON "provider_count_admission_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_node_budget_truth_admission_v1"() RETURNS trigger AS $$
DECLARE
  node provider_operation_nodes%ROWTYPE;
BEGIN
  SELECT operation_node.* INTO node
  FROM "provider_operation_nodes" operation_node
  JOIN "provider_count_admission_bindings" binding
    ON binding."fixture_namespace" = NEW."fixture_namespace"
    AND binding."graph_id" = NEW."graph_id"
    AND NEW."node_id" IN (binding."count_node_id", binding."primary_node_id", binding."fallback_node_id")
  WHERE operation_node."fixture_namespace" = NEW."fixture_namespace"
    AND operation_node."graph_id" = NEW."graph_id"
    AND operation_node."node_id" = NEW."node_id";
  IF node."node_id" IS NULL
    OR NEW."state" IS DISTINCT FROM 'reserved'
    OR NEW."revision" IS DISTINCT FROM 1
    OR NEW."cost_posture" IS DISTINCT FROM 'reserved'
    OR NEW."reserved_input_tokens" IS DISTINCT FROM node."worst_case_input_tokens"
    OR NEW."reserved_output_tokens" IS DISTINCT FROM node."worst_case_output_tokens"
    OR NEW."reserved_nano_usd" IS DISTINCT FROM node."worst_case_nano_usd"
    OR NEW."actual_input_tokens" IS NOT NULL
    OR NEW."actual_output_tokens" IS NOT NULL
    OR NEW."actual_nano_usd" IS NOT NULL THEN
    RAISE EXCEPTION 'provider_node_budget_truth_admission_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_node_budget_truth_admission"
BEFORE INSERT ON "provider_node_budget_truth"
FOR EACH ROW EXECUTE FUNCTION "provider_node_budget_truth_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_node_budget_truth_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_node_budget_truth_immutable';
  END IF;
  IF ROW(NEW."node_id", NEW."graph_id", NEW."fixture_namespace",
         NEW."reserved_input_tokens", NEW."reserved_output_tokens", NEW."reserved_nano_usd",
         NEW."created_at")
      IS DISTINCT FROM
     ROW(OLD."node_id", OLD."graph_id", OLD."fixture_namespace",
         OLD."reserved_input_tokens", OLD."reserved_output_tokens", OLD."reserved_nano_usd",
         OLD."created_at")
    OR NEW."revision" IS DISTINCT FROM OLD."revision" + 1
    OR NOT (
      (OLD."state" = 'reserved' AND NEW."state" IN ('committed', 'released'))
      OR (OLD."state" = 'committed' AND NEW."state" IN ('retained_unknown', 'settled', 'overrun'))
    ) THEN
    RAISE EXCEPTION 'provider_node_budget_truth_transition_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_node_budget_truth_transition"
BEFORE UPDATE OR DELETE ON "provider_node_budget_truth"
FOR EACH ROW EXECUTE FUNCTION "provider_node_budget_truth_transition_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_count_admission_receipt_admission_v1"() RETURNS trigger AS $$
DECLARE
  binding provider_count_admission_bindings%ROWTYPE;
  branch provider_operation_branches%ROWTYPE;
  count_attempt provider_exposure_attempts%ROWTYPE;
  count_receipt provider_input_token_count_receipts%ROWTYPE;
  availability_binding provider_operation_availability_bindings%ROWTYPE;
  availability_gate provider_availability_gates%ROWTYPE;
  counted_binding provider_counted_generation_bindings%ROWTYPE;
  count_breaker provider_count_reconciliation_breakers%ROWTYPE;
  canonical_terminal_outcome text;
BEGIN
  SELECT * INTO binding FROM "provider_count_admission_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "binding_id" = NEW."binding_id";
  SELECT * INTO branch FROM "provider_operation_branches"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "branch_group_key" = NEW."branch_group_key";
  IF NEW."count_attempt_id" IS NOT NULL THEN
    SELECT * INTO count_attempt FROM "provider_exposure_attempts"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "graph_id" = NEW."graph_id" AND "attempt_id" = NEW."count_attempt_id";
    SELECT * INTO count_receipt FROM "provider_input_token_count_receipts"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "attempt_id" = NEW."count_attempt_id";
  END IF;
  IF NEW."fit_decision" = 'not_evaluated' THEN
    SELECT * INTO count_attempt FROM "provider_exposure_attempts"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "graph_id" = NEW."graph_id" AND "node_id" = binding."count_node_id";
    SELECT * INTO availability_binding FROM "provider_operation_availability_bindings"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "graph_id" = NEW."graph_id" AND "node_id" = binding."count_node_id";
    SELECT * INTO availability_gate FROM "provider_availability_gates"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "gate_id" = availability_binding."gate_id";
    SELECT * INTO counted_binding FROM "provider_counted_generation_bindings"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "graph_id" = NEW."graph_id" AND "node_id" = binding."primary_node_id";
    SELECT * INTO count_breaker FROM "provider_count_reconciliation_breakers"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "breaker_id" = counted_binding."breaker_id";
    canonical_terminal_outcome := CASE
      WHEN count_attempt."provider_outcome" = 'delivery_unknown' THEN 'count_delivery_unknown'
      WHEN count_attempt."provider_outcome" = 'failed' THEN 'count_unavailable'
      WHEN count_breaker."state" <> 'closed' THEN 'count_breaker_blocked'
      WHEN availability_gate."state" <> 'available'
        OR (availability_gate."not_before" IS NOT NULL AND availability_gate."not_before" > CURRENT_TIMESTAMP)
        THEN 'count_unavailable'
      WHEN availability_gate."revision" IS DISTINCT FROM availability_binding."observed_revision"
        OR count_breaker."revision" IS DISTINCT FROM counted_binding."observed_revision"
        THEN 'count_stale'
      ELSE NULL
    END;
  END IF;

  IF binding."binding_id" IS NULL
    OR binding."branch_group_key" IS DISTINCT FROM NEW."branch_group_key"
    OR binding."admission_profile_digest" IS DISTINCT FROM NEW."admission_profile_digest"
    OR branch."state" IS DISTINCT FROM NEW."branch_state"
    OR branch."selected_node_id" IS DISTINCT FROM NEW."selected_node_id"
    OR (
      NEW."fit_decision" IN ('validated_fit', 'validated_over_limit')
      AND (
        count_attempt."node_id" IS DISTINCT FROM binding."count_node_id"
        OR count_attempt."provider_outcome" IS DISTINCT FROM 'count_completed'
        OR count_attempt."validation_outcome" IS DISTINCT FROM 'validated'
        OR count_attempt."validation_outcome_code" IS DISTINCT FROM 'validated_count'
        OR count_receipt."input_tokens" IS DISTINCT FROM NEW."counted_input_tokens"
        OR (
          NEW."branch_state" = 'primary_selected'
          AND (
            NEW."fit_decision" IS DISTINCT FROM 'validated_fit'
            OR NEW."outcome_code" IS DISTINCT FROM 'counted_primary_selected'
            OR NEW."selected_node_id" IS DISTINCT FROM binding."primary_node_id"
            OR NEW."selected_projection_digest" IS DISTINCT FROM binding."primary_projection_digest"
          )
        )
        OR (
          NEW."branch_state" = 'fallback_selected'
          AND (
            NEW."fit_decision" IS DISTINCT FROM 'validated_over_limit'
            OR NEW."outcome_code" IS DISTINCT FROM 'predeclared_fallback_selected'
            OR NEW."selected_node_id" IS DISTINCT FROM binding."fallback_node_id"
            OR NEW."selected_projection_digest" IS DISTINCT FROM binding."fallback_projection_digest"
          )
        )
        OR (
          NEW."branch_state" = 'terminated'
          AND (
            NEW."fit_decision" IS DISTINCT FROM 'validated_over_limit'
            OR NEW."outcome_code" IS DISTINCT FROM 'counted_over_limit_no_safe_fallback'
          )
        )
      )
    )
    OR (
      NEW."fit_decision" = 'not_evaluated'
      AND NEW."outcome_code" IS DISTINCT FROM canonical_terminal_outcome
    ) THEN
    RAISE EXCEPTION 'provider_count_admission_receipt_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_count_admission_receipts_admission"
BEFORE INSERT ON "provider_count_admission_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_count_admission_receipt_admission_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_count_admission_receipts_immutable"
BEFORE UPDATE OR DELETE ON "provider_count_admission_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_count_admission_branch_closure_v1"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "provider_count_admission_bindings" binding
    WHERE binding."fixture_namespace" = NEW."fixture_namespace"
      AND binding."graph_id" = NEW."graph_id"
      AND binding."branch_group_key" = NEW."branch_group_key"
  ) AND NOT EXISTS (
    SELECT 1 FROM "provider_count_admission_receipts" receipt
    WHERE receipt."fixture_namespace" = NEW."fixture_namespace"
      AND receipt."graph_id" = NEW."graph_id"
      AND receipt."branch_group_key" = NEW."branch_group_key"
      AND receipt."branch_state" = NEW."state"
      AND receipt."selected_node_id" IS NOT DISTINCT FROM NEW."selected_node_id"
  ) THEN
    RAISE EXCEPTION 'provider_count_admission_branch_closure_missing';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "provider_count_admission_branch_closure"
AFTER UPDATE ON "provider_operation_branches"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "provider_count_admission_branch_closure_v1"();
