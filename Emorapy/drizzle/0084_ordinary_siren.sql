CREATE TABLE "provider_input_token_count_receipts" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"projection_digest" text NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"availability_gate_id" uuid NOT NULL,
	"observed_availability_revision" bigint NOT NULL,
	"semantic_breaker_id" uuid NOT NULL,
	"observed_semantic_revision" bigint NOT NULL,
	"receipt_version" text NOT NULL,
	"response_object" text NOT NULL,
	"input_tokens" bigint NOT NULL,
	"provider_request_id" text NOT NULL,
	"client_request_id" uuid NOT NULL,
	"provider_http_status" integer NOT NULL,
	"metadata_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_input_token_count_receipts_revision_check" CHECK ("provider_input_token_count_receipts"."observed_availability_revision" > 0
        and "provider_input_token_count_receipts"."observed_availability_revision" <= 9007199254740991
        and "provider_input_token_count_receipts"."observed_semantic_revision" > 0
        and "provider_input_token_count_receipts"."observed_semantic_revision" <= 9007199254740991),
	CONSTRAINT "provider_input_token_count_receipts_contract_check" CHECK ("provider_input_token_count_receipts"."receipt_version" = 'provider_input_token_count_receipt.v1'
        and "provider_input_token_count_receipts"."response_object" = 'response.input_tokens'
        and "provider_input_token_count_receipts"."input_tokens" >= 0
        and "provider_input_token_count_receipts"."input_tokens" <= 9007199254740991
        and "provider_input_token_count_receipts"."provider_http_status" between 200 and 299
        and "provider_input_token_count_receipts"."projection_digest" ~ '^[a-f0-9]{64}$'
        and "provider_input_token_count_receipts"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_input_token_count_receipts"."metadata_digest" ~ '^[a-f0-9]{64}$'
        and "provider_input_token_count_receipts"."provider_request_id" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$')
);
--> statement-breakpoint
ALTER TABLE "provider_availability_gates" DROP CONSTRAINT "provider_availability_gates_endpoint_check";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" DROP CONSTRAINT "provider_exposure_attempts_provider_outcome_check";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" DROP CONSTRAINT "provider_exposure_attempts_provider_shape_check";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" DROP CONSTRAINT "provider_exposure_attempts_validation_provider_check";--> statement-breakpoint
ALTER TABLE "provider_input_token_count_receipts" ADD CONSTRAINT "provider_input_token_count_receipts_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_input_token_count_receipts" ADD CONSTRAINT "provider_input_token_count_receipts_availability_gate_id_provider_availability_gates_gate_id_fk" FOREIGN KEY ("availability_gate_id") REFERENCES "public"."provider_availability_gates"("gate_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_input_token_count_receipts" ADD CONSTRAINT "provider_input_token_count_receipts_semantic_breaker_id_provider_semantic_breakers_breaker_id_fk" FOREIGN KEY ("semantic_breaker_id") REFERENCES "public"."provider_semantic_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_input_token_count_receipts" ADD CONSTRAINT "provider_input_token_count_receipts_availability_fk" FOREIGN KEY ("fixture_namespace","availability_gate_id") REFERENCES "public"."provider_availability_gates"("fixture_namespace","gate_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_input_token_count_receipts" ADD CONSTRAINT "provider_input_token_count_receipts_semantic_fk" FOREIGN KEY ("fixture_namespace","semantic_breaker_id") REFERENCES "public"."provider_semantic_breakers"("fixture_namespace","breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_input_token_count_receipts_scope_unique" ON "provider_input_token_count_receipts" USING btree ("fixture_namespace","attempt_id");--> statement-breakpoint
ALTER TABLE "provider_availability_gates" ADD CONSTRAINT "provider_availability_gates_endpoint_check" CHECK ("provider_availability_gates"."endpoint_class" in ('responses', 'input_tokens'));--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_provider_outcome_check" CHECK ("provider_exposure_attempts"."provider_outcome" in ('dispatched', 'completed', 'count_completed', 'failed', 'delivery_unknown'));--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_provider_shape_check" CHECK (("provider_exposure_attempts"."provider_outcome" = 'dispatched'
          and "provider_exposure_attempts"."provider_request_id" is null
          and "provider_exposure_attempts"."provider_terminal_at" is null
          and "provider_exposure_attempts"."failure_class" is null
          and "provider_exposure_attempts"."actual_input_tokens" is null
          and "provider_exposure_attempts"."actual_output_tokens" is null
          and "provider_exposure_attempts"."actual_nano_usd" is null)
        or ("provider_exposure_attempts"."provider_outcome" = 'completed'
          and "provider_exposure_attempts"."provider_request_id" is not null
          and "provider_exposure_attempts"."provider_terminal_at" is not null
          and "provider_exposure_attempts"."failure_class" is null
          and "provider_exposure_attempts"."actual_input_tokens" is not null
          and "provider_exposure_attempts"."actual_output_tokens" is not null
          and "provider_exposure_attempts"."actual_nano_usd" is not null)
        or ("provider_exposure_attempts"."provider_outcome" = 'count_completed'
          and "provider_exposure_attempts"."provider_request_id" is not null
          and "provider_exposure_attempts"."provider_terminal_at" is not null
          and "provider_exposure_attempts"."failure_class" is null
          and "provider_exposure_attempts"."actual_input_tokens" is null
          and "provider_exposure_attempts"."actual_output_tokens" is null
          and "provider_exposure_attempts"."actual_nano_usd" is null)
        or ("provider_exposure_attempts"."provider_outcome" = 'failed'
          and "provider_exposure_attempts"."provider_terminal_at" is not null
          and "provider_exposure_attempts"."failure_class" is not null
          and "provider_exposure_attempts"."actual_input_tokens" is null
          and "provider_exposure_attempts"."actual_output_tokens" is null
          and "provider_exposure_attempts"."actual_nano_usd" is null)
        or ("provider_exposure_attempts"."provider_outcome" = 'delivery_unknown'
          and "provider_exposure_attempts"."provider_terminal_at" is not null
          and "provider_exposure_attempts"."failure_class" is not null
          and "provider_exposure_attempts"."actual_input_tokens" is null
          and "provider_exposure_attempts"."actual_output_tokens" is null
          and "provider_exposure_attempts"."actual_nano_usd" is null));--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_validation_provider_check" CHECK (("provider_exposure_attempts"."validation_outcome" = 'pending'
          and "provider_exposure_attempts"."provider_outcome" in ('dispatched', 'completed'))
        or ("provider_exposure_attempts"."validation_outcome" = 'validated'
          and "provider_exposure_attempts"."provider_outcome" in ('completed', 'count_completed'))
        or ("provider_exposure_attempts"."validation_outcome" = 'rejected'
          and "provider_exposure_attempts"."provider_outcome" in ('completed', 'failed', 'delivery_unknown')));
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
    AND NEW."provider_outcome" NOT IN ('dispatched', 'completed', 'count_completed', 'failed', 'delivery_unknown') THEN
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
CREATE FUNCTION "provider_operation_availability_binding_endpoint_v1"() RETURNS trigger AS $$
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
  IF node_endpoint NOT IN ('responses', 'input_tokens')
    OR gate_endpoint IS DISTINCT FROM node_endpoint THEN
    RAISE EXCEPTION 'provider_operation_availability_endpoint_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_operation_availability_bindings_endpoint"
BEFORE INSERT ON "provider_operation_availability_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_availability_binding_endpoint_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_operation_semantic_base_binding_v1"() RETURNS trigger AS $$
DECLARE
  node_endpoint text;
  breaker_endpoint text;
  breaker_credential text;
  breaker_project text;
  gate_endpoint text;
  gate_credential text;
  gate_project text;
BEGIN
  SELECT endpoint_class INTO node_endpoint
  FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = NEW."graph_id"
    AND "node_id" = NEW."node_id";
  SELECT endpoint_class, credential_profile_key, project_key_digest
    INTO breaker_endpoint, breaker_credential, breaker_project
  FROM "provider_semantic_breakers"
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
    OR breaker_endpoint <> 'responses'
    OR gate_endpoint IS DISTINCT FROM node_endpoint
    OR gate_credential IS DISTINCT FROM breaker_credential
    OR gate_project IS DISTINCT FROM breaker_project THEN
    RAISE EXCEPTION 'provider_operation_semantic_base_binding_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_operation_semantic_bindings_base"
BEFORE INSERT ON "provider_operation_semantic_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_semantic_base_binding_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_input_token_count_receipt_admission_v1"() RETURNS trigger AS $$
DECLARE
  attempt_record record;
  node_record record;
BEGIN
  SELECT * INTO attempt_record
  FROM "provider_exposure_attempts"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "attempt_id" = NEW."attempt_id"
  FOR SHARE;
  SELECT endpoint_class, purpose, projection_hash INTO node_record
  FROM "provider_operation_nodes"
  WHERE "fixture_namespace" = NEW."fixture_namespace"
    AND "graph_id" = attempt_record.graph_id
    AND "node_id" = attempt_record.node_id;
  IF NOT FOUND
    OR attempt_record.provider_outcome <> 'count_completed'
    OR attempt_record.validation_outcome <> 'validated'
    OR attempt_record.validation_outcome_code <> 'validated_count'
    OR attempt_record.publication_outcome <> 'withheld'
    OR attempt_record.actual_input_tokens IS NOT NULL
    OR attempt_record.actual_output_tokens IS NOT NULL
    OR attempt_record.actual_nano_usd IS NOT NULL
    OR node_record.endpoint_class <> 'input_tokens'
    OR node_record.purpose <> 'admission_count'
    OR node_record.projection_hash IS DISTINCT FROM NEW."projection_digest"
    OR attempt_record.provider_execution_profile_digest IS DISTINCT FROM NEW."provider_execution_profile_digest"
    OR attempt_record.availability_gate_id IS DISTINCT FROM NEW."availability_gate_id"
    OR attempt_record.availability_revision IS DISTINCT FROM NEW."observed_availability_revision"
    OR attempt_record.semantic_breaker_id IS DISTINCT FROM NEW."semantic_breaker_id"
    OR attempt_record.semantic_breaker_revision IS DISTINCT FROM NEW."observed_semantic_revision"
    OR attempt_record.provider_request_id IS DISTINCT FROM NEW."provider_request_id"
    OR attempt_record.client_request_id IS DISTINCT FROM NEW."client_request_id"
    OR attempt_record.provider_http_status IS DISTINCT FROM NEW."provider_http_status" THEN
    RAISE EXCEPTION 'provider_input_token_count_receipt_binding_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_input_token_count_receipts_admission"
BEFORE INSERT ON "provider_input_token_count_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_input_token_count_receipt_admission_v1"();
--> statement-breakpoint
CREATE TRIGGER "provider_input_token_count_receipts_immutable"
BEFORE UPDATE OR DELETE ON "provider_input_token_count_receipts"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_input_token_count_attempt_receipt_v1"() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "provider_input_token_count_receipts"
    WHERE "fixture_namespace" = NEW."fixture_namespace"
      AND "attempt_id" = NEW."attempt_id"
  ) THEN
    RAISE EXCEPTION 'provider_input_token_count_receipt_required';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "provider_input_token_count_attempt_receipt_required"
AFTER INSERT OR UPDATE ON "provider_exposure_attempts"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."provider_outcome" = 'count_completed')
EXECUTE FUNCTION "provider_input_token_count_attempt_receipt_v1"();
