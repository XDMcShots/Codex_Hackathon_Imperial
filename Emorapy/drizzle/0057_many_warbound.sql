CREATE TYPE "public"."personal_context_decision_value" AS ENUM('create', 'correct', 'withdraw', 'reactivate');--> statement-breakpoint
CREATE TYPE "public"."personal_context_item_status" AS ENUM('active', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."personal_context_preference_kind" AS ENUM('response_length', 'directness', 'pacing', 'question_style', 'support_mode');--> statement-breakpoint
CREATE TYPE "public"."personal_context_preference_value" AS ENUM('concise', 'balanced', 'detailed', 'gentle', 'direct', 'one_step_at_a_time', 'standard', 'space_before_suggestions', 'exploratory', 'practical', 'mixed', 'listen_first', 'clarify_first', 'options_first');--> statement-breakpoint
CREATE TYPE "public"."personal_context_version_operation" AS ENUM('create', 'correct', 'reactivate');--> statement-breakpoint
CREATE TABLE "personal_context_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"item_version" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"decision" "personal_context_decision_value" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "personal_context_decisions_version_positive" CHECK ("personal_context_decisions"."item_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "personal_context_item_versions" (
	"item_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"kind" "personal_context_preference_kind" NOT NULL,
	"normalized_value" "personal_context_preference_value" NOT NULL,
	"owner_facing_label" text NOT NULL,
	"effect" text NOT NULL,
	"context_class" text NOT NULL,
	"sensitivity" text NOT NULL,
	"purpose" text NOT NULL,
	"taxonomy_policy_version" text NOT NULL,
	"delivery_policy_version" text NOT NULL,
	"content_hash" text NOT NULL,
	"operation" "personal_context_version_operation" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "personal_context_item_versions_item_id_version_pk" PRIMARY KEY("item_id","version"),
	CONSTRAINT "personal_context_versions_shape" CHECK ("personal_context_item_versions"."version" > 0
        and (
          ("personal_context_item_versions"."version" = 1 and "personal_context_item_versions"."operation" = 'create')
          or ("personal_context_item_versions"."version" > 1 and "personal_context_item_versions"."operation" in ('correct', 'reactivate'))
        )
        and (
          ("personal_context_item_versions"."kind" = 'response_length' and "personal_context_item_versions"."normalized_value" in ('concise', 'balanced', 'detailed'))
          or ("personal_context_item_versions"."kind" = 'directness' and "personal_context_item_versions"."normalized_value" in ('gentle', 'balanced', 'direct'))
          or ("personal_context_item_versions"."kind" = 'pacing' and "personal_context_item_versions"."normalized_value" in ('one_step_at_a_time', 'standard', 'space_before_suggestions'))
          or ("personal_context_item_versions"."kind" = 'question_style' and "personal_context_item_versions"."normalized_value" in ('exploratory', 'practical', 'mixed'))
          or ("personal_context_item_versions"."kind" = 'support_mode' and "personal_context_item_versions"."normalized_value" in ('listen_first', 'clarify_first', 'options_first'))
        )
        and char_length("personal_context_item_versions"."owner_facing_label") between 1 and 120
        and char_length("personal_context_item_versions"."effect") between 1 and 500
        and "personal_context_item_versions"."context_class" = 'delivery_preference'
        and "personal_context_item_versions"."sensitivity" = 'low'
        and "personal_context_item_versions"."purpose" = 'private_companion_response_presentation'
        and "personal_context_item_versions"."taxonomy_policy_version" = 'personal_context_taxonomy_v1'
        and "personal_context_item_versions"."delivery_policy_version" = 'personal_context_delivery_v1'
        and "personal_context_item_versions"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "personal_context_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"kind" "personal_context_preference_kind" NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"current_status" "personal_context_item_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "personal_context_items_lifecycle_shape" CHECK ("personal_context_items"."current_version" > 0
        and (
          ("personal_context_items"."current_status" = 'active' and "personal_context_items"."withdrawn_at" is null)
          or ("personal_context_items"."current_status" = 'withdrawn' and "personal_context_items"."withdrawn_at" is not null)
        ))
);
--> statement-breakpoint
CREATE TABLE "personal_context_model_dependencies" (
	"run_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"item_version" bigint NOT NULL,
	"purpose" text NOT NULL,
	"policy_version" text NOT NULL,
	"ordinal" integer NOT NULL,
	"content_hash" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "personal_context_model_dependencies_run_id_item_id_pk" PRIMARY KEY("run_id","item_id"),
	CONSTRAINT "personal_context_dependencies_shape" CHECK ("personal_context_model_dependencies"."item_version" > 0
        and "personal_context_model_dependencies"."ordinal" between 0 and 4
        and "personal_context_model_dependencies"."purpose" = 'private_companion_response_presentation'
        and "personal_context_model_dependencies"."policy_version" = 'personal_context_delivery_v1'
        and "personal_context_model_dependencies"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "personal_context_versions_namespace_exact_owner_unique" ON "personal_context_item_versions" USING btree ("fixture_namespace","item_id","version","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_context_items_namespace_id_owner_unique" ON "personal_context_items" USING btree ("fixture_namespace","id","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_model_runs_namespace_id_owner_unique" ON "private_model_runs" USING btree ("fixture_namespace","id","owner_user_id");--> statement-breakpoint
ALTER TABLE "personal_context_decisions" ADD CONSTRAINT "personal_context_decisions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_context_decisions" ADD CONSTRAINT "personal_context_decisions_exact_owner_version_fk" FOREIGN KEY ("fixture_namespace","item_id","item_version","actor_user_id") REFERENCES "public"."personal_context_item_versions"("fixture_namespace","item_id","version","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_context_item_versions" ADD CONSTRAINT "personal_context_item_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_context_item_versions" ADD CONSTRAINT "personal_context_versions_item_owner_namespace_fk" FOREIGN KEY ("fixture_namespace","item_id","owner_user_id") REFERENCES "public"."personal_context_items"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_context_items" ADD CONSTRAINT "personal_context_items_owner_namespace_fk" FOREIGN KEY ("fixture_namespace","owner_user_id") REFERENCES "public"."users"("fixture_namespace","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_context_model_dependencies" ADD CONSTRAINT "personal_context_dependencies_run_owner_namespace_fk" FOREIGN KEY ("fixture_namespace","run_id","owner_user_id") REFERENCES "public"."private_model_runs"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_context_model_dependencies" ADD CONSTRAINT "personal_context_dependencies_exact_owner_version_fk" FOREIGN KEY ("fixture_namespace","item_id","item_version","owner_user_id") REFERENCES "public"."personal_context_item_versions"("fixture_namespace","item_id","version","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "personal_context_decisions_operation_unique" ON "personal_context_decisions" USING btree ("operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_context_decisions_exact_value_unique" ON "personal_context_decisions" USING btree ("fixture_namespace","item_id","item_version","decision");--> statement-breakpoint
CREATE INDEX "personal_context_decisions_owner_created_idx" ON "personal_context_decisions" USING btree ("fixture_namespace","actor_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_context_versions_operation_unique" ON "personal_context_item_versions" USING btree ("operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_context_items_owner_kind_unique" ON "personal_context_items" USING btree ("fixture_namespace","owner_user_id","kind");--> statement-breakpoint
CREATE INDEX "personal_context_items_owner_status_idx" ON "personal_context_items" USING btree ("fixture_namespace","owner_user_id","current_status");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_context_dependencies_run_ordinal_unique" ON "personal_context_model_dependencies" USING btree ("run_id","ordinal");--> statement-breakpoint
