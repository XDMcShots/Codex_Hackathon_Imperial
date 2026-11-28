CREATE TABLE "provider_count_reconciliation_breakers" (
	"breaker_id" uuid PRIMARY KEY NOT NULL,
	"credential_profile_key" text NOT NULL,
	"project_key_digest" text NOT NULL,
	"endpoint_class" text NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"reconciliation_profile_digest" text NOT NULL,
	"state" text NOT NULL,
	"revision" bigint NOT NULL,
	"reason_code" text NOT NULL,
	"decision_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_count_reconciliation_breakers_identity_unique" UNIQUE("fixture_namespace","breaker_id"),
	CONSTRAINT "provider_count_reconciliation_breakers_endpoint_check" CHECK ("provider_count_reconciliation_breakers"."endpoint_class" = 'responses'),
	CONSTRAINT "provider_count_reconciliation_breakers_state_check" CHECK ("provider_count_reconciliation_breakers"."state" in ('closed', 'open')),
	CONSTRAINT "provider_count_reconciliation_breakers_revision_check" CHECK ("provider_count_reconciliation_breakers"."revision" > 0 and "provider_count_reconciliation_breakers"."revision" <= 9007199254740991),
	CONSTRAINT "provider_count_reconciliation_breakers_identity_check" CHECK ("provider_count_reconciliation_breakers"."credential_profile_key" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_count_reconciliation_breakers"."credential_profile_key") <= 64
        and "provider_count_reconciliation_breakers"."project_key_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_reconciliation_breakers"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_reconciliation_breakers"."reconciliation_profile_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_count_reconciliation_breakers_decision_check" CHECK ("provider_count_reconciliation_breakers"."reason_code" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_count_reconciliation_breakers"."reason_code") <= 64
        and "provider_count_reconciliation_breakers"."decision_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "provider_count_reconciliation_receipts" (
	"generation_attempt_id" uuid PRIMARY KEY NOT NULL,
	"count_attempt_id" uuid NOT NULL,
	"graph_id" uuid NOT NULL,
	"breaker_id" uuid NOT NULL,
	"observed_breaker_revision" bigint NOT NULL,
	"resulting_breaker_revision" bigint NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"bundle_digest" text NOT NULL,
	"count_projection_digest" text NOT NULL,
	"generation_projection_digest" text NOT NULL,
	"receipt_version" text NOT NULL,
	"decision" text NOT NULL,
	"outcome_code" text NOT NULL,
	"counted_input_tokens" bigint NOT NULL,
	"generated_input_tokens" bigint NOT NULL,
	"evidence_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_count_reconciliation_receipts_revision_check" CHECK ("provider_count_reconciliation_receipts"."observed_breaker_revision" > 0
        and "provider_count_reconciliation_receipts"."resulting_breaker_revision" >= "provider_count_reconciliation_receipts"."observed_breaker_revision"
        and "provider_count_reconciliation_receipts"."resulting_breaker_revision" <= 9007199254740991),
	CONSTRAINT "provider_count_reconciliation_receipts_contract_check" CHECK ("provider_count_reconciliation_receipts"."receipt_version" = 'provider_count_reconciliation_receipt.v1'
        and "provider_count_reconciliation_receipts"."counted_input_tokens" >= 0
        and "provider_count_reconciliation_receipts"."generated_input_tokens" >= 0
        and "provider_count_reconciliation_receipts"."counted_input_tokens" <= 9007199254740991
        and "provider_count_reconciliation_receipts"."generated_input_tokens" <= 9007199254740991
        and "provider_count_reconciliation_receipts"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_reconciliation_receipts"."bundle_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_reconciliation_receipts"."count_projection_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_reconciliation_receipts"."generation_projection_digest" ~ '^[a-f0-9]{64}$'
        and "provider_count_reconciliation_receipts"."evidence_digest" ~ '^[a-f0-9]{64}$'
        and (("provider_count_reconciliation_receipts"."decision" = 'reconciled_equal'
            and "provider_count_reconciliation_receipts"."outcome_code" = 'count_usage_equal'
            and "provider_count_reconciliation_receipts"."counted_input_tokens" = "provider_count_reconciliation_receipts"."generated_input_tokens"
            and "provider_count_reconciliation_receipts"."resulting_breaker_revision" = "provider_count_reconciliation_receipts"."observed_breaker_revision")
          or ("provider_count_reconciliation_receipts"."decision" = 'rejected_mismatch'
            and "provider_count_reconciliation_receipts"."outcome_code" = 'count_usage_mismatch'
            and "provider_count_reconciliation_receipts"."counted_input_tokens" <> "provider_count_reconciliation_receipts"."generated_input_tokens"
            and "provider_count_reconciliation_receipts"."resulting_breaker_revision" = "provider_count_reconciliation_receipts"."observed_breaker_revision" + 1)))
);
--> statement-breakpoint
CREATE TABLE "provider_counted_generation_bindings" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"count_node_id" uuid NOT NULL,
	"breaker_id" uuid NOT NULL,
	"observed_revision" bigint NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"bundle_digest" text NOT NULL,
	"count_projection_digest" text NOT NULL,
	"generation_projection_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_counted_generation_bindings_revision_check" CHECK ("provider_counted_generation_bindings"."observed_revision" > 0 and "provider_counted_generation_bindings"."observed_revision" <= 9007199254740991),
	CONSTRAINT "provider_counted_generation_bindings_digest_check" CHECK ("provider_counted_generation_bindings"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_counted_generation_bindings"."bundle_digest" ~ '^[a-f0-9]{64}$'
        and "provider_counted_generation_bindings"."count_projection_digest" ~ '^[a-f0-9]{64}$'
        and "provider_counted_generation_bindings"."generation_projection_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" DROP CONSTRAINT "provider_operation_nodes_purpose_check";--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" DROP CONSTRAINT "provider_operation_nodes_predecessor_shape_check";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "count_reconciliation_breaker_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "count_reconciliation_breaker_revision" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "counted_generation_bundle_digest" text;--> statement-breakpoint
ALTER TABLE "provider_count_reconciliation_receipts" ADD CONSTRAINT "provider_count_reconciliation_receipts_generation_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("generation_attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_reconciliation_receipts" ADD CONSTRAINT "provider_count_reconciliation_receipts_count_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("count_attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_reconciliation_receipts" ADD CONSTRAINT "provider_count_reconciliation_receipts_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_reconciliation_receipts" ADD CONSTRAINT "provider_count_reconciliation_receipts_breaker_id_provider_count_reconciliation_breakers_breaker_id_fk" FOREIGN KEY ("breaker_id") REFERENCES "public"."provider_count_reconciliation_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_count_reconciliation_receipts" ADD CONSTRAINT "provider_count_reconciliation_receipts_breaker_fk" FOREIGN KEY ("fixture_namespace","breaker_id") REFERENCES "public"."provider_count_reconciliation_breakers"("fixture_namespace","breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_counted_generation_bindings" ADD CONSTRAINT "provider_counted_generation_bindings_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_counted_generation_bindings" ADD CONSTRAINT "provider_counted_generation_bindings_breaker_id_provider_count_reconciliation_breakers_breaker_id_fk" FOREIGN KEY ("breaker_id") REFERENCES "public"."provider_count_reconciliation_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_counted_generation_bindings" ADD CONSTRAINT "provider_counted_generation_bindings_generation_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_counted_generation_bindings" ADD CONSTRAINT "provider_counted_generation_bindings_count_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","count_node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_counted_generation_bindings" ADD CONSTRAINT "provider_counted_generation_bindings_breaker_fk" FOREIGN KEY ("fixture_namespace","breaker_id") REFERENCES "public"."provider_count_reconciliation_breakers"("fixture_namespace","breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_count_reconciliation_breakers_scope_unique" ON "provider_count_reconciliation_breakers" USING btree ("fixture_namespace","credential_profile_key","project_key_digest","provider_execution_profile_digest","reconciliation_profile_digest");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_count_reconciliation_receipts_scope_unique" ON "provider_count_reconciliation_receipts" USING btree ("fixture_namespace","generation_attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_count_reconciliation_receipts_count_unique" ON "provider_count_reconciliation_receipts" USING btree ("fixture_namespace","count_attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_counted_generation_bindings_scope_unique" ON "provider_counted_generation_bindings" USING btree ("fixture_namespace","graph_id","node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_counted_generation_bindings_count_unique" ON "provider_counted_generation_bindings" USING btree ("fixture_namespace","graph_id","count_node_id");--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_count_reconciliation_breaker_id_provider_count_reconciliation_breakers_breaker_id_fk" FOREIGN KEY ("count_reconciliation_breaker_id") REFERENCES "public"."provider_count_reconciliation_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_count_reconciliation_shape_check" CHECK (("provider_exposure_attempts"."count_reconciliation_breaker_id" is null
          and "provider_exposure_attempts"."count_reconciliation_breaker_revision" is null
          and "provider_exposure_attempts"."counted_generation_bundle_digest" is null)
        or ("provider_exposure_attempts"."count_reconciliation_breaker_id" is not null
          and "provider_exposure_attempts"."count_reconciliation_breaker_revision" > 0
          and "provider_exposure_attempts"."count_reconciliation_breaker_revision" <= 9007199254740991
          and "provider_exposure_attempts"."counted_generation_bundle_digest" ~ '^[a-f0-9]{64}$'));--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" ADD CONSTRAINT "provider_operation_nodes_purpose_check" CHECK ("provider_operation_nodes"."purpose" in ('generation', 'reconciliation_generation', 'admission_count', 'compaction', 'file_upload', 'batch_create'));--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" ADD CONSTRAINT "provider_operation_nodes_predecessor_shape_check" CHECK (("provider_operation_nodes"."predecessor_node_id" is null and "provider_operation_nodes"."allowed_predecessor_outcome" is null)
        or ("provider_operation_nodes"."predecessor_node_id" is not null and "provider_operation_nodes"."allowed_predecessor_outcome" in ('validated', 'validated_count', 'validated_fit', 'validated_over_limit')));
--> statement-breakpoint
CREATE FUNCTION "provider_count_reconciliation_breaker_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_count_reconciliation_breaker_delete_forbidden';
  END IF;
  IF NEW."breaker_id" IS DISTINCT FROM OLD."breaker_id"
    OR NEW."credential_profile_key" IS DISTINCT FROM OLD."credential_profile_key"
    OR NEW."project_key_digest" IS DISTINCT FROM OLD."project_key_digest"
    OR NEW."endpoint_class" IS DISTINCT FROM OLD."endpoint_class"
    OR NEW."provider_execution_profile_digest" IS DISTINCT FROM OLD."provider_execution_profile_digest"
    OR NEW."reconciliation_profile_digest" IS DISTINCT FROM OLD."reconciliation_profile_digest"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace" THEN
    RAISE EXCEPTION 'provider_count_reconciliation_breaker_identity_immutable';
  END IF;
  IF OLD."state" = 'open' THEN
    IF ROW(NEW."state", NEW."revision", NEW."reason_code", NEW."decision_digest")
      IS DISTINCT FROM ROW(OLD."state", OLD."revision", OLD."reason_code", OLD."decision_digest") THEN
      RAISE EXCEPTION 'provider_count_reconciliation_breaker_open_terminal';
    END IF;
  ELSIF NEW."state" = 'open' THEN
    IF NEW."revision" <> OLD."revision" + 1 THEN
      RAISE EXCEPTION 'provider_count_reconciliation_breaker_revision_invalid';
    END IF;
  ELSIF ROW(NEW."state", NEW."revision", NEW."reason_code", NEW."decision_digest")
    IS DISTINCT FROM ROW(OLD."state", OLD."revision", OLD."reason_code", OLD."decision_digest") THEN
    RAISE EXCEPTION 'provider_count_reconciliation_breaker_transition_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_count_reconciliation_breakers_transition"
BEFORE UPDATE OR DELETE ON "provider_count_reconciliation_breakers"
FOR EACH ROW EXECUTE FUNCTION "provider_count_reconciliation_breaker_transition_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_counted_generation_binding_admission_v1"() RETURNS trigger AS $$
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
    OR generation_node."allowed_predecessor_outcome" IS DISTINCT FROM 'validated_count'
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
CREATE TRIGGER "provider_counted_generation_bindings_admission"
BEFORE INSERT ON "provider_counted_generation_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_counted_generation_binding_admission_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_counted_generation_bindings_immutable"
BEFORE UPDATE OR DELETE ON "provider_counted_generation_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_counted_generation_attempt_admission_v1"() RETURNS trigger AS $$
DECLARE
  binding provider_counted_generation_bindings%ROWTYPE;
  breaker provider_count_reconciliation_breakers%ROWTYPE;
BEGIN
  SELECT * INTO binding FROM "provider_counted_generation_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."node_id";
  IF FOUND THEN
    SELECT * INTO breaker FROM "provider_count_reconciliation_breakers"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "breaker_id" = binding."breaker_id";
    IF NEW."count_reconciliation_breaker_id" IS DISTINCT FROM binding."breaker_id"
      OR NEW."count_reconciliation_breaker_revision" IS DISTINCT FROM binding."observed_revision"
      OR NEW."counted_generation_bundle_digest" IS DISTINCT FROM binding."bundle_digest"
      OR NEW."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest"
      OR breaker."state" IS DISTINCT FROM 'closed'
      OR breaker."revision" IS DISTINCT FROM binding."observed_revision" THEN
      RAISE EXCEPTION 'provider_counted_generation_attempt_invalid';
    END IF;
  ELSIF NEW."count_reconciliation_breaker_id" IS NOT NULL
    OR NEW."count_reconciliation_breaker_revision" IS NOT NULL
    OR NEW."counted_generation_bundle_digest" IS NOT NULL THEN
    RAISE EXCEPTION 'provider_counted_generation_attempt_unbound';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_counted_generation_admission"
BEFORE INSERT ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_counted_generation_attempt_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_counted_generation_attempt_identity_v1"() RETURNS trigger AS $$
BEGIN
  IF NEW."count_reconciliation_breaker_id" IS DISTINCT FROM OLD."count_reconciliation_breaker_id"
    OR NEW."count_reconciliation_breaker_revision" IS DISTINCT FROM OLD."count_reconciliation_breaker_revision"
    OR NEW."counted_generation_bundle_digest" IS DISTINCT FROM OLD."counted_generation_bundle_digest" THEN
    RAISE EXCEPTION 'provider_counted_generation_attempt_identity_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_counted_generation_identity"
BEFORE UPDATE ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_counted_generation_attempt_identity_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_count_reconciliation_receipt_admission_v1"() RETURNS trigger AS $$
DECLARE
  generation_attempt provider_exposure_attempts%ROWTYPE;
  count_attempt provider_exposure_attempts%ROWTYPE;
  binding provider_counted_generation_bindings%ROWTYPE;
  count_receipt provider_input_token_count_receipts%ROWTYPE;
  generation_receipt provider_semantic_validation_receipts%ROWTYPE;
  breaker provider_count_reconciliation_breakers%ROWTYPE;
BEGIN
  SELECT * INTO generation_attempt FROM "provider_exposure_attempts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."generation_attempt_id";
  SELECT * INTO count_attempt FROM "provider_exposure_attempts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."count_attempt_id";
  SELECT * INTO binding FROM "provider_counted_generation_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = generation_attempt."node_id";
  SELECT * INTO count_receipt FROM "provider_input_token_count_receipts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."count_attempt_id";
  SELECT * INTO generation_receipt FROM "provider_semantic_validation_receipts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."generation_attempt_id";
  SELECT * INTO breaker FROM "provider_count_reconciliation_breakers"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "breaker_id" = NEW."breaker_id";
  IF generation_attempt."graph_id" IS DISTINCT FROM NEW."graph_id"
    OR count_attempt."graph_id" IS DISTINCT FROM NEW."graph_id"
    OR binding."count_node_id" IS DISTINCT FROM count_attempt."node_id"
    OR binding."breaker_id" IS DISTINCT FROM NEW."breaker_id"
    OR binding."observed_revision" IS DISTINCT FROM NEW."observed_breaker_revision"
    OR binding."bundle_digest" IS DISTINCT FROM NEW."bundle_digest"
    OR binding."count_projection_digest" IS DISTINCT FROM NEW."count_projection_digest"
    OR binding."generation_projection_digest" IS DISTINCT FROM NEW."generation_projection_digest"
    OR binding."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest"
    OR generation_attempt."count_reconciliation_breaker_id" IS DISTINCT FROM binding."breaker_id"
    OR generation_attempt."count_reconciliation_breaker_revision" IS DISTINCT FROM binding."observed_revision"
    OR generation_attempt."counted_generation_bundle_digest" IS DISTINCT FROM binding."bundle_digest"
    OR generation_attempt."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest"
    OR generation_attempt."provider_outcome" IS DISTINCT FROM 'completed'
    OR generation_attempt."validation_outcome" IS DISTINCT FROM 'validated'
    OR generation_attempt."actual_input_tokens" IS DISTINCT FROM NEW."generated_input_tokens"
    OR count_attempt."provider_outcome" IS DISTINCT FROM 'count_completed'
    OR count_attempt."validation_outcome" IS DISTINCT FROM 'validated'
    OR count_attempt."validation_outcome_code" IS DISTINCT FROM 'validated_count'
    OR count_attempt."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest"
    OR count_receipt."input_tokens" IS DISTINCT FROM NEW."counted_input_tokens"
    OR count_receipt."projection_digest" IS DISTINCT FROM binding."count_projection_digest"
    OR count_receipt."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest"
    OR generation_receipt."decision" IS DISTINCT FROM 'validated'
    OR generation_receipt."input_tokens" IS DISTINCT FROM NEW."generated_input_tokens"
    OR generation_receipt."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest"
    OR breaker."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest" THEN
    RAISE EXCEPTION 'provider_count_reconciliation_receipt_invalid';
  END IF;
  IF NEW."decision" = 'reconciled_equal' THEN
    IF NEW."counted_input_tokens" IS DISTINCT FROM NEW."generated_input_tokens"
      OR NEW."resulting_breaker_revision" IS DISTINCT FROM NEW."observed_breaker_revision"
      OR breaker."state" IS DISTINCT FROM 'closed'
      OR breaker."revision" IS DISTINCT FROM NEW."observed_breaker_revision" THEN
      RAISE EXCEPTION 'provider_count_reconciliation_equal_invalid';
    END IF;
  ELSE
    IF NEW."counted_input_tokens" = NEW."generated_input_tokens"
      OR NEW."resulting_breaker_revision" IS DISTINCT FROM NEW."observed_breaker_revision" + 1
      OR breaker."state" IS DISTINCT FROM 'open'
      OR breaker."revision" IS DISTINCT FROM NEW."resulting_breaker_revision" THEN
      RAISE EXCEPTION 'provider_count_reconciliation_mismatch_invalid';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_count_reconciliation_receipts_admission"
BEFORE INSERT ON "provider_count_reconciliation_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_count_reconciliation_receipt_admission_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_count_reconciliation_receipts_immutable"
BEFORE UPDATE OR DELETE ON "provider_count_reconciliation_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
