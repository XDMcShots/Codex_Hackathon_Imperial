CREATE TABLE usage_product_v1.settlement_funding (
  fixture_namespace text NOT NULL,
  operation_id uuid NOT NULL,
  ledger_id text NOT NULL,
  grant_id text NOT NULL,
  CONSTRAINT usage_product_v1_settlement_funding_pk
    PRIMARY KEY (fixture_namespace, operation_id),
  CONSTRAINT usage_product_v1_settlement_funding_scope_fk
    FOREIGN KEY (ledger_id)
    REFERENCES usage_ledger.scopes (ledger_id)
    ON DELETE RESTRICT,
  CONSTRAINT usage_product_v1_settlement_funding_namespace_check
    CHECK (length(btrim(fixture_namespace)) BETWEEN 1 AND 128),
  CONSTRAINT usage_product_v1_settlement_funding_ledger_check
    CHECK (length(btrim(ledger_id)) BETWEEN 1 AND 256),
  CONSTRAINT usage_product_v1_settlement_funding_grant_check
    CHECK (length(btrim(grant_id)) BETWEEN 1 AND 256)
);

REVOKE ALL ON TABLE usage_product_v1.settlement_funding FROM PUBLIC;

CREATE FUNCTION usage_product_v1.reject_settlement_funding_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO pg_catalog, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'Settlement funding assignments are immutable'
    USING ERRCODE = '42501';
END
$function$;

REVOKE ALL ON FUNCTION usage_product_v1.reject_settlement_funding_update()
  FROM PUBLIC;

CREATE TRIGGER settlement_funding_reject_update
BEFORE UPDATE ON usage_product_v1.settlement_funding
FOR EACH ROW
EXECUTE FUNCTION usage_product_v1.reject_settlement_funding_update();

CREATE FUNCTION usage_product_v1.bind_settlement_operation(
  requested_namespace text,
  requested_operation uuid,
  requested_ledger text,
  requested_grant text
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
AS $function$
DECLARE
  is_approved boolean;
BEGIN
  PERFORM pg_catalog.set_config('usage_product_v1.operation', '', true);

  IF requested_namespace IS NULL
    OR length(btrim(requested_namespace)) = 0
    OR requested_operation IS NULL
    OR requested_ledger IS NULL
    OR length(btrim(requested_ledger)) = 0
    OR requested_grant IS NULL
    OR length(btrim(requested_grant)) = 0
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
  INTO is_approved;

  IF NOT is_approved THEN
    PERFORM pg_catalog.set_config('usage_product_v1.operation', '', true);
    RETURN false;
  END IF;

  PERFORM funding.ledger_id
  FROM usage_product_v1.settlement_funding AS funding
  WHERE funding.fixture_namespace = requested_namespace
    AND funding.operation_id = requested_operation
    AND funding.ledger_id = requested_ledger
    AND funding.grant_id = requested_grant
  FOR SHARE;

  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('usage_product_v1.operation', '', true);
    RETURN false;
  END IF;

  RETURN true;
END
$function$;

REVOKE ALL ON FUNCTION usage_product_v1.bind_settlement_operation(
  text, uuid, text, text
) FROM PUBLIC;

CREATE OR REPLACE FUNCTION usage_product_v1.bind_operation(
  requested_namespace text,
  requested_operation uuid
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
AS $function$
BEGIN
  PERFORM pg_catalog.set_config('usage_product_v1.operation', '', true);
  RETURN false;
END
$function$;
