CREATE TABLE "provider_file_inventory_receipts" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"lifecycle_profile_digest" text NOT NULL,
	"expected_active_digest" text NOT NULL,
	"observed_digest" text NOT NULL,
	"expected_count" bigint NOT NULL,
	"observed_count" bigint NOT NULL,
	"undeclared_count" bigint NOT NULL,
	"missing_count" bigint NOT NULL,
	"page_count" bigint NOT NULL,
	"pagination_state" text NOT NULL,
	"decision" text NOT NULL,
	"evidence_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_file_inventory_receipts_digest_check" CHECK ("provider_file_inventory_receipts"."lifecycle_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_file_inventory_receipts"."expected_active_digest" ~ '^[a-f0-9]{64}$'
        and "provider_file_inventory_receipts"."observed_digest" ~ '^[a-f0-9]{64}$'
        and "provider_file_inventory_receipts"."evidence_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_file_inventory_receipts_count_check" CHECK ("provider_file_inventory_receipts"."expected_count" >= 0
        and "provider_file_inventory_receipts"."observed_count" >= 0
        and "provider_file_inventory_receipts"."undeclared_count" >= 0
        and "provider_file_inventory_receipts"."missing_count" >= 0
        and "provider_file_inventory_receipts"."page_count" > 0
        and "provider_file_inventory_receipts"."expected_count" <= 9007199254740991
        and "provider_file_inventory_receipts"."observed_count" <= 9007199254740991
        and "provider_file_inventory_receipts"."undeclared_count" <= 9007199254740991
        and "provider_file_inventory_receipts"."missing_count" <= 9007199254740991
        and "provider_file_inventory_receipts"."page_count" <= 9007199254740991),
	CONSTRAINT "provider_file_inventory_receipts_decision_check" CHECK (("provider_file_inventory_receipts"."decision" = 'reconciled_absent'
          and "provider_file_inventory_receipts"."pagination_state" = 'complete'
          and "provider_file_inventory_receipts"."expected_count" = 0
          and "provider_file_inventory_receipts"."observed_count" = 0
          and "provider_file_inventory_receipts"."undeclared_count" = 0
          and "provider_file_inventory_receipts"."missing_count" = 0)
        or ("provider_file_inventory_receipts"."decision" = 'rejected_inventory_drift'
          and "provider_file_inventory_receipts"."pagination_state" in ('complete', 'incomplete')
          and ("provider_file_inventory_receipts"."pagination_state" = 'incomplete'
            or "provider_file_inventory_receipts"."expected_count" <> 0
            or "provider_file_inventory_receipts"."observed_count" <> 0
            or "provider_file_inventory_receipts"."undeclared_count" <> 0
            or "provider_file_inventory_receipts"."missing_count" <> 0)))
);
--> statement-breakpoint
CREATE TABLE "provider_file_lifecycle_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"resource_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"evidence_digest" text NOT NULL,
	"content_digest" text,
	"content_bytes" bigint,
	"line_count" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_file_lifecycle_events_evidence_check" CHECK ("provider_file_lifecycle_events"."evidence_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_file_lifecycle_events_shape_check" CHECK (("provider_file_lifecycle_events"."event_type" = 'content_ingested'
          and "provider_file_lifecycle_events"."content_digest" ~ '^[a-f0-9]{64}$'
          and "provider_file_lifecycle_events"."content_bytes" > 0
          and "provider_file_lifecycle_events"."content_bytes" <= 209715200
          and "provider_file_lifecycle_events"."line_count" > 0
          and "provider_file_lifecycle_events"."line_count" <= 50000)
        or ("provider_file_lifecycle_events"."event_type" in ('deletion_confirmed', 'deletion_unknown')
          and "provider_file_lifecycle_events"."content_digest" is null
          and "provider_file_lifecycle_events"."content_bytes" is null
          and "provider_file_lifecycle_events"."line_count" is null))
);
--> statement-breakpoint
CREATE TABLE "provider_file_operation_bindings" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"lifecycle_profile_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_file_operation_bindings_digest_check" CHECK ("provider_file_operation_bindings"."lifecycle_profile_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "provider_file_resources" (
	"resource_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"origin_attempt_id" uuid NOT NULL,
	"provider_file_id" text NOT NULL,
	"role" text NOT NULL,
	"artifact_key" text NOT NULL,
	"artifact_digest" text NOT NULL,
	"filename" text NOT NULL,
	"bytes" bigint NOT NULL,
	"provider_created_at" timestamp with time zone NOT NULL,
	"provider_expires_at" timestamp with time zone NOT NULL,
	"lifecycle_profile_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_file_resources_identity_check" CHECK ("provider_file_resources"."provider_file_id" ~ '^file-[A-Za-z0-9][A-Za-z0-9_-]{0,250}$'
		and "provider_file_resources"."role" = 'input'
        and "provider_file_resources"."artifact_key" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_file_resources"."artifact_key") <= 64
        and "provider_file_resources"."artifact_digest" ~ '^[a-f0-9]{64}$'
        and "provider_file_resources"."filename" ~ '^[a-z0-9]+([._-][a-z0-9]+)*[.]jsonl$'
        and length("provider_file_resources"."filename") <= 128
        and "provider_file_resources"."lifecycle_profile_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_file_resources_size_expiry_check" CHECK ("provider_file_resources"."bytes" > 0
        and "provider_file_resources"."bytes" <= 209715200
        and "provider_file_resources"."provider_expires_at" > "provider_file_resources"."provider_created_at")
);
--> statement-breakpoint
ALTER TABLE "provider_availability_gates" DROP CONSTRAINT "provider_availability_gates_endpoint_check";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" DROP CONSTRAINT "provider_exposure_attempts_provider_fence_shape_check";--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" DROP CONSTRAINT "provider_operation_nodes_endpoint_check";--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" DROP CONSTRAINT "provider_operation_nodes_purpose_check";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "provider_files_lifecycle_profile_digest" text;--> statement-breakpoint
ALTER TABLE "provider_file_inventory_receipts" ADD CONSTRAINT "provider_file_inventory_receipts_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_file_lifecycle_events" ADD CONSTRAINT "provider_file_lifecycle_events_resource_id_provider_file_resources_resource_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."provider_file_resources"("resource_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_file_lifecycle_events" ADD CONSTRAINT "provider_file_lifecycle_events_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_file_operation_bindings" ADD CONSTRAINT "provider_file_operation_bindings_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_file_operation_bindings" ADD CONSTRAINT "provider_file_operation_bindings_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_file_resources" ADD CONSTRAINT "provider_file_resources_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_file_resources" ADD CONSTRAINT "provider_file_resources_origin_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("origin_attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_file_inventory_receipts_scope_unique" ON "provider_file_inventory_receipts" USING btree ("fixture_namespace","attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_file_lifecycle_events_attempt_unique" ON "provider_file_lifecycle_events" USING btree ("fixture_namespace","attempt_id");--> statement-breakpoint
CREATE INDEX "provider_file_lifecycle_events_resource_idx" ON "provider_file_lifecycle_events" USING btree ("fixture_namespace","resource_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_file_operation_bindings_scope_unique" ON "provider_file_operation_bindings" USING btree ("fixture_namespace","graph_id","node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_file_resources_provider_id_unique" ON "provider_file_resources" USING btree ("fixture_namespace","provider_file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_file_resources_origin_attempt_unique" ON "provider_file_resources" USING btree ("fixture_namespace","origin_attempt_id");--> statement-breakpoint
ALTER TABLE "provider_availability_gates" ADD CONSTRAINT "provider_availability_gates_endpoint_check" CHECK ("provider_availability_gates"."endpoint_class" in ('responses', 'input_tokens', 'files_create', 'files_retrieve', 'files_content', 'files_list', 'files_delete'));--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_provider_fence_shape_check" CHECK (("provider_exposure_attempts"."availability_gate_id" is null
          and "provider_exposure_attempts"."semantic_breaker_id" is null
          and "provider_exposure_attempts"."provider_files_lifecycle_profile_digest" is null)
        or ("provider_exposure_attempts"."availability_gate_id" is not null
          and "provider_exposure_attempts"."semantic_breaker_id" is not null
          and "provider_exposure_attempts"."provider_files_lifecycle_profile_digest" is null)
        or ("provider_exposure_attempts"."availability_gate_id" is not null
          and "provider_exposure_attempts"."semantic_breaker_id" is null
          and "provider_exposure_attempts"."provider_files_lifecycle_profile_digest" ~ '^[a-f0-9]{64}$'));--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" ADD CONSTRAINT "provider_operation_nodes_endpoint_check" CHECK ("provider_operation_nodes"."endpoint_class" in ('responses', 'input_tokens', 'compact', 'files_create', 'files_retrieve', 'files_content', 'files_list', 'files_delete', 'batches_create'));--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" ADD CONSTRAINT "provider_operation_nodes_purpose_check" CHECK ("provider_operation_nodes"."purpose" in ('generation', 'reconciliation_generation', 'admission_count', 'compaction', 'file_upload', 'file_retrieve', 'file_content_ingestion', 'file_inventory', 'file_delete', 'batch_create'));
--> statement-breakpoint
CREATE FUNCTION "provider_file_operation_binding_admission_v1"() RETURNS trigger AS $$
DECLARE
  node provider_operation_nodes%ROWTYPE;
  availability provider_operation_availability_bindings%ROWTYPE;
  gate provider_availability_gates%ROWTYPE;
BEGIN
  SELECT * INTO node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "node_id" = NEW."node_id"
  FOR SHARE;
  SELECT * INTO availability FROM "provider_operation_availability_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "node_id" = NEW."node_id"
  FOR SHARE;
  SELECT * INTO gate FROM "provider_availability_gates"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "gate_id" = availability."gate_id"
  FOR SHARE;
  IF node."endpoint_class" NOT IN ('files_create', 'files_retrieve', 'files_content', 'files_list', 'files_delete')
    OR node."purpose" IS DISTINCT FROM (CASE node."endpoint_class"
      WHEN 'files_create' THEN 'file_upload'
      WHEN 'files_retrieve' THEN 'file_retrieve'
      WHEN 'files_content' THEN 'file_content_ingestion'
      WHEN 'files_list' THEN 'file_inventory'
      WHEN 'files_delete' THEN 'file_delete'
    END)
    OR availability."node_id" IS NULL
    OR gate."endpoint_class" IS DISTINCT FROM node."endpoint_class"
    OR gate."credential_profile_key" IS DISTINCT FROM 'openai_primary_v1'
    OR gate."project_key_digest" IS DISTINCT FROM '9e86ac9f30a76c6aa7ec85b731cf4fde7b69cb45ba6da1484a55bf0f3d3e7c0a'
    OR NEW."lifecycle_profile_digest" IS DISTINCT FROM '86e53d8a3189d222385c1b73f9bb3a18699912cc67e7d1c02fa38635d7c30245' THEN
    RAISE EXCEPTION 'provider_file_operation_binding_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_file_operation_bindings_admission"
BEFORE INSERT ON "provider_file_operation_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_file_operation_binding_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_exposure_attempt_file_admission_v1"() RETURNS trigger AS $$
DECLARE
  binding provider_file_operation_bindings%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW."provider_files_lifecycle_profile_digest" IS DISTINCT FROM OLD."provider_files_lifecycle_profile_digest" THEN
    RAISE EXCEPTION 'provider_exposure_attempt_file_profile_immutable';
  END IF;
  SELECT * INTO binding FROM "provider_file_operation_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "node_id" = NEW."node_id";
  IF FOUND THEN
    IF NEW."provider_files_lifecycle_profile_digest" IS DISTINCT FROM binding."lifecycle_profile_digest"
      OR NEW."availability_gate_id" IS NULL
      OR NEW."semantic_breaker_id" IS NOT NULL THEN
      RAISE EXCEPTION 'provider_exposure_attempt_file_binding_required';
    END IF;
  ELSIF NEW."provider_files_lifecycle_profile_digest" IS NOT NULL THEN
    RAISE EXCEPTION 'provider_exposure_attempt_file_profile_unexpected';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_file_admission"
BEFORE INSERT OR UPDATE ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_exposure_attempt_file_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_file_resource_admission_v1"() RETURNS trigger AS $$
DECLARE
  attempt provider_exposure_attempts%ROWTYPE;
  node provider_operation_nodes%ROWTYPE;
  retention_seconds bigint;
BEGIN
  SELECT * INTO attempt FROM "provider_exposure_attempts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."origin_attempt_id"
  FOR SHARE;
  SELECT * INTO node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = attempt."graph_id"
    AND "node_id" = attempt."node_id"
  FOR SHARE;
  retention_seconds := extract(epoch from (NEW."provider_expires_at" - NEW."provider_created_at"));
  IF attempt."graph_id" IS DISTINCT FROM NEW."graph_id"
    OR attempt."provider_outcome" IS DISTINCT FROM 'completed'
    OR attempt."validation_outcome" IS DISTINCT FROM 'validated'
    OR attempt."publication_outcome" IS DISTINCT FROM 'withheld'
    OR NEW."lifecycle_profile_digest" IS DISTINCT FROM '86e53d8a3189d222385c1b73f9bb3a18699912cc67e7d1c02fa38635d7c30245'
    OR NEW."role" IS DISTINCT FROM 'input'
    OR (node."endpoint_class" IS DISTINCT FROM 'files_create'
      OR attempt."provider_files_lifecycle_profile_digest" IS DISTINCT FROM NEW."lifecycle_profile_digest"
      OR retention_seconds > 172800) THEN
    RAISE EXCEPTION 'provider_file_resource_admission_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_file_resources_admission"
BEFORE INSERT ON "provider_file_resources"
FOR EACH ROW EXECUTE FUNCTION "provider_file_resource_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_file_lifecycle_event_admission_v1"() RETURNS trigger AS $$
DECLARE
  resource provider_file_resources%ROWTYPE;
  attempt provider_exposure_attempts%ROWTYPE;
  node provider_operation_nodes%ROWTYPE;
BEGIN
  SELECT * INTO resource FROM "provider_file_resources"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "resource_id" = NEW."resource_id"
  FOR SHARE;
  SELECT * INTO attempt FROM "provider_exposure_attempts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."attempt_id"
  FOR SHARE;
  SELECT * INTO node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = attempt."graph_id"
    AND "node_id" = attempt."node_id"
  FOR SHARE;
  IF resource."graph_id" IS DISTINCT FROM attempt."graph_id"
    OR attempt."provider_files_lifecycle_profile_digest" IS DISTINCT FROM resource."lifecycle_profile_digest"
    OR (NEW."event_type" = 'content_ingested' AND (node."endpoint_class" IS DISTINCT FROM 'files_content'
      OR attempt."provider_outcome" IS DISTINCT FROM 'completed'
      OR attempt."validation_outcome" IS DISTINCT FROM 'validated'
      OR NEW."content_bytes" IS DISTINCT FROM resource."bytes"
      OR NEW."content_digest" IS DISTINCT FROM resource."artifact_digest"))
    OR (NEW."event_type" = 'deletion_confirmed' AND (node."endpoint_class" IS DISTINCT FROM 'files_delete'
      OR attempt."provider_outcome" IS DISTINCT FROM 'completed'
      OR attempt."validation_outcome" IS DISTINCT FROM 'validated'))
    OR (NEW."event_type" = 'deletion_unknown' AND (node."endpoint_class" IS DISTINCT FROM 'files_delete'
      OR attempt."provider_outcome" IS DISTINCT FROM 'delivery_unknown'
      OR attempt."validation_outcome" IS DISTINCT FROM 'rejected')) THEN
    RAISE EXCEPTION 'provider_file_lifecycle_event_admission_invalid';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "provider_file_lifecycle_events"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "resource_id" = NEW."resource_id"
      AND "event_type" IN ('deletion_confirmed', 'deletion_unknown')
  ) THEN
    RAISE EXCEPTION 'provider_file_lifecycle_already_terminal';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_file_lifecycle_events_admission"
BEFORE INSERT ON "provider_file_lifecycle_events"
FOR EACH ROW EXECUTE FUNCTION "provider_file_lifecycle_event_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_file_inventory_receipt_admission_v1"() RETURNS trigger AS $$
DECLARE
  attempt provider_exposure_attempts%ROWTYPE;
  node provider_operation_nodes%ROWTYPE;
BEGIN
  SELECT * INTO attempt FROM "provider_exposure_attempts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."attempt_id"
  FOR SHARE;
  SELECT * INTO node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = attempt."graph_id"
    AND "node_id" = attempt."node_id"
  FOR SHARE;
  IF node."endpoint_class" IS DISTINCT FROM 'files_list'
    OR attempt."provider_outcome" IS DISTINCT FROM 'completed'
    OR attempt."validation_outcome" IS DISTINCT FROM 'validated'
    OR attempt."provider_files_lifecycle_profile_digest" IS DISTINCT FROM NEW."lifecycle_profile_digest" THEN
    RAISE EXCEPTION 'provider_file_inventory_receipt_admission_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_file_inventory_receipts_admission"
BEFORE INSERT ON "provider_file_inventory_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_file_inventory_receipt_admission_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_file_operation_bindings_immutable"
BEFORE UPDATE OR DELETE ON "provider_file_operation_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_file_resources_immutable"
BEFORE UPDATE OR DELETE ON "provider_file_resources"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_file_lifecycle_events_immutable"
BEFORE UPDATE OR DELETE ON "provider_file_lifecycle_events"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_file_inventory_receipts_immutable"
BEFORE UPDATE OR DELETE ON "provider_file_inventory_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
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
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  SELECT endpoint_class INTO gate_endpoint
  FROM "provider_availability_gates"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "gate_id" = NEW."gate_id";
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF node_endpoint NOT IN ('responses', 'input_tokens', 'files_create', 'files_retrieve', 'files_content', 'files_list', 'files_delete')
    OR gate_endpoint IS DISTINCT FROM node_endpoint THEN
    RAISE EXCEPTION 'provider_operation_availability_endpoint_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
