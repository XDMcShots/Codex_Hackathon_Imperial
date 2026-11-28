CREATE SCHEMA usage_product_v1;
REVOKE ALL ON SCHEMA usage_product_v1 FROM PUBLIC;

CREATE TABLE usage_product_v1.approved_operations (
  caller name NOT NULL,
  fixture_namespace text NOT NULL,
  operation_id uuid NOT NULL,
  graph_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  kind text NOT NULL,
  active boolean NOT NULL DEFAULT false,
  CONSTRAINT usage_product_v1_approved_operations_pk
    PRIMARY KEY (caller, operation_id),
  CONSTRAINT usage_product_v1_approved_operations_kind_check
    CHECK (kind IN ('private', 'shared')),
  CONSTRAINT usage_product_v1_approved_operations_scope_check
    CHECK (length(btrim(fixture_namespace)) BETWEEN 1 AND 128)
);

CREATE FUNCTION usage_product_v1.read_approved()
RETURNS TABLE (
  fixture_namespace text,
  operation_id uuid,
  graph_id uuid,
  receipt_id uuid,
  kind text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
AS $function$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed'
    OR pg_catalog.current_setting('transaction_read_only') <> 'off'
  THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT approval.fixture_namespace,
           approval.operation_id,
           approval.graph_id,
           approval.receipt_id,
           approval.kind
    FROM usage_product_v1.approved_operations AS approval
    JOIN public.provider_operation_graphs AS graph
      ON graph.fixture_namespace = approval.fixture_namespace
      AND graph.operation_id = approval.operation_id
      AND graph.graph_id = approval.graph_id
    WHERE approval.caller = SESSION_USER
      AND approval.active
      AND approval.operation_id::text =
        pg_catalog.current_setting('usage_product_v1.operation', true)
      AND (
        (
          approval.kind = 'shared'
          AND EXISTS (
            SELECT 1
            FROM public.shared_runtime_operations AS operation
            JOIN public.shared_runtime_publications AS publication
              ON publication.fixture_namespace = operation.fixture_namespace
              AND publication.operation_id = operation.operation_id
              AND publication.graph_id = approval.graph_id
            WHERE operation.fixture_namespace = approval.fixture_namespace
              AND operation.operation_id = approval.operation_id
              AND publication.receipt_id = approval.receipt_id
          )
        )
        OR (
          approval.kind = 'private'
          AND EXISTS (
            SELECT 1
            FROM public.private_runtime_operations AS operation
            JOIN public.private_runtime_publications AS publication
              ON publication.fixture_namespace = operation.fixture_namespace
              AND publication.run_id = operation.operation_id
            WHERE operation.fixture_namespace = approval.fixture_namespace
              AND operation.operation_id = approval.operation_id
              AND publication.receipt_id = approval.receipt_id
              AND publication.state IN ('published', 'revoked')
          )
        )
      )
    FOR SHARE OF approval;
END
$function$;

CREATE FUNCTION usage_product_v1.bind_operation(
  requested_namespace text,
  requested_operation uuid
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
AS $function$
DECLARE
  is_bound boolean;
BEGIN
  PERFORM pg_catalog.set_config('usage_product_v1.operation', '', true);

  IF requested_namespace IS NULL
    OR requested_operation IS NULL
    OR pg_catalog.current_setting('transaction_isolation') <> 'read committed'
    OR pg_catalog.current_setting('transaction_read_only') <> 'off'
  THEN
    RETURN false;
  END IF;

  PERFORM pg_catalog.set_config(
    'usage_product_v1.operation',
    requested_operation::text,
    true
  );

  SELECT EXISTS (
    SELECT 1
    FROM usage_product_v1.read_approved() AS approved
    WHERE approved.fixture_namespace = requested_namespace
      AND approved.operation_id = requested_operation
  )
  INTO is_bound;

  IF NOT is_bound THEN
    PERFORM pg_catalog.set_config('usage_product_v1.operation', '', true);
    RETURN false;
  END IF;

  RETURN true;
END
$function$;

CREATE FUNCTION usage_product_v1.reject_projection_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO pg_catalog, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'Usage evidence projection is read only'
    USING ERRCODE = '42501';
END
$function$;

CREATE VIEW usage_product_v1.provider_budget_reservations
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.reservation_id,
       source.graph_id,
       source.reserved_input_tokens,
       source.reserved_output_tokens,
       source.reserved_nano_usd
FROM public.provider_budget_reservations AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.fixture_namespace = source.fixture_namespace
    AND approved.graph_id = source.graph_id
);

CREATE VIEW usage_product_v1.provider_exposure_attempts
WITH (security_barrier = true)
AS
SELECT source.attempt_id,
       source.qualification_epoch_id,
       source.graph_id,
       source.node_id,
       source.client_request_id,
       source.availability_gate_id,
       source.availability_revision,
       source.semantic_breaker_id,
       source.semantic_breaker_revision,
       source.provider_execution_profile_digest,
       source.continuity_breaker_id,
       source.continuity_breaker_revision,
       source.continuity_profile_digest,
       source.provider_files_lifecycle_profile_digest,
       source.provider_batch_reconciliation_profile_digest,
       source.count_reconciliation_breaker_id,
       source.count_reconciliation_breaker_revision,
       source.counted_generation_bundle_digest,
       source.provider_request_id,
       source.provider_outcome,
       source.validation_outcome,
       source.validation_outcome_code,
       source.publication_outcome,
       source.failure_class,
       source.actual_input_tokens,
       source.actual_output_tokens,
       source.actual_nano_usd,
       source.provider_http_status,
       source.retry_after_ms,
       source.rate_limit_limit_requests,
       source.rate_limit_remaining_requests,
       source.rate_limit_limit_tokens,
       source.rate_limit_remaining_tokens,
       source.rate_limit_reset_requests_ms,
       source.rate_limit_reset_tokens_ms,
       source.rate_limit_limit_project_tokens,
       source.rate_limit_remaining_project_tokens,
       source.rate_limit_reset_project_tokens_ms,
       source.dispatched_at,
       source.provider_terminal_at,
       source.validated_at,
       source.published_at,
       source.fixture_namespace
FROM public.provider_exposure_attempts AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.fixture_namespace = source.fixture_namespace
    AND approved.graph_id = source.graph_id
);

CREATE VIEW usage_product_v1.provider_operation_authorization_fences
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.graph_id
FROM public.provider_operation_authorization_fences AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.fixture_namespace = source.fixture_namespace
    AND approved.graph_id = source.graph_id
);

CREATE VIEW usage_product_v1.provider_operation_graphs
WITH (security_barrier = true)
AS
SELECT source.graph_id,
       source.operation_id,
       source.task_id,
       source.input_profile_id,
       source.scope_key_digest,
       source.authorization_state,
       source.authorization_revision,
       source.authorization_decision_digest,
       source.created_at,
       source.fixture_namespace
FROM public.provider_operation_graphs AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.fixture_namespace = source.fixture_namespace
    AND approved.operation_id = source.operation_id
    AND approved.graph_id = source.graph_id
);

CREATE VIEW usage_product_v1.provider_operation_nodes
WITH (security_barrier = true)
AS
SELECT source.node_id,
       source.graph_id,
       source.logical_node_key,
       source.endpoint_class,
       source.purpose,
       source.projection_hash,
       source.worst_case_input_tokens,
       source.worst_case_output_tokens,
       source.worst_case_nano_usd,
       source.predecessor_node_id,
       source.allowed_predecessor_outcome,
       source.branch_group_key,
       source.created_at,
       source.fixture_namespace
FROM public.provider_operation_nodes AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.fixture_namespace = source.fixture_namespace
    AND approved.graph_id = source.graph_id
);

CREATE VIEW usage_product_v1.provider_runtime_attempt_events
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.attempt_id,
       source.sequence,
       source.kind,
       source.payload,
       source.event_digest,
       source.created_at
FROM public.provider_runtime_attempt_events AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  JOIN public.provider_exposure_attempts AS attempt
    ON attempt.fixture_namespace = approved.fixture_namespace
    AND attempt.graph_id = approved.graph_id
  WHERE source.fixture_namespace = attempt.fixture_namespace
    AND source.attempt_id = attempt.attempt_id
);

CREATE VIEW usage_product_v1.provider_runtime_graph_bindings
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.graph_id,
       source.registration_digest,
       source.runtime_revision,
       source.run_policy,
       source.created_at
FROM public.provider_runtime_graph_bindings AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.fixture_namespace = source.fixture_namespace
    AND approved.graph_id = source.graph_id
);

CREATE VIEW usage_product_v1.provider_runtime_node_bindings
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.graph_id,
       source.node_id,
       source.ordinal,
       source.snapshot_id,
       source.purpose,
       source.profile,
       source.request_binding,
       source.created_at
FROM public.provider_runtime_node_bindings AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.fixture_namespace = source.fixture_namespace
    AND approved.graph_id = source.graph_id
);

CREATE VIEW usage_product_v1.provider_runtime_publication_bindings
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.attempt_id,
       source.publication_kind,
       source.publication_receipt_id,
       source.result_event_digest,
       source.created_at
FROM public.provider_runtime_publication_bindings AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  JOIN public.provider_exposure_attempts AS attempt
    ON attempt.fixture_namespace = approved.fixture_namespace
    AND attempt.graph_id = approved.graph_id
  WHERE source.fixture_namespace = attempt.fixture_namespace
    AND source.attempt_id = attempt.attempt_id
);

CREATE VIEW usage_product_v1.shared_runtime_operations
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.operation_id,
       source.state
FROM public.shared_runtime_operations AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.kind = 'shared'
    AND approved.fixture_namespace = source.fixture_namespace
    AND approved.operation_id = source.operation_id
);

CREATE VIEW usage_product_v1.shared_runtime_publications
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.receipt_id,
       source.operation_id,
       source.graph_id,
       source.node_id,
       source.attempt_id,
       source.admission_event_digest,
       source.result_event_digest,
       source.created_at
FROM public.shared_runtime_publications AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.kind = 'shared'
    AND approved.fixture_namespace = source.fixture_namespace
    AND approved.operation_id = source.operation_id
    AND approved.graph_id = source.graph_id
    AND approved.receipt_id = source.receipt_id
);

CREATE VIEW usage_product_v1.private_runtime_operations
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.operation_id,
       source.state
FROM public.private_runtime_operations AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.kind = 'private'
    AND approved.fixture_namespace = source.fixture_namespace
    AND approved.operation_id = source.operation_id
);

CREATE VIEW usage_product_v1.private_runtime_publications
WITH (security_barrier = true)
AS
SELECT source.fixture_namespace,
       source.receipt_id,
       source.run_id,
       source.state,
       source.created_at
FROM public.private_runtime_publications AS source
WHERE EXISTS (
  SELECT 1
  FROM usage_product_v1.read_approved() AS approved
  WHERE approved.kind = 'private'
    AND approved.fixture_namespace = source.fixture_namespace
    AND approved.operation_id = source.run_id
    AND approved.receipt_id = source.receipt_id
);

CREATE TRIGGER provider_operation_graphs_reject_update
INSTEAD OF UPDATE ON usage_product_v1.provider_operation_graphs
FOR EACH ROW EXECUTE FUNCTION usage_product_v1.reject_projection_update();

CREATE TRIGGER provider_exposure_attempts_reject_update
INSTEAD OF UPDATE ON usage_product_v1.provider_exposure_attempts
FOR EACH ROW EXECUTE FUNCTION usage_product_v1.reject_projection_update();

CREATE TRIGGER shared_runtime_operations_reject_update
INSTEAD OF UPDATE ON usage_product_v1.shared_runtime_operations
FOR EACH ROW EXECUTE FUNCTION usage_product_v1.reject_projection_update();

CREATE TRIGGER shared_runtime_publications_reject_update
INSTEAD OF UPDATE ON usage_product_v1.shared_runtime_publications
FOR EACH ROW EXECUTE FUNCTION usage_product_v1.reject_projection_update();

CREATE TRIGGER private_runtime_operations_reject_update
INSTEAD OF UPDATE ON usage_product_v1.private_runtime_operations
FOR EACH ROW EXECUTE FUNCTION usage_product_v1.reject_projection_update();

CREATE TRIGGER private_runtime_publications_reject_update
INSTEAD OF UPDATE ON usage_product_v1.private_runtime_publications
FOR EACH ROW EXECUTE FUNCTION usage_product_v1.reject_projection_update();

REVOKE ALL ON ALL TABLES IN SCHEMA usage_product_v1 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA usage_product_v1 FROM PUBLIC;
