CREATE TABLE "shared_runtime_publications" (
	"receipt_id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"participant_user_ids" jsonb NOT NULL,
	"epoch" bigint NOT NULL,
	"history_policy_revision" text NOT NULL,
	"history_start_sequence" bigint NOT NULL,
	"read_through_seq" bigint NOT NULL,
	"runtime_revision" text NOT NULL,
	"policy_revision" text NOT NULL,
	"trigger" jsonb NOT NULL,
	"dependencies" jsonb NOT NULL,
	"source_manifest_digest" text NOT NULL,
	"scope_digest" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"dependency_content_hashes" jsonb NOT NULL,
	"output_message_id" uuid NOT NULL,
	"output_revision" bigint NOT NULL,
	"output_sequence" bigint NOT NULL,
	"output_eligibility_revision" bigint NOT NULL,
	"output_content_hash" text NOT NULL,
	"graph_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"admission_event_digest" text NOT NULL,
	"result_event_digest" text NOT NULL,
	"result_digest" text NOT NULL,
	"dispatch_authority_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_runtime_publications_identity_check" CHECK (char_length(btrim("shared_runtime_publications"."fixture_namespace")) > 0
        and char_length(btrim("shared_runtime_publications"."runtime_revision")) > 0
        and char_length(btrim("shared_runtime_publications"."policy_revision")) > 0
        and "shared_runtime_publications"."history_policy_revision" = 'ecr_shared_history/1'
        and "shared_runtime_publications"."epoch" > 0
        and "shared_runtime_publications"."history_start_sequence" > 0
        and (case
          when jsonb_typeof("shared_runtime_publications"."trigger") = 'object'
            and jsonb_typeof("shared_runtime_publications"."trigger" -> 'seq') = 'string'
            and "shared_runtime_publications"."trigger" ->> 'seq' ~ '^[1-9][0-9]*$' then
            "shared_runtime_publications"."history_start_sequence" <= ("shared_runtime_publications"."trigger" ->> 'seq')::numeric
            and "shared_runtime_publications"."read_through_seq" >= ("shared_runtime_publications"."trigger" ->> 'seq')::numeric
          else false
        end) is true
        and "shared_runtime_publications"."read_through_seq" < "shared_runtime_publications"."output_sequence"
        and "shared_runtime_publications"."output_revision" > 0
        and "shared_runtime_publications"."output_sequence" > 0
        and "shared_runtime_publications"."output_eligibility_revision" > 0
        and "shared_runtime_publications"."source_manifest_digest" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_publications"."scope_digest" ~ '^[a-f0-9]{64}$'
        and char_length(btrim("shared_runtime_publications"."snapshot_id")) > 0
        and "shared_runtime_publications"."output_content_hash" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_publications"."admission_event_digest" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_publications"."result_event_digest" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_publications"."result_digest" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_publications"."dispatch_authority_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "shared_runtime_publications_participants_check" CHECK ((case
        when jsonb_typeof("shared_runtime_publications"."participant_user_ids") = 'array' then
          jsonb_array_length("shared_runtime_publications"."participant_user_ids") = 2
          and jsonb_typeof("shared_runtime_publications"."participant_user_ids" -> 0) = 'string'
          and jsonb_typeof("shared_runtime_publications"."participant_user_ids" -> 1) = 'string'
          and char_length(btrim("shared_runtime_publications"."participant_user_ids" ->> 0)) > 0
          and char_length(btrim("shared_runtime_publications"."participant_user_ids" ->> 1)) > 0
          and ("shared_runtime_publications"."participant_user_ids" ->> 0) < ("shared_runtime_publications"."participant_user_ids" ->> 1)
          and ("shared_runtime_publications"."actor_user_id"::text = "shared_runtime_publications"."participant_user_ids" ->> 0
            or "shared_runtime_publications"."actor_user_id"::text = "shared_runtime_publications"."participant_user_ids" ->> 1)
        else false
      end) is true),
	CONSTRAINT "shared_runtime_publications_trigger_shape_check" CHECK ((case
        when jsonb_typeof("shared_runtime_publications"."trigger") = 'object'
          and jsonb_typeof("shared_runtime_publications"."trigger" -> 'author') = 'object'
          and jsonb_typeof("shared_runtime_publications"."trigger" -> 'threadId') = 'string'
          and jsonb_typeof("shared_runtime_publications"."trigger" -> 'sourceId') = 'string'
          and jsonb_typeof("shared_runtime_publications"."trigger" -> 'revision') = 'string'
          and jsonb_typeof("shared_runtime_publications"."trigger" -> 'seq') = 'string'
          and jsonb_typeof("shared_runtime_publications"."trigger" -> 'eligibilityRevision') = 'string'
          and jsonb_typeof("shared_runtime_publications"."trigger" -> 'author' -> 'kind') = 'string'
          and jsonb_typeof("shared_runtime_publications"."trigger" -> 'author' -> 'actorId') = 'string' then
          "shared_runtime_publications"."trigger" ->> 'threadId' = "shared_runtime_publications"."room_id"::text
          and char_length(btrim("shared_runtime_publications"."trigger" ->> 'sourceId')) > 0
          and "shared_runtime_publications"."trigger" ->> 'seq' ~ '^[1-9][0-9]*$'
          and "shared_runtime_publications"."trigger" ->> 'revision' ~ '^[1-9][0-9]*$'
          and "shared_runtime_publications"."trigger" ->> 'eligibilityRevision' ~ '^[1-9][0-9]*$'
          and "shared_runtime_publications"."trigger" -> 'author' ->> 'kind' = 'human'
          and "shared_runtime_publications"."trigger" -> 'author' ->> 'actorId' = "shared_runtime_publications"."actor_user_id"::text
        else false
      end) is true),
	CONSTRAINT "shared_runtime_publications_dependencies_shape_check" CHECK ((case
        when jsonb_typeof("shared_runtime_publications"."dependencies") = 'array'
          and jsonb_typeof("shared_runtime_publications"."dependency_content_hashes") = 'object' then
          jsonb_array_length("shared_runtime_publications"."dependencies") > 0
        else false
      end) is true)
);
--> statement-breakpoint
ALTER TABLE "provider_runtime_publication_bindings" DROP CONSTRAINT "provider_runtime_publication_bindings_identity_check";--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_operation_id_shared_runtime_operations_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."shared_runtime_operations"("operation_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_node_id_provider_operation_nodes_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."provider_operation_nodes"("node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_attempt_id_provider_exposure_attempts_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."provider_exposure_attempts"("attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_output_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id","output_message_id","output_revision","output_sequence") REFERENCES "public"."room_messages"("fixture_namespace","case_id","room_id","id","version","message_sequence") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_admission_event_fk" FOREIGN KEY ("fixture_namespace","attempt_id","admission_event_digest") REFERENCES "public"."provider_runtime_attempt_events"("fixture_namespace","attempt_id","event_digest") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_result_event_fk" FOREIGN KEY ("fixture_namespace","attempt_id","result_event_digest") REFERENCES "public"."provider_runtime_attempt_events"("fixture_namespace","attempt_id","event_digest") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_graph_scope_fk" FOREIGN KEY ("fixture_namespace","graph_id") REFERENCES "public"."provider_operation_graphs"("fixture_namespace","graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_node_scope_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_publications" ADD CONSTRAINT "shared_runtime_publications_attempt_node_scope_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_exposure_attempts"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_publications_namespace_operation_unique" ON "shared_runtime_publications" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_publications_namespace_output_unique" ON "shared_runtime_publications" USING btree ("fixture_namespace","output_message_id");--> statement-breakpoint
ALTER TABLE "provider_runtime_publication_bindings" ADD CONSTRAINT "provider_runtime_publication_bindings_identity_check" CHECK (length("provider_runtime_publication_bindings"."fixture_namespace") between 1 and 128
        and "provider_runtime_publication_bindings"."publication_kind" in ('personal_reply', 'shared_reply')
        and "provider_runtime_publication_bindings"."result_event_digest" ~ '^[a-f0-9]{64}$');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION provider_runtime_publication_binding_identity_matches_v1(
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

  RETURN (
      binding_row.publication_kind IS NOT DISTINCT FROM 'personal_reply'
      OR (
        binding_row.publication_kind IS NOT DISTINCT FROM 'shared_reply'
        AND EXISTS (
          SELECT 1
          FROM shared_runtime_publications shared_publication
          WHERE shared_publication.fixture_namespace = p_fixture_namespace
            AND shared_publication.receipt_id = binding_row.publication_receipt_id
            AND shared_publication.attempt_id = p_attempt_id
            AND shared_publication.result_event_digest = binding_row.result_event_digest
            AND shared_publication.created_at = binding_row.created_at
        )
      )
    )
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
CREATE FUNCTION provider_runtime_shared_publication_fresh_matches_v1(
  p_fixture_namespace text,
  p_attempt_id uuid
) RETURNS boolean AS $$
DECLARE binding_row provider_runtime_publication_bindings%ROWTYPE;
DECLARE attempt_row provider_exposure_attempts%ROWTYPE;
DECLARE admission_event provider_runtime_attempt_events%ROWTYPE;
DECLARE result_event provider_runtime_attempt_events%ROWTYPE;
DECLARE admission_payload jsonb;
DECLARE admission_lease_expires_at timestamptz;
DECLARE receipt_row shared_runtime_publications%ROWTYPE;
DECLARE operation_row shared_runtime_operations%ROWTYPE;
DECLARE head_row shared_runtime_room_heads%ROWTYPE;
DECLARE room_row relationship_rooms%ROWTYPE;
DECLARE case_row repair_cases%ROWTYPE;
DECLARE relationship_row relationships%ROWTYPE;
DECLARE intervention_row ai_interventions%ROWTYPE;
DECLARE trigger_row room_messages%ROWTYPE;
DECLARE output_row room_messages%ROWTYPE;
DECLARE output_event room_domain_events%ROWTYPE;
DECLARE charter_row room_charter_versions%ROWTYPE;
DECLARE participant_count bigint;
DECLARE active_relationship_participant_count bigint;
DECLARE dependency_count bigint;
DECLARE hash_count bigint;
DECLARE trigger_dependency_count bigint;
DECLARE previous_sequence numeric := 0;
DECLARE current_sequence numeric;
DECLARE source_ids text[] := ARRAY[]::text[];
DECLARE dependency_ref record;
DECLARE canonical_producer_payload text;
DECLARE expected_producer_digest text;
BEGIN
  SELECT * INTO binding_row
  FROM provider_runtime_publication_bindings
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id;
  IF NOT FOUND
    OR binding_row.publication_kind IS DISTINCT FROM 'shared_reply' THEN
    RETURN false;
  END IF;

  SELECT * INTO receipt_row
  FROM shared_runtime_publications
  WHERE fixture_namespace = p_fixture_namespace
    AND receipt_id = binding_row.publication_receipt_id
    AND attempt_id = p_attempt_id;
  IF NOT FOUND
    OR receipt_row.fixture_namespace IS DISTINCT FROM p_fixture_namespace
    OR receipt_row.attempt_id IS DISTINCT FROM p_attempt_id
    OR receipt_row.created_at IS DISTINCT FROM binding_row.created_at
    OR receipt_row.result_event_digest IS DISTINCT FROM binding_row.result_event_digest THEN
    RETURN false;
  END IF;

  IF jsonb_typeof(receipt_row.participant_user_ids) IS DISTINCT FROM 'array'
    OR jsonb_typeof(receipt_row.trigger) IS DISTINCT FROM 'object'
    OR jsonb_typeof(receipt_row.dependencies) IS DISTINCT FROM 'array'
    OR jsonb_typeof(receipt_row.dependency_content_hashes) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(receipt_row.participant_user_ids) IS DISTINCT FROM 2
    OR jsonb_array_length(receipt_row.dependencies) < 1 THEN
    RETURN false;
  END IF;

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
    OR attempt_row.graph_id IS DISTINCT FROM receipt_row.graph_id
    OR attempt_row.node_id IS DISTINCT FROM receipt_row.node_id
    OR attempt_row.provider_outcome IS DISTINCT FROM 'runtime_known'
    OR attempt_row.validation_outcome IS DISTINCT FROM 'validated'
    OR attempt_row.validation_outcome_code IS DISTINCT FROM 'runtime_contract_validated'
    OR attempt_row.publication_outcome IS DISTINCT FROM 'published'
    OR attempt_row.failure_class IS NOT NULL
    OR attempt_row.provider_terminal_at IS NULL
    OR attempt_row.validated_at IS NULL
    OR attempt_row.published_at IS DISTINCT FROM binding_row.created_at
    OR attempt_row.actual_input_tokens IS NOT NULL
    OR attempt_row.actual_output_tokens IS NOT NULL
    OR attempt_row.actual_nano_usd IS NOT NULL THEN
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
    OR jsonb_typeof(admission_event.payload -> 'authorityProof') IS DISTINCT FROM 'object'
    OR admission_event.payload -> 'authorityProof' ->> 'authorityDigest'
      IS DISTINCT FROM receipt_row.dispatch_authority_digest THEN
    RETURN false;
  END IF;

  admission_payload := admission_event.payload;

  BEGIN
    admission_lease_expires_at :=
      (admission_payload -> 'authorityProof' ->> 'leaseExpiresAt')::timestamptz;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    RETURN false;
  END;

  SELECT * INTO result_event
  FROM provider_runtime_attempt_events
  WHERE fixture_namespace = p_fixture_namespace
    AND attempt_id = p_attempt_id
    AND sequence = 1
    AND kind = 'result'
    AND event_digest = binding_row.result_event_digest;
  IF NOT FOUND
    OR result_event.event_digest IS DISTINCT FROM receipt_row.result_event_digest
    OR result_event.payload ->> 'source' IS DISTINCT FROM 'provider'
    OR result_event.payload ->> 'outcomeKind' IS DISTINCT FROM 'reply'
    OR result_event.payload ->> 'operationId' IS DISTINCT FROM receipt_row.operation_id::text
    OR result_event.payload ->> 'graphId' IS DISTINCT FROM receipt_row.graph_id::text
    OR result_event.payload ->> 'nodeId' IS DISTINCT FROM receipt_row.node_id::text
    OR result_event.payload ->> 'attemptId' IS DISTINCT FROM receipt_row.attempt_id::text
    OR result_event.payload ->> 'admissionEventDigest' IS DISTINCT FROM receipt_row.admission_event_digest
    OR result_event.payload ->> 'resultDigest' IS DISTINCT FROM receipt_row.result_digest
    OR NOT provider_runtime_attempt_result_payload_matches_v1(
      p_fixture_namespace,
      p_attempt_id,
      1,
      result_event.payload
    ) THEN
    RETURN false;
  END IF;

  SELECT * INTO operation_row
  FROM shared_runtime_operations
  WHERE fixture_namespace = p_fixture_namespace
    AND operation_id = receipt_row.operation_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO head_row
  FROM shared_runtime_room_heads
  WHERE fixture_namespace = p_fixture_namespace
    AND room_id = receipt_row.room_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO room_row
  FROM relationship_rooms
  WHERE fixture_namespace = p_fixture_namespace
    AND id = receipt_row.room_id
    AND case_id = receipt_row.case_id
    AND relationship_id = receipt_row.relationship_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO case_row
  FROM repair_cases
  WHERE fixture_namespace = p_fixture_namespace
    AND id = receipt_row.case_id
    AND relationship_id = receipt_row.relationship_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO relationship_row
  FROM relationships
  WHERE fixture_namespace = p_fixture_namespace
    AND id = receipt_row.relationship_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO intervention_row
  FROM ai_interventions
  WHERE fixture_namespace = p_fixture_namespace
    AND case_id = receipt_row.case_id
    AND id = receipt_row.operation_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO trigger_row
  FROM room_messages
  WHERE fixture_namespace = p_fixture_namespace
    AND case_id = receipt_row.case_id
    AND room_id = receipt_row.room_id
    AND id = operation_row.source_message_id;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO output_row
  FROM room_messages
  WHERE fixture_namespace = p_fixture_namespace
    AND case_id = receipt_row.case_id
    AND room_id = receipt_row.room_id
    AND id = receipt_row.output_message_id
    AND version = receipt_row.output_revision
    AND message_sequence = receipt_row.output_sequence;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO output_event
  FROM room_domain_events
  WHERE fixture_namespace = p_fixture_namespace
    AND case_id = receipt_row.case_id
    AND room_id = receipt_row.room_id
    AND message_id = receipt_row.output_message_id
    AND event_type = 'room_message.saved';
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT * INTO charter_row
  FROM room_charter_versions
  WHERE fixture_namespace = p_fixture_namespace
    AND case_id = receipt_row.case_id
    AND id = intervention_row.charter_version_id
    AND version = intervention_row.charter_version
    AND status = 'effective'
    AND (room_id IS NULL OR room_id = receipt_row.room_id);
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT count(*) INTO active_relationship_participant_count
  FROM relationship_participants
  WHERE fixture_namespace = p_fixture_namespace
    AND relationship_id = receipt_row.relationship_id
    AND access_ended_at IS NULL;
  IF active_relationship_participant_count IS DISTINCT FROM 2 THEN
    RETURN false;
  END IF;

  SELECT count(*) INTO participant_count
  FROM jsonb_array_elements_text(receipt_row.participant_user_ids) AS participant(user_id)
  JOIN relationship_participants relationship_participant
    ON relationship_participant.fixture_namespace = p_fixture_namespace
    AND relationship_participant.relationship_id = receipt_row.relationship_id
    AND relationship_participant.user_id::text = participant.user_id
    AND relationship_participant.access_ended_at IS NULL
  JOIN case_participants case_participant
    ON case_participant.fixture_namespace = p_fixture_namespace
    AND case_participant.case_id = receipt_row.case_id
    AND case_participant.user_id = relationship_participant.user_id
    AND (
      (
        case_row.private_title IS NULL
        AND case_row.incident_prompt_private IS NULL
        AND case_row.desired_outcome_private IS NULL
        AND case_participant.status IN ('joined', 'preparing', 'ready')
      )
      OR
      (
        (case_row.private_title IS NOT NULL
          OR case_row.incident_prompt_private IS NOT NULL
          OR case_row.desired_outcome_private IS NOT NULL)
        AND case_participant.status = 'ready'
      )
    );
  IF participant_count IS DISTINCT FROM 2 THEN
    RETURN false;
  END IF;

  IF jsonb_typeof(intervention_row.output) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(intervention_row.output)) IS DISTINCT FROM 3
    OR jsonb_typeof(intervention_row.output -> 'outcome') IS DISTINCT FROM 'object'
    OR jsonb_typeof(intervention_row.output -> 'outcome' -> 'reply') IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(intervention_row.output -> 'outcome')) IS DISTINCT FROM 3
    OR (SELECT count(*) FROM jsonb_object_keys(intervention_row.output -> 'outcome' -> 'reply')) IS DISTINCT FROM 8
    OR jsonb_typeof(intervention_row.output -> 'outcome' -> 'reply' -> 'citedSourceRefs') IS DISTINCT FROM 'array'
    OR jsonb_typeof(intervention_row.output -> 'outcome' -> 'reply' -> 'proposedCaseDelta') NOT IN ('object', 'null') THEN
    RETURN false;
  END IF;

  IF receipt_row.actor_user_id IS DISTINCT FROM operation_row.actor_user_id
    OR receipt_row.actor_user_id::text NOT IN (
      receipt_row.participant_user_ids ->> 0,
      receipt_row.participant_user_ids ->> 1
    )
    OR receipt_row.participant_user_ids IS DISTINCT FROM operation_row.participant_user_ids
    OR receipt_row.case_id IS DISTINCT FROM operation_row.case_id
    OR receipt_row.relationship_id IS DISTINCT FROM operation_row.relationship_id
    OR receipt_row.room_id IS DISTINCT FROM operation_row.room_id
    OR receipt_row.fixture_namespace IS DISTINCT FROM operation_row.fixture_namespace
    OR receipt_row.epoch IS DISTINCT FROM operation_row.epoch
    OR receipt_row.epoch IS DISTINCT FROM head_row.continuity_epoch
    OR receipt_row.history_policy_revision IS DISTINCT FROM operation_row.history_policy_revision
    OR receipt_row.history_policy_revision IS DISTINCT FROM head_row.history_policy_revision
    OR receipt_row.history_start_sequence IS DISTINCT FROM operation_row.history_start_sequence
    OR receipt_row.history_start_sequence IS DISTINCT FROM head_row.history_start_sequence
    OR receipt_row.read_through_seq IS DISTINCT FROM operation_row.read_through_seq
    OR receipt_row.runtime_revision IS DISTINCT FROM operation_row.runtime_revision
    OR receipt_row.policy_revision IS DISTINCT FROM operation_row.policy_revision
    OR operation_row.execution_kind::text IS DISTINCT FROM 'conversation_runtime'
    OR operation_row.state IS DISTINCT FROM 'completed'
    OR operation_row.worker_id IS NULL
    OR btrim(operation_row.worker_id) = ''
    OR operation_row.fence IS NULL
    OR operation_row.fence <= 0
    OR operation_row.fence IS DISTINCT FROM head_row.fence
    OR operation_row.fence::text IS DISTINCT FROM admission_payload -> 'authorityProof' ->> 'executionFence'
    OR operation_row.lease_expires_at IS NULL
    OR operation_row.lease_expires_at <= binding_row.created_at
    OR operation_row.lease_expires_at <= clock_timestamp()
    OR admission_lease_expires_at IS DISTINCT FROM operation_row.lease_expires_at
    OR operation_row.claimed_run_started_at IS NULL
    OR operation_row.claimed_run_started_at IS DISTINCT FROM intervention_row.started_at
    OR operation_row.membership_revision IS NULL
    OR operation_row.membership_revision IS DISTINCT FROM relationship_row.version
    OR operation_row.eligibility_revision IS NULL
    OR operation_row.eligibility_revision IS DISTINCT FROM charter_row.version
    OR operation_row.execution_authority_digest IS NULL
    OR operation_row.execution_authority_digest !~ '^[a-f0-9]{64}$'
    OR room_row.message_sequence IS DISTINCT FROM output_row.message_sequence
    OR room_row.event_sequence IS DISTINCT FROM output_event.event_sequence
    OR room_row.message_sequence IS DISTINCT FROM receipt_row.output_sequence
    OR room_row.event_sequence IS NULL
    OR case_row.status IS DISTINCT FROM 'room_active'
    OR case_row.version IS DISTINCT FROM output_row.room_version
    OR relationship_row.status IS DISTINCT FROM 'linked'
    OR output_event.event_sequence IS NULL
    OR output_event.room_version IS DISTINCT FROM output_row.room_version
    OR output_event.created_at IS DISTINCT FROM output_row.created_at
    OR output_event.created_at IS DISTINCT FROM binding_row.created_at
    OR charter_row.version IS DISTINCT FROM intervention_row.charter_version
    OR (
      charter_row.mode IS DISTINCT FROM 'mention'
      AND charter_row.mode IS DISTINCT FROM 'guide'
    )
    OR EXISTS (
      SELECT 1
      FROM room_charter_versions pending_charter
      WHERE pending_charter.fixture_namespace = p_fixture_namespace
        AND pending_charter.case_id = receipt_row.case_id
        AND pending_charter.status = 'pending'
    )
    OR intervention_row.execution_kind::text IS DISTINCT FROM 'conversation_runtime'
    OR intervention_row.trigger_type::text IS DISTINCT FROM 'direct_mention'
    OR intervention_row.initiator_type IS DISTINCT FROM 'participant'
    OR intervention_row.actor_user_id IS DISTINCT FROM receipt_row.actor_user_id
    OR intervention_row.direct_mention_message_id IS DISTINCT FROM trigger_row.id
    OR intervention_row.status IS DISTINCT FROM 'displayed'
    OR intervention_row.failure_kind IS NOT NULL
    OR intervention_row.returned_model IS NOT NULL
    OR intervention_row.latency_ms IS NOT NULL
    OR intervention_row.display_message_id IS DISTINCT FROM output_row.id
    OR intervention_row.started_at IS NULL
    OR intervention_row.completed_at IS DISTINCT FROM binding_row.created_at
    OR intervention_row.invalidated_at IS NOT NULL
    OR intervention_row.invalidated_by_operation_id IS NOT NULL
    OR intervention_row.manifest_id IS NOT NULL
    OR intervention_row.task_id IS NOT NULL
    OR intervention_row.task_version IS NOT NULL
    OR intervention_row.prompt_version IS NOT NULL
    OR intervention_row.schema_version IS NOT NULL
    OR intervention_row.source_time_compatibility_revision IS NOT NULL
    OR intervention_row.source_time_selector_revision IS NOT NULL
    OR intervention_row.source_time_source_set_digest IS NOT NULL
    OR intervention_row.direct_mention_claim_runtime IS NOT NULL
    OR intervention_row.trigger_candidate_key IS NOT NULL
    OR intervention_row.boundary_message_id IS NOT NULL
    OR intervention_row.boundary_room_version IS NOT NULL
    OR intervention_row.boundary_eligible_at IS NOT NULL
    OR trigger_row.author_type IS DISTINCT FROM 'human'
    OR trigger_row.author_user_id IS DISTINCT FROM operation_row.actor_user_id
    OR trigger_row.message_type IS DISTINCT FROM 'human'
    OR trigger_row.facilitator_requested IS DISTINCT FROM true
    OR trigger_row.status IS DISTINCT FROM 'saved'
    OR trigger_row.message_sequence IS DISTINCT FROM operation_row.trigger_seq
    OR trigger_row.version IS DISTINCT FROM operation_row.trigger_revision
    OR trigger_row.source_author_future_use_version IS DISTINCT FROM operation_row.trigger_eligibility_revision
    OR trigger_row.charter_version_at_creation IS DISTINCT FROM intervention_row.charter_version
    OR trigger_row.creation_shared_ai_use_class IS DISTINCT FROM 'ordinary_allowed'
    OR trigger_row.source_author_future_use_state IS DISTINCT FROM 'eligible'
    OR trigger_row.retrospective_grant_id IS NOT NULL
    OR trigger_row.retrospective_grant_version IS NOT NULL
    OR trigger_row.future_shared_ai_use_status IS DISTINCT FROM 'eligible'
    OR trigger_row.source_time_compatibility_revision IS DISTINCT FROM 1
    OR trigger_row.source_time_migration_provenance IS DISTINCT FROM 'new_write'
    OR trigger_row.producing_model_compatibility_digest IS NOT NULL
    OR trigger_row.invalidated_at IS NOT NULL
    OR trigger_row.invalidated_by_operation_id IS NOT NULL
    OR receipt_row.trigger IS DISTINCT FROM jsonb_build_object(
      'threadId', trigger_row.room_id::text,
      'sourceId', trigger_row.id::text,
      'revision', trigger_row.version::text,
      'seq', trigger_row.message_sequence::text,
      'author', jsonb_build_object(
        'kind', 'human',
        'actorId', trigger_row.author_user_id::text
      ),
      'eligibilityRevision', trigger_row.source_author_future_use_version::text
    )
    OR output_row.author_type IS DISTINCT FROM 'shared_facilitator'
    OR output_row.author_user_id IS NOT NULL
    OR output_row.message_type IS DISTINCT FROM 'facilitator_intervention'
    OR output_row.client_message_id IS NOT NULL
    OR output_row.facilitator_requested IS DISTINCT FROM false
    OR output_row.status IS DISTINCT FROM 'saved'
    OR output_row.version IS DISTINCT FROM receipt_row.output_revision
    OR output_row.message_sequence IS DISTINCT FROM receipt_row.output_sequence
    OR output_row.message_sequence <= receipt_row.read_through_seq
    OR output_row.source_author_future_use_version IS DISTINCT FROM receipt_row.output_eligibility_revision
    OR output_row.source_author_future_use_version IS NULL
    OR output_row.source_author_future_use_version <= 0
    OR output_row.creation_shared_ai_use_class IS DISTINCT FROM 'ordinary_allowed'
    OR output_row.source_author_future_use_state IS DISTINCT FROM 'eligible'
    OR output_row.retrospective_grant_id IS NOT NULL
    OR output_row.retrospective_grant_version IS NOT NULL
    OR output_row.future_shared_ai_use_status IS DISTINCT FROM 'eligible'
    OR output_row.source_time_compatibility_revision IS DISTINCT FROM 1
    OR output_row.source_time_migration_provenance IS DISTINCT FROM 'new_write'
    OR output_row.charter_version_at_creation IS DISTINCT FROM charter_row.version
    OR output_row.invalidated_at IS NOT NULL
    OR output_row.invalidated_by_operation_id IS NOT NULL
    OR output_row.created_at IS DISTINCT FROM binding_row.created_at
    OR output_row.display_content IS NULL
    OR receipt_row.output_content_hash IS DISTINCT FROM encode(
      sha256(convert_to(output_row.display_content, 'UTF8')),
      'hex'
    )
    OR intervention_row.output ->> 'schemaVersion' IS DISTINCT FROM 'shared_runtime_reply/1'
    OR intervention_row.output ->> 'receiptId' IS DISTINCT FROM receipt_row.receipt_id::text
    OR intervention_row.output -> 'outcome' ->> 'kind' IS DISTINCT FROM 'reply'
    OR intervention_row.output -> 'outcome' -> 'observation'
      IS DISTINCT FROM result_event.payload -> 'observation'
    OR intervention_row.output -> 'outcome' -> 'reply' ->> 'schemaVersion' IS DISTINCT FROM 'reply/1'
    OR intervention_row.output -> 'outcome' -> 'reply' ->> 'operationId' IS DISTINCT FROM receipt_row.operation_id::text
    OR intervention_row.output -> 'outcome' -> 'reply' ->> 'attemptId' IS DISTINCT FROM receipt_row.attempt_id::text
    OR intervention_row.output -> 'outcome' -> 'reply' ->> 'snapshotId' IS DISTINCT FROM receipt_row.snapshot_id
    OR result_event.payload -> 'observation' ->> 'snapshotId' IS DISTINCT FROM receipt_row.snapshot_id
    OR intervention_row.output -> 'outcome' -> 'reply' ->> 'replyToTriggerId' IS DISTINCT FROM trigger_row.id::text
    OR intervention_row.output -> 'outcome' -> 'reply' ->> 'text' IS DISTINCT FROM output_row.display_content
    OR NOT (
      intervention_row.output -> 'outcome' -> 'reply' ? 'proposedCaseDelta'
    )
    OR receipt_row.output_content_hash IS DISTINCT FROM encode(
      sha256(convert_to(intervention_row.output -> 'outcome' -> 'reply' ->> 'text', 'UTF8')),
      'hex'
    )
    OR receipt_row.admission_event_digest IS DISTINCT FROM admission_event.event_digest
    OR receipt_row.result_event_digest IS DISTINCT FROM result_event.event_digest
    OR receipt_row.result_digest IS DISTINCT FROM result_event.payload ->> 'resultDigest'
    OR receipt_row.dispatch_authority_digest IS DISTINCT FROM admission_payload -> 'authorityProof' ->> 'authorityDigest'
    OR receipt_row.graph_id IS DISTINCT FROM attempt_row.graph_id
    OR receipt_row.node_id IS DISTINCT FROM attempt_row.node_id
    OR receipt_row.attempt_id IS DISTINCT FROM attempt_row.attempt_id
    OR receipt_row.output_revision <= 0
    OR receipt_row.output_sequence <= 0
    OR receipt_row.output_eligibility_revision <= 0
    OR receipt_row.source_manifest_digest !~ '^[a-f0-9]{64}$'
    OR receipt_row.scope_digest !~ '^[a-f0-9]{64}$'
    OR receipt_row.output_content_hash !~ '^[a-f0-9]{64}$'
    OR receipt_row.dispatch_authority_digest !~ '^[a-f0-9]{64}$' THEN
    RETURN false;
  END IF;

  SELECT count(*) INTO dependency_count
  FROM jsonb_array_elements(receipt_row.dependencies) AS dependency(value);
  SELECT count(*) INTO hash_count
  FROM jsonb_object_keys(receipt_row.dependency_content_hashes);
  IF dependency_count IS DISTINCT FROM hash_count THEN
    RETURN false;
  END IF;

  FOR dependency_ref IN
    SELECT dependency.value, dependency.ordinality
    FROM jsonb_array_elements(receipt_row.dependencies)
      WITH ORDINALITY AS dependency(value, ordinality)
    ORDER BY dependency.ordinality
  LOOP
    IF jsonb_typeof(dependency_ref.value) IS DISTINCT FROM 'object' THEN
      RETURN false;
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(dependency_ref.value)) IS DISTINCT FROM 6
      OR jsonb_typeof(dependency_ref.value -> 'threadId') IS DISTINCT FROM 'string'
      OR jsonb_typeof(dependency_ref.value -> 'sourceId') IS DISTINCT FROM 'string'
      OR jsonb_typeof(dependency_ref.value -> 'revision') IS DISTINCT FROM 'string'
      OR jsonb_typeof(dependency_ref.value -> 'seq') IS DISTINCT FROM 'string'
      OR jsonb_typeof(dependency_ref.value -> 'eligibilityRevision') IS DISTINCT FROM 'string'
      OR jsonb_typeof(dependency_ref.value -> 'author') IS DISTINCT FROM 'object'
      OR jsonb_typeof(dependency_ref.value -> 'author' -> 'kind') IS DISTINCT FROM 'string'
      OR jsonb_typeof(dependency_ref.value -> 'author' -> 'actorId') NOT IN ('string', 'null')
      OR dependency_ref.value ->> 'threadId' IS DISTINCT FROM receipt_row.room_id::text
      OR coalesce(dependency_ref.value ->> 'revision' ~ '^[1-9][0-9]{0,18}$', false) IS NOT TRUE
      OR coalesce(dependency_ref.value ->> 'seq' ~ '^[1-9][0-9]{0,18}$', false) IS NOT TRUE
      OR coalesce(dependency_ref.value ->> 'eligibilityRevision' ~ '^[1-9][0-9]{0,18}$', false) IS NOT TRUE
      OR dependency_ref.value ->> 'seq' !~ '^[1-9][0-9]{0,18}$'
      OR (dependency_ref.value ->> 'seq')::numeric < receipt_row.history_start_sequence
      OR (dependency_ref.value ->> 'seq')::numeric > receipt_row.read_through_seq
      OR (dependency_ref.value ->> 'seq')::numeric >= receipt_row.output_sequence
      OR (dependency_ref.value ->> 'seq')::numeric <= previous_sequence
      OR dependency_ref.value ->> 'sourceId' = ANY(source_ids)
      OR (
        dependency_ref.value -> 'author' ->> 'kind' = 'human'
        AND (
          dependency_ref.value -> 'author' ->> 'actorId' IS NULL
          OR dependency_ref.value -> 'author' ->> 'actorId' NOT IN (
            receipt_row.participant_user_ids ->> 0,
            receipt_row.participant_user_ids ->> 1
          )
        )
      )
      OR (
        dependency_ref.value -> 'author' ->> 'kind' = 'assistant'
        AND dependency_ref.value -> 'author' -> 'actorId' IS DISTINCT FROM 'null'::jsonb
      )
      OR dependency_ref.value -> 'author' ->> 'kind' NOT IN ('human', 'assistant') THEN
      RETURN false;
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(dependency_ref.value -> 'author')) IS DISTINCT FROM 2 THEN
      RETURN false;
    END IF;

    current_sequence := (dependency_ref.value ->> 'seq')::numeric;
    previous_sequence := current_sequence;
    source_ids := array_append(source_ids, dependency_ref.value ->> 'sourceId');

    IF NOT EXISTS (
      SELECT 1
      FROM room_messages dependency_message
      WHERE dependency_message.fixture_namespace = p_fixture_namespace
        AND dependency_message.case_id = receipt_row.case_id
        AND dependency_message.room_id = receipt_row.room_id
        AND dependency_message.id::text = dependency_ref.value ->> 'sourceId'
        AND dependency_message.version::text = dependency_ref.value ->> 'revision'
        AND dependency_message.message_sequence::text = dependency_ref.value ->> 'seq'
        AND dependency_message.source_author_future_use_version::text =
          dependency_ref.value ->> 'eligibilityRevision'
        AND dependency_message.status = 'saved'
        AND dependency_message.invalidated_at IS NULL
        AND dependency_message.invalidated_by_operation_id IS NULL
        AND dependency_message.source_author_future_use_state = 'eligible'
        AND dependency_message.future_shared_ai_use_status = 'eligible'
        AND dependency_message.source_time_compatibility_revision = 1
        AND dependency_message.source_time_migration_provenance = 'new_write'
        AND (
          (
            dependency_message.author_type = 'human'
            AND dependency_message.author_user_id IS NOT NULL
            AND dependency_message.message_type = 'human'
            AND receipt_row.participant_user_ids ? dependency_message.author_user_id::text
            AND dependency_ref.value -> 'author' = jsonb_build_object(
              'kind', 'human',
              'actorId', dependency_message.author_user_id::text
            )
            AND (
              (
                dependency_message.creation_shared_ai_use_class = 'ordinary_allowed'
                AND dependency_message.retrospective_grant_id IS NULL
                AND dependency_message.retrospective_grant_version IS NULL
              )
              OR
              (
                dependency_message.creation_shared_ai_use_class = 'ordinary_prohibited'
                AND dependency_message.retrospective_grant_id IS NOT NULL
                AND dependency_message.retrospective_grant_version IS NOT NULL
              )
            )
            AND dependency_message.producing_model_compatibility_digest IS NULL
          )
          OR
          (
            dependency_message.author_type = 'shared_facilitator'
            AND dependency_message.author_user_id IS NULL
            AND dependency_message.message_type = 'facilitator_intervention'
            AND dependency_message.facilitator_requested = false
            AND dependency_ref.value -> 'author' = jsonb_build_object(
              'kind', 'assistant',
              'actorId', NULL
            )
            AND dependency_message.creation_shared_ai_use_class = 'ordinary_allowed'
            AND dependency_message.retrospective_grant_id IS NULL
            AND dependency_message.retrospective_grant_version IS NULL
            AND dependency_message.producing_model_compatibility_digest ~ '^[a-f0-9]{64}$'
          )
        )
        AND receipt_row.dependency_content_hashes ->> dependency_message.id::text =
          encode(sha256(convert_to(dependency_message.display_content, 'UTF8')), 'hex')
    ) THEN
      RETURN false;
    END IF;

    IF dependency_ref.value = receipt_row.trigger THEN
      trigger_dependency_count := coalesce(trigger_dependency_count, 0) + 1;
    END IF;
  END LOOP;

  IF trigger_dependency_count IS DISTINCT FROM 1
    OR EXISTS (
      SELECT 1
      FROM jsonb_object_keys(receipt_row.dependency_content_hashes) AS hash_entry(source_id)
      WHERE NOT (hash_entry.source_id = ANY(source_ids))
    ) THEN
    RETURN false;
  END IF;

  canonical_producer_payload :=
    '{"actorId":' || to_json(receipt_row.actor_user_id::text)::text
    || ',"attemptId":' || to_json(receipt_row.attempt_id::text)::text
    || ',"caseId":' || to_json(receipt_row.case_id::text)::text
    || ',"fixtureNamespace":' || to_json(receipt_row.fixture_namespace)::text
    || ',"graphId":' || to_json(receipt_row.graph_id::text)::text
    || ',"nodeId":' || to_json(receipt_row.node_id::text)::text
    || ',"operationId":' || to_json(receipt_row.operation_id::text)::text
    || ',"outputContentHash":' || to_json(receipt_row.output_content_hash)::text
    || ',"outputMessageId":' || to_json(receipt_row.output_message_id::text)::text
    || ',"outputRevision":' || to_json(receipt_row.output_revision::text)::text
    || ',"policyRevision":' || to_json(receipt_row.policy_revision)::text
    || ',"receiptId":' || to_json(receipt_row.receipt_id::text)::text
    || ',"relationshipId":' || to_json(receipt_row.relationship_id::text)::text
    || ',"resultDigest":' || to_json(receipt_row.result_digest)::text
    || ',"resultEventDigest":' || to_json(receipt_row.result_event_digest)::text
    || ',"roomId":' || to_json(receipt_row.room_id::text)::text
    || ',"runtimeRevision":' || to_json(receipt_row.runtime_revision)::text
    || ',"sourceManifestDigest":' || to_json(receipt_row.source_manifest_digest)::text
    || '}';
  expected_producer_digest := encode(
    sha256(
      convert_to('emorapy.ecr_shared_publication_producer.v1', 'UTF8')
      || decode('00', 'hex')
      || convert_to(canonical_producer_payload, 'UTF8')
    ),
    'hex'
  );

  RETURN output_row.producing_model_compatibility_digest
      IS NOT DISTINCT FROM expected_producer_digest;
END;
$$ LANGUAGE plpgsql STABLE;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION provider_runtime_publication_binding_fresh_matches_v1(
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

  IF binding_row.publication_kind IS NOT DISTINCT FROM 'shared_reply' THEN
    RETURN provider_runtime_shared_publication_fresh_matches_v1(
      p_fixture_namespace,
      p_attempt_id
    );
  END IF;
  IF binding_row.publication_kind IS DISTINCT FROM 'personal_reply' THEN
    RETURN false;
  END IF;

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
CREATE FUNCTION shared_runtime_publications_guard_immutable_v1() RETURNS trigger AS $$
BEGIN
  IF NEW.receipt_id IS DISTINCT FROM OLD.receipt_id
    OR NEW.fixture_namespace IS DISTINCT FROM OLD.fixture_namespace
    OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.room_id IS DISTINCT FROM OLD.room_id
    OR NEW.case_id IS DISTINCT FROM OLD.case_id
    OR NEW.relationship_id IS DISTINCT FROM OLD.relationship_id
    OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
    OR NEW.participant_user_ids IS DISTINCT FROM OLD.participant_user_ids
    OR NEW.epoch IS DISTINCT FROM OLD.epoch
    OR NEW.history_policy_revision IS DISTINCT FROM OLD.history_policy_revision
    OR NEW.history_start_sequence IS DISTINCT FROM OLD.history_start_sequence
    OR NEW.read_through_seq IS DISTINCT FROM OLD.read_through_seq
    OR NEW.runtime_revision IS DISTINCT FROM OLD.runtime_revision
    OR NEW.policy_revision IS DISTINCT FROM OLD.policy_revision
    OR NEW.trigger IS DISTINCT FROM OLD.trigger
    OR NEW.dependencies IS DISTINCT FROM OLD.dependencies
    OR NEW.source_manifest_digest IS DISTINCT FROM OLD.source_manifest_digest
    OR NEW.scope_digest IS DISTINCT FROM OLD.scope_digest
    OR NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id
    OR NEW.dependency_content_hashes IS DISTINCT FROM OLD.dependency_content_hashes
    OR NEW.output_message_id IS DISTINCT FROM OLD.output_message_id
    OR NEW.output_revision IS DISTINCT FROM OLD.output_revision
    OR NEW.output_sequence IS DISTINCT FROM OLD.output_sequence
    OR NEW.output_eligibility_revision IS DISTINCT FROM OLD.output_eligibility_revision
    OR NEW.output_content_hash IS DISTINCT FROM OLD.output_content_hash
    OR NEW.graph_id IS DISTINCT FROM OLD.graph_id
    OR NEW.node_id IS DISTINCT FROM OLD.node_id
    OR NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
    OR NEW.admission_event_digest IS DISTINCT FROM OLD.admission_event_digest
    OR NEW.result_event_digest IS DISTINCT FROM OLD.result_event_digest
    OR NEW.result_digest IS DISTINCT FROM OLD.result_digest
    OR NEW.dispatch_authority_digest IS DISTINCT FROM OLD.dispatch_authority_digest
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'shared_runtime_publication_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER shared_runtime_publications_immutable
BEFORE UPDATE ON shared_runtime_publications
FOR EACH ROW EXECUTE FUNCTION shared_runtime_publications_guard_immutable_v1();
