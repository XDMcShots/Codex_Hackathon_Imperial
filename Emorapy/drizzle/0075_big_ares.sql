CREATE TABLE "provider_budget_reservations" (
	"reservation_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"state" text NOT NULL,
	"revision" bigint NOT NULL,
	"reserved_input_tokens" bigint NOT NULL,
	"reserved_output_tokens" bigint NOT NULL,
	"reserved_nano_usd" bigint NOT NULL,
	"committed_input_tokens" bigint DEFAULT 0 NOT NULL,
	"committed_output_tokens" bigint DEFAULT 0 NOT NULL,
	"committed_nano_usd" bigint DEFAULT 0 NOT NULL,
	"actual_input_tokens" bigint DEFAULT 0 NOT NULL,
	"actual_output_tokens" bigint DEFAULT 0 NOT NULL,
	"actual_nano_usd" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_budget_reservations_state_check" CHECK ("provider_budget_reservations"."state" in ('denied', 'reserved', 'retained_unknown', 'settled', 'released')),
	CONSTRAINT "provider_budget_reservations_revision_check" CHECK ("provider_budget_reservations"."revision" > 0 and "provider_budget_reservations"."revision" <= 9007199254740991),
	CONSTRAINT "provider_budget_reservations_amount_check" CHECK ("provider_budget_reservations"."reserved_input_tokens" >= 0
        and "provider_budget_reservations"."reserved_output_tokens" >= 0
        and "provider_budget_reservations"."reserved_nano_usd" >= 0
        and "provider_budget_reservations"."committed_input_tokens" >= 0
        and "provider_budget_reservations"."committed_output_tokens" >= 0
        and "provider_budget_reservations"."committed_nano_usd" >= 0
        and "provider_budget_reservations"."actual_input_tokens" >= 0
        and "provider_budget_reservations"."actual_output_tokens" >= 0
        and "provider_budget_reservations"."actual_nano_usd" >= 0
        and "provider_budget_reservations"."committed_input_tokens" <= "provider_budget_reservations"."reserved_input_tokens"
        and "provider_budget_reservations"."committed_output_tokens" <= "provider_budget_reservations"."reserved_output_tokens"
        and "provider_budget_reservations"."committed_nano_usd" <= "provider_budget_reservations"."reserved_nano_usd"
        and "provider_budget_reservations"."actual_input_tokens" <= "provider_budget_reservations"."committed_input_tokens"
        and "provider_budget_reservations"."actual_output_tokens" <= "provider_budget_reservations"."committed_output_tokens"
        and "provider_budget_reservations"."actual_nano_usd" <= "provider_budget_reservations"."committed_nano_usd"),
	CONSTRAINT "provider_budget_reservations_state_shape_check" CHECK (("provider_budget_reservations"."state" = 'denied'
          and "provider_budget_reservations"."reserved_input_tokens" = 0
          and "provider_budget_reservations"."reserved_output_tokens" = 0
          and "provider_budget_reservations"."reserved_nano_usd" = 0)
        or ("provider_budget_reservations"."state" <> 'denied'
          and "provider_budget_reservations"."reserved_nano_usd" > 0))
);
--> statement-breakpoint
CREATE TABLE "provider_exposure_attempts" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"client_request_id" uuid NOT NULL,
	"provider_request_id" text,
	"provider_outcome" text NOT NULL,
	"validation_outcome" text NOT NULL,
	"validation_outcome_code" text,
	"publication_outcome" text NOT NULL,
	"failure_class" text,
	"actual_input_tokens" bigint,
	"actual_output_tokens" bigint,
	"actual_nano_usd" bigint,
	"dispatched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider_terminal_at" timestamp with time zone,
	"validated_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_exposure_attempts_provider_outcome_check" CHECK ("provider_exposure_attempts"."provider_outcome" in ('dispatched', 'completed', 'failed', 'delivery_unknown')),
	CONSTRAINT "provider_exposure_attempts_validation_outcome_check" CHECK ("provider_exposure_attempts"."validation_outcome" in ('pending', 'validated', 'rejected')),
	CONSTRAINT "provider_exposure_attempts_publication_outcome_check" CHECK ("provider_exposure_attempts"."publication_outcome" in ('withheld', 'published')),
	CONSTRAINT "provider_exposure_attempts_provider_shape_check" CHECK (("provider_exposure_attempts"."provider_outcome" = 'dispatched'
          and "provider_exposure_attempts"."provider_request_id" is null
          and "provider_exposure_attempts"."provider_terminal_at" is null
          and "provider_exposure_attempts"."failure_class" is null
          and "provider_exposure_attempts"."actual_input_tokens" is null
          and "provider_exposure_attempts"."actual_output_tokens" is null
          and "provider_exposure_attempts"."actual_nano_usd" is null)
        or ("provider_exposure_attempts"."provider_outcome" = 'completed'
          and "provider_exposure_attempts"."provider_request_id" is not null
          and "provider_exposure_attempts"."provider_terminal_at" is not null
          and "provider_exposure_attempts"."failure_class" is null
          and "provider_exposure_attempts"."actual_input_tokens" is not null
          and "provider_exposure_attempts"."actual_output_tokens" is not null
          and "provider_exposure_attempts"."actual_nano_usd" is not null)
        or ("provider_exposure_attempts"."provider_outcome" = 'failed'
          and "provider_exposure_attempts"."provider_terminal_at" is not null
          and "provider_exposure_attempts"."failure_class" is not null
          and "provider_exposure_attempts"."actual_input_tokens" is null
          and "provider_exposure_attempts"."actual_output_tokens" is null
          and "provider_exposure_attempts"."actual_nano_usd" is null)
        or ("provider_exposure_attempts"."provider_outcome" = 'delivery_unknown'
          and "provider_exposure_attempts"."provider_terminal_at" is not null
          and "provider_exposure_attempts"."failure_class" is not null
          and "provider_exposure_attempts"."actual_input_tokens" is null
          and "provider_exposure_attempts"."actual_output_tokens" is null
          and "provider_exposure_attempts"."actual_nano_usd" is null)),
	CONSTRAINT "provider_exposure_attempts_validation_shape_check" CHECK (("provider_exposure_attempts"."validation_outcome" = 'pending'
          and "provider_exposure_attempts"."validation_outcome_code" is null
          and "provider_exposure_attempts"."validated_at" is null)
        or ("provider_exposure_attempts"."validation_outcome" in ('validated', 'rejected')
          and "provider_exposure_attempts"."validation_outcome_code" is not null
          and "provider_exposure_attempts"."validated_at" is not null)),
	CONSTRAINT "provider_exposure_attempts_publication_shape_check" CHECK (("provider_exposure_attempts"."publication_outcome" = 'withheld' and "provider_exposure_attempts"."published_at" is null)
        or ("provider_exposure_attempts"."publication_outcome" = 'published'
          and "provider_exposure_attempts"."provider_outcome" = 'completed'
          and "provider_exposure_attempts"."validation_outcome" = 'validated'
          and "provider_exposure_attempts"."published_at" is not null)),
	CONSTRAINT "provider_exposure_attempts_usage_check" CHECK (("provider_exposure_attempts"."actual_input_tokens" is null
          and "provider_exposure_attempts"."actual_output_tokens" is null
          and "provider_exposure_attempts"."actual_nano_usd" is null)
        or ("provider_exposure_attempts"."actual_input_tokens" >= 0
          and "provider_exposure_attempts"."actual_output_tokens" >= 0
          and "provider_exposure_attempts"."actual_nano_usd" >= 0))
);
--> statement-breakpoint
CREATE TABLE "provider_operation_branches" (
	"branch_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"graph_id" uuid NOT NULL,
	"branch_group_key" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"selected_node_id" uuid,
	"version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_operation_branches_state_check" CHECK ("provider_operation_branches"."state" in ('pending', 'primary_selected', 'fallback_selected', 'terminated')),
	CONSTRAINT "provider_operation_branches_shape_check" CHECK (("provider_operation_branches"."state" = 'pending' and "provider_operation_branches"."selected_node_id" is null)
        or ("provider_operation_branches"."state" in ('primary_selected', 'fallback_selected') and "provider_operation_branches"."selected_node_id" is not null)
        or ("provider_operation_branches"."state" = 'terminated' and "provider_operation_branches"."selected_node_id" is null)),
	CONSTRAINT "provider_operation_branches_version_check" CHECK ("provider_operation_branches"."version" > 0 and "provider_operation_branches"."version" <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "provider_operation_graphs" (
	"graph_id" uuid PRIMARY KEY NOT NULL,
	"operation_id" uuid NOT NULL,
	"task_id" text NOT NULL,
	"input_profile_id" text NOT NULL,
	"scope_key_digest" text NOT NULL,
	"authorization_state" text NOT NULL,
	"authorization_revision" bigint NOT NULL,
	"authorization_decision_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_operation_graphs_authorization_state_check" CHECK ("provider_operation_graphs"."authorization_state" in ('authorized', 'denied', 'revoked')),
	CONSTRAINT "provider_operation_graphs_revision_check" CHECK ("provider_operation_graphs"."authorization_revision" > 0 and "provider_operation_graphs"."authorization_revision" <= 9007199254740991),
	CONSTRAINT "provider_operation_graphs_digest_check" CHECK ("provider_operation_graphs"."scope_key_digest" ~ '^[a-f0-9]{64}$'
        and "provider_operation_graphs"."authorization_decision_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "provider_operation_nodes" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"graph_id" uuid NOT NULL,
	"logical_node_key" text NOT NULL,
	"endpoint_class" text NOT NULL,
	"purpose" text NOT NULL,
	"projection_hash" text NOT NULL,
	"worst_case_input_tokens" bigint NOT NULL,
	"worst_case_output_tokens" bigint NOT NULL,
	"worst_case_nano_usd" bigint NOT NULL,
	"predecessor_node_id" uuid,
	"allowed_predecessor_outcome" text,
	"branch_group_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_operation_nodes_scope_key" UNIQUE("fixture_namespace", "graph_id", "node_id"),
	CONSTRAINT "provider_operation_nodes_endpoint_check" CHECK ("provider_operation_nodes"."endpoint_class" in ('responses', 'input_tokens', 'compact', 'files_create', 'batches_create')),
	CONSTRAINT "provider_operation_nodes_purpose_check" CHECK ("provider_operation_nodes"."purpose" in ('generation', 'admission_count', 'compaction', 'file_upload', 'batch_create')),
	CONSTRAINT "provider_operation_nodes_projection_hash_check" CHECK ("provider_operation_nodes"."projection_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "provider_operation_nodes_budget_check" CHECK ("provider_operation_nodes"."worst_case_input_tokens" >= 0
        and "provider_operation_nodes"."worst_case_output_tokens" >= 0
        and "provider_operation_nodes"."worst_case_nano_usd" > 0
        and "provider_operation_nodes"."worst_case_input_tokens" <= 9007199254740991
        and "provider_operation_nodes"."worst_case_output_tokens" <= 9007199254740991
        and "provider_operation_nodes"."worst_case_nano_usd" <= 9007199254740991),
	CONSTRAINT "provider_operation_nodes_predecessor_shape_check" CHECK (("provider_operation_nodes"."predecessor_node_id" is null and "provider_operation_nodes"."allowed_predecessor_outcome" is null)
        or ("provider_operation_nodes"."predecessor_node_id" is not null and "provider_operation_nodes"."allowed_predecessor_outcome" in ('validated', 'validated_fit', 'validated_over_limit')))
);
--> statement-breakpoint
ALTER TABLE "provider_budget_reservations" ADD CONSTRAINT "provider_budget_reservations_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_node_id_provider_operation_nodes_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."provider_operation_nodes"("node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_branches" ADD CONSTRAINT "provider_operation_branches_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_branches" ADD CONSTRAINT "provider_operation_branches_selected_node_fk" FOREIGN KEY ("fixture_namespace","graph_id","selected_node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" ADD CONSTRAINT "provider_operation_nodes_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_operation_nodes" ADD CONSTRAINT "provider_operation_nodes_predecessor_fk" FOREIGN KEY ("fixture_namespace","graph_id","predecessor_node_id") REFERENCES "public"."provider_operation_nodes"("fixture_namespace","graph_id","node_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_budget_reservations_graph_unique" ON "provider_budget_reservations" USING btree ("fixture_namespace","graph_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_exposure_attempts_node_unique" ON "provider_exposure_attempts" USING btree ("fixture_namespace","graph_id","node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_exposure_attempts_client_request_unique" ON "provider_exposure_attempts" USING btree ("client_request_id");--> statement-breakpoint
CREATE INDEX "provider_exposure_attempts_graph_dispatched_idx" ON "provider_exposure_attempts" USING btree ("fixture_namespace","graph_id","dispatched_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_branches_group_unique" ON "provider_operation_branches" USING btree ("fixture_namespace","graph_id","branch_group_key");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_graphs_operation_unique" ON "provider_operation_graphs" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_graphs_scope_unique" ON "provider_operation_graphs" USING btree ("fixture_namespace","graph_id");--> statement-breakpoint
CREATE INDEX "provider_operation_graphs_task_created_idx" ON "provider_operation_graphs" USING btree ("fixture_namespace","task_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_nodes_logical_unique" ON "provider_operation_nodes" USING btree ("fixture_namespace","graph_id","logical_node_key");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_nodes_scope_unique" ON "provider_operation_nodes" USING btree ("fixture_namespace","graph_id","node_id");
