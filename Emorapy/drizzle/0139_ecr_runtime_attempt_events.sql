CREATE TABLE "provider_runtime_attempt_events" (
	"fixture_namespace" text NOT NULL,
	"attempt_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"event_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_runtime_attempt_events_pk" PRIMARY KEY("fixture_namespace","attempt_id","sequence"),
	CONSTRAINT "provider_runtime_attempt_events_identity_check" CHECK (length("provider_runtime_attempt_events"."fixture_namespace") between 1 and 128
        and "provider_runtime_attempt_events"."sequence" >= 0 and "provider_runtime_attempt_events"."sequence" <= 9007199254740991
        and "provider_runtime_attempt_events"."event_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_runtime_attempt_events_admission_shape_check" CHECK ("provider_runtime_attempt_events"."sequence" = 0 and "provider_runtime_attempt_events"."kind" = 'admission'
        and jsonb_typeof("provider_runtime_attempt_events"."payload") = 'object'
        and coalesce("provider_runtime_attempt_events"."payload" ->> 'schemaVersion' = 'ecr_runtime_admission/1', false))
);
--> statement-breakpoint
ALTER TABLE "provider_runtime_attempt_events" ADD CONSTRAINT "provider_runtime_attempt_events_attempt_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_runtime_attempt_events_digest_unique" ON "provider_runtime_attempt_events" USING btree ("fixture_namespace","attempt_id","event_digest");
--> statement-breakpoint
CREATE FUNCTION provider_runtime_attempt_admission_bindings_match_v1(
  p_fixture_namespace text,
  p_attempt_id uuid,
  p_payload jsonb
) RETURNS boolean AS $$
DECLARE attempt_row provider_exposure_attempts%ROWTYPE;
DECLARE graph_row provider_operation_graphs%ROWTYPE;
DECLARE node_row provider_operation_nodes%ROWTYPE;
DECLARE graph_binding provider_runtime_graph_bindings%ROWTYPE;
DECLARE node_binding provider_runtime_node_bindings%ROWTYPE;
DECLARE availability_binding provider_operation_availability_bindings%ROWTYPE;
DECLARE semantic_binding provider_operation_semantic_bindings%ROWTYPE;
DECLARE profile_value jsonb;
DECLARE request_binding jsonb;
DECLARE authority_proof jsonb;
DECLARE count_evidence jsonb;
DECLARE expected_node_purpose text;
BEGIN
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
    OR coalesce(p_payload ->> 'schemaVersion' = 'ecr_runtime_admission/1', false) = false THEN
    RETURN false;
  END IF;

  SELECT * INTO attempt_row
  FROM provider_exposure_attempts
  WHERE attempt_id = p_attempt_id;
  IF NOT FOUND OR attempt_row.fixture_namespace IS DISTINCT FROM p_fixture_namespace THEN
    RETURN false;
  END IF;

  SELECT * INTO graph_row
  FROM provider_operation_graphs
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id;
  IF NOT FOUND
    OR graph_row.task_id IS DISTINCT FROM 'AI-CHAT-RUNTIME-001'
    OR graph_row.input_profile_id IS DISTINCT FROM 'conversation_runtime_v1' THEN
    RETURN false;
  END IF;

  SELECT * INTO node_row
  FROM provider_operation_nodes
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id
    AND node_id = attempt_row.node_id;
  IF NOT FOUND OR node_row.endpoint_class IS DISTINCT FROM 'responses' THEN
    RETURN false;
  END IF;

  SELECT * INTO graph_binding
  FROM provider_runtime_graph_bindings
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO node_binding
  FROM provider_runtime_node_bindings
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id
    AND node_id = attempt_row.node_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO availability_binding
  FROM provider_operation_availability_bindings
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id
    AND node_id = attempt_row.node_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO semantic_binding
  FROM provider_operation_semantic_bindings
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id
    AND node_id = attempt_row.node_id;
  IF NOT FOUND THEN RETURN false; END IF;

  profile_value := node_binding.profile -> 'profile';
  request_binding := node_binding.request_binding;
  authority_proof := p_payload -> 'authorityProof';
  count_evidence := p_payload -> 'countEvidence';
  expected_node_purpose := CASE p_payload ->> 'purpose'
    WHEN 'reply' THEN 'generation'
    WHEN 'compaction' THEN 'compaction'
    ELSE NULL
  END;

  IF graph_binding.registration_digest IS DISTINCT FROM p_payload ->> 'registrationDigest'
    OR graph_binding.run_policy ->> 'schemaVersion' IS DISTINCT FROM 'ecr_runtime_run_policy/1'
    OR node_binding.ordinal IS DISTINCT FROM 1
    OR p_payload -> 'ordinal' IS DISTINCT FROM to_jsonb(node_binding.ordinal)
    OR node_binding.snapshot_id IS DISTINCT FROM p_payload ->> 'snapshotId'
    OR node_binding.purpose IS DISTINCT FROM p_payload ->> 'purpose'
    OR node_row.purpose IS DISTINCT FROM expected_node_purpose
    OR jsonb_typeof(profile_value) IS DISTINCT FROM 'object'
    OR jsonb_typeof(request_binding) IS DISTINCT FROM 'object'
    OR profile_value ->> 'schemaVersion' IS DISTINCT FROM 'ecr_provider_profile/1'
    OR request_binding ->> 'schemaVersion' IS DISTINCT FROM 'ecr_provider_request_binding/1'
    OR request_binding -> 'maxOutputTokens' IS DISTINCT FROM to_jsonb(node_row.worst_case_output_tokens)
    OR node_binding.profile ->> 'digest' IS DISTINCT FROM p_payload ->> 'profileDigest'
    OR attempt_row.provider_execution_profile_digest IS DISTINCT FROM p_payload ->> 'profileDigest'
    OR request_binding ->> 'requestDigest' IS DISTINCT FROM p_payload ->> 'requestDigest'
    OR request_binding ->> 'projectionDigest' IS DISTINCT FROM p_payload ->> 'projectionDigest'
    OR node_row.projection_hash IS DISTINCT FROM p_payload ->> 'requestDigest'
    OR graph_row.operation_id::text IS DISTINCT FROM p_payload ->> 'operationId'
    OR graph_row.graph_id::text IS DISTINCT FROM p_payload ->> 'graphId'
    OR node_row.node_id::text IS DISTINCT FROM p_payload ->> 'nodeId'
    OR attempt_row.attempt_id::text IS DISTINCT FROM p_payload ->> 'attemptId'
    OR attempt_row.client_request_id::text IS DISTINCT FROM p_payload ->> 'clientRequestId'
    OR graph_row.authorization_revision IS DISTINCT FROM (p_payload ->> 'authorizationRevision')::bigint
    OR jsonb_typeof(authority_proof) IS DISTINCT FROM 'object'
    OR authority_proof ->> 'operationId' IS DISTINCT FROM graph_row.operation_id::text
    OR authority_proof ->> 'scopeKeyDigest' IS DISTINCT FROM graph_row.scope_key_digest
    OR authority_proof ->> 'snapshotId' IS DISTINCT FROM node_binding.snapshot_id
    OR authority_proof ->> 'requestDigest' IS DISTINCT FROM request_binding ->> 'requestDigest'
    OR coalesce(authority_proof ->> 'executionFence' ~ '^[1-9][0-9]*$', false) = false
    OR coalesce(authority_proof ->> 'authorityDigest' ~ '^[a-f0-9]{64}$', false) = false
    OR coalesce(authority_proof ->> 'leaseExpiresAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$', false) = false THEN
    RETURN false;
  END IF;

  IF jsonb_typeof(p_payload -> 'availability') IS DISTINCT FROM 'object'
    OR p_payload -> 'availability' ->> 'gateId' IS DISTINCT FROM attempt_row.availability_gate_id::text
    OR p_payload -> 'availability' -> 'revision' IS DISTINCT FROM to_jsonb(attempt_row.availability_revision)
    OR attempt_row.availability_gate_id IS DISTINCT FROM availability_binding.gate_id
    OR attempt_row.availability_revision IS DISTINCT FROM availability_binding.observed_revision THEN
    RETURN false;
  END IF;

  IF jsonb_typeof(p_payload -> 'semantic') IS DISTINCT FROM 'object'
    OR p_payload -> 'semantic' ->> 'breakerId' IS DISTINCT FROM attempt_row.semantic_breaker_id::text
    OR p_payload -> 'semantic' -> 'revision' IS DISTINCT FROM to_jsonb(attempt_row.semantic_breaker_revision)
    OR attempt_row.semantic_breaker_id IS DISTINCT FROM semantic_binding.breaker_id
    OR attempt_row.semantic_breaker_revision IS DISTINCT FROM semantic_binding.observed_revision
    OR semantic_binding.provider_execution_profile_digest IS DISTINCT FROM p_payload ->> 'profileDigest'
    OR attempt_row.qualification_epoch_id IS NOT NULL
    OR attempt_row.continuity_breaker_id IS NOT NULL
    OR attempt_row.continuity_breaker_revision IS NOT NULL
    OR attempt_row.continuity_profile_digest IS NOT NULL
    OR attempt_row.provider_files_lifecycle_profile_digest IS NOT NULL
    OR attempt_row.provider_batch_reconciliation_profile_digest IS NOT NULL
    OR attempt_row.count_reconciliation_breaker_id IS NOT NULL
    OR attempt_row.count_reconciliation_breaker_revision IS NOT NULL
    OR attempt_row.counted_generation_bundle_digest IS NOT NULL THEN
    RETURN false;
  END IF;

  IF jsonb_typeof(count_evidence) IS DISTINCT FROM 'object'
    OR count_evidence ->> 'requestDigest' IS DISTINCT FROM request_binding ->> 'requestDigest'
    OR count_evidence ->> 'projectionDigest' IS DISTINCT FROM request_binding ->> 'projectionDigest'
    OR count_evidence ->> 'method' IS NULL
    OR count_evidence ->> 'method' NOT IN ('provider_input_tokens', 'conservative_estimate')
    OR jsonb_typeof(count_evidence -> 'inputTokens') IS DISTINCT FROM 'number'
    OR coalesce(count_evidence ->> 'inputTokens' ~ '^(0|[1-9][0-9]*)$', false) = false
    OR (count_evidence ->> 'inputTokens')::numeric > node_row.worst_case_input_tokens::numeric
    OR p_payload -> 'costPolicyRef' IS DISTINCT FROM profile_value -> 'costPolicyRef'
    OR coalesce(p_payload ->> 'costBoundDigest' ~ '^[a-f0-9]{64}$', false) = false THEN
    RETURN false;
  END IF;

  IF jsonb_typeof(p_payload -> 'budgetRevisionBefore') IS DISTINCT FROM 'number'
    OR coalesce(p_payload ->> 'budgetRevisionBefore' ~ '^[1-9][0-9]*$', false) = false
    OR jsonb_typeof(p_payload -> 'budgetRevisionAfter') IS DISTINCT FROM 'number'
    OR coalesce(p_payload ->> 'budgetRevisionAfter' ~ '^[1-9][0-9]*$', false) = false
    OR (p_payload ->> 'budgetRevisionBefore')::numeric > 9007199254740990
    OR (p_payload ->> 'budgetRevisionAfter')::numeric > 9007199254740991
    OR (p_payload ->> 'budgetRevisionBefore')::numeric + 1
      <> (p_payload ->> 'budgetRevisionAfter')::numeric THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION provider_runtime_attempt_admission_fresh_state_v1(
  p_fixture_namespace text,
  p_attempt_id uuid,
  p_payload jsonb
) RETURNS boolean AS $$
DECLARE attempt_row provider_exposure_attempts%ROWTYPE;
DECLARE graph_row provider_operation_graphs%ROWTYPE;
DECLARE node_row provider_operation_nodes%ROWTYPE;
DECLARE node_binding provider_runtime_node_bindings%ROWTYPE;
DECLARE reservation_row provider_budget_reservations%ROWTYPE;
DECLARE authorization_fence provider_operation_authorization_fences%ROWTYPE;
DECLARE availability_binding provider_operation_availability_bindings%ROWTYPE;
DECLARE availability_gate provider_availability_gates%ROWTYPE;
DECLARE semantic_binding provider_operation_semantic_bindings%ROWTYPE;
DECLARE semantic_breaker provider_semantic_breakers%ROWTYPE;
DECLARE profile_value jsonb;
DECLARE authority_proof jsonb;
DECLARE lease_expires_at timestamptz;
BEGIN
  IF NOT provider_runtime_attempt_admission_bindings_match_v1(
    p_fixture_namespace,
    p_attempt_id,
    p_payload
  ) THEN
    RETURN false;
  END IF;

  SELECT * INTO attempt_row
  FROM provider_exposure_attempts
  WHERE attempt_id = p_attempt_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO graph_row
  FROM provider_operation_graphs
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO node_row
  FROM provider_operation_nodes
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id
    AND node_id = attempt_row.node_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO node_binding
  FROM provider_runtime_node_bindings
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id
    AND node_id = attempt_row.node_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO reservation_row
  FROM provider_budget_reservations
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO authorization_fence
  FROM provider_operation_authorization_fences
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO availability_binding
  FROM provider_operation_availability_bindings
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id
    AND node_id = attempt_row.node_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO availability_gate
  FROM provider_availability_gates
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND gate_id = availability_binding.gate_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO semantic_binding
  FROM provider_operation_semantic_bindings
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id
    AND node_id = attempt_row.node_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO semantic_breaker
  FROM provider_semantic_breakers
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND breaker_id = semantic_binding.breaker_id;
  IF NOT FOUND THEN RETURN false; END IF;

  profile_value := node_binding.profile -> 'profile';
  authority_proof := p_payload -> 'authorityProof';
  BEGIN
    lease_expires_at := (authority_proof ->> 'leaseExpiresAt')::timestamptz;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;

  IF graph_row.authorization_state IS DISTINCT FROM 'authorized'
    OR graph_row.authorization_revision IS DISTINCT FROM (p_payload ->> 'authorizationRevision')::bigint
    OR authorization_fence.state IS DISTINCT FROM 'authorized'
    OR authorization_fence.revision IS DISTINCT FROM graph_row.authorization_revision
    OR lease_expires_at <= clock_timestamp()
    OR attempt_row.availability_gate_id IS DISTINCT FROM availability_binding.gate_id
    OR attempt_row.availability_revision IS DISTINCT FROM availability_binding.observed_revision
    OR availability_gate.state IS DISTINCT FROM 'available'
    OR availability_gate.revision IS DISTINCT FROM availability_binding.observed_revision
    OR availability_gate.endpoint_class IS DISTINCT FROM 'responses'
    OR availability_gate.credential_profile_key IS DISTINCT FROM profile_value ->> 'credentialProfileKey'
    OR availability_gate.project_key_digest IS DISTINCT FROM profile_value ->> 'projectKeyDigest'
    OR (availability_gate.not_before IS NOT NULL AND availability_gate.not_before > clock_timestamp())
    OR attempt_row.semantic_breaker_id IS DISTINCT FROM semantic_binding.breaker_id
    OR attempt_row.semantic_breaker_revision IS DISTINCT FROM semantic_binding.observed_revision
    OR semantic_breaker.state IS DISTINCT FROM 'closed'
    OR semantic_breaker.revision IS DISTINCT FROM semantic_binding.observed_revision
    OR semantic_breaker.breaker_class IS DISTINCT FROM 'base_transport'
    OR semantic_breaker.endpoint_class IS DISTINCT FROM 'responses'
    OR semantic_breaker.credential_profile_key IS DISTINCT FROM profile_value ->> 'credentialProfileKey'
    OR semantic_breaker.project_key_digest IS DISTINCT FROM profile_value ->> 'projectKeyDigest'
    OR semantic_breaker.provider_execution_profile_digest IS DISTINCT FROM p_payload ->> 'profileDigest'
    OR semantic_breaker.config_family_key IS DISTINCT FROM p_payload ->> 'profileDigest'
    OR semantic_breaker.qualification_epoch_id IS NOT NULL
    OR semantic_breaker.public_qualification_id IS NOT NULL
    OR semantic_breaker.continuity_profile_digest IS NOT NULL
    OR reservation_row.state IS DISTINCT FROM 'reserved'
    OR reservation_row.revision IS DISTINCT FROM (p_payload ->> 'budgetRevisionAfter')::bigint
    OR reservation_row.committed_input_tokens < node_row.worst_case_input_tokens
    OR reservation_row.committed_output_tokens < node_row.worst_case_output_tokens
    OR reservation_row.committed_nano_usd < node_row.worst_case_nano_usd THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION provider_runtime_attempt_event_admission_v1() RETURNS trigger AS $$
BEGIN
  IF NEW.sequence IS DISTINCT FROM 0
    OR NEW.kind IS DISTINCT FROM 'admission'
    OR NOT provider_runtime_attempt_admission_bindings_match_v1(
      NEW.fixture_namespace,
      NEW.attempt_id,
      NEW.payload
    )
    OR NOT provider_runtime_attempt_admission_fresh_state_v1(
      NEW.fixture_namespace,
      NEW.attempt_id,
      NEW.payload
    ) THEN
    RAISE EXCEPTION 'provider_runtime_attempt_admission_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_runtime_attempt_events_admission
BEFORE INSERT ON provider_runtime_attempt_events
FOR EACH ROW EXECUTE FUNCTION provider_runtime_attempt_event_admission_v1();
--> statement-breakpoint
CREATE TRIGGER provider_runtime_attempt_events_immutable
BEFORE UPDATE OR DELETE ON provider_runtime_attempt_events
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE FUNCTION provider_runtime_attempt_admission_required_v1() RETURNS trigger AS $$
DECLARE current_attempt provider_exposure_attempts%ROWTYPE;
DECLARE current_graph provider_operation_graphs%ROWTYPE;
DECLARE admission_payload jsonb;
BEGIN
  SELECT * INTO current_attempt
  FROM provider_exposure_attempts
  WHERE attempt_id = NEW.attempt_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO current_graph
  FROM provider_operation_graphs
  WHERE fixture_namespace = current_attempt.fixture_namespace
    AND graph_id = current_attempt.graph_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF current_graph.task_id IS DISTINCT FROM 'AI-CHAT-RUNTIME-001'
    OR current_graph.input_profile_id IS DISTINCT FROM 'conversation_runtime_v1' THEN
    RETURN NULL;
  END IF;

  IF current_attempt.provider_outcome IS DISTINCT FROM 'dispatched'
    OR current_attempt.validation_outcome IS DISTINCT FROM 'pending'
    OR current_attempt.publication_outcome IS DISTINCT FROM 'withheld'
    OR current_attempt.provider_request_id IS NOT NULL
    OR current_attempt.provider_terminal_at IS NOT NULL
    OR current_attempt.failure_class IS NOT NULL
    OR current_attempt.actual_input_tokens IS NOT NULL
    OR current_attempt.actual_output_tokens IS NOT NULL
    OR current_attempt.actual_nano_usd IS NOT NULL
    OR current_attempt.provider_http_status IS NOT NULL
    OR current_attempt.validated_at IS NOT NULL
    OR current_attempt.published_at IS NOT NULL THEN
    RAISE EXCEPTION 'provider_runtime_attempt_initial_posture_mismatch';
  END IF;

  SELECT payload INTO admission_payload
  FROM provider_runtime_attempt_events
  WHERE fixture_namespace = current_attempt.fixture_namespace
    AND attempt_id = current_attempt.attempt_id
    AND sequence = 0
    AND kind = 'admission';

  IF NOT FOUND OR NOT provider_runtime_attempt_admission_bindings_match_v1(
    current_attempt.fixture_namespace,
    current_attempt.attempt_id,
    admission_payload
  ) THEN
    RAISE EXCEPTION 'provider_runtime_attempt_admission_required';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER provider_runtime_attempt_admission_required
AFTER INSERT OR UPDATE ON provider_exposure_attempts
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION provider_runtime_attempt_admission_required_v1();
