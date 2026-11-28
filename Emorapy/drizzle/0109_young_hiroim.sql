CREATE TABLE "living_memory_learning_candidates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"statement" text NOT NULL,
	"evidence_kind" text NOT NULL,
	"subject_kind" text NOT NULL,
	"memory_class" "living_memory_class" NOT NULL,
	"sensitivity" "living_memory_sensitivity" NOT NULL,
	"stability" text NOT NULL,
	"conflict_status" text NOT NULL,
	"confidence_band" text NOT NULL,
	"source_ids" jsonb NOT NULL,
	"source_diversity" integer NOT NULL,
	"decision" text NOT NULL,
	"decision_reason" text NOT NULL,
	"resulting_item_id" uuid,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_learning_candidates_shape" CHECK ("living_memory_learning_candidates"."ordinal" between 0 and 3
        and char_length("living_memory_learning_candidates"."statement") between 1 and 1500
        and "living_memory_learning_candidates"."evidence_kind" in ('exact_owner_statement', 'inferred_pattern')
        and "living_memory_learning_candidates"."subject_kind" in ('owner_self', 'partner_attributed', 'relationship_dynamic')
        and "living_memory_learning_candidates"."stability" in ('stable', 'temporary', 'uncertain')
        and "living_memory_learning_candidates"."conflict_status" in ('none', 'possible', 'known')
        and "living_memory_learning_candidates"."confidence_band" in ('low', 'medium', 'high')
        and "living_memory_learning_candidates"."source_diversity" between 1 and 8
        and "living_memory_learning_candidates"."decision" in ('auto_active', 'provisional', 'rejected')
        and "living_memory_learning_candidates"."decision_reason" in ('exact_low_risk', 'owner_review_required', 'existing_class_requires_review', 'partner_or_relationship_directed', 'known_conflict', 'sensitive_candidate', 'unsupported_evidence_shape', 'duplicate_candidate', 'already_recorded')
        and "living_memory_learning_candidates"."content_hash" ~ '^[a-f0-9]{64}$'
        and (("living_memory_learning_candidates"."decision" = 'rejected' and "living_memory_learning_candidates"."resulting_item_id" is null)
          or ("living_memory_learning_candidates"."decision" in ('auto_active', 'provisional') and "living_memory_learning_candidates"."resulting_item_id" is not null)))
);
--> statement-breakpoint
CREATE TABLE "living_memory_learning_run_results" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"checkpoint_source_message_id" uuid NOT NULL,
	"extraction_policy_version" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"output_hash" text NOT NULL,
	"candidate_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_learning_run_results_shape" CHECK ("living_memory_learning_run_results"."extraction_policy_version" = 'living_memory_extraction.v1'
        and "living_memory_learning_run_results"."request_fingerprint" ~ '^[a-f0-9]{64}$'
        and "living_memory_learning_run_results"."output_hash" ~ '^[a-f0-9]{64}$'
        and "living_memory_learning_run_results"."candidate_count" between 0 and 4)
);
--> statement-breakpoint
ALTER TABLE "model_execution_receipts" DROP CONSTRAINT "model_execution_receipts_task_check";--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" DROP CONSTRAINT "provider_operation_graphs_task_check";--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" DROP CONSTRAINT "provider_operation_graphs_profile_check";--> statement-breakpoint
ALTER TABLE "living_memory_learning_candidates" ADD CONSTRAINT "living_memory_learning_candidates_run_id_living_memory_learning_run_results_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."living_memory_learning_run_results"("run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_learning_candidates" ADD CONSTRAINT "living_memory_learning_candidates_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_learning_candidates" ADD CONSTRAINT "living_memory_learning_candidates_resulting_item_id_living_memory_items_id_fk" FOREIGN KEY ("resulting_item_id") REFERENCES "public"."living_memory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_learning_run_results" ADD CONSTRAINT "living_memory_learning_run_results_run_id_private_model_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."private_model_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_learning_run_results" ADD CONSTRAINT "living_memory_learning_run_results_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_learning_run_results" ADD CONSTRAINT "living_memory_learning_run_results_checkpoint_source_message_id_private_messages_id_fk" FOREIGN KEY ("checkpoint_source_message_id") REFERENCES "public"."private_messages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_learning_run_results" ADD CONSTRAINT "living_memory_learning_results_exact_run_fk" FOREIGN KEY ("fixture_namespace","run_id","owner_user_id") REFERENCES "public"."private_model_runs"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_learning_candidates_run_ordinal_unique" ON "living_memory_learning_candidates" USING btree ("run_id","ordinal");--> statement-breakpoint
CREATE INDEX "living_memory_learning_candidates_owner_run_idx" ON "living_memory_learning_candidates" USING btree ("fixture_namespace","owner_user_id","run_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "private_model_runs_living_memory_learning_key_unique" ON "private_model_runs" USING btree ("fixture_namespace","owner_user_id","idempotency_key") WHERE "private_model_runs"."task_id" = 'AI-PRI-MEMORY-001';--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD CONSTRAINT "model_execution_receipts_task_check" CHECK ("model_execution_receipts"."task_id" in ('AI-PRI-REFLECT-001', 'AI-PRI-CONVERSE-001', 'AI-PRI-CAPSULE-001', 'AI-SHR-FRAME-001', 'AI-SHR-CONVERSE-001', 'AI-SHR-INTERVENE-001', 'AI-SHR-AGREEMENT-001', 'AI-SHR-ACTIVITY-001', 'AI-PRI-LEARNING-001', 'AI-PRI-MEMORY-001'));--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" ADD CONSTRAINT "provider_operation_graphs_task_check" CHECK ("provider_operation_graphs"."task_id" in ('AI-PRI-CONVERSE-001', 'AI-PRI-REFLECT-001', 'AI-PRI-CAPSULE-001', 'AI-SHR-FRAME-001', 'AI-SHR-INTERVENE-001', 'AI-SHR-CONVERSE-001', 'AI-SHR-AGREEMENT-001', 'AI-SHR-ACTIVITY-001', 'AI-PRI-LEARNING-001', 'AI-PRI-MEMORY-001'));--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" ADD CONSTRAINT "provider_operation_graphs_profile_check" CHECK ("provider_operation_graphs"."input_profile_id" in ('private_conversation_v3', 'private_thread_reflection_v1', 'structured_case_reflection_v1', 'private_capsule_selected_v1', 'shared_frame_exact_v1', 'shared_guide_selected_message_v2', 'shared_guide_boundary_v2', 'shared_intervention_direct_frame_v2', 'shared_direct_mention_v2', 'shared_agreement_exact_v1', 'shared_activity_registry_only', 'private_learning_exact_v1', 'private_living_memory_checkpoint_v1'));