CREATE TABLE "provider_runtime_graph_bindings" (
	"fixture_namespace" text NOT NULL,
	"graph_id" uuid NOT NULL,
	"registration_digest" text NOT NULL,
	"runtime_revision" text NOT NULL,
	"run_policy" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_runtime_graph_bindings_pk" PRIMARY KEY("fixture_namespace","graph_id"),
	CONSTRAINT "provider_runtime_graph_bindings_identity_check" CHECK (length("provider_runtime_graph_bindings"."fixture_namespace") between 1 and 128
        and length("provider_runtime_graph_bindings"."runtime_revision") > 0
        and "provider_runtime_graph_bindings"."registration_digest" ~ '^[a-f0-9]{64}$'
        and jsonb_typeof("provider_runtime_graph_bindings"."run_policy") = 'object'
        and coalesce("provider_runtime_graph_bindings"."run_policy" ->> 'schemaVersion' = 'ecr_runtime_run_policy/1', false))
);
--> statement-breakpoint
CREATE TABLE "provider_runtime_node_bindings" (
	"fixture_namespace" text NOT NULL,
	"graph_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"ordinal" bigint NOT NULL,
	"snapshot_id" text NOT NULL,
	"purpose" text NOT NULL,
	"profile" jsonb NOT NULL,
	"request_binding" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_runtime_node_bindings_pk" PRIMARY KEY("fixture_namespace","graph_id","node_id"),
	CONSTRAINT "provider_runtime_node_bindings_identity_check" CHECK (length("provider_runtime_node_bindings"."fixture_namespace") between 1 and 128
        and "provider_runtime_node_bindings"."ordinal" > 0 and "provider_runtime_node_bindings"."ordinal" <= 9007199254740991
        and length("provider_runtime_node_bindings"."snapshot_id") > 0
        and "provider_runtime_node_bindings"."purpose" in ('reply', 'tool_continuation', 'compaction', 'case_maintenance')
        and jsonb_typeof("provider_runtime_node_bindings"."profile") = 'object'
        and jsonb_typeof("provider_runtime_node_bindings"."profile" -> 'profile') = 'object'
        and coalesce("provider_runtime_node_bindings"."profile" -> 'profile' ->> 'schemaVersion' = 'ecr_provider_profile/1', false)
        and jsonb_typeof("provider_runtime_node_bindings"."request_binding") = 'object'
        and coalesce("provider_runtime_node_bindings"."request_binding" ->> 'schemaVersion' = 'ecr_provider_request_binding/1', false))
);
--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" DROP CONSTRAINT "provider_operation_graphs_task_check";--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" DROP CONSTRAINT "provider_operation_graphs_profile_check";--> statement-breakpoint
ALTER TABLE "provider_runtime_graph_bindings" ADD CONSTRAINT "provider_runtime_graph_bindings_graph_fk" FOREIGN KEY ("fixture_namespace","graph_id") REFERENCES "public"."provider_operation_graphs"("fixture_namespace","graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_runtime_node_bindings" ADD CONSTRAINT "provider_runtime_node_bindings_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_runtime_node_bindings_ordinal_unique" ON "provider_runtime_node_bindings" USING btree ("fixture_namespace","graph_id","ordinal");--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" ADD CONSTRAINT "provider_operation_graphs_runtime_pair_check" CHECK (("provider_operation_graphs"."task_id" = 'AI-CHAT-RUNTIME-001' and "provider_operation_graphs"."input_profile_id" = 'conversation_runtime_v1')
        or ("provider_operation_graphs"."task_id" <> 'AI-CHAT-RUNTIME-001' and "provider_operation_graphs"."input_profile_id" <> 'conversation_runtime_v1'));--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" ADD CONSTRAINT "provider_operation_graphs_task_check" CHECK ("provider_operation_graphs"."task_id" in ('AI-PRI-CONVERSE-001', 'AI-PRI-REFLECT-001', 'AI-PRI-CAPSULE-001', 'AI-SHR-FRAME-001', 'AI-SHR-INTERVENE-001', 'AI-SHR-CONVERSE-001', 'AI-SHR-AGREEMENT-001', 'AI-SHR-ACTIVITY-001', 'AI-PRI-LEARNING-001', 'AI-PRI-MEMORY-001', 'AI-CHAT-RUNTIME-001'));--> statement-breakpoint
ALTER TABLE "provider_operation_graphs" ADD CONSTRAINT "provider_operation_graphs_profile_check" CHECK ("provider_operation_graphs"."input_profile_id" in ('private_conversation_v3', 'private_thread_reflection_v1', 'structured_case_reflection_v1', 'private_capsule_selected_v1', 'shared_frame_exact_v1', 'shared_guide_selected_message_v2', 'shared_guide_boundary_v2', 'shared_intervention_direct_frame_v2', 'shared_direct_mention_v2', 'shared_agreement_exact_v1', 'shared_activity_registry_only', 'private_learning_exact_v1', 'private_living_memory_checkpoint_v1', 'conversation_runtime_v1'));
--> statement-breakpoint
CREATE TRIGGER provider_runtime_graph_bindings_immutable
BEFORE UPDATE OR DELETE ON provider_runtime_graph_bindings
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE TRIGGER provider_runtime_node_bindings_immutable
BEFORE UPDATE OR DELETE ON provider_runtime_node_bindings
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
