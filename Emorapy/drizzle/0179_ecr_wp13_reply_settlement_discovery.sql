-- Custom SQL migration file, put your code below! --
CREATE FUNCTION usage_product_v1.list_reply_settlement_work(
  requested_namespace text,
  after_operation_id uuid,
  requested_limit integer
)
RETURNS TABLE (
  operation_id uuid,
  graph_id uuid,
  receipt_id uuid,
  kind text,
  ledger_id text,
  grant_id text,
  published_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
AS $function$
  SELECT work.operation_id,
         work.graph_id,
         work.receipt_id,
         work.kind,
         work.ledger_id,
         work.grant_id,
         work.published_at
  FROM (
    SELECT approval.operation_id,
           approval.graph_id,
           approval.receipt_id,
           approval.kind,
           funding.ledger_id,
           funding.grant_id,
           publication.created_at AS published_at
    FROM usage_product_v1.approved_operations AS approval
    JOIN usage_product_v1.settlement_funding AS funding
      ON funding.fixture_namespace = approval.fixture_namespace
      AND funding.operation_id = approval.operation_id
    JOIN public.private_runtime_operations AS operation
      ON operation.fixture_namespace = approval.fixture_namespace
      AND operation.operation_id = approval.operation_id
      AND operation.state = 'completed'
    JOIN public.private_runtime_publications AS publication
      ON publication.fixture_namespace = approval.fixture_namespace
      AND publication.run_id = approval.operation_id
      AND publication.receipt_id = approval.receipt_id
      AND publication.state = 'published'
    WHERE approval.caller = SESSION_USER
      AND approval.active
      AND approval.kind = 'private'
      AND approval.fixture_namespace = $1
      AND ($2 IS NULL OR approval.operation_id > $2)
      AND EXISTS (
        SELECT 1
        FROM public.provider_operation_graphs AS graph
        WHERE graph.fixture_namespace = approval.fixture_namespace
          AND graph.operation_id = approval.operation_id
          AND graph.graph_id = approval.graph_id
      )

    UNION ALL

    SELECT approval.operation_id,
           approval.graph_id,
           approval.receipt_id,
           approval.kind,
           funding.ledger_id,
           funding.grant_id,
           publication.created_at AS published_at
    FROM usage_product_v1.approved_operations AS approval
    JOIN usage_product_v1.settlement_funding AS funding
      ON funding.fixture_namespace = approval.fixture_namespace
      AND funding.operation_id = approval.operation_id
    JOIN public.shared_runtime_operations AS operation
      ON operation.fixture_namespace = approval.fixture_namespace
      AND operation.operation_id = approval.operation_id
      AND operation.state = 'completed'
    JOIN public.shared_runtime_publications AS publication
      ON publication.fixture_namespace = approval.fixture_namespace
      AND publication.operation_id = approval.operation_id
      AND publication.graph_id = approval.graph_id
      AND publication.receipt_id = approval.receipt_id
    WHERE approval.caller = SESSION_USER
      AND approval.active
      AND approval.kind = 'shared'
      AND approval.fixture_namespace = $1
      AND ($2 IS NULL OR approval.operation_id > $2)
      AND EXISTS (
        SELECT 1
        FROM public.provider_operation_graphs AS graph
        WHERE graph.fixture_namespace = approval.fixture_namespace
          AND graph.operation_id = approval.operation_id
          AND graph.graph_id = approval.graph_id
      )
  ) AS work
  WHERE $1 IS NOT NULL
    AND pg_catalog.length(pg_catalog.btrim($1)) BETWEEN 1 AND 128
    AND $3 BETWEEN 1 AND 50
    AND NOT EXISTS (
      SELECT 1
      FROM usage_ledger.receipts AS receipt
      WHERE receipt.ledger_id = work.ledger_id
        AND receipt.event_id = 'ecr.d7.reply-settlement.v1:' ||
          pg_catalog.encode(
            pg_catalog.sha256(
              pg_catalog.convert_to(
                $1 || ':' || work.operation_id::text,
                'UTF8'
              )
            ),
            'hex'
          )
    )
  ORDER BY work.operation_id ASC
  LIMIT CASE WHEN $3 BETWEEN 1 AND 50 THEN $3 ELSE 0 END
$function$;

REVOKE ALL ON FUNCTION usage_product_v1.list_reply_settlement_work(
  text, uuid, integer
) FROM PUBLIC;
