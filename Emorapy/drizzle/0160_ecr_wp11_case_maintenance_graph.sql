CREATE OR REPLACE FUNCTION provider_runtime_ecr_node_binding_insert_guard_v1() RETURNS trigger AS $$
DECLARE graph_row provider_operation_graphs%ROWTYPE;
DECLARE graph_binding provider_runtime_graph_bindings%ROWTYPE;
DECLARE node_row provider_operation_nodes%ROWTYPE;
DECLARE parent_binding provider_runtime_node_bindings%ROWTYPE;
DECLARE reservation_row provider_budget_reservations%ROWTYPE;
DECLARE max_ordinal bigint;
DECLARE max_attempts numeric;
DECLARE deadline_at timestamptz;
DECLARE profile_digest text;
DECLARE request_kind text;
DECLARE response_format text;
DECLARE maintenance_signaled boolean;
BEGIN
  SELECT * INTO graph_row FROM provider_operation_graphs
  WHERE fixture_namespace = NEW.fixture_namespace AND graph_id = NEW.graph_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'provider_runtime_ecr_binding_graph_missing'; END IF;
  IF graph_row.task_id <> 'AI-CHAT-RUNTIME-001'
    OR graph_row.input_profile_id <> 'conversation_runtime_v1' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO node_row FROM provider_operation_nodes
  WHERE fixture_namespace = NEW.fixture_namespace AND graph_id = NEW.graph_id
    AND node_id = NEW.node_id;
  SELECT * INTO graph_binding FROM provider_runtime_graph_bindings
  WHERE fixture_namespace = NEW.fixture_namespace AND graph_id = NEW.graph_id;
  SELECT * INTO reservation_row FROM provider_budget_reservations
  WHERE fixture_namespace = NEW.fixture_namespace AND graph_id = NEW.graph_id;
  IF NOT FOUND OR node_row.node_id IS NULL OR graph_binding.graph_id IS NULL
    OR reservation_row.graph_id IS NULL THEN
    RAISE EXCEPTION 'provider_runtime_ecr_binding_context_missing';
  END IF;
  BEGIN
    max_attempts := (graph_binding.run_policy ->> 'maxProviderAttempts')::numeric;
    deadline_at := (graph_binding.run_policy ->> 'deadlineAt')::timestamptz;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'provider_runtime_ecr_binding_policy_invalid';
  END;
  profile_digest := NEW.profile ->> 'digest';
  request_kind := NEW.request_binding ->> 'requestKind';
  response_format := NEW.profile -> 'profile' -> 'modelProfile' ->> 'responseFormat';
  maintenance_signaled := coalesce(NEW.purpose = 'case_maintenance', false)
    OR coalesce(request_kind = 'case_maintenance', false)
    OR coalesce(response_format = 'emorapy_shared_case_maintenance_v1', false);
  IF maintenance_signaled AND NOT (
    NEW.ordinal = 1
    AND NEW.purpose IS NOT DISTINCT FROM 'case_maintenance'
    AND request_kind IS NOT DISTINCT FROM 'case_maintenance'
    AND response_format IS NOT DISTINCT FROM 'emorapy_shared_case_maintenance_v1'
    AND max_attempts IS NOT DISTINCT FROM 1
    AND node_row.purpose IS NOT DISTINCT FROM 'generation'
  ) THEN
    RAISE EXCEPTION 'provider_runtime_ecr_maintenance_binding_mismatch';
  END IF;
  IF graph_binding.run_policy ->> 'schemaVersion' IS DISTINCT FROM 'ecr_runtime_run_policy/1'
    OR jsonb_typeof(graph_binding.run_policy -> 'maxProviderAttempts') IS DISTINCT FROM 'number'
    OR coalesce(graph_binding.run_policy ->> 'maxProviderAttempts' ~ '^[1-9][0-9]*$', false) = false
    OR max_attempts > 9007199254740991
    OR profile_digest !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'provider_runtime_ecr_binding_policy_invalid';
  END IF;
  IF NEW.ordinal = 1 THEN
    IF node_row.predecessor_node_id IS NOT NULL
      OR node_row.allowed_predecessor_outcome IS NOT NULL
      OR NEW.purpose NOT IN ('reply', 'compaction', 'case_maintenance') THEN
      RAISE EXCEPTION 'provider_runtime_ecr_first_node_mismatch';
    END IF;
  ELSE
    SELECT coalesce(max(binding.ordinal), 0) INTO max_ordinal
    FROM provider_runtime_node_bindings binding
    WHERE binding.fixture_namespace = NEW.fixture_namespace
      AND binding.graph_id = NEW.graph_id;
    SELECT * INTO parent_binding FROM provider_runtime_node_bindings
    WHERE fixture_namespace = NEW.fixture_namespace AND graph_id = NEW.graph_id
      AND node_id = node_row.predecessor_node_id;
    IF node_row.predecessor_node_id IS NULL
      OR node_row.allowed_predecessor_outcome NOT IN ('ecr_summary', 'ecr_tool_continuation')
      OR NEW.ordinal IS DISTINCT FROM max_ordinal + 1
      OR parent_binding.node_id IS NULL
      OR parent_binding.ordinal IS DISTINCT FROM NEW.ordinal - 1
      OR NEW.ordinal > max_attempts
      OR deadline_at <= clock_timestamp()
      OR (node_row.allowed_predecessor_outcome = 'ecr_summary'
        AND (parent_binding.purpose IS DISTINCT FROM 'compaction'
          OR NEW.purpose NOT IN ('reply', 'compaction', 'tool_continuation')))
      OR (node_row.allowed_predecessor_outcome = 'ecr_tool_continuation'
        AND (parent_binding.purpose NOT IN ('reply', 'tool_continuation')
          OR NEW.purpose NOT IN ('tool_continuation', 'compaction'))) THEN
      RAISE EXCEPTION 'provider_runtime_ecr_node_chain_mismatch';
    END IF;
  END IF;
  IF NEW.ordinal > max_attempts
    OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(
        graph_binding.run_policy -> 'approvedProfileDigests'
      ) approved(digest) WHERE approved.digest = profile_digest
    )
    OR node_row.worst_case_input_tokens > reservation_row.reserved_input_tokens
    OR node_row.worst_case_output_tokens > reservation_row.reserved_output_tokens
    OR node_row.worst_case_nano_usd > reservation_row.reserved_nano_usd
    OR NEW.profile -> 'profile' ->> 'schemaVersion' IS DISTINCT FROM 'ecr_provider_profile/1'
    OR NEW.request_binding ->> 'schemaVersion' IS DISTINCT FROM 'ecr_provider_request_binding/1'
    OR NEW.request_binding ->> 'profileDigest' IS DISTINCT FROM profile_digest
    OR NEW.request_binding ->> 'requestDigest' IS DISTINCT FROM node_row.projection_hash
    OR NEW.request_binding -> 'maxOutputTokens' IS DISTINCT FROM to_jsonb(node_row.worst_case_output_tokens)
    OR node_row.worst_case_output_tokens <= 0
    OR NOT ((NEW.purpose = 'compaction' AND node_row.purpose = 'compaction')
      OR (NEW.purpose IN ('reply', 'tool_continuation', 'case_maintenance') AND node_row.purpose = 'generation'))
    OR (NEW.ordinal > 1 AND NOT provider_runtime_ecr_predecessor_terminal_matches_v1(
      NEW.fixture_namespace, NEW.graph_id, node_row.predecessor_node_id,
      node_row.allowed_predecessor_outcome
    )) THEN
    RAISE EXCEPTION 'provider_runtime_ecr_node_binding_mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION provider_runtime_ecr_node_complete_required_v1() RETURNS trigger AS $$
DECLARE graph_row provider_operation_graphs%ROWTYPE;
DECLARE node_row provider_operation_nodes%ROWTYPE;
DECLARE node_binding provider_runtime_node_bindings%ROWTYPE;
BEGIN
  SELECT * INTO graph_row FROM provider_operation_graphs
  WHERE fixture_namespace = NEW.fixture_namespace AND graph_id = NEW.graph_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'provider_runtime_ecr_node_graph_missing'; END IF;
  IF graph_row.task_id <> 'AI-CHAT-RUNTIME-001'
    OR graph_row.input_profile_id <> 'conversation_runtime_v1' THEN
    RETURN NULL;
  END IF;
  SELECT * INTO node_binding FROM provider_runtime_node_bindings
  WHERE fixture_namespace = NEW.fixture_namespace AND graph_id = NEW.graph_id
    AND node_id = NEW.node_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'provider_runtime_ecr_node_binding_required'; END IF;
  SELECT * INTO node_row FROM provider_operation_nodes
  WHERE fixture_namespace = NEW.fixture_namespace AND graph_id = NEW.graph_id
    AND node_id = NEW.node_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'provider_runtime_ecr_node_missing'; END IF;
  IF node_binding.ordinal = 1 THEN
    IF node_row.predecessor_node_id IS NOT NULL
      OR node_row.allowed_predecessor_outcome IS NOT NULL
      OR node_binding.purpose NOT IN ('reply', 'compaction', 'case_maintenance') THEN
      RAISE EXCEPTION 'provider_runtime_ecr_first_node_mismatch';
    END IF;
    RETURN NULL;
  END IF;
  IF NOT provider_runtime_ecr_node_structure_matches_v1(
      NEW.fixture_namespace, NEW.graph_id, NEW.node_id
    )
    OR NOT provider_runtime_ecr_predecessor_terminal_matches_v1(
      NEW.fixture_namespace, NEW.graph_id, node_row.predecessor_node_id,
      node_row.allowed_predecessor_outcome
    ) THEN
    RAISE EXCEPTION 'provider_runtime_ecr_node_chain_mismatch';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
