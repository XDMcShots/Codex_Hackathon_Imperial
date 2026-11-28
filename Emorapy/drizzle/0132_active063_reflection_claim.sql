CREATE TABLE "private_reflection_claims" (
	"id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"source_message_id" uuid NOT NULL,
	"task_id" text NOT NULL,
	"source_version" bigint NOT NULL,
	"future_use_version" bigint NOT NULL,
	"source_trigger_ordinal" bigint NOT NULL,
	"thread_version" bigint NOT NULL,
	"context_segment_id" uuid NOT NULL,
	"continuity_epoch" bigint NOT NULL,
	"context_mode" "private_context_mode" NOT NULL,
	"context_mode_version" bigint NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"final_run_id" uuid,
	"final_run_status" "private_model_run_status",
	CONSTRAINT "private_reflection_claim_task_check" CHECK ("private_reflection_claims"."task_id" = 'AI-PRI-REFLECT-001'),
	CONSTRAINT "private_reflection_claim_versions_check" CHECK ("private_reflection_claims"."source_version" between 1 and 9007199254740991 and "private_reflection_claims"."future_use_version" between 1 and 9007199254740991 and "private_reflection_claims"."source_trigger_ordinal" between 1 and 9007199254740991 and "private_reflection_claims"."thread_version" between 1 and 9007199254740991 and "private_reflection_claims"."continuity_epoch" between 1 and 9007199254740991 and "private_reflection_claims"."context_mode_version" between 1 and 9007199254740991),
	CONSTRAINT "private_reflection_claim_deadline_check" CHECK ("private_reflection_claims"."deadline_at" > "private_reflection_claims"."started_at"),
	CONSTRAINT "private_reflection_claim_state_check" CHECK (("private_reflection_claims"."status" in ('started', 'delivery_unknown') and "private_reflection_claims"."final_run_id" is null and "private_reflection_claims"."final_run_status" is null) or ("private_reflection_claims"."status" = 'validated' and "private_reflection_claims"."final_run_id" is not null and "private_reflection_claims"."final_run_id" = "private_reflection_claims"."id" and "private_reflection_claims"."final_run_status" is not null and "private_reflection_claims"."final_run_status" = 'validated') or ("private_reflection_claims"."status" = 'known_failure' and "private_reflection_claims"."final_run_id" is not null and "private_reflection_claims"."final_run_id" = "private_reflection_claims"."id" and "private_reflection_claims"."final_run_status" is not null and "private_reflection_claims"."final_run_status" = 'withheld'))
);
--> statement-breakpoint
CREATE TABLE "private_reflection_key_bindings" (
	"fixture_namespace" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"command_type" text NOT NULL,
	"original_key" text NOT NULL,
	"source_message_id" uuid NOT NULL,
	"task_id" text NOT NULL,
	"claim_id" uuid NOT NULL,
	CONSTRAINT "private_reflection_binding_key_pk" PRIMARY KEY("fixture_namespace","owner_user_id","thread_id","command_type","original_key"),
	CONSTRAINT "private_reflection_binding_command_check" CHECK ("private_reflection_key_bindings"."command_type" = 'private_reflection.run' and "private_reflection_key_bindings"."task_id" = 'AI-PRI-REFLECT-001'),
	CONSTRAINT "private_reflection_binding_key_check" CHECK ("private_reflection_key_bindings"."original_key" ~ '^[A-Za-z0-9_-]{8,128}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "private_reflection_claim_scope_unique" ON "private_reflection_claims" USING btree ("fixture_namespace","owner_user_id","thread_id","source_message_id","task_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "private_reflection_source_barrier_unique" ON "private_reflection_claims" USING btree ("fixture_namespace","owner_user_id","thread_id","source_message_id","task_id") WHERE "private_reflection_claims"."status" in ('started', 'delivery_unknown', 'validated');
--> statement-breakpoint
CREATE UNIQUE INDEX "private_messages_reflection_source_scope_unique" ON "private_messages" USING btree ("fixture_namespace","owner_user_id","thread_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "private_runs_reflection_final_scope_unique" ON "private_model_runs" USING btree ("fixture_namespace","owner_user_id","thread_id","source_message_id","task_id","id","status");
--> statement-breakpoint
ALTER TABLE "private_reflection_claims" ADD CONSTRAINT "private_reflection_claim_thread_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id") REFERENCES "public"."private_threads"("fixture_namespace","owner_user_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "private_reflection_claims" ADD CONSTRAINT "private_reflection_claim_source_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","source_message_id") REFERENCES "public"."private_messages"("fixture_namespace","owner_user_id","thread_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "private_reflection_claims" ADD CONSTRAINT "private_reflection_claim_segment_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","context_segment_id") REFERENCES "public"."private_context_segments"("fixture_namespace","owner_user_id","thread_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "private_reflection_claims" ADD CONSTRAINT "private_reflection_claim_final_run_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","source_message_id","task_id","final_run_id","final_run_status") REFERENCES "public"."private_model_runs"("fixture_namespace","owner_user_id","thread_id","source_message_id","task_id","id","status") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "private_reflection_key_bindings" ADD CONSTRAINT "private_reflection_binding_claim_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","source_message_id","task_id","claim_id") REFERENCES "public"."private_reflection_claims"("fixture_namespace","owner_user_id","thread_id","source_message_id","task_id","id") ON DELETE restrict ON UPDATE no action;
