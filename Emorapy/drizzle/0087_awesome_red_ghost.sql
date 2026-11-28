CREATE TABLE "private_continuity_eligibility_decisions" (
	"source_message_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"source_message_version" bigint NOT NULL,
	"source_future_model_use_state" text NOT NULL,
	"source_future_model_use_version" bigint NOT NULL,
	"context_segment_id" uuid NOT NULL,
	"continuity_epoch" bigint NOT NULL,
	"trigger_ordinal" bigint NOT NULL,
	"eligibility_epoch" bigint NOT NULL,
	"authority_version" bigint NOT NULL,
	"lifecycle_version" bigint NOT NULL,
	"correction_version" bigint NOT NULL,
	"safety_version" bigint NOT NULL,
	"context_mode" text,
	"context_mode_version" bigint,
	"initial_operation_id" uuid NOT NULL,
	"decision_schema_version" text NOT NULL,
	"resolution_state" text NOT NULL,
	"eligibility_ceiling" text,
	"policy_version" text,
	"decision_reason" text NOT NULL,
	"operation_binding_version" text NOT NULL,
	"operation_binding_digest" text NOT NULL,
	"decision_digest_version" text NOT NULL,
	"decision_digest" text NOT NULL,
	"provenance" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_continuity_decisions_versions_safe" CHECK ("private_continuity_eligibility_decisions"."source_message_version" > 0
		and "private_continuity_eligibility_decisions"."source_future_model_use_version" > 0
        and "private_continuity_eligibility_decisions"."continuity_epoch" > 0
        and "private_continuity_eligibility_decisions"."trigger_ordinal" > 0
        and "private_continuity_eligibility_decisions"."eligibility_epoch" > 0
        and "private_continuity_eligibility_decisions"."authority_version" > 0
        and "private_continuity_eligibility_decisions"."lifecycle_version" > 0
        and "private_continuity_eligibility_decisions"."correction_version" >= 0
        and "private_continuity_eligibility_decisions"."safety_version" >= 0
        and "private_continuity_eligibility_decisions"."source_message_version" <= 9007199254740991
		and "private_continuity_eligibility_decisions"."source_future_model_use_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."continuity_epoch" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."trigger_ordinal" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."eligibility_epoch" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."authority_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."lifecycle_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."correction_version" <= 9007199254740991
        and "private_continuity_eligibility_decisions"."safety_version" <= 9007199254740991),
	CONSTRAINT "private_continuity_decisions_first_slice_shape" CHECK ("private_continuity_eligibility_decisions"."decision_schema_version" = 'private_continuity_eligibility_decision.v1'
        and "private_continuity_eligibility_decisions"."operation_binding_version" = 'private_operation_authority_binding.v1'
        and "private_continuity_eligibility_decisions"."decision_digest_version" = 'private_continuity_decision_digest.v1'
        and "private_continuity_eligibility_decisions"."provenance" = 'new_writer'
		and "private_continuity_eligibility_decisions"."source_future_model_use_state" = 'eligible'
		and "private_continuity_eligibility_decisions"."source_future_model_use_version" = 1
        and "private_continuity_eligibility_decisions"."context_mode" is null
        and "private_continuity_eligibility_decisions"."context_mode_version" is null
        and "private_continuity_eligibility_decisions"."operation_binding_digest" ~ '^[a-f0-9]{64}$'
        and "private_continuity_eligibility_decisions"."decision_digest" ~ '^[a-f0-9]{64}$'
        and (
          ("private_continuity_eligibility_decisions"."resolution_state" = 'resolved'
            and "private_continuity_eligibility_decisions"."eligibility_ceiling" = 'exact_only'
            and "private_continuity_eligibility_decisions"."policy_version" = 'private_continuity_exact_only.v1'
            and "private_continuity_eligibility_decisions"."decision_reason" = 'conservative_exact_only')
          or ("private_continuity_eligibility_decisions"."resolution_state" = 'unresolved'
            and "private_continuity_eligibility_decisions"."eligibility_ceiling" is null
            and "private_continuity_eligibility_decisions"."policy_version" is null
            and "private_continuity_eligibility_decisions"."decision_reason" in ('policy_unavailable', 'operation_authority_unbound', 'source_authority_incomplete'))
        ))
);
--> statement-breakpoint
LOCK TABLE
	"private_messages",
	"private_model_runs",
	"private_thread_context_authorities"
IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
DO $$
DECLARE
	bad_id uuid;
BEGIN
	SELECT run."id"
	INTO bad_id
	FROM "private_model_runs" AS run
	LEFT JOIN "private_messages" AS source
		ON source."id" = run."source_message_id"
	LEFT JOIN "private_threads" AS thread
		ON thread."id" = run."thread_id"
	WHERE run."task_id" = 'AI-PRI-CONVERSE-001'
		AND (
			source."id" IS NULL
			OR source."author_type" <> 'human'
			OR source."thread_id" IS DISTINCT FROM run."thread_id"
			OR source."owner_user_id" IS DISTINCT FROM run."owner_user_id"
			OR source."fixture_namespace" IS DISTINCT FROM run."fixture_namespace"
			OR thread."id" IS NULL
			OR thread."owner_user_id" IS DISTINCT FROM run."owner_user_id"
			OR thread."fixture_namespace" IS DISTINCT FROM run."fixture_namespace"
		)
	LIMIT 1;
	IF bad_id IS NOT NULL THEN
		RAISE EXCEPTION 'ctx003a2b1_preflight: private conversation operation % has invalid source lineage', bad_id;
	END IF;

	IF EXISTS (SELECT 1 FROM "private_continuity_eligibility_decisions") THEN
		RAISE EXCEPTION 'ctx003a2b1_preflight: new decision ledger is not empty';
	END IF;
END;
$$;--> statement-breakpoint
CREATE UNIQUE INDEX "private_messages_continuity_source_scope_unique" ON "private_messages" USING btree ("fixture_namespace","owner_user_id","thread_id","id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "private_model_runs_continuity_operation_scope_unique" ON "private_model_runs" USING btree ("fixture_namespace","owner_user_id","thread_id","source_message_id","id");--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_eligibility_decisions_source_message_id_private_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."private_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_eligibility_decisions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_eligibility_decisions_thread_id_private_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."private_threads"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_eligibility_decisions_initial_operation_id_private_model_runs_id_fk" FOREIGN KEY ("initial_operation_id") REFERENCES "public"."private_model_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_decisions_source_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","source_message_id","source_message_version") REFERENCES "public"."private_messages"("fixture_namespace","owner_user_id","thread_id","id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_decisions_initial_operation_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","source_message_id","initial_operation_id") REFERENCES "public"."private_model_runs"("fixture_namespace","owner_user_id","thread_id","source_message_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_continuity_eligibility_decisions" ADD CONSTRAINT "private_continuity_decisions_context_segment_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","context_segment_id") REFERENCES "public"."private_context_segments"("fixture_namespace","owner_user_id","thread_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_continuity_decisions_initial_operation_unique" ON "private_continuity_eligibility_decisions" USING btree ("initial_operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_continuity_decisions_trigger_unique" ON "private_continuity_eligibility_decisions" USING btree ("fixture_namespace","thread_id","continuity_epoch","trigger_ordinal");--> statement-breakpoint
CREATE INDEX "private_continuity_decisions_owner_thread_idx" ON "private_continuity_eligibility_decisions" USING btree ("fixture_namespace","owner_user_id","thread_id","trigger_ordinal");--> statement-breakpoint
CREATE FUNCTION "private_continuity_decision_admission_v1"() RETURNS trigger AS $$
DECLARE
	source private_messages%ROWTYPE;
	operation private_model_runs%ROWTYPE;
	authority private_thread_context_authorities%ROWTYPE;
	thread private_threads%ROWTYPE;
BEGIN
	SELECT * INTO source FROM "private_messages"
	WHERE "id" = NEW."source_message_id";
	SELECT * INTO operation FROM "private_model_runs"
	WHERE "id" = NEW."initial_operation_id";
	SELECT * INTO authority FROM "private_thread_context_authorities"
	WHERE "fixture_namespace" = NEW."fixture_namespace"
		AND "owner_user_id" = NEW."owner_user_id"
		AND "thread_id" = NEW."thread_id";
	SELECT * INTO thread FROM "private_threads"
	WHERE "fixture_namespace" = NEW."fixture_namespace"
		AND "owner_user_id" = NEW."owner_user_id"
		AND "id" = NEW."thread_id";

	IF source."id" IS NULL
		OR source."author_type" IS DISTINCT FROM 'human'
		OR source."status" IS DISTINCT FROM 'committed'
		OR source."context_authority_provenance" IS DISTINCT FROM 'new_write'
		OR source."future_model_use_state" IS DISTINCT FROM 'eligible'
		OR source."future_model_use_version" IS DISTINCT FROM 1
		OR source."fixture_namespace" IS DISTINCT FROM NEW."fixture_namespace"
		OR source."owner_user_id" IS DISTINCT FROM NEW."owner_user_id"
		OR source."thread_id" IS DISTINCT FROM NEW."thread_id"
		OR source."version" IS DISTINCT FROM NEW."source_message_version"
		OR source."future_model_use_state"::text IS DISTINCT FROM NEW."source_future_model_use_state"
		OR source."future_model_use_version" IS DISTINCT FROM NEW."source_future_model_use_version"
		OR source."context_segment_id" IS DISTINCT FROM NEW."context_segment_id"
		OR source."continuity_epoch" IS DISTINCT FROM NEW."continuity_epoch"
		OR source."trigger_ordinal" IS DISTINCT FROM NEW."trigger_ordinal"
		OR operation."id" IS NULL
		OR operation."fixture_namespace" IS DISTINCT FROM NEW."fixture_namespace"
		OR operation."owner_user_id" IS DISTINCT FROM NEW."owner_user_id"
		OR operation."thread_id" IS DISTINCT FROM NEW."thread_id"
		OR operation."source_message_id" IS DISTINCT FROM NEW."source_message_id"
		OR operation."task_id" IS DISTINCT FROM 'AI-PRI-CONVERSE-001'
		OR operation."task_version" IS DISTINCT FROM '3.0.0'
		OR operation."status" IS DISTINCT FROM 'withheld'
		OR operation."failure_kind" IS DISTINCT FROM 'pending_execution'
		OR authority."thread_id" IS NULL
		OR authority."current_context_segment_id" IS DISTINCT FROM NEW."context_segment_id"
		OR authority."continuity_epoch" IS DISTINCT FROM NEW."continuity_epoch"
		OR authority."eligibility_epoch" IS DISTINCT FROM NEW."eligibility_epoch"
		OR authority."authority_version" IS DISTINCT FROM NEW."authority_version"
		OR authority."lifecycle_version" IS DISTINCT FROM NEW."lifecycle_version"
		OR authority."correction_version" IS DISTINCT FROM NEW."correction_version"
		OR authority."safety_version" IS DISTINCT FROM NEW."safety_version"
		OR authority."last_trigger_ordinal" IS DISTINCT FROM NEW."trigger_ordinal"
		OR thread."id" IS NULL
		OR thread."status" IS DISTINCT FROM 'active' THEN
		RAISE EXCEPTION 'private_continuity_decision_admission_invalid';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_continuity_decisions_admission"
BEFORE INSERT ON "private_continuity_eligibility_decisions"
FOR EACH ROW EXECUTE FUNCTION "private_continuity_decision_admission_v1"();--> statement-breakpoint
CREATE FUNCTION "private_continuity_decision_immutable_v1"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'private_continuity_decision_immutable';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "private_continuity_decisions_immutable"
BEFORE UPDATE OR DELETE ON "private_continuity_eligibility_decisions"
FOR EACH ROW EXECUTE FUNCTION "private_continuity_decision_immutable_v1"();
