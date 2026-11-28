CREATE TABLE "provider_continuity_validation_receipts" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"breaker_id" uuid NOT NULL,
	"observed_breaker_revision" bigint NOT NULL,
	"resulting_breaker_revision" bigint NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"continuity_profile_digest" text NOT NULL,
	"evidence_digest" text NOT NULL,
	"semantic_evidence_digest" text NOT NULL,
	"output_digest" text NOT NULL,
	"lifecycle_decision_digest" text NOT NULL,
	"evidence_version" text NOT NULL,
	"decision" text NOT NULL,
	"outcome_code" text NOT NULL,
	"item_count" integer NOT NULL,
	"canonical_byte_length" bigint NOT NULL,
	"conservative_estimated_tokens" bigint NOT NULL,
	"dependency_depth" bigint NOT NULL,
	"coverage_entries" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_continuity_validation_receipts_revision_check" CHECK ("provider_continuity_validation_receipts"."observed_breaker_revision" > 0
        and "provider_continuity_validation_receipts"."resulting_breaker_revision" >= "provider_continuity_validation_receipts"."observed_breaker_revision"
        and "provider_continuity_validation_receipts"."resulting_breaker_revision" <= 9007199254740991),
	CONSTRAINT "provider_continuity_validation_receipts_decision_check" CHECK ("provider_continuity_validation_receipts"."decision" in ('validated', 'rejected')
        and "provider_continuity_validation_receipts"."outcome_code" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_continuity_validation_receipts"."outcome_code") <= 64),
	CONSTRAINT "provider_continuity_validation_receipts_evidence_check" CHECK ("provider_continuity_validation_receipts"."evidence_version" = 'provider_continuity_evidence.v1'
        and "provider_continuity_validation_receipts"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_continuity_validation_receipts"."continuity_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_continuity_validation_receipts"."evidence_digest" ~ '^[a-f0-9]{64}$'
        and "provider_continuity_validation_receipts"."semantic_evidence_digest" ~ '^[a-f0-9]{64}$'
        and "provider_continuity_validation_receipts"."output_digest" ~ '^[a-f0-9]{64}$'
        and "provider_continuity_validation_receipts"."lifecycle_decision_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_continuity_validation_receipts_growth_check" CHECK ("provider_continuity_validation_receipts"."item_count" >= 0
	        and "provider_continuity_validation_receipts"."canonical_byte_length" >= 0
	        and "provider_continuity_validation_receipts"."canonical_byte_length" <= 9007199254740991
	        and "provider_continuity_validation_receipts"."conservative_estimated_tokens" >= 0
	        and "provider_continuity_validation_receipts"."conservative_estimated_tokens" <= 9007199254740991
	        and "provider_continuity_validation_receipts"."dependency_depth" >= 0
	        and "provider_continuity_validation_receipts"."dependency_depth" <= 9007199254740991
	        and "provider_continuity_validation_receipts"."coverage_entries" >= 0
	        and "provider_continuity_validation_receipts"."coverage_entries" <= 9007199254740991
	        and ("provider_continuity_validation_receipts"."decision" = 'rejected'
	          or ("provider_continuity_validation_receipts"."item_count" between 1 and 2
	            and "provider_continuity_validation_receipts"."canonical_byte_length" between 1 and 32000
	            and "provider_continuity_validation_receipts"."conservative_estimated_tokens" between 1 and 32000
	            and "provider_continuity_validation_receipts"."dependency_depth" between 1 and 8
	            and "provider_continuity_validation_receipts"."coverage_entries" between 1 and 64)))
);
--> statement-breakpoint
CREATE TABLE "provider_operation_continuity_bindings" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"breaker_id" uuid NOT NULL,
	"observed_revision" bigint NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"continuity_profile_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_operation_continuity_bindings_revision_check" CHECK ("provider_operation_continuity_bindings"."observed_revision" > 0 and "provider_operation_continuity_bindings"."observed_revision" <= 9007199254740991),
	CONSTRAINT "provider_operation_continuity_bindings_digest_check" CHECK ("provider_operation_continuity_bindings"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_operation_continuity_bindings"."continuity_profile_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
DROP INDEX "provider_semantic_breakers_scope_unique";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "continuity_breaker_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "continuity_breaker_revision" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "continuity_profile_digest" text;--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD COLUMN "breaker_class" text DEFAULT 'base_transport' NOT NULL;--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD COLUMN "continuity_profile_digest" text;--> statement-breakpoint
ALTER TABLE "provider_continuity_validation_receipts" ADD CONSTRAINT "provider_continuity_validation_receipts_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_continuity_validation_receipts" ADD CONSTRAINT "provider_continuity_validation_receipts_breaker_id_provider_semantic_breakers_breaker_id_fk" FOREIGN KEY ("breaker_id") REFERENCES "public"."provider_semantic_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_continuity_validation_receipts" ADD CONSTRAINT "provider_continuity_validation_receipts_breaker_fk" FOREIGN KEY ("fixture_namespace","breaker_id") REFERENCES "public"."provider_semantic_breakers"("fixture_namespace","breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_continuity_bindings" ADD CONSTRAINT "provider_operation_continuity_bindings_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_continuity_bindings" ADD CONSTRAINT "provider_operation_continuity_bindings_breaker_id_provider_semantic_breakers_breaker_id_fk" FOREIGN KEY ("breaker_id") REFERENCES "public"."provider_semantic_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_continuity_bindings" ADD CONSTRAINT "provider_operation_continuity_bindings_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_continuity_bindings" ADD CONSTRAINT "provider_operation_continuity_bindings_breaker_fk" FOREIGN KEY ("fixture_namespace","breaker_id") REFERENCES "public"."provider_semantic_breakers"("fixture_namespace","breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_continuity_validation_receipts_scope_unique" ON "provider_continuity_validation_receipts" USING btree ("fixture_namespace","attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_continuity_bindings_scope_unique" ON "provider_operation_continuity_bindings" USING btree ("fixture_namespace","graph_id","node_id");--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_continuity_breaker_id_provider_semantic_breakers_breaker_id_fk" FOREIGN KEY ("continuity_breaker_id") REFERENCES "public"."provider_semantic_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_semantic_breakers_scope_unique" ON "provider_semantic_breakers" USING btree ("fixture_namespace","credential_profile_key","project_key_digest","endpoint_class","approved_model_mapping_digest","config_family_key","breaker_class");--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_continuity_shape_check" CHECK (("provider_exposure_attempts"."continuity_breaker_id" is null
          and "provider_exposure_attempts"."continuity_breaker_revision" is null
          and "provider_exposure_attempts"."continuity_profile_digest" is null)
        or ("provider_exposure_attempts"."continuity_breaker_id" is not null
          and "provider_exposure_attempts"."semantic_breaker_id" is not null
          and "provider_exposure_attempts"."continuity_breaker_revision" > 0
          and "provider_exposure_attempts"."continuity_breaker_revision" <= 9007199254740991
          and "provider_exposure_attempts"."continuity_profile_digest" ~ '^[a-f0-9]{64}$'));--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD CONSTRAINT "provider_semantic_breakers_class_shape_check" CHECK (("provider_semantic_breakers"."breaker_class" = 'base_transport' and "provider_semantic_breakers"."continuity_profile_digest" is null)
        or ("provider_semantic_breakers"."breaker_class" = 'continuity_profile' and "provider_semantic_breakers"."continuity_profile_digest" ~ '^[a-f0-9]{64}$'));
--> statement-breakpoint
CREATE TRIGGER "provider_operation_continuity_bindings_immutable"
BEFORE UPDATE OR DELETE ON "provider_operation_continuity_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_continuity_validation_receipts_immutable"
BEFORE UPDATE OR DELETE ON "provider_continuity_validation_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_semantic_breaker_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_semantic_breaker_delete_forbidden';
  END IF;
  IF NEW."breaker_id" IS DISTINCT FROM OLD."breaker_id"
    OR NEW."credential_profile_key" IS DISTINCT FROM OLD."credential_profile_key"
    OR NEW."project_key_digest" IS DISTINCT FROM OLD."project_key_digest"
    OR NEW."endpoint_class" IS DISTINCT FROM OLD."endpoint_class"
    OR NEW."approved_model_mapping_digest" IS DISTINCT FROM OLD."approved_model_mapping_digest"
    OR NEW."config_family_key" IS DISTINCT FROM OLD."config_family_key"
    OR NEW."provider_execution_profile_digest" IS DISTINCT FROM OLD."provider_execution_profile_digest"
    OR NEW."breaker_class" IS DISTINCT FROM OLD."breaker_class"
    OR NEW."continuity_profile_digest" IS DISTINCT FROM OLD."continuity_profile_digest"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'provider_semantic_breaker_identity_immutable';
  END IF;
  IF OLD."state" <> 'closed' OR NEW."state" <> 'open'
    OR NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'provider_semantic_breaker_transition_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_operation_semantic_binding_admission_v1"() RETURNS trigger AS $$
DECLARE
  breaker provider_semantic_breakers%ROWTYPE;
BEGIN
  SELECT * INTO breaker FROM "provider_semantic_breakers"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "breaker_id" = NEW."breaker_id"
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'provider_operation_semantic_breaker_missing';
  END IF;
  IF breaker."breaker_class" <> 'base_transport'
    OR breaker."continuity_profile_digest" IS NOT NULL
    OR breaker."state" <> 'closed'
    OR breaker."revision" IS DISTINCT FROM NEW."observed_revision"
    OR breaker."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest" THEN
    RAISE EXCEPTION 'provider_operation_semantic_breaker_not_current';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_operation_semantic_base_binding_v1"() RETURNS trigger AS $$
DECLARE
  node_endpoint text;
  breaker provider_semantic_breakers%ROWTYPE;
  gate_endpoint text;
  gate_credential text;
  gate_project text;
BEGIN
  SELECT endpoint_class INTO node_endpoint
  FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "node_id" = NEW."node_id";
  SELECT * INTO breaker FROM "provider_semantic_breakers"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "breaker_id" = NEW."breaker_id";
  SELECT gate.endpoint_class, gate.credential_profile_key, gate.project_key_digest
    INTO gate_endpoint, gate_credential, gate_project
  FROM "provider_operation_availability_bindings" binding
  JOIN "provider_availability_gates" gate
    ON gate.fixture_namespace = binding.fixture_namespace
    AND gate.gate_id = binding.gate_id
  WHERE binding.fixture_namespace = NEW."fixture_namespace"
    AND binding.graph_id = NEW."graph_id"
    AND binding.node_id = NEW."node_id";
  IF node_endpoint NOT IN ('responses', 'input_tokens')
    OR breaker."endpoint_class" <> 'responses'
    OR breaker."breaker_class" <> 'base_transport'
    OR breaker."continuity_profile_digest" IS NOT NULL
    OR gate_endpoint IS DISTINCT FROM node_endpoint
    OR gate_credential IS DISTINCT FROM breaker."credential_profile_key"
    OR gate_project IS DISTINCT FROM breaker."project_key_digest" THEN
    RAISE EXCEPTION 'provider_operation_semantic_base_binding_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION "provider_operation_continuity_binding_admission_v1"() RETURNS trigger AS $$
DECLARE
  node provider_operation_nodes%ROWTYPE;
  breaker provider_semantic_breakers%ROWTYPE;
  base_binding provider_operation_semantic_bindings%ROWTYPE;
BEGIN
  SELECT * INTO node FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."node_id";
  SELECT * INTO breaker FROM "provider_semantic_breakers"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "breaker_id" = NEW."breaker_id"
  FOR SHARE;
  SELECT * INTO base_binding FROM "provider_operation_semantic_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."node_id";
  IF node."endpoint_class" IS DISTINCT FROM 'responses'
    OR node."purpose" NOT IN ('generation', 'reconciliation_generation')
    OR breaker."breaker_class" IS DISTINCT FROM 'continuity_profile'
    OR breaker."state" IS DISTINCT FROM 'closed'
    OR breaker."revision" IS DISTINCT FROM NEW."observed_revision"
    OR breaker."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest"
    OR breaker."continuity_profile_digest" IS DISTINCT FROM NEW."continuity_profile_digest"
    OR base_binding."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest" THEN
    RAISE EXCEPTION 'provider_operation_continuity_binding_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_operation_continuity_bindings_admission"
BEFORE INSERT ON "provider_operation_continuity_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_continuity_binding_admission_v1"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_exposure_attempt_semantic_admission_v1"() RETURNS trigger AS $$
DECLARE
  binding provider_operation_semantic_bindings%ROWTYPE;
  breaker provider_semantic_breakers%ROWTYPE;
BEGIN
  SELECT * INTO binding FROM "provider_operation_semantic_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."node_id";
  IF FOUND THEN
    SELECT * INTO breaker FROM "provider_semantic_breakers"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "breaker_id" = binding."breaker_id"
    FOR UPDATE;
    IF NEW."semantic_breaker_id" IS DISTINCT FROM binding."breaker_id"
      OR NEW."semantic_breaker_revision" IS DISTINCT FROM binding."observed_revision"
      OR NEW."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest" THEN
      RAISE EXCEPTION 'provider_exposure_attempt_semantic_binding_required';
    END IF;
    IF breaker."breaker_class" IS DISTINCT FROM 'base_transport'
      OR breaker."continuity_profile_digest" IS NOT NULL
      OR breaker."state" IS DISTINCT FROM 'closed'
      OR breaker."revision" IS DISTINCT FROM binding."observed_revision"
      OR breaker."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest" THEN
      RAISE EXCEPTION 'provider_exposure_attempt_semantic_breaker_not_current';
    END IF;
  ELSIF NEW."semantic_breaker_id" IS NOT NULL
    OR NEW."semantic_breaker_revision" IS NOT NULL
    OR NEW."provider_execution_profile_digest" IS NOT NULL THEN
    RAISE EXCEPTION 'provider_exposure_attempt_semantic_unexpected';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION "provider_exposure_attempt_continuity_admission_v1"() RETURNS trigger AS $$
DECLARE
  binding provider_operation_continuity_bindings%ROWTYPE;
  breaker provider_semantic_breakers%ROWTYPE;
BEGIN
  SELECT * INTO binding FROM "provider_operation_continuity_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id" AND "node_id" = NEW."node_id";
  IF FOUND THEN
    SELECT * INTO breaker FROM "provider_semantic_breakers"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "breaker_id" = binding."breaker_id"
    FOR UPDATE;
    IF NEW."continuity_breaker_id" IS DISTINCT FROM binding."breaker_id"
      OR NEW."continuity_breaker_revision" IS DISTINCT FROM binding."observed_revision"
      OR NEW."continuity_profile_digest" IS DISTINCT FROM binding."continuity_profile_digest"
      OR NEW."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest"
      OR NEW."semantic_breaker_id" IS NULL THEN
      RAISE EXCEPTION 'provider_exposure_attempt_continuity_binding_required';
    END IF;
    IF breaker."breaker_class" IS DISTINCT FROM 'continuity_profile'
      OR breaker."state" IS DISTINCT FROM 'closed'
      OR breaker."revision" IS DISTINCT FROM binding."observed_revision"
      OR breaker."provider_execution_profile_digest" IS DISTINCT FROM binding."provider_execution_profile_digest"
      OR breaker."continuity_profile_digest" IS DISTINCT FROM binding."continuity_profile_digest" THEN
      RAISE EXCEPTION 'provider_exposure_attempt_continuity_breaker_not_current';
    END IF;
  ELSIF NEW."continuity_breaker_id" IS NOT NULL
    OR NEW."continuity_breaker_revision" IS NOT NULL
    OR NEW."continuity_profile_digest" IS NOT NULL THEN
    RAISE EXCEPTION 'provider_exposure_attempt_continuity_unexpected';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_continuity_admission"
BEFORE INSERT ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_exposure_attempt_continuity_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_exposure_attempt_continuity_identity_v1"() RETURNS trigger AS $$
BEGIN
  IF NEW."continuity_breaker_id" IS DISTINCT FROM OLD."continuity_breaker_id"
    OR NEW."continuity_breaker_revision" IS DISTINCT FROM OLD."continuity_breaker_revision"
    OR NEW."continuity_profile_digest" IS DISTINCT FROM OLD."continuity_profile_digest" THEN
    RAISE EXCEPTION 'provider_exposure_attempt_continuity_identity_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_continuity_identity"
BEFORE UPDATE ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_exposure_attempt_continuity_identity_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_continuity_validation_receipt_admission_v1"() RETURNS trigger AS $$
DECLARE
  attempt provider_exposure_attempts%ROWTYPE;
BEGIN
  SELECT * INTO attempt FROM "provider_exposure_attempts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."attempt_id"
  FOR SHARE;
  IF NOT FOUND
    OR attempt."continuity_breaker_id" IS DISTINCT FROM NEW."breaker_id"
    OR attempt."continuity_breaker_revision" IS DISTINCT FROM NEW."observed_breaker_revision"
    OR attempt."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest"
    OR attempt."continuity_profile_digest" IS DISTINCT FROM NEW."continuity_profile_digest" THEN
    RAISE EXCEPTION 'provider_continuity_validation_receipt_binding_mismatch';
  END IF;
  IF NEW."decision" = 'validated'
    AND NEW."resulting_breaker_revision" <> NEW."observed_breaker_revision" THEN
    RAISE EXCEPTION 'provider_continuity_validation_receipt_revision_invalid';
  END IF;
  IF NEW."decision" = 'rejected'
    AND NEW."resulting_breaker_revision" NOT IN (
      NEW."observed_breaker_revision",
      NEW."observed_breaker_revision" + 1
    ) THEN
    RAISE EXCEPTION 'provider_continuity_validation_receipt_revision_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_continuity_validation_receipts_admission"
BEFORE INSERT ON "provider_continuity_validation_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_continuity_validation_receipt_admission_v1"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_exposure_attempt_semantic_transition_v1"() RETURNS trigger AS $$
DECLARE
  receipt_decision text;
  receipt_outcome_code text;
  breaker provider_semantic_breakers%ROWTYPE;
BEGIN
  IF OLD."validation_outcome" = 'pending'
    AND NEW."validation_outcome" <> 'pending'
    AND NEW."provider_outcome" = 'completed'
    AND NEW."semantic_breaker_id" IS NOT NULL THEN
    SELECT decision, outcome_code INTO receipt_decision, receipt_outcome_code
    FROM "provider_semantic_validation_receipts"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "attempt_id" = NEW."attempt_id";
    IF NOT FOUND
      OR (NEW."continuity_breaker_id" IS NULL
        AND (receipt_decision IS DISTINCT FROM NEW."validation_outcome"
          OR receipt_outcome_code IS DISTINCT FROM NEW."validation_outcome_code"))
      OR (NEW."continuity_breaker_id" IS NOT NULL
        AND NOT (
          (NEW."validation_outcome" = 'validated' AND receipt_decision = 'validated')
          OR (NEW."validation_outcome" = 'rejected' AND receipt_decision = 'validated')
          OR (NEW."validation_outcome" = 'rejected'
            AND receipt_decision = 'rejected'
            AND receipt_outcome_code IS NOT DISTINCT FROM NEW."validation_outcome_code")
        )) THEN
      RAISE EXCEPTION 'provider_exposure_attempt_semantic_receipt_required';
    END IF;
  END IF;
  IF OLD."publication_outcome" = 'withheld'
    AND NEW."publication_outcome" = 'published'
    AND NEW."semantic_breaker_id" IS NOT NULL THEN
    SELECT * INTO breaker FROM "provider_semantic_breakers"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "breaker_id" = NEW."semantic_breaker_id"
    FOR UPDATE;
    IF NOT FOUND OR breaker."breaker_class" <> 'base_transport'
      OR breaker."state" <> 'closed'
      OR breaker."revision" IS DISTINCT FROM NEW."semantic_breaker_revision"
      OR breaker."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest" THEN
      RAISE EXCEPTION 'provider_exposure_attempt_semantic_publication_blocked';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION "provider_exposure_attempt_continuity_transition_v1"() RETURNS trigger AS $$
DECLARE
  receipt_decision text;
  receipt_outcome_code text;
  breaker provider_semantic_breakers%ROWTYPE;
BEGIN
  IF OLD."validation_outcome" = 'pending'
    AND NEW."validation_outcome" <> 'pending'
    AND NEW."provider_outcome" = 'completed'
    AND NEW."continuity_breaker_id" IS NOT NULL THEN
    SELECT decision, outcome_code INTO receipt_decision, receipt_outcome_code
    FROM "provider_continuity_validation_receipts"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "attempt_id" = NEW."attempt_id";
    IF NOT FOUND
      OR receipt_decision IS DISTINCT FROM NEW."validation_outcome"
      OR receipt_outcome_code IS DISTINCT FROM NEW."validation_outcome_code" THEN
      RAISE EXCEPTION 'provider_exposure_attempt_continuity_receipt_required';
    END IF;
  END IF;
  IF OLD."publication_outcome" = 'withheld'
    AND NEW."publication_outcome" = 'published'
    AND NEW."continuity_breaker_id" IS NOT NULL THEN
    SELECT * INTO breaker FROM "provider_semantic_breakers"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "breaker_id" = NEW."continuity_breaker_id"
    FOR UPDATE;
    IF NOT FOUND OR breaker."breaker_class" <> 'continuity_profile'
      OR breaker."state" <> 'closed'
      OR breaker."revision" IS DISTINCT FROM NEW."continuity_breaker_revision"
      OR breaker."provider_execution_profile_digest" IS DISTINCT FROM NEW."provider_execution_profile_digest"
      OR breaker."continuity_profile_digest" IS DISTINCT FROM NEW."continuity_profile_digest" THEN
      RAISE EXCEPTION 'provider_exposure_attempt_continuity_publication_blocked';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_continuity_transition"
BEFORE UPDATE ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_exposure_attempt_continuity_transition_v1"();
