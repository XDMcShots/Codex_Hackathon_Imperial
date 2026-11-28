CREATE TABLE "private_runtime_operations" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"source_message_id" uuid NOT NULL,
	"operation_key" text NOT NULL,
	"request_digest" text NOT NULL,
	"runtime_revision" text NOT NULL,
	"policy_revision" text NOT NULL,
	"epoch" bigint NOT NULL,
	"trigger_seq" bigint NOT NULL,
	"trigger_revision" bigint NOT NULL,
	"trigger_eligibility_revision" bigint NOT NULL,
	"read_through_seq" bigint NOT NULL,
	"membership_revision" bigint NOT NULL,
	"eligibility_revision" bigint NOT NULL,
	"authority_version" bigint NOT NULL,
	"correction_version" bigint NOT NULL,
	"safety_version" bigint NOT NULL,
	"context_mode_version" bigint NOT NULL,
	"context_segment_id" uuid NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"fence" bigint,
	"worker_id" text,
	"lease_expires_at" timestamp with time zone,
	"claimed_run_started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_runtime_operations_identity_nonempty" CHECK (btrim("private_runtime_operations"."fixture_namespace") <> ''
          and btrim("private_runtime_operations"."operation_key") <> ''
          and btrim("private_runtime_operations"."runtime_revision") <> ''
          and btrim("private_runtime_operations"."policy_revision") <> ''),
	CONSTRAINT "private_runtime_operations_request_digest_shape" CHECK ("private_runtime_operations"."request_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "private_runtime_operations_captured_counters_safe" CHECK ("private_runtime_operations"."epoch" > 0 and "private_runtime_operations"."epoch" <= 9007199254740991
          and "private_runtime_operations"."trigger_seq" > 0 and "private_runtime_operations"."trigger_seq" <= 9007199254740991
          and "private_runtime_operations"."trigger_revision" > 0 and "private_runtime_operations"."trigger_revision" <= 9007199254740991
          and "private_runtime_operations"."trigger_eligibility_revision" > 0 and "private_runtime_operations"."trigger_eligibility_revision" <= 9007199254740991
          and "private_runtime_operations"."read_through_seq" >= "private_runtime_operations"."trigger_seq" and "private_runtime_operations"."read_through_seq" <= 9007199254740991
          and "private_runtime_operations"."membership_revision" > 0 and "private_runtime_operations"."membership_revision" <= 9007199254740991
          and "private_runtime_operations"."eligibility_revision" > 0 and "private_runtime_operations"."eligibility_revision" <= 9007199254740991
          and "private_runtime_operations"."authority_version" > 0 and "private_runtime_operations"."authority_version" <= 9007199254740991
          and "private_runtime_operations"."correction_version" >= 0 and "private_runtime_operations"."correction_version" <= 9007199254740991
          and "private_runtime_operations"."safety_version" >= 0 and "private_runtime_operations"."safety_version" <= 9007199254740991
          and "private_runtime_operations"."context_mode_version" > 0 and "private_runtime_operations"."context_mode_version" <= 9007199254740991),
	CONSTRAINT "private_runtime_operations_state_shape" CHECK ((
          "private_runtime_operations"."state" = 'queued'
          and 
      "private_runtime_operations"."fence" is null
      and "private_runtime_operations"."worker_id" is null
      and "private_runtime_operations"."lease_expires_at" is null
      and "private_runtime_operations"."claimed_run_started_at" is null
        ) or (
          "private_runtime_operations"."state" in ('preparing', 'effect_pending', 'reconciliation_required')
          and 
      "private_runtime_operations"."fence" is not null
      and "private_runtime_operations"."fence" > 0
      and "private_runtime_operations"."worker_id" is not null
      and btrim("private_runtime_operations"."worker_id") <> ''
      and "private_runtime_operations"."lease_expires_at" is not null
      and "private_runtime_operations"."claimed_run_started_at" is not null
        ) or (
          "private_runtime_operations"."state" in ('completed', 'cancelled')
          and (
      "private_runtime_operations"."fence" is null
      and "private_runtime_operations"."worker_id" is null
      and "private_runtime_operations"."lease_expires_at" is null
      and "private_runtime_operations"."claimed_run_started_at" is null or 
      "private_runtime_operations"."fence" is not null
      and "private_runtime_operations"."fence" > 0
      and "private_runtime_operations"."worker_id" is not null
      and btrim("private_runtime_operations"."worker_id") <> ''
      and "private_runtime_operations"."lease_expires_at" is not null
      and "private_runtime_operations"."claimed_run_started_at" is not null)
        )),
	CONSTRAINT "private_runtime_operations_state_value" CHECK ("private_runtime_operations"."state" in ('queued', 'preparing', 'effect_pending', 'reconciliation_required', 'completed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "private_runtime_thread_heads" (
	"fixture_namespace" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"fence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "private_runtime_thread_heads_pk" PRIMARY KEY("fixture_namespace","owner_user_id","thread_id"),
	CONSTRAINT "private_runtime_thread_heads_fence_nonnegative" CHECK ("private_runtime_thread_heads"."fence" >= 0)
);
--> statement-breakpoint
ALTER TABLE "private_runtime_operations" ADD CONSTRAINT "private_runtime_operations_thread_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id") REFERENCES "public"."private_threads"("fixture_namespace","owner_user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_runtime_operations" ADD CONSTRAINT "private_runtime_operations_model_run_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","source_message_id","operation_id") REFERENCES "public"."private_model_runs"("fixture_namespace","owner_user_id","thread_id","source_message_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_runtime_thread_heads" ADD CONSTRAINT "private_runtime_thread_heads_thread_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id") REFERENCES "public"."private_threads"("fixture_namespace","owner_user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_runtime_operations_scope_key_unique" ON "private_runtime_operations" USING btree ("fixture_namespace","owner_user_id","thread_id","operation_key");--> statement-breakpoint
CREATE UNIQUE INDEX "private_runtime_operations_scope_source_unique" ON "private_runtime_operations" USING btree ("fixture_namespace","owner_user_id","thread_id","source_message_id");