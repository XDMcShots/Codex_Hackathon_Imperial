CREATE TABLE "provider_batch_expected_items" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"batch_resource_id" uuid NOT NULL,
	"custom_id" text NOT NULL,
	"ordinal" bigint NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_batch_expected_items_identity_check" CHECK ("provider_batch_expected_items"."custom_id" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_batch_expected_items"."custom_id") <= 64
        and "provider_batch_expected_items"."ordinal" >= 0
        and "provider_batch_expected_items"."ordinal" < 50000)
);
--> statement-breakpoint
CREATE TABLE "provider_batch_file_bindings" (
	"resource_id" uuid PRIMARY KEY NOT NULL,
	"batch_resource_id" uuid NOT NULL,
	"observation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_batch_file_bindings_role_check" CHECK ("provider_batch_file_bindings"."role" in ('output', 'error'))
);
--> statement-breakpoint
CREATE TABLE "provider_batch_observations" (
	"observation_id" uuid PRIMARY KEY NOT NULL,
	"batch_resource_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"status" text NOT NULL,
	"total_count" bigint NOT NULL,
	"completed_count" bigint NOT NULL,
	"failed_count" bigint NOT NULL,
	"output_provider_file_id" text,
	"error_provider_file_id" text,
	"evidence_digest" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_batch_observations_status_check" CHECK ("provider_batch_observations"."status" in ('validating', 'failed', 'in_progress', 'finalizing', 'completed', 'expired', 'cancelling', 'cancelled')),
	CONSTRAINT "provider_batch_observations_count_check" CHECK ("provider_batch_observations"."total_count" between 1 and 50000
        and "provider_batch_observations"."completed_count" >= 0
        and "provider_batch_observations"."failed_count" >= 0
        and "provider_batch_observations"."completed_count" + "provider_batch_observations"."failed_count" <= "provider_batch_observations"."total_count"),
	CONSTRAINT "provider_batch_observations_identity_check" CHECK ("provider_batch_observations"."evidence_digest" ~ '^[a-f0-9]{64}$'
        and ("provider_batch_observations"."output_provider_file_id" is null or "provider_batch_observations"."output_provider_file_id" ~ '^file-[A-Za-z0-9][A-Za-z0-9_-]{0,250}$')
        and ("provider_batch_observations"."error_provider_file_id" is null or "provider_batch_observations"."error_provider_file_id" ~ '^file-[A-Za-z0-9][A-Za-z0-9_-]{0,250}$'))
);
--> statement-breakpoint
CREATE TABLE "provider_batch_operation_bindings" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"reconciliation_profile_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_batch_operation_bindings_digest_check" CHECK ("provider_batch_operation_bindings"."reconciliation_profile_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "provider_batch_reconciliation_receipts" (
	"batch_resource_id" uuid PRIMARY KEY NOT NULL,
	"observation_id" uuid NOT NULL,
	"status" text NOT NULL,
	"output_count" bigint NOT NULL,
	"error_count" bigint NOT NULL,
	"blocked_count" bigint NOT NULL,
	"partition_digest" text NOT NULL,
	"evidence_digest" text NOT NULL,
	"decision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_batch_reconciliation_receipts_shape_check" CHECK ("provider_batch_reconciliation_receipts"."status" in ('failed', 'completed', 'expired', 'cancelled')
        and "provider_batch_reconciliation_receipts"."output_count" >= 0
        and "provider_batch_reconciliation_receipts"."error_count" >= 0
        and "provider_batch_reconciliation_receipts"."blocked_count" >= 0
        and "provider_batch_reconciliation_receipts"."output_count" + "provider_batch_reconciliation_receipts"."error_count" + "provider_batch_reconciliation_receipts"."blocked_count" between 1 and 50000
        and "provider_batch_reconciliation_receipts"."partition_digest" ~ '^[a-f0-9]{64}$'
        and "provider_batch_reconciliation_receipts"."evidence_digest" ~ '^[a-f0-9]{64}$'
        and "provider_batch_reconciliation_receipts"."decision" = 'reconciled_exactly_once')
);
--> statement-breakpoint
CREATE TABLE "provider_batch_resources" (
	"resource_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"origin_attempt_id" uuid NOT NULL,
	"input_file_resource_id" uuid NOT NULL,
	"provider_batch_id" text NOT NULL,
	"manifest_digest" text NOT NULL,
	"reconciliation_profile_digest" text NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"model_mapping_digest" text NOT NULL,
	"requested_model" text NOT NULL,
	"endpoint" text NOT NULL,
	"completion_window" text NOT NULL,
	"output_expiry_seconds" bigint NOT NULL,
	"candidate_manifest_digest" text NOT NULL,
	"wave_digest" text NOT NULL,
	"expected_custom_ids_digest" text NOT NULL,
	"expected_item_count" bigint NOT NULL,
	"worst_case_input_tokens" bigint NOT NULL,
	"worst_case_output_tokens" bigint NOT NULL,
	"worst_case_nano_usd" bigint NOT NULL,
	"provider_created_at" timestamp with time zone NOT NULL,
	"provider_expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_batch_resources_identity_check" CHECK ("provider_batch_resources"."provider_batch_id" ~ '^batch_[A-Za-z0-9][A-Za-z0-9_-]{0,249}$'
        and "provider_batch_resources"."requested_model" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
        and "provider_batch_resources"."endpoint" = '/v1/responses'
        and "provider_batch_resources"."completion_window" = '24h'
        and "provider_batch_resources"."output_expiry_seconds" = 259200
        and "provider_batch_resources"."manifest_digest" ~ '^[a-f0-9]{64}$'
        and "provider_batch_resources"."reconciliation_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_batch_resources"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_batch_resources"."model_mapping_digest" ~ '^[a-f0-9]{64}$'
        and "provider_batch_resources"."candidate_manifest_digest" ~ '^[a-f0-9]{64}$'
        and "provider_batch_resources"."wave_digest" ~ '^[a-f0-9]{64}$'
        and "provider_batch_resources"."expected_custom_ids_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_batch_resources_bounds_check" CHECK ("provider_batch_resources"."expected_item_count" between 1 and 50000
        and "provider_batch_resources"."worst_case_input_tokens" >= 0
        and "provider_batch_resources"."worst_case_output_tokens" >= 0
        and "provider_batch_resources"."worst_case_nano_usd" > 0
        and "provider_batch_resources"."worst_case_input_tokens" <= 9007199254740991
        and "provider_batch_resources"."worst_case_output_tokens" <= 9007199254740991
        and "provider_batch_resources"."worst_case_nano_usd" <= 9007199254740991
        and "provider_batch_resources"."provider_expires_at" > "provider_batch_resources"."provider_created_at")
);
--> statement-breakpoint
CREATE TABLE "provider_batch_result_items" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"batch_resource_id" uuid NOT NULL,
	"custom_id" text NOT NULL,
	"category" text NOT NULL,
	"result_digest" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_batch_result_items_shape_check" CHECK ("provider_batch_result_items"."custom_id" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_batch_result_items"."custom_id") <= 64
        and "provider_batch_result_items"."category" in ('output', 'error', 'blocked')
        and "provider_batch_result_items"."result_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "provider_availability_gates" DROP CONSTRAINT "provider_availability_gates_endpoint_check";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" DROP CONSTRAINT "provider_exposure_attempts_provider_fence_shape_check";--> statement-breakpoint
ALTER TABLE "provider_file_resources" DROP CONSTRAINT "provider_file_resources_identity_check";--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" DROP CONSTRAINT "provider_operation_nodes_endpoint_check";--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" DROP CONSTRAINT "provider_operation_nodes_purpose_check";--> statement-breakpoint
DROP INDEX "provider_file_resources_origin_attempt_unique";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "provider_batch_reconciliation_profile_digest" text;--> statement-breakpoint
ALTER TABLE "provider_batch_expected_items" ADD CONSTRAINT "provider_batch_expected_items_batch_resource_id_provider_batch_resources_resource_id_fk" FOREIGN KEY ("batch_resource_id") REFERENCES "public"."provider_batch_resources"("resource_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_file_bindings" ADD CONSTRAINT "provider_batch_file_bindings_resource_id_provider_file_resources_resource_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."provider_file_resources"("resource_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_file_bindings" ADD CONSTRAINT "provider_batch_file_bindings_batch_resource_id_provider_batch_resources_resource_id_fk" FOREIGN KEY ("batch_resource_id") REFERENCES "public"."provider_batch_resources"("resource_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_file_bindings" ADD CONSTRAINT "provider_batch_file_bindings_observation_id_provider_batch_observations_observation_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."provider_batch_observations"("observation_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_observations" ADD CONSTRAINT "provider_batch_observations_batch_resource_id_provider_batch_resources_resource_id_fk" FOREIGN KEY ("batch_resource_id") REFERENCES "public"."provider_batch_resources"("resource_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_observations" ADD CONSTRAINT "provider_batch_observations_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_operation_bindings" ADD CONSTRAINT "provider_batch_operation_bindings_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_operation_bindings" ADD CONSTRAINT "provider_batch_operation_bindings_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_reconciliation_receipts" ADD CONSTRAINT "provider_batch_reconciliation_receipts_batch_resource_id_provider_batch_resources_resource_id_fk" FOREIGN KEY ("batch_resource_id") REFERENCES "public"."provider_batch_resources"("resource_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_reconciliation_receipts" ADD CONSTRAINT "provider_batch_reconciliation_receipts_observation_id_provider_batch_observations_observation_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."provider_batch_observations"("observation_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_resources" ADD CONSTRAINT "provider_batch_resources_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_resources" ADD CONSTRAINT "provider_batch_resources_origin_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("origin_attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_resources" ADD CONSTRAINT "provider_batch_resources_input_file_resource_id_provider_file_resources_resource_id_fk" FOREIGN KEY ("input_file_resource_id") REFERENCES "public"."provider_file_resources"("resource_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_batch_result_items" ADD CONSTRAINT "provider_batch_result_items_batch_resource_id_provider_batch_resources_resource_id_fk" FOREIGN KEY ("batch_resource_id") REFERENCES "public"."provider_batch_resources"("resource_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_expected_items_custom_unique" ON "provider_batch_expected_items" USING btree ("fixture_namespace","batch_resource_id","custom_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_expected_items_ordinal_unique" ON "provider_batch_expected_items" USING btree ("fixture_namespace","batch_resource_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_file_bindings_role_unique" ON "provider_batch_file_bindings" USING btree ("fixture_namespace","batch_resource_id","role");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_observations_attempt_unique" ON "provider_batch_observations" USING btree ("fixture_namespace","attempt_id");--> statement-breakpoint
CREATE INDEX "provider_batch_observations_resource_idx" ON "provider_batch_observations" USING btree ("fixture_namespace","batch_resource_id","observed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_operation_bindings_scope_unique" ON "provider_batch_operation_bindings" USING btree ("fixture_namespace","graph_id","node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_reconciliation_receipts_scope_unique" ON "provider_batch_reconciliation_receipts" USING btree ("fixture_namespace","batch_resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_resources_provider_id_unique" ON "provider_batch_resources" USING btree ("fixture_namespace","provider_batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_resources_origin_attempt_unique" ON "provider_batch_resources" USING btree ("fixture_namespace","origin_attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_resources_input_file_unique" ON "provider_batch_resources" USING btree ("fixture_namespace","input_file_resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_batch_result_items_custom_unique" ON "provider_batch_result_items" USING btree ("fixture_namespace","batch_resource_id","custom_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_file_resources_origin_attempt_role_unique" ON "provider_file_resources" USING btree ("fixture_namespace","origin_attempt_id","role");--> statement-breakpoint
ALTER TABLE "provider_availability_gates" ADD CONSTRAINT "provider_availability_gates_endpoint_check" CHECK ("provider_availability_gates"."endpoint_class" in ('responses', 'input_tokens', 'files_create', 'files_retrieve', 'files_content', 'files_list', 'files_delete', 'batches_create', 'batches_retrieve', 'batches_cancel'));--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_provider_fence_shape_check" CHECK (("provider_exposure_attempts"."availability_gate_id" is null
          and "provider_exposure_attempts"."semantic_breaker_id" is null
          and "provider_exposure_attempts"."provider_files_lifecycle_profile_digest" is null
          and "provider_exposure_attempts"."provider_batch_reconciliation_profile_digest" is null)
        or ("provider_exposure_attempts"."availability_gate_id" is not null
          and "provider_exposure_attempts"."semantic_breaker_id" is not null
          and "provider_exposure_attempts"."provider_files_lifecycle_profile_digest" is null
          and "provider_exposure_attempts"."provider_batch_reconciliation_profile_digest" is null)
        or ("provider_exposure_attempts"."availability_gate_id" is not null
          and "provider_exposure_attempts"."semantic_breaker_id" is null
          and "provider_exposure_attempts"."provider_files_lifecycle_profile_digest" ~ '^[a-f0-9]{64}$'
          and "provider_exposure_attempts"."provider_batch_reconciliation_profile_digest" is null)
        or ("provider_exposure_attempts"."availability_gate_id" is not null
          and "provider_exposure_attempts"."semantic_breaker_id" is null
          and "provider_exposure_attempts"."provider_files_lifecycle_profile_digest" is null
          and "provider_exposure_attempts"."provider_batch_reconciliation_profile_digest" ~ '^[a-f0-9]{64}$'));--> statement-breakpoint
ALTER TABLE "provider_file_resources" ADD CONSTRAINT "provider_file_resources_identity_check" CHECK ("provider_file_resources"."provider_file_id" ~ '^file-[A-Za-z0-9][A-Za-z0-9_-]{0,250}$'
        and "provider_file_resources"."role" in ('input', 'output', 'error')
        and "provider_file_resources"."artifact_key" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_file_resources"."artifact_key") <= 64
        and "provider_file_resources"."artifact_digest" ~ '^[a-f0-9]{64}$'
        and "provider_file_resources"."filename" ~ '^[a-z0-9]+([._-][a-z0-9]+)*[.]jsonl$'
        and length("provider_file_resources"."filename") <= 128
        and "provider_file_resources"."lifecycle_profile_digest" ~ '^[a-f0-9]{64}$');--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" ADD CONSTRAINT "provider_operation_nodes_endpoint_check" CHECK ("provider_operation_nodes"."endpoint_class" in ('responses', 'input_tokens', 'compact', 'files_create', 'files_retrieve', 'files_content', 'files_list', 'files_delete', 'batches_create', 'batches_retrieve', 'batches_cancel'));--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" ADD CONSTRAINT "provider_operation_nodes_purpose_check" CHECK ("provider_operation_nodes"."purpose" in ('generation', 'reconciliation_generation', 'admission_count', 'compaction', 'file_upload', 'file_retrieve', 'file_content_ingestion', 'file_inventory', 'file_delete', 'batch_create', 'batch_retrieve', 'batch_cancel'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_operation_availability_binding_endpoint_v1"() RETURNS trigger AS $$
DECLARE
  node_endpoint text;
  gate_endpoint text;
BEGIN
  SELECT endpoint_class INTO node_endpoint
  FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "node_id" = NEW."node_id";
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT endpoint_class INTO gate_endpoint
  FROM "provider_availability_gates"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "gate_id" = NEW."gate_id";
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF node_endpoint NOT IN (
      'responses', 'input_tokens', 'files_create', 'files_retrieve',
      'files_content', 'files_list', 'files_delete', 'batches_create',
      'batches_retrieve', 'batches_cancel'
    ) OR gate_endpoint IS DISTINCT FROM node_endpoint THEN
    RAISE EXCEPTION 'provider_operation_availability_endpoint_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION provider_batch_operation_binding_admission_v1() RETURNS trigger AS $$
DECLARE
  node provider_operation_nodes%ROWTYPE;
  availability provider_operation_availability_bindings%ROWTYPE;
  gate provider_availability_gates%ROWTYPE;
BEGIN
  SELECT * INTO node FROM provider_operation_nodes
  WHERE fixture_namespace = NEW.fixture_namespace
    AND graph_id = NEW.graph_id AND node_id = NEW.node_id;
  SELECT * INTO availability FROM provider_operation_availability_bindings
  WHERE fixture_namespace = NEW.fixture_namespace
    AND graph_id = NEW.graph_id AND node_id = NEW.node_id;
  SELECT * INTO gate FROM provider_availability_gates
  WHERE fixture_namespace = NEW.fixture_namespace
    AND gate_id = availability.gate_id;
  IF node.node_id IS NULL
    OR node.endpoint_class NOT IN ('batches_create', 'batches_retrieve', 'batches_cancel')
    OR availability.node_id IS NULL
    OR gate.endpoint_class IS DISTINCT FROM node.endpoint_class
    OR gate.credential_profile_key IS DISTINCT FROM 'openai_primary_v1'
    OR gate.project_key_digest IS DISTINCT FROM '9e86ac9f30a76c6aa7ec85b731cf4fde7b69cb45ba6da1484a55bf0f3d3e7c0a'
    OR NEW.reconciliation_profile_digest IS DISTINCT FROM
      '789cd47d34b85004fc92d9b4b591e1a6d70c3683f2b1d53149c63ef769927fe3' THEN
    RAISE EXCEPTION 'provider_batch_operation_binding_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_batch_operation_bindings_admission
BEFORE INSERT ON provider_batch_operation_bindings
FOR EACH ROW EXECUTE FUNCTION provider_batch_operation_binding_admission_v1();
--> statement-breakpoint
CREATE FUNCTION provider_exposure_attempt_batch_admission_v1() RETURNS trigger AS $$
DECLARE
  binding provider_batch_operation_bindings%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW.provider_batch_reconciliation_profile_digest IS DISTINCT FROM
      OLD.provider_batch_reconciliation_profile_digest THEN
    RAISE EXCEPTION 'provider_exposure_attempt_batch_profile_immutable';
  END IF;
  SELECT * INTO binding FROM provider_batch_operation_bindings
  WHERE fixture_namespace = NEW.fixture_namespace
    AND graph_id = NEW.graph_id AND node_id = NEW.node_id;
  IF FOUND THEN
    IF NEW.provider_batch_reconciliation_profile_digest IS DISTINCT FROM
        binding.reconciliation_profile_digest
      OR NEW.availability_gate_id IS NULL
      OR NEW.semantic_breaker_id IS NOT NULL THEN
      RAISE EXCEPTION 'provider_exposure_attempt_batch_binding_required';
    END IF;
  ELSIF NEW.provider_batch_reconciliation_profile_digest IS NOT NULL THEN
    RAISE EXCEPTION 'provider_exposure_attempt_batch_profile_unexpected';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_exposure_attempts_batch_admission
BEFORE INSERT OR UPDATE ON provider_exposure_attempts
FOR EACH ROW EXECUTE FUNCTION provider_exposure_attempt_batch_admission_v1();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_file_resource_admission_v1"() RETURNS trigger AS $$
DECLARE
  attempt provider_exposure_attempts%ROWTYPE;
  node provider_operation_nodes%ROWTYPE;
  retention_seconds bigint;
BEGIN
  SELECT * INTO attempt FROM provider_exposure_attempts
  WHERE fixture_namespace = NEW.fixture_namespace
    AND attempt_id = NEW.origin_attempt_id FOR SHARE;
  SELECT * INTO node FROM provider_operation_nodes
  WHERE fixture_namespace = NEW.fixture_namespace
    AND graph_id = attempt.graph_id AND node_id = attempt.node_id FOR SHARE;
  retention_seconds := extract(epoch from (NEW.provider_expires_at - NEW.provider_created_at));
  IF attempt.graph_id IS DISTINCT FROM NEW.graph_id
    OR attempt.provider_outcome IS DISTINCT FROM 'completed'
    OR attempt.validation_outcome IS DISTINCT FROM 'validated'
    OR attempt.publication_outcome IS DISTINCT FROM 'withheld'
    OR NEW.lifecycle_profile_digest IS DISTINCT FROM
      '86e53d8a3189d222385c1b73f9bb3a18699912cc67e7d1c02fa38635d7c30245'
    OR NOT (
      (NEW.role = 'input'
        AND node.endpoint_class = 'files_create'
        AND attempt.provider_files_lifecycle_profile_digest = NEW.lifecycle_profile_digest
        AND retention_seconds <= 172800)
      OR (NEW.role in ('output', 'error')
        AND node.endpoint_class in ('batches_retrieve', 'batches_cancel')
        AND attempt.provider_batch_reconciliation_profile_digest =
          '789cd47d34b85004fc92d9b4b591e1a6d70c3683f2b1d53149c63ef769927fe3'
        AND retention_seconds <= 259200)
    ) THEN
    RAISE EXCEPTION 'provider_file_resource_admission_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_file_lifecycle_event_admission_v1"() RETURNS trigger AS $$
DECLARE
  resource provider_file_resources%ROWTYPE;
  attempt provider_exposure_attempts%ROWTYPE;
  node provider_operation_nodes%ROWTYPE;
BEGIN
  SELECT * INTO resource FROM provider_file_resources
  WHERE fixture_namespace = NEW.fixture_namespace
    AND resource_id = NEW.resource_id FOR SHARE;
  SELECT * INTO attempt FROM provider_exposure_attempts
  WHERE fixture_namespace = NEW.fixture_namespace
    AND attempt_id = NEW.attempt_id FOR SHARE;
  SELECT * INTO node FROM provider_operation_nodes
  WHERE fixture_namespace = NEW.fixture_namespace
    AND graph_id = attempt.graph_id AND node_id = attempt.node_id FOR SHARE;
  IF resource.graph_id IS DISTINCT FROM attempt.graph_id
    OR attempt.provider_files_lifecycle_profile_digest IS DISTINCT FROM resource.lifecycle_profile_digest
    OR (NEW.event_type = 'content_ingested' AND (
      node.endpoint_class IS DISTINCT FROM 'files_content'
      OR attempt.provider_outcome IS DISTINCT FROM 'completed'
      OR attempt.validation_outcome IS DISTINCT FROM 'validated'
      OR NEW.content_bytes IS DISTINCT FROM resource.bytes
      OR (resource.role = 'input' AND NEW.content_digest IS DISTINCT FROM resource.artifact_digest)))
    OR (NEW.event_type = 'deletion_confirmed' AND (
      node.endpoint_class IS DISTINCT FROM 'files_delete'
      OR attempt.provider_outcome IS DISTINCT FROM 'completed'
      OR attempt.validation_outcome IS DISTINCT FROM 'validated'))
    OR (NEW.event_type = 'deletion_unknown' AND (
      node.endpoint_class IS DISTINCT FROM 'files_delete'
      OR attempt.provider_outcome IS DISTINCT FROM 'delivery_unknown'
      OR attempt.validation_outcome IS DISTINCT FROM 'rejected')) THEN
    RAISE EXCEPTION 'provider_file_lifecycle_event_admission_invalid';
  END IF;
  IF EXISTS (
    SELECT 1 FROM provider_file_lifecycle_events
    WHERE fixture_namespace = NEW.fixture_namespace
      AND resource_id = NEW.resource_id
      AND event_type IN ('deletion_confirmed', 'deletion_unknown')
  ) THEN
    RAISE EXCEPTION 'provider_file_lifecycle_already_terminal';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION provider_batch_resource_dependency_guard() RETURNS trigger AS $$
DECLARE
  dependency_count bigint;
BEGIN
  SELECT count(*) INTO dependency_count
  FROM provider_exposure_attempts a
  JOIN provider_operation_nodes n
    ON n.fixture_namespace = a.fixture_namespace
   AND n.graph_id = a.graph_id
   AND n.node_id = a.node_id
  JOIN provider_file_resources f
    ON f.fixture_namespace = NEW.fixture_namespace
   AND f.resource_id = NEW.input_file_resource_id
  WHERE a.fixture_namespace = NEW.fixture_namespace
    AND a.attempt_id = NEW.origin_attempt_id
    AND a.graph_id = NEW.graph_id
    AND a.provider_outcome = 'completed'
    AND a.validation_outcome = 'validated'
    AND a.publication_outcome = 'withheld'
    AND a.provider_batch_reconciliation_profile_digest = NEW.reconciliation_profile_digest
    AND n.endpoint_class = 'batches_create'
    AND n.purpose = 'batch_create'
    AND n.worst_case_input_tokens = NEW.worst_case_input_tokens
    AND n.worst_case_output_tokens = NEW.worst_case_output_tokens
    AND n.worst_case_nano_usd = NEW.worst_case_nano_usd
    AND f.graph_id = NEW.graph_id
    AND f.role = 'input'
    AND EXISTS (
      SELECT 1 FROM provider_file_lifecycle_events e
      WHERE e.fixture_namespace = NEW.fixture_namespace
        AND e.resource_id = f.resource_id
        AND e.event_type = 'content_ingested'
    )
    AND (SELECT count(*) FROM provider_batch_expected_items i
         WHERE i.fixture_namespace = NEW.fixture_namespace
           AND i.batch_resource_id = NEW.resource_id) = NEW.expected_item_count
    AND (SELECT coalesce(min(i.ordinal), 0) FROM provider_batch_expected_items i
         WHERE i.fixture_namespace = NEW.fixture_namespace
           AND i.batch_resource_id = NEW.resource_id) = 0
    AND (SELECT coalesce(max(i.ordinal), -1) FROM provider_batch_expected_items i
         WHERE i.fixture_namespace = NEW.fixture_namespace
           AND i.batch_resource_id = NEW.resource_id) = NEW.expected_item_count - 1;
  IF dependency_count <> 1 THEN
    RAISE EXCEPTION 'provider_batch_resource_dependency_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER provider_batch_resource_dependency_guard_trigger
AFTER INSERT OR UPDATE ON provider_batch_resources
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION provider_batch_resource_dependency_guard();
--> statement-breakpoint
CREATE FUNCTION provider_batch_observation_dependency_guard() RETURNS trigger AS $$
DECLARE
  dependency_count bigint;
BEGIN
  SELECT count(*) INTO dependency_count
  FROM provider_batch_resources b
  JOIN provider_exposure_attempts a
    ON a.fixture_namespace = NEW.fixture_namespace
   AND a.attempt_id = NEW.attempt_id
   AND a.graph_id = b.graph_id
  JOIN provider_operation_nodes n
    ON n.fixture_namespace = a.fixture_namespace
   AND n.graph_id = a.graph_id
   AND n.node_id = a.node_id
  WHERE b.fixture_namespace = NEW.fixture_namespace
    AND b.resource_id = NEW.batch_resource_id
    AND a.provider_outcome = 'completed'
    AND a.validation_outcome = 'validated'
    AND a.publication_outcome = 'withheld'
    AND a.provider_batch_reconciliation_profile_digest = b.reconciliation_profile_digest
    AND n.endpoint_class in ('batches_create', 'batches_retrieve', 'batches_cancel')
    AND NEW.total_count = b.expected_item_count
    AND ((n.endpoint_class = 'batches_create' AND NEW.attempt_id = b.origin_attempt_id)
      OR n.endpoint_class <> 'batches_create')
    AND (NEW.output_provider_file_id is null OR NEW.status in ('failed', 'completed', 'expired', 'cancelled'))
    AND (NEW.error_provider_file_id is null OR NEW.status in ('failed', 'completed', 'expired', 'cancelled'))
    AND NOT EXISTS (
      SELECT 1
      FROM provider_batch_reconciliation_receipts r
      WHERE r.fixture_namespace = NEW.fixture_namespace
        AND r.batch_resource_id = NEW.batch_resource_id
    );
  IF dependency_count <> 1 THEN
    RAISE EXCEPTION 'provider_batch_observation_dependency_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER provider_batch_observation_dependency_guard_trigger
AFTER INSERT OR UPDATE ON provider_batch_observations
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION provider_batch_observation_dependency_guard();
--> statement-breakpoint
CREATE FUNCTION provider_batch_derived_file_guard() RETURNS trigger AS $$
DECLARE
  binding_count bigint;
BEGIN
  IF NEW.role = 'input' THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO binding_count
  FROM provider_batch_file_bindings bf
  JOIN provider_batch_resources b
    ON b.fixture_namespace = bf.fixture_namespace
   AND b.resource_id = bf.batch_resource_id
  JOIN provider_batch_observations o
    ON o.fixture_namespace = bf.fixture_namespace
   AND o.observation_id = bf.observation_id
   AND o.batch_resource_id = b.resource_id
  WHERE bf.fixture_namespace = NEW.fixture_namespace
    AND bf.resource_id = NEW.resource_id
    AND bf.role = NEW.role
    AND b.graph_id = NEW.graph_id
    AND o.attempt_id = NEW.origin_attempt_id
    AND ((NEW.role = 'output' AND o.output_provider_file_id = NEW.provider_file_id)
      OR (NEW.role = 'error' AND o.error_provider_file_id = NEW.provider_file_id));
  IF binding_count <> 1 THEN
    RAISE EXCEPTION 'provider_batch_derived_file_unbound';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER provider_batch_derived_file_guard_trigger
AFTER INSERT OR UPDATE ON provider_file_resources
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION provider_batch_derived_file_guard();
--> statement-breakpoint
CREATE FUNCTION provider_batch_reconciliation_guard() RETURNS trigger AS $$
DECLARE
  expected_count bigint;
  observed_output bigint;
  observed_error bigint;
  observed_blocked bigint;
  observation_count bigint;
  matched_expected_count bigint;
BEGIN
  SELECT b.expected_item_count INTO expected_count
  FROM provider_batch_resources b
  WHERE b.fixture_namespace = NEW.fixture_namespace
    AND b.resource_id = NEW.batch_resource_id;
  SELECT
    count(*) filter (where category = 'output'),
    count(*) filter (where category = 'error'),
    count(*) filter (where category = 'blocked')
  INTO observed_output, observed_error, observed_blocked
  FROM provider_batch_result_items i
  WHERE i.fixture_namespace = NEW.fixture_namespace
    AND i.batch_resource_id = NEW.batch_resource_id;
  SELECT count(*) INTO observation_count
  FROM provider_batch_observations o
  WHERE o.fixture_namespace = NEW.fixture_namespace
    AND o.observation_id = NEW.observation_id
    AND o.batch_resource_id = NEW.batch_resource_id
    AND o.status = NEW.status
    AND o.completed_count = NEW.output_count
    AND o.failed_count = NEW.error_count;
  SELECT count(*) INTO matched_expected_count
  FROM provider_batch_result_items r
  JOIN provider_batch_expected_items e
    ON e.fixture_namespace = r.fixture_namespace
   AND e.batch_resource_id = r.batch_resource_id
   AND e.custom_id = r.custom_id
  WHERE r.fixture_namespace = NEW.fixture_namespace
    AND r.batch_resource_id = NEW.batch_resource_id;
  IF expected_count IS NULL
    OR NEW.output_count <> observed_output
    OR NEW.error_count <> observed_error
    OR NEW.blocked_count <> observed_blocked
    OR NEW.output_count + NEW.error_count + NEW.blocked_count <> expected_count
    OR matched_expected_count <> expected_count
    OR observation_count <> 1 THEN
    RAISE EXCEPTION 'provider_batch_reconciliation_partition_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER provider_batch_reconciliation_guard_trigger
AFTER INSERT OR UPDATE ON provider_batch_reconciliation_receipts
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION provider_batch_reconciliation_guard();
--> statement-breakpoint
CREATE TRIGGER provider_batch_operation_bindings_immutable
BEFORE UPDATE OR DELETE ON provider_batch_operation_bindings
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE TRIGGER provider_batch_resources_immutable
BEFORE UPDATE OR DELETE ON provider_batch_resources
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE TRIGGER provider_batch_expected_items_immutable
BEFORE UPDATE OR DELETE ON provider_batch_expected_items
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE TRIGGER provider_batch_observations_immutable
BEFORE UPDATE OR DELETE ON provider_batch_observations
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE TRIGGER provider_batch_file_bindings_immutable
BEFORE UPDATE OR DELETE ON provider_batch_file_bindings
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE TRIGGER provider_batch_reconciliation_receipts_immutable
BEFORE UPDATE OR DELETE ON provider_batch_reconciliation_receipts
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE TRIGGER provider_batch_result_items_immutable
BEFORE UPDATE OR DELETE ON provider_batch_result_items
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
