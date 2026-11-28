CREATE TABLE "provider_availability_gates" (
	"gate_id" uuid PRIMARY KEY NOT NULL,
	"credential_profile_key" text NOT NULL,
	"project_key_digest" text NOT NULL,
	"endpoint_class" text NOT NULL,
	"state" text NOT NULL,
	"revision" bigint NOT NULL,
	"not_before" timestamp with time zone,
	"reason_code" text NOT NULL,
	"decision_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_availability_gates_endpoint_check" CHECK ("provider_availability_gates"."endpoint_class" = 'responses'),
	CONSTRAINT "provider_availability_gates_state_check" CHECK ("provider_availability_gates"."state" in ('available', 'blocked')),
	CONSTRAINT "provider_availability_gates_revision_check" CHECK ("provider_availability_gates"."revision" > 0 and "provider_availability_gates"."revision" <= 9007199254740991),
	CONSTRAINT "provider_availability_gates_identity_check" CHECK ("provider_availability_gates"."credential_profile_key" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_availability_gates"."credential_profile_key") <= 64
        and "provider_availability_gates"."project_key_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_availability_gates_decision_check" CHECK ("provider_availability_gates"."reason_code" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and length("provider_availability_gates"."reason_code") <= 64
        and "provider_availability_gates"."decision_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_availability_gates_state_shape_check" CHECK ("provider_availability_gates"."state" = 'available' or ("provider_availability_gates"."state" = 'blocked' and "provider_availability_gates"."not_before" is null))
);
--> statement-breakpoint
CREATE TABLE "provider_operation_availability_bindings" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"gate_id" uuid NOT NULL,
	"observed_revision" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_operation_availability_bindings_revision_check" CHECK ("provider_operation_availability_bindings"."observed_revision" > 0 and "provider_operation_availability_bindings"."observed_revision" <= 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "availability_gate_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "availability_revision" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "provider_http_status" integer;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "retry_after_ms" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_limit_requests" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_remaining_requests" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_limit_tokens" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_remaining_tokens" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_reset_requests_ms" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_reset_tokens_ms" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_limit_project_tokens" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_remaining_project_tokens" bigint;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "rate_limit_reset_project_tokens_ms" bigint;--> statement-breakpoint
ALTER TABLE "provider_operation_availability_bindings" ADD CONSTRAINT "provider_operation_availability_bindings_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_availability_bindings" ADD CONSTRAINT "provider_operation_availability_bindings_gate_id_provider_availability_gates_gate_id_fk" FOREIGN KEY ("gate_id") REFERENCES "public"."provider_availability_gates"("gate_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_availability_bindings" ADD CONSTRAINT "provider_operation_availability_bindings_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_availability_gates_scope_unique" ON "provider_availability_gates" USING btree ("fixture_namespace","credential_profile_key","project_key_digest","endpoint_class");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_availability_gates_identity_unique" ON "provider_availability_gates" USING btree ("fixture_namespace","gate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_availability_bindings_scope_unique" ON "provider_operation_availability_bindings" USING btree ("fixture_namespace","graph_id","node_id");--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_availability_gate_id_provider_availability_gates_gate_id_fk" FOREIGN KEY ("availability_gate_id") REFERENCES "public"."provider_availability_gates"("gate_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_availability_shape_check" CHECK (("provider_exposure_attempts"."availability_gate_id" is null and "provider_exposure_attempts"."availability_revision" is null)
        or ("provider_exposure_attempts"."availability_gate_id" is not null
          and "provider_exposure_attempts"."availability_revision" > 0
          and "provider_exposure_attempts"."availability_revision" <= 9007199254740991));--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_metadata_shape_check" CHECK (("provider_exposure_attempts"."provider_http_status" is null
          and "provider_exposure_attempts"."retry_after_ms" is null
          and "provider_exposure_attempts"."rate_limit_limit_requests" is null
          and "provider_exposure_attempts"."rate_limit_remaining_requests" is null
          and "provider_exposure_attempts"."rate_limit_limit_tokens" is null
          and "provider_exposure_attempts"."rate_limit_remaining_tokens" is null
          and "provider_exposure_attempts"."rate_limit_reset_requests_ms" is null
          and "provider_exposure_attempts"."rate_limit_reset_tokens_ms" is null
          and "provider_exposure_attempts"."rate_limit_limit_project_tokens" is null
          and "provider_exposure_attempts"."rate_limit_remaining_project_tokens" is null
          and "provider_exposure_attempts"."rate_limit_reset_project_tokens_ms" is null)
        or ("provider_exposure_attempts"."provider_http_status" between 100 and 599
          and ("provider_exposure_attempts"."retry_after_ms" is null or "provider_exposure_attempts"."retry_after_ms" >= 0)
          and ("provider_exposure_attempts"."rate_limit_limit_requests" is null or "provider_exposure_attempts"."rate_limit_limit_requests" >= 0)
          and ("provider_exposure_attempts"."rate_limit_remaining_requests" is null or "provider_exposure_attempts"."rate_limit_remaining_requests" >= 0)
          and ("provider_exposure_attempts"."rate_limit_limit_tokens" is null or "provider_exposure_attempts"."rate_limit_limit_tokens" >= 0)
          and ("provider_exposure_attempts"."rate_limit_remaining_tokens" is null or "provider_exposure_attempts"."rate_limit_remaining_tokens" >= 0)
          and ("provider_exposure_attempts"."rate_limit_reset_requests_ms" is null or "provider_exposure_attempts"."rate_limit_reset_requests_ms" >= 0)
          and ("provider_exposure_attempts"."rate_limit_reset_tokens_ms" is null or "provider_exposure_attempts"."rate_limit_reset_tokens_ms" >= 0)
          and ("provider_exposure_attempts"."rate_limit_limit_project_tokens" is null or "provider_exposure_attempts"."rate_limit_limit_project_tokens" >= 0)
          and ("provider_exposure_attempts"."rate_limit_remaining_project_tokens" is null or "provider_exposure_attempts"."rate_limit_remaining_project_tokens" >= 0)
          and ("provider_exposure_attempts"."rate_limit_reset_project_tokens_ms" is null or "provider_exposure_attempts"."rate_limit_reset_project_tokens_ms" >= 0)));
--> statement-breakpoint
CREATE TRIGGER "provider_operation_availability_bindings_immutable"
BEFORE UPDATE OR DELETE ON "provider_operation_availability_bindings"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_immutable_record_v1"();
--> statement-breakpoint
CREATE FUNCTION "provider_availability_gate_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_availability_gate_delete_forbidden';
  END IF;
  IF NEW."gate_id" IS DISTINCT FROM OLD."gate_id"
    OR NEW."credential_profile_key" IS DISTINCT FROM OLD."credential_profile_key"
    OR NEW."project_key_digest" IS DISTINCT FROM OLD."project_key_digest"
    OR NEW."endpoint_class" IS DISTINCT FROM OLD."endpoint_class"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'provider_availability_gate_identity_immutable';
  END IF;
  IF NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'provider_availability_gate_transition_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_availability_gates_transition"
BEFORE UPDATE OR DELETE ON "provider_availability_gates"
FOR EACH ROW EXECUTE FUNCTION "provider_availability_gate_transition_v1"();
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
    AND NEW."provider_outcome" NOT IN ('dispatched', 'completed', 'failed', 'delivery_unknown') THEN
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
