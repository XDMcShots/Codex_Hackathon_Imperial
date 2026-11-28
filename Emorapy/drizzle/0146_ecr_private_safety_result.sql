CREATE OR REPLACE FUNCTION provider_runtime_attempt_result_payload_matches_v1(
  p_fixture_namespace text,
  p_attempt_id uuid,
  p_sequence bigint,
  p_payload jsonb
) RETURNS boolean AS $$
DECLARE attempt_row provider_exposure_attempts%ROWTYPE;
DECLARE graph_row provider_operation_graphs%ROWTYPE;
DECLARE node_binding provider_runtime_node_bindings%ROWTYPE;
DECLARE admission_event provider_runtime_attempt_events%ROWTYPE;
DECLARE profile_value jsonb;
DECLARE model_profile jsonb;
DECLARE observation jsonb;
DECLARE usage_value jsonb;
DECLARE failure_reason text;
DECLARE outcome_kind text;
DECLARE provider_purpose text;
DECLARE observed_at timestamptz;
DECLARE allowed_model boolean;
BEGIN
  IF p_sequence < 1 OR p_sequence > 9007199254740991
    OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
    OR p_payload ->> 'schemaVersion' IS DISTINCT FROM 'ecr_runtime_result/1'
    OR coalesce(p_payload ->> 'resultDigest' ~ '^[a-f0-9]{64}$', false) = false
    OR coalesce(p_payload ->> 'admissionEventDigest' ~ '^[a-f0-9]{64}$', false) = false THEN
    RETURN false;
  END IF;

  IF p_payload ->> 'source' = 'provider' THEN
    IF p_payload ?& ARRAY[
      'schemaVersion', 'source', 'operationId', 'graphId', 'nodeId', 'attemptId',
      'admissionEventDigest', 'resultDigest', 'outcomeKind', 'observation', 'reason'
    ] IS DISTINCT FROM true
      OR p_payload - ARRAY[
        'schemaVersion', 'source', 'operationId', 'graphId', 'nodeId', 'attemptId',
        'admissionEventDigest', 'resultDigest', 'outcomeKind', 'observation', 'reason'
      ] <> '{}'::jsonb THEN
      RETURN false;
    END IF;
  ELSIF p_payload ->> 'source' = 'recovery' THEN
    IF p_sequence <> 1
      OR p_payload ?& ARRAY[
        'schemaVersion', 'source', 'operationId', 'graphId', 'nodeId', 'attemptId',
        'admissionEventDigest', 'resultDigest', 'reason'
      ] IS DISTINCT FROM true
      OR p_payload - ARRAY[
        'schemaVersion', 'source', 'operationId', 'graphId', 'nodeId', 'attemptId',
        'admissionEventDigest', 'resultDigest', 'reason'
      ] <> '{}'::jsonb
      OR p_payload ->> 'reason' IS DISTINCT FROM 'recovery_without_result' THEN
      RETURN false;
    END IF;
  ELSE
    RETURN false;
  END IF;

  SELECT * INTO attempt_row
  FROM provider_exposure_attempts
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO graph_row
  FROM provider_operation_graphs
  WHERE fixture_namespace = attempt_row.fixture_namespace
    AND graph_id = attempt_row.graph_id;
  IF NOT FOUND
    OR graph_row.task_id IS DISTINCT FROM 'AI-CHAT-RUNTIME-001'
    OR graph_row.input_profile_id IS DISTINCT FROM 'conversation_runtime_v1' THEN
    RETURN false;
  END IF;

  SELECT * INTO admission_event
  FROM provider_runtime_attempt_events
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id
    AND sequence = 0
    AND kind = 'admission';
  IF NOT FOUND
    OR NOT provider_runtime_attempt_admission_bindings_match_v1(
      p_fixture_namespace,
      p_attempt_id,
      admission_event.payload
    )
    OR p_payload ->> 'operationId' IS DISTINCT FROM graph_row.operation_id::text
    OR p_payload ->> 'graphId' IS DISTINCT FROM graph_row.graph_id::text
    OR p_payload ->> 'nodeId' IS DISTINCT FROM attempt_row.node_id::text
    OR p_payload ->> 'attemptId' IS DISTINCT FROM attempt_row.attempt_id::text
    OR p_payload ->> 'operationId' IS DISTINCT FROM admission_event.payload ->> 'operationId'
    OR p_payload ->> 'graphId' IS DISTINCT FROM admission_event.payload ->> 'graphId'
    OR p_payload ->> 'nodeId' IS DISTINCT FROM admission_event.payload ->> 'nodeId'
    OR p_payload ->> 'attemptId' IS DISTINCT FROM admission_event.payload ->> 'attemptId'
    OR p_payload ->> 'admissionEventDigest' IS DISTINCT FROM admission_event.event_digest THEN
    RETURN false;
  END IF;

  IF p_payload ->> 'source' = 'recovery' THEN
    RETURN true;
  END IF;

  outcome_kind := p_payload ->> 'outcomeKind';
  failure_reason := p_payload ->> 'reason';
  observation := p_payload -> 'observation';
  IF jsonb_typeof(observation) IS DISTINCT FROM 'object'
    OR observation ?& ARRAY[
      'schemaVersion', 'operationId', 'attemptId', 'purpose', 'ordinal', 'snapshotId',
      'provider', 'modelProfileRevision', 'returnedModel', 'providerRequestId',
      'httpStatus', 'sendState', 'outcome', 'observedAt', 'effectiveServiceTier', 'usage'
    ] IS DISTINCT FROM true
    OR observation - ARRAY[
      'schemaVersion', 'operationId', 'attemptId', 'purpose', 'ordinal', 'snapshotId',
      'provider', 'modelProfileRevision', 'returnedModel', 'providerRequestId',
      'httpStatus', 'sendState', 'outcome', 'observedAt', 'effectiveServiceTier', 'usage'
    ] <> '{}'::jsonb
    OR observation ->> 'schemaVersion' IS DISTINCT FROM 'attempt/2'
    OR observation ->> 'operationId' IS DISTINCT FROM graph_row.operation_id::text
    OR observation ->> 'attemptId' IS DISTINCT FROM attempt_row.attempt_id::text
    OR observation ->> 'snapshotId' IS DISTINCT FROM admission_event.payload ->> 'snapshotId'
    OR observation ->> 'provider' IS DISTINCT FROM 'openai'
    OR NOT provider_runtime_jsonb_safe_integer_v1(observation -> 'ordinal', false)
    OR observation -> 'ordinal' IS DISTINCT FROM admission_event.payload -> 'ordinal'
    OR jsonb_typeof(observation -> 'returnedModel') NOT IN ('string', 'null')
    OR (jsonb_typeof(observation -> 'returnedModel') = 'string'
      AND length(observation ->> 'returnedModel') = 0)
    OR jsonb_typeof(observation -> 'providerRequestId') NOT IN ('string', 'null')
    OR (jsonb_typeof(observation -> 'providerRequestId') = 'string'
      AND coalesce(observation ->> 'providerRequestId' ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$', false) = false)
    OR jsonb_typeof(observation -> 'httpStatus') NOT IN ('number', 'null')
    OR (jsonb_typeof(observation -> 'httpStatus') = 'number'
      AND (NOT provider_runtime_jsonb_safe_integer_v1(observation -> 'httpStatus', false)
        OR (observation ->> 'httpStatus')::numeric < 100
        OR (observation ->> 'httpStatus')::numeric > 599))
    OR observation ->> 'sendState' IS NULL
    OR observation ->> 'sendState' NOT IN ('sent', 'not_sent', 'unknown')
    OR observation ->> 'outcome' IS NULL
    OR observation ->> 'outcome' NOT IN ('completed', 'failed_known', 'outcome_unknown')
    OR jsonb_typeof(observation -> 'effectiveServiceTier') NOT IN ('string', 'null')
    OR (jsonb_typeof(observation -> 'effectiveServiceTier') = 'string'
      AND length(btrim(observation ->> 'effectiveServiceTier')) = 0)
    OR jsonb_typeof(observation -> 'observedAt') IS DISTINCT FROM 'string'
    OR coalesce(observation ->> 'observedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$', false) = false THEN
    RETURN false;
  END IF;

  BEGIN
    observed_at := (observation ->> 'observedAt')::timestamptz;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  IF observed_at IS NULL THEN RETURN false; END IF;

  SELECT binding.* INTO node_binding
  FROM provider_runtime_node_bindings binding
  WHERE binding.fixture_namespace = p_fixture_namespace
    AND binding.graph_id = attempt_row.graph_id
    AND binding.node_id = attempt_row.node_id;
  IF NOT FOUND THEN RETURN false; END IF;
  profile_value := node_binding.profile -> 'profile';
  model_profile := profile_value -> 'modelProfile';
  IF jsonb_typeof(profile_value) IS DISTINCT FROM 'object'
    OR jsonb_typeof(model_profile) IS DISTINCT FROM 'object'
    OR observation ->> 'modelProfileRevision' IS DISTINCT FROM model_profile ->> 'revision'
    OR jsonb_typeof(profile_value -> 'allowedReturnedModels') IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;

  provider_purpose := observation ->> 'purpose';
  IF admission_event.payload ->> 'purpose' = 'reply' THEN
    IF provider_purpose IS DISTINCT FROM 'reply'
      OR outcome_kind = 'summary' THEN
      RETURN false;
    END IF;
  ELSIF admission_event.payload ->> 'schemaVersion' = 'ecr_runtime_admission/2'
    AND admission_event.payload ->> 'purpose' = 'tool_continuation' THEN
    IF provider_purpose IS DISTINCT FROM 'tool_continuation'
      OR outcome_kind = 'summary' THEN
      RETURN false;
    END IF;
  ELSIF admission_event.payload ->> 'purpose' = 'compaction' THEN
    IF provider_purpose IS DISTINCT FROM 'compaction'
      OR outcome_kind NOT IN ('summary', 'failed_known', 'outcome_unknown', 'not_sent') THEN
      RETURN false;
    END IF;
  ELSE
    RETURN false;
  END IF;

  usage_value := observation -> 'usage';
  IF jsonb_typeof(usage_value) IS DISTINCT FROM 'object'
    OR usage_value ?& ARRAY[
      'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens',
      'cacheWriteTokens', 'cacheWrite30mTokens', 'cacheWrite12hTokens', 'final',
      'tokenSemanticsRevision', 'rateRevision'
    ] IS DISTINCT FROM true
    OR usage_value - ARRAY[
      'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens',
      'cacheWriteTokens', 'cacheWrite30mTokens', 'cacheWrite12hTokens', 'final',
      'tokenSemanticsRevision', 'rateRevision'
    ] <> '{}'::jsonb
    OR NOT provider_runtime_jsonb_safe_integer_v1(usage_value -> 'inputTokens', true)
    OR NOT provider_runtime_jsonb_safe_integer_v1(usage_value -> 'cachedInputTokens', true)
    OR NOT provider_runtime_jsonb_safe_integer_v1(usage_value -> 'outputTokens', true)
    OR NOT provider_runtime_jsonb_safe_integer_v1(usage_value -> 'reasoningTokens', true)
    OR NOT provider_runtime_jsonb_safe_integer_v1(usage_value -> 'totalTokens', true)
    OR NOT provider_runtime_jsonb_safe_integer_v1(usage_value -> 'cacheWriteTokens', true)
    OR NOT provider_runtime_jsonb_safe_integer_v1(usage_value -> 'cacheWrite30mTokens', true)
    OR NOT provider_runtime_jsonb_safe_integer_v1(usage_value -> 'cacheWrite12hTokens', true)
    OR jsonb_typeof(usage_value -> 'final') IS DISTINCT FROM 'boolean'
    OR usage_value ->> 'tokenSemanticsRevision' IS DISTINCT FROM 'openai_responses_tokens/2'
    OR usage_value -> 'rateRevision' IS DISTINCT FROM 'null'::jsonb THEN
    RETURN false;
  END IF;

  IF outcome_kind IN ('reply', 'tool_continuation', 'summary', 'safety_signal') THEN
    IF outcome_kind = 'safety_signal'
      AND model_profile -> 'responseFormat' IS DISTINCT FROM '"emorapy_private_result_v1"'::jsonb THEN
      RETURN false;
    END IF;
    SELECT EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(profile_value -> 'allowedReturnedModels') AS allowed(model)
      WHERE allowed.model = observation ->> 'returnedModel'
    ) INTO allowed_model;
    IF failure_reason IS NOT NULL
      OR observation ->> 'sendState' IS DISTINCT FROM 'sent'
      OR observation ->> 'outcome' IS DISTINCT FROM 'completed'
      OR jsonb_typeof(observation -> 'returnedModel') IS DISTINCT FROM 'string'
      OR NOT allowed_model THEN
      RETURN false;
    END IF;
  ELSIF outcome_kind = 'failed_known' THEN
    IF failure_reason IS NULL OR failure_reason NOT IN (
      'invalid_contract', 'pre_aborted', 'provider_configuration', 'provider_authentication',
      'provider_permission', 'provider_credit_or_spend', 'provider_rate_limit', 'provider_overload',
      'provider_refusal', 'provider_incomplete', 'provider_invalid_response', 'provider_abort',
      'provider_deadline', 'provider_transport', 'provider_delivery_unknown', 'provider_failed',
      'provider_cancelled', 'provider_nonterminal', 'model_not_allowed', 'empty_output'
    )
      OR observation ->> 'sendState' IS DISTINCT FROM 'sent'
      OR observation ->> 'outcome' IS DISTINCT FROM 'failed_known' THEN
      RETURN false;
    END IF;
  ELSIF outcome_kind = 'not_sent' THEN
    IF failure_reason IS NULL
      OR failure_reason NOT IN ('invalid_contract', 'pre_aborted', 'provider_configuration')
      OR observation ->> 'sendState' IS DISTINCT FROM 'not_sent'
      OR observation ->> 'outcome' IS DISTINCT FROM 'failed_known' THEN
      RETURN false;
    END IF;
  ELSIF outcome_kind = 'outcome_unknown' THEN
    IF failure_reason IS NULL OR failure_reason NOT IN (
      'invalid_contract', 'pre_aborted', 'provider_configuration', 'provider_authentication',
      'provider_permission', 'provider_credit_or_spend', 'provider_rate_limit', 'provider_overload',
      'provider_refusal', 'provider_incomplete', 'provider_invalid_response', 'provider_abort',
      'provider_deadline', 'provider_transport', 'provider_delivery_unknown', 'provider_failed',
      'provider_cancelled', 'provider_nonterminal', 'model_not_allowed', 'empty_output'
    )
      OR observation ->> 'sendState' NOT IN ('sent', 'unknown')
      OR observation ->> 'outcome' IS DISTINCT FROM 'outcome_unknown' THEN
      RETURN false;
    END IF;
  ELSE
    RETURN false;
  END IF;
  RETURN true;
END;
$$ LANGUAGE plpgsql STABLE;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION provider_runtime_attempt_first_terminal_matches_v1(
  p_fixture_namespace text,
  p_attempt_id uuid,
  p_payload jsonb
) RETURNS boolean AS $$
DECLARE attempt_row provider_exposure_attempts%ROWTYPE;
DECLARE expected_outcome text;
DECLARE expected_validation text;
DECLARE expected_code text;
DECLARE expected_failure text;
DECLARE expected_request_id text;
DECLARE expected_status integer;
DECLARE outcome_kind text;
DECLARE publication_matches boolean;
BEGIN
  IF NOT provider_runtime_attempt_result_payload_matches_v1(
    p_fixture_namespace, p_attempt_id, 1, p_payload
  ) THEN
    RETURN false;
  END IF;

  SELECT * INTO attempt_row
  FROM provider_exposure_attempts
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id;
  IF NOT FOUND THEN RETURN false; END IF;

  expected_failure := p_payload ->> 'reason';
  expected_request_id := NULL;
  expected_status := NULL;
  IF p_payload ->> 'source' = 'recovery' THEN
    expected_outcome := 'delivery_unknown';
    expected_validation := 'rejected';
    expected_code := 'runtime_delivery_unknown';
  ELSE
    outcome_kind := p_payload ->> 'outcomeKind';
    expected_request_id := p_payload -> 'observation' ->> 'providerRequestId';
    IF jsonb_typeof(p_payload -> 'observation' -> 'httpStatus') = 'number' THEN
      expected_status := (p_payload -> 'observation' ->> 'httpStatus')::integer;
    END IF;
    IF outcome_kind IN ('reply', 'tool_continuation', 'summary', 'safety_signal') THEN
      expected_outcome := 'runtime_known';
      expected_validation := 'validated';
      expected_code := 'runtime_contract_validated';
      expected_failure := NULL;
    ELSIF outcome_kind = 'failed_known' THEN
      expected_outcome := 'runtime_known';
      expected_validation := 'rejected';
      expected_code := 'runtime_provider_failed';
    ELSIF outcome_kind = 'not_sent' THEN
      expected_outcome := 'runtime_known';
      expected_validation := 'rejected';
      expected_code := 'runtime_not_sent';
    ELSE
      expected_outcome := 'delivery_unknown';
      expected_validation := 'rejected';
      expected_code := 'runtime_delivery_unknown';
    END IF;
  END IF;

  IF attempt_row.publication_outcome = 'withheld' THEN
    publication_matches := attempt_row.published_at IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM provider_runtime_publication_bindings binding
        WHERE binding.fixture_namespace = p_fixture_namespace
          AND binding.attempt_id = p_attempt_id
      );
  ELSIF attempt_row.publication_outcome = 'published' THEN
    publication_matches := outcome_kind IS NOT DISTINCT FROM 'reply'
      AND provider_runtime_publication_binding_identity_matches_v1(
        p_fixture_namespace,
        p_attempt_id
      );
  ELSE
    publication_matches := false;
  END IF;

  RETURN attempt_row.provider_outcome IS NOT DISTINCT FROM expected_outcome
    AND attempt_row.validation_outcome IS NOT DISTINCT FROM expected_validation
    AND attempt_row.validation_outcome_code IS NOT DISTINCT FROM expected_code
    AND publication_matches
    AND attempt_row.failure_class IS NOT DISTINCT FROM expected_failure
    AND attempt_row.provider_request_id IS NOT DISTINCT FROM expected_request_id
    AND attempt_row.provider_http_status IS NOT DISTINCT FROM expected_status
    AND attempt_row.provider_terminal_at IS NOT NULL
    AND attempt_row.validated_at IS NOT NULL
    AND (attempt_row.publication_outcome = 'withheld' OR attempt_row.published_at IS NOT NULL)
    AND attempt_row.actual_input_tokens IS NULL
    AND attempt_row.actual_output_tokens IS NULL
    AND attempt_row.actual_nano_usd IS NULL
    AND attempt_row.retry_after_ms IS NULL
    AND attempt_row.rate_limit_limit_requests IS NULL
    AND attempt_row.rate_limit_remaining_requests IS NULL
    AND attempt_row.rate_limit_limit_tokens IS NULL
    AND attempt_row.rate_limit_remaining_tokens IS NULL
    AND attempt_row.rate_limit_reset_requests_ms IS NULL
    AND attempt_row.rate_limit_reset_tokens_ms IS NULL
    AND attempt_row.rate_limit_limit_project_tokens IS NULL
    AND attempt_row.rate_limit_remaining_project_tokens IS NULL
    AND attempt_row.rate_limit_reset_project_tokens_ms IS NULL;
END;
$$ LANGUAGE plpgsql STABLE;
