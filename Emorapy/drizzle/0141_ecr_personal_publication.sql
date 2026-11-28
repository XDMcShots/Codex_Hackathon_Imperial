CREATE TABLE "provider_runtime_publication_bindings" (
	"fixture_namespace" text NOT NULL,
	"attempt_id" uuid NOT NULL,
	"publication_kind" text NOT NULL,
	"publication_receipt_id" uuid NOT NULL,
	"result_event_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_runtime_publication_bindings_pk" PRIMARY KEY("fixture_namespace","attempt_id"),
	CONSTRAINT "provider_runtime_publication_bindings_identity_check" CHECK (length("provider_runtime_publication_bindings"."fixture_namespace") between 1 and 128
        and "provider_runtime_publication_bindings"."publication_kind" = 'personal_reply'
        and "provider_runtime_publication_bindings"."result_event_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" DROP CONSTRAINT "provider_exposure_attempts_publication_shape_check";--> statement-breakpoint
ALTER TABLE "provider_runtime_publication_bindings" ADD CONSTRAINT "provider_runtime_publication_bindings_attempt_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_runtime_publication_bindings" ADD CONSTRAINT "provider_runtime_publication_bindings_result_event_fk" FOREIGN KEY ("fixture_namespace","attempt_id","result_event_digest") REFERENCES "public"."provider_runtime_attempt_events"("fixture_namespace","attempt_id","event_digest") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_runtime_publication_bindings_receipt_unique" ON "provider_runtime_publication_bindings" USING btree ("fixture_namespace","publication_kind","publication_receipt_id");--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_publication_shape_check" CHECK (("provider_exposure_attempts"."publication_outcome" = 'withheld' and "provider_exposure_attempts"."published_at" is null)
        or ("provider_exposure_attempts"."publication_outcome" = 'published'
          and "provider_exposure_attempts"."provider_outcome" in ('completed', 'runtime_known')
          and "provider_exposure_attempts"."validation_outcome" = 'validated'
          and "provider_exposure_attempts"."published_at" is not null));--> statement-breakpoint
CREATE FUNCTION provider_runtime_publication_binding_identity_matches_v1(
  p_fixture_namespace text,
  p_attempt_id uuid
) RETURNS boolean AS $$
DECLARE binding_row provider_runtime_publication_bindings%ROWTYPE;
DECLARE attempt_row provider_exposure_attempts%ROWTYPE;
DECLARE result_event provider_runtime_attempt_events%ROWTYPE;
BEGIN
  SELECT * INTO binding_row
  FROM provider_runtime_publication_bindings
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO attempt_row
  FROM provider_exposure_attempts
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO result_event
  FROM provider_runtime_attempt_events
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id
    AND sequence = 1
    AND kind = 'result'
    AND event_digest = binding_row.result_event_digest;
  IF NOT FOUND THEN RETURN false; END IF;

  RETURN binding_row.publication_kind IS NOT DISTINCT FROM 'personal_reply'
    AND binding_row.created_at IS NOT DISTINCT FROM attempt_row.published_at
    AND attempt_row.provider_outcome IS NOT DISTINCT FROM 'runtime_known'
    AND attempt_row.validation_outcome IS NOT DISTINCT FROM 'validated'
    AND attempt_row.validation_outcome_code IS NOT DISTINCT FROM 'runtime_contract_validated'
    AND attempt_row.publication_outcome IS NOT DISTINCT FROM 'published'
    AND attempt_row.failure_class IS NULL
    AND result_event.payload ->> 'source' IS NOT DISTINCT FROM 'provider'
    AND result_event.payload ->> 'outcomeKind' IS NOT DISTINCT FROM 'reply'
    AND provider_runtime_attempt_result_payload_matches_v1(
      p_fixture_namespace,
      p_attempt_id,
      1,
      result_event.payload
    );
END;
$$ LANGUAGE plpgsql STABLE;
--> statement-breakpoint
CREATE FUNCTION provider_runtime_publication_binding_fresh_matches_v1(
  p_fixture_namespace text,
  p_attempt_id uuid
) RETURNS boolean AS $$
DECLARE binding_row provider_runtime_publication_bindings%ROWTYPE;
DECLARE attempt_row provider_exposure_attempts%ROWTYPE;
DECLARE result_event provider_runtime_attempt_events%ROWTYPE;
DECLARE admission_payload jsonb;
DECLARE publication_row private_runtime_publications%ROWTYPE;
DECLARE operation_row private_runtime_operations%ROWTYPE;
DECLARE run_row private_model_runs%ROWTYPE;
DECLARE output_row private_messages%ROWTYPE;
DECLARE source_row private_messages%ROWTYPE;
DECLARE thread_row private_threads%ROWTYPE;
DECLARE authority_row private_thread_context_authorities%ROWTYPE;
DECLARE head_row private_runtime_thread_heads%ROWTYPE;
DECLARE dependency_count bigint;
BEGIN
  SELECT * INTO binding_row
  FROM provider_runtime_publication_bindings
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO attempt_row
  FROM provider_exposure_attempts
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id;
  IF NOT FOUND
    OR NOT provider_runtime_attempt_is_ecr_lane_v1(
      p_fixture_namespace,
      p_attempt_id
    )
    OR NOT provider_runtime_publication_binding_identity_matches_v1(
      p_fixture_namespace,
      p_attempt_id
    )
    OR attempt_row.provider_terminal_at IS NULL
    OR attempt_row.validated_at IS NULL
    OR attempt_row.actual_input_tokens IS NOT NULL
    OR attempt_row.actual_output_tokens IS NOT NULL
    OR attempt_row.actual_nano_usd IS NOT NULL THEN
    RETURN false;
  END IF;

  SELECT payload INTO admission_payload
  FROM provider_runtime_attempt_events
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id
    AND sequence = 0
    AND kind = 'admission';
  IF NOT FOUND OR NOT provider_runtime_attempt_admission_bindings_match_v1(
    p_fixture_namespace,
    p_attempt_id,
    admission_payload
  ) THEN
    RETURN false;
  END IF;

  SELECT * INTO result_event
  FROM provider_runtime_attempt_events
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id
    AND sequence = 1
    AND kind = 'result'
    AND event_digest = binding_row.result_event_digest;
  IF NOT FOUND
    OR result_event.payload ->> 'source' IS DISTINCT FROM 'provider'
    OR result_event.payload ->> 'outcomeKind' IS DISTINCT FROM 'reply'
    OR NOT provider_runtime_attempt_result_payload_matches_v1(
      p_fixture_namespace,
      p_attempt_id,
      1,
      result_event.payload
    ) THEN
    RETURN false;
  END IF;

  SELECT * INTO publication_row
  FROM private_runtime_publications
  WHERE fixture_namespace = p_fixture_namespace
    AND receipt_id = binding_row.publication_receipt_id;
  IF NOT FOUND OR publication_row.state IS DISTINCT FROM 'published' THEN
    RETURN false;
  END IF;

  SELECT * INTO operation_row
  FROM private_runtime_operations
  WHERE fixture_namespace = p_fixture_namespace
    AND operation_id = (result_event.payload ->> 'operationId')::uuid;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO run_row
  FROM private_model_runs
  WHERE fixture_namespace = p_fixture_namespace
    AND id = publication_row.run_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO output_row
  FROM private_messages
  WHERE fixture_namespace = p_fixture_namespace
    AND id = publication_row.output_message_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO source_row
  FROM private_messages
  WHERE fixture_namespace = p_fixture_namespace
    AND id = operation_row.source_message_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO thread_row
  FROM private_threads
  WHERE fixture_namespace = p_fixture_namespace
    AND owner_user_id = publication_row.owner_user_id
    AND id = publication_row.thread_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO authority_row
  FROM private_thread_context_authorities
  WHERE fixture_namespace = p_fixture_namespace
    AND owner_user_id = publication_row.owner_user_id
    AND thread_id = publication_row.thread_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO head_row
  FROM private_runtime_thread_heads
  WHERE fixture_namespace = p_fixture_namespace
    AND owner_user_id = publication_row.owner_user_id
    AND thread_id = publication_row.thread_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT count(*) INTO dependency_count
  FROM private_model_message_dependencies
  WHERE fixture_namespace = p_fixture_namespace
    AND run_id = publication_row.run_id;

  RETURN binding_row.publication_kind IS NOT DISTINCT FROM 'personal_reply'
    AND binding_row.created_at IS NOT DISTINCT FROM publication_row.created_at
    AND binding_row.created_at IS NOT DISTINCT FROM attempt_row.published_at
    AND publication_row.owner_user_id IS NOT DISTINCT FROM operation_row.owner_user_id
    AND publication_row.thread_id IS NOT DISTINCT FROM operation_row.thread_id
    AND publication_row.epoch IS NOT DISTINCT FROM operation_row.epoch
    AND publication_row.context_segment_id IS NOT DISTINCT FROM operation_row.context_segment_id
    AND publication_row.runtime_revision IS NOT DISTINCT FROM operation_row.runtime_revision
    AND publication_row.run_id IS NOT DISTINCT FROM operation_row.operation_id
    AND publication_row.source_manifest_digest IS NOT DISTINCT FROM run_row.input_manifest_hash
    AND publication_row.state IS NOT DISTINCT FROM 'published'
    AND publication_row.revision = 1
    AND publication_row.trigger ->> 'sourceId' IS NOT DISTINCT FROM operation_row.source_message_id::text
    AND publication_row.trigger ->> 'threadId' IS NOT DISTINCT FROM operation_row.thread_id::text
    AND publication_row.trigger ->> 'seq' IS NOT DISTINCT FROM operation_row.trigger_seq::text
    AND publication_row.trigger ->> 'revision' IS NOT DISTINCT FROM operation_row.trigger_revision::text
    AND publication_row.trigger ->> 'eligibilityRevision' IS NOT DISTINCT FROM operation_row.trigger_eligibility_revision::text
    AND publication_row.trigger -> 'author' ->> 'kind' IS NOT DISTINCT FROM 'human'
    AND publication_row.trigger -> 'author' ->> 'actorId' IS NOT DISTINCT FROM operation_row.owner_user_id::text
    AND operation_row.state IS NOT DISTINCT FROM 'completed'
    AND operation_row.worker_id IS NOT NULL
    AND btrim(operation_row.worker_id) <> ''
    AND operation_row.fence IS NOT NULL
    AND operation_row.fence > 0
    AND operation_row.fence = head_row.fence
    AND operation_row.fence::text IS NOT DISTINCT FROM admission_payload -> 'authorityProof' ->> 'executionFence'
    AND operation_row.claimed_run_started_at IS NOT NULL
    AND operation_row.claimed_run_started_at IS NOT DISTINCT FROM run_row.started_at
    AND operation_row.lease_expires_at IS NOT NULL
    AND operation_row.lease_expires_at > binding_row.created_at
    AND operation_row.lease_expires_at > clock_timestamp()
    AND operation_row.updated_at IS NOT DISTINCT FROM binding_row.created_at
    AND operation_row.trigger_seq <= operation_row.read_through_seq
    AND operation_row.context_segment_id IS NOT DISTINCT FROM authority_row.current_context_segment_id
    AND operation_row.epoch IS NOT DISTINCT FROM authority_row.continuity_epoch
    AND operation_row.eligibility_revision IS NOT DISTINCT FROM authority_row.eligibility_epoch
    AND operation_row.authority_version IS NOT DISTINCT FROM authority_row.authority_version
    AND operation_row.correction_version IS NOT DISTINCT FROM authority_row.correction_version
    AND operation_row.safety_version IS NOT DISTINCT FROM authority_row.safety_version
    AND operation_row.context_mode_version IS NOT DISTINCT FROM authority_row.context_mode_version
    AND thread_row.status IS NOT DISTINCT FROM 'active'
    AND thread_row.version = publication_row.output_seq + 1
    AND source_row.thread_id IS NOT DISTINCT FROM operation_row.thread_id
    AND source_row.owner_user_id IS NOT DISTINCT FROM operation_row.owner_user_id
    AND source_row.author_type IS NOT DISTINCT FROM 'human'
    AND source_row.status IS NOT DISTINCT FROM 'committed'
    AND source_row.thread_sequence IS NOT DISTINCT FROM operation_row.trigger_seq
    AND source_row.version IS NOT DISTINCT FROM operation_row.trigger_revision
    AND source_row.future_model_use_version IS NOT DISTINCT FROM operation_row.trigger_eligibility_revision
    AND source_row.future_model_use_state IS NOT DISTINCT FROM 'eligible'
    AND source_row.context_segment_id IS NOT DISTINCT FROM operation_row.context_segment_id
    AND source_row.continuity_epoch IS NOT DISTINCT FROM operation_row.epoch
    AND source_row.trigger_ordinal IS NOT NULL
    AND output_row.owner_user_id IS NOT DISTINCT FROM publication_row.owner_user_id
    AND output_row.thread_id IS NOT DISTINCT FROM publication_row.thread_id
    AND output_row.model_run_id IS NOT DISTINCT FROM publication_row.run_id
    AND output_row.author_type IS NOT DISTINCT FROM 'private_ai'
    AND output_row.status IS NOT DISTINCT FROM 'committed'
    AND output_row.version IS NOT DISTINCT FROM publication_row.output_revision
    AND output_row.thread_sequence IS NOT DISTINCT FROM publication_row.output_seq
    AND output_row.thread_sequence > operation_row.read_through_seq
    AND output_row.context_segment_id IS NOT DISTINCT FROM operation_row.context_segment_id
    AND output_row.continuity_epoch IS NOT DISTINCT FROM operation_row.epoch
    AND output_row.reply_to_trigger_ordinal IS NOT DISTINCT FROM source_row.trigger_ordinal
    AND output_row.future_model_use_state IS NOT DISTINCT FROM 'legacy_unknown'
    AND output_row.future_model_use_version = 0
    AND output_row.context_authority_provenance IS NOT DISTINCT FROM 'new_write'
    AND output_row.created_at IS NOT DISTINCT FROM binding_row.created_at
    AND run_row.thread_id IS NOT DISTINCT FROM publication_row.thread_id
    AND run_row.owner_user_id IS NOT DISTINCT FROM publication_row.owner_user_id
    AND run_row.source_message_id IS NOT DISTINCT FROM operation_row.source_message_id
    AND run_row.task_id IS NOT DISTINCT FROM 'AI-PRI-CONVERSE-001'
    AND run_row.status IS NOT DISTINCT FROM 'validated'
    AND run_row.failure_kind IS NULL
    AND run_row.returned_model IS NOT NULL
    AND run_row.returned_model IS NOT DISTINCT FROM result_event.payload -> 'observation' ->> 'returnedModel'
    AND run_row.input_manifest_hash IS NOT NULL
    AND run_row.prompt_version IS NOT DISTINCT FROM operation_row.policy_revision
    AND run_row.schema_version IS NOT DISTINCT FROM 'reply/1'
    AND run_row.latency_ms IS NOT NULL
    AND run_row.latency_ms >= 0
    AND run_row.latency_ms <= 9007199254740991
    AND run_row.completed_at IS NOT DISTINCT FROM binding_row.created_at
    AND publication_row.updated_at IS NOT DISTINCT FROM binding_row.created_at
    AND run_row.input_manifest_hash = publication_row.source_manifest_digest
    AND jsonb_typeof(publication_row.dependencies) IS NOT DISTINCT FROM 'array'
    AND jsonb_array_length(publication_row.dependencies) > 0
    AND jsonb_array_length(publication_row.dependencies) = dependency_count
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(publication_row.dependencies) AS trigger_ref(value)
      WHERE trigger_ref.value ->> 'sourceId' IS NOT DISTINCT FROM source_row.id::text
        AND trigger_ref.value ->> 'revision' IS NOT DISTINCT FROM source_row.version::text
        AND trigger_ref.value ->> 'threadId' IS NOT DISTINCT FROM source_row.thread_id::text
        AND trigger_ref.value ->> 'seq' IS NOT DISTINCT FROM source_row.thread_sequence::text
        AND trigger_ref.value ->> 'eligibilityRevision' IS NOT DISTINCT FROM operation_row.trigger_eligibility_revision::text
        AND trigger_ref.value -> 'author' ->> 'kind' IS NOT DISTINCT FROM 'human'
        AND trigger_ref.value -> 'author' ->> 'actorId' IS NOT DISTINCT FROM operation_row.owner_user_id::text
    )
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(publication_row.dependencies)
        WITH ORDINALITY AS source_ref(value, ordinal)
      LEFT JOIN private_model_message_dependencies dependency
        ON dependency.fixture_namespace = p_fixture_namespace
        AND dependency.run_id = publication_row.run_id
        AND dependency.ordinal = source_ref.ordinal - 1
      LEFT JOIN private_messages dependency_message
        ON dependency_message.fixture_namespace = dependency.fixture_namespace
        AND dependency_message.id = dependency.message_id
        AND dependency_message.version = dependency.message_version
      WHERE dependency.run_id IS NULL
        OR dependency_message.id IS NULL
        OR source_ref.value ->> 'sourceId' IS DISTINCT FROM dependency.message_id::text
        OR source_ref.value ->> 'revision' IS DISTINCT FROM dependency.message_version::text
        OR dependency_message.thread_id IS DISTINCT FROM publication_row.thread_id
        OR source_ref.value ->> 'threadId' IS DISTINCT FROM dependency_message.thread_id::text
        OR dependency_message.owner_user_id IS DISTINCT FROM publication_row.owner_user_id
        OR dependency_message.status IS DISTINCT FROM 'committed'
        OR source_ref.value ->> 'seq' IS DISTINCT FROM dependency_message.thread_sequence::text
        OR dependency.content_hash IS DISTINCT FROM encode(
          sha256(convert_to(dependency_message.content, 'UTF8')),
          'hex'
        )
        OR source_ref.value -> 'author' ->> 'kind' IS DISTINCT FROM CASE
          WHEN dependency_message.author_type = 'human' THEN 'human'
          WHEN dependency_message.author_type = 'private_ai' THEN 'assistant'
          ELSE 'unsupported'
        END
        OR source_ref.value -> 'author' ->> 'actorId' IS DISTINCT FROM CASE
          WHEN dependency_message.author_type = 'human' THEN dependency_message.owner_user_id::text
          ELSE NULL
        END
    );
END;
$$ LANGUAGE plpgsql STABLE;
--> statement-breakpoint
CREATE FUNCTION provider_runtime_publication_binding_insert_required_v1() RETURNS trigger AS $$
BEGIN
  IF NOT provider_runtime_publication_binding_fresh_matches_v1(
    NEW.fixture_namespace,
    NEW.attempt_id
  ) THEN
    RAISE EXCEPTION 'provider_runtime_publication_binding_fresh_mismatch';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER provider_runtime_publication_binding_insert_required
AFTER INSERT ON provider_runtime_publication_bindings
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION provider_runtime_publication_binding_insert_required_v1();
--> statement-breakpoint
CREATE FUNCTION provider_runtime_publication_binding_immutable_v1() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_runtime_publication_binding_delete_forbidden';
  END IF;
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'provider_runtime_publication_binding_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_runtime_publication_binding_immutable
BEFORE UPDATE OR DELETE ON provider_runtime_publication_bindings
FOR EACH ROW EXECUTE FUNCTION provider_runtime_publication_binding_immutable_v1();
--> statement-breakpoint
CREATE FUNCTION provider_runtime_attempt_publication_state_required_v1() RETURNS trigger AS $$
DECLARE attempt_row provider_exposure_attempts%ROWTYPE;
BEGIN
  SELECT * INTO attempt_row
  FROM provider_exposure_attempts
  WHERE fixture_namespace = NEW.fixture_namespace
    AND attempt_id = NEW.attempt_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT provider_runtime_attempt_is_ecr_lane_v1(
    attempt_row.fixture_namespace,
    attempt_row.attempt_id
  ) THEN
    RETURN NULL;
  END IF;

  IF attempt_row.publication_outcome = 'published' THEN
    IF NOT provider_runtime_publication_binding_identity_matches_v1(
      attempt_row.fixture_namespace,
      attempt_row.attempt_id
    ) THEN
      RAISE EXCEPTION 'provider_runtime_attempt_publication_binding_required';
    END IF;
  ELSIF EXISTS (
    SELECT 1
    FROM provider_runtime_publication_bindings binding
    WHERE binding.fixture_namespace = attempt_row.fixture_namespace
      AND binding.attempt_id = attempt_row.attempt_id
  ) THEN
    RAISE EXCEPTION 'provider_runtime_attempt_publication_state_mismatch';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER provider_runtime_attempt_publication_state_required
AFTER INSERT OR UPDATE ON provider_exposure_attempts
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION provider_runtime_attempt_publication_state_required_v1();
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
    IF outcome_kind IN ('reply', 'tool_continuation', 'summary') THEN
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
--> statement-breakpoint
