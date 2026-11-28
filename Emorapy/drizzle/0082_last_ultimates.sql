CREATE TABLE "provider_operation_semantic_bindings" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"breaker_id" uuid NOT NULL,
	"observed_revision" bigint NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_operation_semantic_bindings_revision_check" CHECK ("provider_operation_semantic_bindings"."observed_revision" > 0 and "provider_operation_semantic_bindings"."observed_revision" <= 9007199254740991),
	CONSTRAINT "provider_operation_semantic_bindings_digest_check" CHECK ("provider_operation_semantic_bindings"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "provider_semantic_breakers" (
	"breaker_id" uuid PRIMARY KEY NOT NULL,
	"credential_profile_key" text NOT NULL,
	"project_key_digest" text NOT NULL,
	"endpoint_class" text NOT NULL,
	"approved_model_mapping_digest" text NOT NULL,
	"config_family_key" text NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"state" text NOT NULL,
	"revision" bigint NOT NULL,
	"reason_code" text NOT NULL,
	"decision_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_semantic_breakers_identity_unique" UNIQUE("fixture_namespace","breaker_id"),
	CONSTRAINT "provider_semantic_breakers_endpoint_check" CHECK ("provider_semantic_breakers"."endpoint_class" = 'responses'),
	CONSTRAINT "provider_semantic_breakers_state_check" CHECK ("provider_semantic_breakers"."state" in ('closed', 'open')),
	CONSTRAINT "provider_semantic_breakers_revision_check" CHECK ("provider_semantic_breakers"."revision" > 0 and "provider_semantic_breakers"."revision" <= 9007199254740991),
	CONSTRAINT "provider_semantic_breakers_identity_check" CHECK ("provider_semantic_breakers"."credential_profile_key" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_semantic_breakers"."credential_profile_key") <= 64
        and "provider_semantic_breakers"."project_key_digest" ~ '^[a-f0-9]{64}$'
        and "provider_semantic_breakers"."approved_model_mapping_digest" ~ '^[a-f0-9]{64}$'
        and "provider_semantic_breakers"."config_family_key" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_semantic_breakers"."config_family_key") <= 64
        and "provider_semantic_breakers"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_semantic_breakers_decision_check" CHECK ("provider_semantic_breakers"."reason_code" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_semantic_breakers"."reason_code") <= 64
        and "provider_semantic_breakers"."decision_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "provider_semantic_validation_receipts" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"breaker_id" uuid NOT NULL,
	"observed_breaker_revision" bigint NOT NULL,
	"resulting_breaker_revision" bigint NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"semantic_evidence_digest" text NOT NULL,
	"decision" text NOT NULL,
	"outcome_code" text NOT NULL,
	"evidence_version" text NOT NULL,
	"returned_model" text NOT NULL,
	"effective_service_tier" text NOT NULL,
	"store_evidence" text NOT NULL,
	"conversation_evidence" text NOT NULL,
	"previous_response_evidence" text NOT NULL,
	"background_evidence" text NOT NULL,
	"truncation_evidence" text NOT NULL,
	"reasoning_context_evidence" text NOT NULL,
	"reasoning_mode_evidence" text NOT NULL,
	"reasoning_effort_evidence" text NOT NULL,
	"reasoning_summary_evidence" text NOT NULL,
	"text_verbosity_evidence" text NOT NULL,
	"returned_tools_count" integer NOT NULL,
	"input_tokens" bigint NOT NULL,
	"output_tokens" bigint NOT NULL,
	"total_tokens" bigint NOT NULL,
	"cached_input_tokens" bigint NOT NULL,
	"cache_write_tokens" bigint NOT NULL,
	"reasoning_tokens" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_semantic_validation_receipts_revision_check" CHECK ("provider_semantic_validation_receipts"."observed_breaker_revision" > 0
        and "provider_semantic_validation_receipts"."observed_breaker_revision" <= 9007199254740991
        and "provider_semantic_validation_receipts"."resulting_breaker_revision" >= "provider_semantic_validation_receipts"."observed_breaker_revision"
        and "provider_semantic_validation_receipts"."resulting_breaker_revision" <= 9007199254740991),
	CONSTRAINT "provider_semantic_validation_receipts_decision_check" CHECK ("provider_semantic_validation_receipts"."decision" in ('validated', 'rejected')
        and "provider_semantic_validation_receipts"."outcome_code" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_semantic_validation_receipts"."outcome_code") <= 64),
	CONSTRAINT "provider_semantic_validation_receipts_evidence_check" CHECK ("provider_semantic_validation_receipts"."evidence_version" = 'provider_semantic_evidence.v1'
        and "provider_semantic_validation_receipts"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_semantic_validation_receipts"."semantic_evidence_digest" ~ '^[a-f0-9]{64}$'
        and "provider_semantic_validation_receipts"."returned_model" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
        and "provider_semantic_validation_receipts"."effective_service_tier" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."store_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."conversation_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."previous_response_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."background_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."truncation_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."reasoning_context_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."reasoning_mode_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."reasoning_effort_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."reasoning_summary_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."text_verbosity_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
	CONSTRAINT "provider_semantic_validation_receipts_usage_check" CHECK ("provider_semantic_validation_receipts"."returned_tools_count" >= 0
        and "provider_semantic_validation_receipts"."input_tokens" >= 0
        and "provider_semantic_validation_receipts"."output_tokens" >= 0
        and "provider_semantic_validation_receipts"."total_tokens" >= 0
        and "provider_semantic_validation_receipts"."cached_input_tokens" >= 0
        and "provider_semantic_validation_receipts"."cache_write_tokens" >= 0
        and "provider_semantic_validation_receipts"."reasoning_tokens" >= 0
        and "provider_semantic_validation_receipts"."input_tokens" <= 9007199254740991
        and "provider_semantic_validation_receipts"."output_tokens" <= 9007199254740991
        and "provider_semantic_validation_receipts"."total_tokens" <= 9007199254740991
        and "provider_semantic_validation_receipts"."cached_input_tokens" <= 9007199254740991
        and "provider_semantic_validation_receipts"."cache_write_tokens" <= 9007199254740991
        and "provider_semantic_validation_receipts"."reasoning_tokens" <= 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "semantic_breaker_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "semantic_breaker_revision" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "provider_execution_profile_digest" text;--> statement-breakpoint
ALTER TABLE "provider_operation_semantic_bindings" ADD CONSTRAINT "provider_operation_semantic_bindings_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_semantic_bindings" ADD CONSTRAINT "provider_operation_semantic_bindings_breaker_id_provider_semantic_breakers_breaker_id_fk" FOREIGN KEY ("breaker_id") REFERENCES "public"."provider_semantic_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_semantic_bindings" ADD CONSTRAINT "provider_operation_semantic_bindings_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_semantic_bindings" ADD CONSTRAINT "provider_operation_semantic_bindings_breaker_fk" FOREIGN KEY ("fixture_namespace","breaker_id") REFERENCES "public"."provider_semantic_breakers"("fixture_namespace","breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_semantic_validation_receipts" ADD CONSTRAINT "provider_semantic_validation_receipts_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_semantic_validation_receipts" ADD CONSTRAINT "provider_semantic_validation_receipts_breaker_id_provider_semantic_breakers_breaker_id_fk" FOREIGN KEY ("breaker_id") REFERENCES "public"."provider_semantic_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_semantic_validation_receipts" ADD CONSTRAINT "provider_semantic_validation_receipts_breaker_fk" FOREIGN KEY ("fixture_namespace","breaker_id") REFERENCES "public"."provider_semantic_breakers"("fixture_namespace","breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_semantic_bindings_scope_unique" ON "provider_operation_semantic_bindings" USING btree ("fixture_namespace","graph_id","node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_semantic_breakers_scope_unique" ON "provider_semantic_breakers" USING btree ("fixture_namespace","credential_profile_key","project_key_digest","endpoint_class","approved_model_mapping_digest","config_family_key");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_semantic_validation_receipts_scope_unique" ON "provider_semantic_validation_receipts" USING btree ("fixture_namespace","attempt_id");--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_semantic_breaker_id_provider_semantic_breakers_breaker_id_fk" FOREIGN KEY ("semantic_breaker_id") REFERENCES "public"."provider_semantic_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_semantic_shape_check" CHECK (("provider_exposure_attempts"."semantic_breaker_id" is null
          and "provider_exposure_attempts"."semantic_breaker_revision" is null
          and "provider_exposure_attempts"."provider_execution_profile_digest" is null)
        or ("provider_exposure_attempts"."semantic_breaker_id" is not null
          and "provider_exposure_attempts"."semantic_breaker_revision" > 0
          and "provider_exposure_attempts"."semantic_breaker_revision" <= 9007199254740991
          and "provider_exposure_attempts"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'));--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_provider_fence_shape_check" CHECK (("provider_exposure_attempts"."availability_gate_id" is null
          and "provider_exposure_attempts"."semantic_breaker_id" is null)
        or ("provider_exposure_attempts"."availability_gate_id" is not null
          and "provider_exposure_attempts"."semantic_breaker_id" is not null)) NOT VALID;
--> statement-breakpoint
CREATE TRIGGER "provider_operation_semantic_bindings_immutable"
BEFORE UPDATE OR DELETE ON "provider_operation_semantic_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_semantic_validation_receipts_immutable"
BEFORE UPDATE OR DELETE ON "provider_semantic_validation_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_semantic_breaker_transition_v1"() RETURNS trigger AS $$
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
CREATE TRIGGER "provider_semantic_breakers_transition"
BEFORE UPDATE OR DELETE ON "provider_semantic_breakers"
FOR EACH ROW EXECUTE FUNCTION "provider_semantic_breaker_transition_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_operation_semantic_binding_admission_v1"() RETURNS trigger AS $$
DECLARE
  current_state text;
  current_revision bigint;
  current_profile_digest text;
BEGIN
  SELECT state, revision, provider_execution_profile_digest
    INTO current_state, current_revision, current_profile_digest
  FROM "provider_semantic_breakers"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "breaker_id" = NEW."breaker_id"
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'provider_operation_semantic_breaker_missing';
  END IF;
  IF current_state <> 'closed'
    OR current_revision IS DISTINCT FROM NEW."observed_revision"
    OR current_profile_digest IS DISTINCT FROM NEW."provider_execution_profile_digest" THEN
    RAISE EXCEPTION 'provider_operation_semantic_breaker_not_current';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_operation_semantic_bindings_admission"
BEFORE INSERT ON "provider_operation_semantic_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_semantic_binding_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_exposure_attempt_semantic_admission_v1"() RETURNS trigger AS $$
DECLARE
  bound_breaker_id uuid;
  bound_revision bigint;
  bound_profile_digest text;
  current_state text;
  current_revision bigint;
  current_profile_digest text;
BEGIN
  SELECT breaker_id, observed_revision, provider_execution_profile_digest
    INTO bound_breaker_id, bound_revision, bound_profile_digest
  FROM "provider_operation_semantic_bindings"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "node_id" = NEW."node_id";

  IF FOUND THEN
    IF NEW."semantic_breaker_id" IS DISTINCT FROM bound_breaker_id
      OR NEW."semantic_breaker_revision" IS DISTINCT FROM bound_revision
      OR NEW."provider_execution_profile_digest" IS DISTINCT FROM bound_profile_digest THEN
      RAISE EXCEPTION 'provider_exposure_attempt_semantic_binding_required';
    END IF;

    SELECT state, revision, provider_execution_profile_digest
      INTO current_state, current_revision, current_profile_digest
    FROM "provider_semantic_breakers"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "breaker_id" = bound_breaker_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'provider_exposure_attempt_semantic_breaker_missing';
    END IF;
    IF current_state <> 'closed'
      OR current_revision IS DISTINCT FROM bound_revision
      OR current_profile_digest IS DISTINCT FROM bound_profile_digest THEN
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
CREATE TRIGGER "provider_exposure_attempts_semantic_admission"
BEFORE INSERT ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_exposure_attempt_semantic_admission_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_semantic_validation_receipt_admission_v1"() RETURNS trigger AS $$
DECLARE
  attempt_breaker_id uuid;
  attempt_revision bigint;
  attempt_profile_digest text;
BEGIN
  SELECT semantic_breaker_id, semantic_breaker_revision, provider_execution_profile_digest
    INTO attempt_breaker_id, attempt_revision, attempt_profile_digest
  FROM "provider_exposure_attempts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."attempt_id"
  FOR SHARE;
  IF NOT FOUND
    OR attempt_breaker_id IS DISTINCT FROM NEW."breaker_id"
    OR attempt_revision IS DISTINCT FROM NEW."observed_breaker_revision"
    OR attempt_profile_digest IS DISTINCT FROM NEW."provider_execution_profile_digest" THEN
    RAISE EXCEPTION 'provider_semantic_validation_receipt_binding_mismatch';
  END IF;
  IF NEW."decision" = 'validated'
    AND NEW."resulting_breaker_revision" <> NEW."observed_breaker_revision" THEN
    RAISE EXCEPTION 'provider_semantic_validation_receipt_revision_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_semantic_validation_receipts_admission"
BEFORE INSERT ON "provider_semantic_validation_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_semantic_validation_receipt_admission_v1"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "provider_exposure_attempt_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_exposure_attempt_delete_forbidden';
  END IF;
  IF NEW."attempt_id" IS DISTINCT FROM OLD."attempt_id"
    OR NEW."graph_id" IS DISTINCT FROM OLD."graph_id"
    OR NEW."node_id" IS DISTINCT FROM OLD."node_id"
    OR NEW."client_request_id" IS DISTINCT FROM OLD."client_request_id"
    OR NEW."availability_gate_id" IS DISTINCT FROM OLD."availability_gate_id"
    OR NEW."availability_revision" IS DISTINCT FROM OLD."availability_revision"
    OR NEW."semantic_breaker_id" IS DISTINCT FROM OLD."semantic_breaker_id"
    OR NEW."semantic_breaker_revision" IS DISTINCT FROM OLD."semantic_breaker_revision"
    OR NEW."provider_execution_profile_digest" IS DISTINCT FROM OLD."provider_execution_profile_digest"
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
      OR NEW."actual_nano_usd" IS DISTINCT FROM OLD."actual_nano_usd"
      OR NEW."provider_http_status" IS DISTINCT FROM OLD."provider_http_status"
      OR NEW."retry_after_ms" IS DISTINCT FROM OLD."retry_after_ms"
      OR NEW."rate_limit_limit_requests" IS DISTINCT FROM OLD."rate_limit_limit_requests"
      OR NEW."rate_limit_remaining_requests" IS DISTINCT FROM OLD."rate_limit_remaining_requests"
      OR NEW."rate_limit_limit_tokens" IS DISTINCT FROM OLD."rate_limit_limit_tokens"
      OR NEW."rate_limit_remaining_tokens" IS DISTINCT FROM OLD."rate_limit_remaining_tokens"
      OR NEW."rate_limit_reset_requests_ms" IS DISTINCT FROM OLD."rate_limit_reset_requests_ms"
      OR NEW."rate_limit_reset_tokens_ms" IS DISTINCT FROM OLD."rate_limit_reset_tokens_ms"
      OR NEW."rate_limit_limit_project_tokens" IS DISTINCT FROM OLD."rate_limit_limit_project_tokens"
      OR NEW."rate_limit_remaining_project_tokens" IS DISTINCT FROM OLD."rate_limit_remaining_project_tokens"
      OR NEW."rate_limit_reset_project_tokens_ms" IS DISTINCT FROM OLD."rate_limit_reset_project_tokens_ms") THEN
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
CREATE FUNCTION "provider_exposure_attempt_semantic_transition_v1"() RETURNS trigger AS $$
DECLARE
  receipt_decision text;
  receipt_outcome_code text;
  current_state text;
  current_revision bigint;
  current_profile_digest text;
BEGIN
  IF OLD."validation_outcome" = 'pending'
    AND NEW."validation_outcome" <> 'pending'
    AND NEW."provider_outcome" = 'completed'
    AND NEW."semantic_breaker_id" IS NOT NULL THEN
    SELECT decision, outcome_code
      INTO receipt_decision, receipt_outcome_code
    FROM "provider_semantic_validation_receipts"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "attempt_id" = NEW."attempt_id";
    IF NOT FOUND
      OR receipt_decision IS DISTINCT FROM NEW."validation_outcome"
      OR receipt_outcome_code IS DISTINCT FROM NEW."validation_outcome_code" THEN
      RAISE EXCEPTION 'provider_exposure_attempt_semantic_receipt_required';
    END IF;
  END IF;

  IF OLD."publication_outcome" = 'withheld'
    AND NEW."publication_outcome" = 'published'
    AND NEW."semantic_breaker_id" IS NOT NULL THEN
    SELECT state, revision, provider_execution_profile_digest
      INTO current_state, current_revision, current_profile_digest
    FROM "provider_semantic_breakers"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "breaker_id" = NEW."semantic_breaker_id"
    FOR UPDATE;
    IF NOT FOUND OR current_state <> 'closed'
      OR current_revision IS DISTINCT FROM NEW."semantic_breaker_revision"
      OR current_profile_digest IS DISTINCT FROM NEW."provider_execution_profile_digest" THEN
      RAISE EXCEPTION 'provider_exposure_attempt_semantic_publication_blocked';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_exposure_attempts_semantic_transition"
BEFORE UPDATE ON "provider_exposure_attempts"
FOR EACH ROW EXECUTE FUNCTION "provider_exposure_attempt_semantic_transition_v1"();
