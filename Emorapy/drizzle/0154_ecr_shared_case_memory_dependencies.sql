ALTER TABLE "shared_runtime_operations" ADD COLUMN "shared_case_memory_dependencies" jsonb;--> statement-breakpoint
ALTER TABLE "shared_runtime_operations" ADD CONSTRAINT "shared_runtime_operations_case_memory_dependencies_shape_check" CHECK (case
        when "shared_runtime_operations"."shared_case_memory_dependencies" is null then true
        when jsonb_typeof("shared_runtime_operations"."shared_case_memory_dependencies") = 'array' then
          jsonb_array_length("shared_runtime_operations"."shared_case_memory_dependencies") <= 8
        else false
      end);--> statement-breakpoint
CREATE OR REPLACE FUNCTION "shared_runtime_operations_capture_fields_immutable_guard"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  dependency_item jsonb;
  dependency_item_id text;
  previous_dependency_item_id text;
  dependency_item_version_text text;
  validate_dependencies boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."shared_case_memory_dependencies" IS NOT NULL THEN
      RAISE EXCEPTION 'Shared runtime Case Memory dependencies must be captured after acquisition'
        USING ERRCODE = '23514',
          CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."shared_case_memory_dependencies" IS NULL
    AND NEW."shared_case_memory_dependencies" IS NOT NULL
  THEN
    IF OLD."state" IS DISTINCT FROM 'preparing'
      OR NEW."state" IS DISTINCT FROM 'effect_pending'
    THEN
      RAISE EXCEPTION 'Shared runtime Case Memory dependencies require the first B1 transition'
        USING ERRCODE = '23514',
          CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
    END IF;
    validate_dependencies := true;
  ELSIF OLD."shared_case_memory_dependencies" IS NOT NULL
    AND NEW."shared_case_memory_dependencies" IS DISTINCT FROM OLD."shared_case_memory_dependencies"
  THEN
    RAISE EXCEPTION 'Shared runtime Case Memory dependencies are immutable'
      USING ERRCODE = '23514',
        CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
  END IF;

  IF validate_dependencies THEN
    IF jsonb_typeof(NEW."shared_case_memory_dependencies") IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Shared runtime Case Memory dependencies must be an array'
        USING ERRCODE = '23514',
          CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
    END IF;

    IF jsonb_array_length(NEW."shared_case_memory_dependencies") > 8 THEN
      RAISE EXCEPTION 'Shared runtime Case Memory dependencies exceed the limit'
        USING ERRCODE = '23514',
          CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
    END IF;

    previous_dependency_item_id := NULL;
    FOR dependency_item IN
      SELECT value
      FROM jsonb_array_elements(NEW."shared_case_memory_dependencies") AS item(value)
    LOOP
      IF jsonb_typeof(dependency_item) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Shared runtime Case Memory dependency must be an object'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;

      IF NOT (dependency_item ?& ARRAY['itemId', 'itemVersion', 'approvalReceiptId', 'contentHash'])
        OR (dependency_item - ARRAY['itemId', 'itemVersion', 'approvalReceiptId', 'contentHash']) <> '{}'::jsonb
      THEN
        RAISE EXCEPTION 'Shared runtime Case Memory dependency has an invalid shape'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;

      dependency_item_id := dependency_item ->> 'itemId';
      IF jsonb_typeof(dependency_item -> 'itemId') IS DISTINCT FROM 'string'
        OR dependency_item_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'Shared runtime Case Memory dependency item ID is not canonical'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;

      IF previous_dependency_item_id IS NOT NULL
        AND dependency_item_id COLLATE "C" <= previous_dependency_item_id COLLATE "C"
      THEN
        RAISE EXCEPTION 'Shared runtime Case Memory dependencies are not ordered'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;
      previous_dependency_item_id := dependency_item_id;

      IF jsonb_typeof(dependency_item -> 'approvalReceiptId') IS DISTINCT FROM 'string'
        OR (dependency_item ->> 'approvalReceiptId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN
        RAISE EXCEPTION 'Shared runtime Case Memory approval receipt ID is not canonical'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;

      IF jsonb_typeof(dependency_item -> 'itemVersion') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'Shared runtime Case Memory item version is not an integer'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;
      dependency_item_version_text := dependency_item ->> 'itemVersion';
      IF dependency_item_version_text !~ '^[1-9][0-9]{0,15}$' THEN
        RAISE EXCEPTION 'Shared runtime Case Memory item version is not a positive safe integer'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;
      IF dependency_item_version_text::numeric > 9007199254740991 THEN
        RAISE EXCEPTION 'Shared runtime Case Memory item version exceeds the safe integer limit'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;

      IF jsonb_typeof(dependency_item -> 'contentHash') IS DISTINCT FROM 'string'
        OR (dependency_item ->> 'contentHash') !~ '^[a-f0-9]{64}$'
      THEN
        RAISE EXCEPTION 'Shared runtime Case Memory content hash is invalid'
          USING ERRCODE = '23514',
            CONSTRAINT = 'shared_runtime_operations_case_memory_dependencies_guard';
      END IF;
    END LOOP;
  END IF;

  IF (
    OLD."read_through_seq" IS NOT NULL
    AND NEW."read_through_seq" IS DISTINCT FROM OLD."read_through_seq"
  ) OR (
    OLD."membership_revision" IS NOT NULL
    AND NEW."membership_revision" IS DISTINCT FROM OLD."membership_revision"
  ) OR (
    OLD."eligibility_revision" IS NOT NULL
    AND NEW."eligibility_revision" IS DISTINCT FROM OLD."eligibility_revision"
  ) OR (
    OLD."execution_authority_digest" IS NOT NULL
    AND NEW."execution_authority_digest" IS DISTINCT FROM OLD."execution_authority_digest"
  ) OR (
    OLD."claimed_run_started_at" IS NOT NULL
    AND NEW."claimed_run_started_at" IS DISTINCT FROM OLD."claimed_run_started_at"
  ) THEN
    RAISE EXCEPTION 'Shared runtime captured claim fields are immutable'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "shared_runtime_operations_case_memory_dependencies_insert_guard"
BEFORE INSERT ON "shared_runtime_operations"
FOR EACH ROW
EXECUTE FUNCTION "shared_runtime_operations_capture_fields_immutable_guard"();
