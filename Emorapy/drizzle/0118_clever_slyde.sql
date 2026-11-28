CREATE TYPE "public"."living_memory_envelope_generation_attempt_state" AS ENUM('reserved', 'dispatch_authorized', 'dispatched', 'completed', 'failed_before_dispatch', 'delivery_unknown');--> statement-breakpoint
CREATE TYPE "public"."living_memory_envelope_generation_lane_role" AS ENUM('participant_support_input', 'relationship_support_input');--> statement-breakpoint
CREATE TYPE "public"."living_memory_envelope_generation_lane_state" AS ENUM('pending', 'neutral_complete', 'generated_complete', 'terminal_failed', 'delivery_unknown');--> statement-breakpoint
CREATE TYPE "public"."living_memory_envelope_generation_set_state" AS ENUM('preparing', 'complete_unpublished', 'terminal_failed', 'delivery_unknown');--> statement-breakpoint
CREATE TYPE "public"."living_memory_envelope_generation_terminal_reason" AS ENUM('advisor_unavailable', 'invalid_output', 'authority_stale', 'dependency_stale', 'deadline_exceeded', 'delivery_unknown');--> statement-breakpoint
CREATE TABLE "living_memory_envelope_generation_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"generation_set_id" uuid NOT NULL,
	"lane_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"task_id" text NOT NULL,
	"advisor_contract_version" text NOT NULL,
	"request_digest" text NOT NULL,
	"state" "living_memory_envelope_generation_attempt_state" DEFAULT 'reserved' NOT NULL,
	"client_request_id_digest" text,
	"output_hash" text,
	"terminal_reason" "living_memory_envelope_generation_terminal_reason",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_envelope_attempts_shape" CHECK ("living_memory_envelope_generation_attempts"."ordinal" > 0
        and "living_memory_envelope_generation_attempts"."task_id" in ('participant_support_envelope_advisor', 'relationship_support_envelope_advisor')
        and "living_memory_envelope_generation_attempts"."advisor_contract_version" = 'living_memory_support_envelope_advisor.v1'
        and "living_memory_envelope_generation_attempts"."request_digest" ~ '^[a-f0-9]{64}$'
        and ("living_memory_envelope_generation_attempts"."client_request_id_digest" is null or "living_memory_envelope_generation_attempts"."client_request_id_digest" ~ '^[a-f0-9]{64}$')
        and ("living_memory_envelope_generation_attempts"."output_hash" is null or "living_memory_envelope_generation_attempts"."output_hash" ~ '^[a-f0-9]{64}$')
        and (
          ("living_memory_envelope_generation_attempts"."state" in ('reserved', 'dispatch_authorized')
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is null
            and "living_memory_envelope_generation_attempts"."output_hash" is null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is null
            and "living_memory_envelope_generation_attempts"."completed_at" is null)
          or ("living_memory_envelope_generation_attempts"."state" = 'dispatched'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is not null
            and "living_memory_envelope_generation_attempts"."output_hash" is null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is not null
            and "living_memory_envelope_generation_attempts"."completed_at" is null)
          or ("living_memory_envelope_generation_attempts"."state" = 'completed'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is not null
            and "living_memory_envelope_generation_attempts"."output_hash" is not null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is not null
            and "living_memory_envelope_generation_attempts"."completed_at" is not null)
          or ("living_memory_envelope_generation_attempts"."state" = 'failed_before_dispatch'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is null
            and "living_memory_envelope_generation_attempts"."output_hash" is null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is not null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is null
            and "living_memory_envelope_generation_attempts"."completed_at" is not null)
          or ("living_memory_envelope_generation_attempts"."state" = 'delivery_unknown'
            and "living_memory_envelope_generation_attempts"."client_request_id_digest" is not null
            and "living_memory_envelope_generation_attempts"."output_hash" is null
            and "living_memory_envelope_generation_attempts"."terminal_reason" is not null
            and "living_memory_envelope_generation_attempts"."dispatched_at" is not null
            and "living_memory_envelope_generation_attempts"."completed_at" is not null)
        ))
);
--> statement-breakpoint
CREATE TABLE "living_memory_envelope_generation_dependencies" (
	"lane_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"source_id" uuid NOT NULL,
	"source_version" bigint NOT NULL,
	"source_content_hash" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_envelope_generation_dependencies_lane_id_ordinal_pk" PRIMARY KEY("lane_id","ordinal"),
	CONSTRAINT "living_memory_envelope_dependencies_shape" CHECK ("living_memory_envelope_generation_dependencies"."ordinal" between 0 and 7
        and "living_memory_envelope_generation_dependencies"."source_version" > 0
        and "living_memory_envelope_generation_dependencies"."source_content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "living_memory_envelope_generation_envelopes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"generation_set_id" uuid NOT NULL,
	"lane_id" uuid NOT NULL,
	"policy_version" text NOT NULL,
	"role" text NOT NULL,
	"pacing" text NOT NULL,
	"acknowledgement_order" text NOT NULL,
	"question_load" text NOT NULL,
	"resolution_pressure" text NOT NULL,
	"wording_directness" text NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_envelope_generation_envelopes_shape" CHECK ("living_memory_envelope_generation_envelopes"."policy_version" = 'living_memory_support_envelope.v1'
        and "living_memory_envelope_generation_envelopes"."role" = 'non_evidence_support_envelope'
        and "living_memory_envelope_generation_envelopes"."pacing" in ('standard', 'one_step')
        and "living_memory_envelope_generation_envelopes"."acknowledgement_order" in ('standard', 'impact_before_explanation')
        and "living_memory_envelope_generation_envelopes"."question_load" in ('standard', 'at_most_one')
        and "living_memory_envelope_generation_envelopes"."resolution_pressure" in ('standard', 'no_immediate_resolution')
        and "living_memory_envelope_generation_envelopes"."wording_directness" in ('balanced', 'gentle')
        and "living_memory_envelope_generation_envelopes"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "living_memory_envelope_generation_lanes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"generation_set_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"role" "living_memory_envelope_generation_lane_role" NOT NULL,
	"owner_user_id" uuid,
	"projection_id" uuid NOT NULL,
	"projection_version" bigint NOT NULL,
	"projection_content_hash" text NOT NULL,
	"input_digest" text NOT NULL,
	"eligible_entry_count" integer NOT NULL,
	"selected_entry_count" integer NOT NULL,
	"omitted_by_budget_count" integer NOT NULL,
	"selected_characters" integer NOT NULL,
	"valid_through" timestamp with time zone,
	"state" "living_memory_envelope_generation_lane_state" NOT NULL,
	"terminal_reason" "living_memory_envelope_generation_terminal_reason",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_envelope_lanes_shape" CHECK ("living_memory_envelope_generation_lanes"."ordinal" between 0 and 2
        and "living_memory_envelope_generation_lanes"."projection_version" > 0
        and "living_memory_envelope_generation_lanes"."projection_content_hash" ~ '^[a-f0-9]{64}$'
        and "living_memory_envelope_generation_lanes"."input_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_envelope_generation_lanes"."eligible_entry_count" between 0 and 256
        and "living_memory_envelope_generation_lanes"."selected_entry_count" between 0 and 8
        and "living_memory_envelope_generation_lanes"."omitted_by_budget_count" = "living_memory_envelope_generation_lanes"."eligible_entry_count" - "living_memory_envelope_generation_lanes"."selected_entry_count"
        and "living_memory_envelope_generation_lanes"."selected_characters" between 0 and 8000
        and ("living_memory_envelope_generation_lanes"."valid_through" is null or "living_memory_envelope_generation_lanes"."valid_through" > "living_memory_envelope_generation_lanes"."created_at")
        and (
          ("living_memory_envelope_generation_lanes"."ordinal" in (0, 1)
            and "living_memory_envelope_generation_lanes"."role" = 'participant_support_input'
            and "living_memory_envelope_generation_lanes"."owner_user_id" is not null)
          or ("living_memory_envelope_generation_lanes"."ordinal" = 2
            and "living_memory_envelope_generation_lanes"."role" = 'relationship_support_input'
            and "living_memory_envelope_generation_lanes"."owner_user_id" is null)
        )
        and (
          ("living_memory_envelope_generation_lanes"."state" = 'pending'
            and "living_memory_envelope_generation_lanes"."selected_entry_count" > 0
            and "living_memory_envelope_generation_lanes"."selected_characters" > 0
            and "living_memory_envelope_generation_lanes"."terminal_reason" is null
            and "living_memory_envelope_generation_lanes"."completed_at" is null)
          or ("living_memory_envelope_generation_lanes"."state" = 'neutral_complete'
            and "living_memory_envelope_generation_lanes"."eligible_entry_count" = 0
            and "living_memory_envelope_generation_lanes"."selected_entry_count" = 0
            and "living_memory_envelope_generation_lanes"."omitted_by_budget_count" = 0
            and "living_memory_envelope_generation_lanes"."selected_characters" = 0
            and "living_memory_envelope_generation_lanes"."valid_through" is null
            and "living_memory_envelope_generation_lanes"."terminal_reason" is null
            and "living_memory_envelope_generation_lanes"."completed_at" is not null)
          or ("living_memory_envelope_generation_lanes"."state" = 'generated_complete'
            and "living_memory_envelope_generation_lanes"."selected_entry_count" > 0
            and "living_memory_envelope_generation_lanes"."selected_characters" > 0
            and "living_memory_envelope_generation_lanes"."terminal_reason" is null
            and "living_memory_envelope_generation_lanes"."completed_at" is not null)
          or ("living_memory_envelope_generation_lanes"."state" in ('terminal_failed', 'delivery_unknown')
            and "living_memory_envelope_generation_lanes"."selected_entry_count" > 0
            and "living_memory_envelope_generation_lanes"."terminal_reason" is not null
            and "living_memory_envelope_generation_lanes"."completed_at" is not null)
        ))
);
--> statement-breakpoint
CREATE TABLE "living_memory_envelope_generation_sets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"relationship_id" uuid NOT NULL,
	"relationship_version" bigint NOT NULL,
	"authority_digest" text NOT NULL,
	"source_policy_version" text NOT NULL,
	"advisor_contract_version" text NOT NULL,
	"envelope_policy_version" text NOT NULL,
	"generation_set_digest" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"state" "living_memory_envelope_generation_set_state" DEFAULT 'preparing' NOT NULL,
	"terminal_reason" "living_memory_envelope_generation_terminal_reason",
	"valid_through" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_envelope_sets_shape" CHECK ("living_memory_envelope_generation_sets"."relationship_version" > 0
        and "living_memory_envelope_generation_sets"."authority_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_envelope_generation_sets"."source_policy_version" = 'living_memory_support_envelope_source.v1'
        and "living_memory_envelope_generation_sets"."advisor_contract_version" = 'living_memory_support_envelope_advisor.v1'
        and "living_memory_envelope_generation_sets"."envelope_policy_version" = 'living_memory_support_envelope.v1'
        and "living_memory_envelope_generation_sets"."generation_set_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_envelope_generation_sets"."idempotency_key" ~ '^[A-Za-z0-9_-]{8,128}$'
        and "living_memory_envelope_generation_sets"."request_fingerprint" ~ '^[a-f0-9]{64}$'
        and ("living_memory_envelope_generation_sets"."valid_through" is null or "living_memory_envelope_generation_sets"."valid_through" > "living_memory_envelope_generation_sets"."created_at")
        and (
          ("living_memory_envelope_generation_sets"."state" = 'preparing'
            and "living_memory_envelope_generation_sets"."terminal_reason" is null
            and "living_memory_envelope_generation_sets"."completed_at" is null)
          or ("living_memory_envelope_generation_sets"."state" = 'complete_unpublished'
            and "living_memory_envelope_generation_sets"."terminal_reason" is null
            and "living_memory_envelope_generation_sets"."completed_at" is not null)
          or ("living_memory_envelope_generation_sets"."state" in ('terminal_failed', 'delivery_unknown')
            and "living_memory_envelope_generation_sets"."terminal_reason" is not null
            and "living_memory_envelope_generation_sets"."completed_at" is not null)
        ))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_lanes_set_id_unique" ON "living_memory_envelope_generation_lanes" USING btree ("fixture_namespace","generation_set_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_lanes_namespace_id_unique" ON "living_memory_envelope_generation_lanes" USING btree ("fixture_namespace","id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_sets_namespace_id_unique" ON "living_memory_envelope_generation_sets" USING btree ("fixture_namespace","id");--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_attempts" ADD CONSTRAINT "living_memory_envelope_attempts_lane_fk" FOREIGN KEY ("fixture_namespace","generation_set_id","lane_id") REFERENCES "public"."living_memory_envelope_generation_lanes"("fixture_namespace","generation_set_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_dependencies" ADD CONSTRAINT "living_memory_envelope_dependencies_lane_fk" FOREIGN KEY ("fixture_namespace","lane_id") REFERENCES "public"."living_memory_envelope_generation_lanes"("fixture_namespace","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_dependencies" ADD CONSTRAINT "living_memory_envelope_dependencies_source_version_fk" FOREIGN KEY ("source_id","source_version") REFERENCES "public"."living_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_envelopes" ADD CONSTRAINT "living_memory_envelope_generation_envelopes_lane_fk" FOREIGN KEY ("fixture_namespace","generation_set_id","lane_id") REFERENCES "public"."living_memory_envelope_generation_lanes"("fixture_namespace","generation_set_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_lanes" ADD CONSTRAINT "living_memory_envelope_generation_lanes_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_lanes" ADD CONSTRAINT "living_memory_envelope_lanes_set_fk" FOREIGN KEY ("fixture_namespace","generation_set_id") REFERENCES "public"."living_memory_envelope_generation_sets"("fixture_namespace","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_lanes" ADD CONSTRAINT "living_memory_envelope_lanes_projection_version_fk" FOREIGN KEY ("projection_id","projection_version") REFERENCES "public"."living_memory_projection_versions"("projection_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_envelope_generation_sets" ADD CONSTRAINT "living_memory_envelope_generation_sets_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_attempts_lane_ordinal_unique" ON "living_memory_envelope_generation_attempts" USING btree ("lane_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_attempts_exact_lane_unique" ON "living_memory_envelope_generation_attempts" USING btree ("fixture_namespace","generation_set_id","lane_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_dependencies_source_unique" ON "living_memory_envelope_generation_dependencies" USING btree ("lane_id","source_id","source_version");--> statement-breakpoint
CREATE INDEX "living_memory_envelope_dependencies_source_idx" ON "living_memory_envelope_generation_dependencies" USING btree ("fixture_namespace","source_id","source_version","source_content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_generation_lane_unique" ON "living_memory_envelope_generation_envelopes" USING btree ("lane_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_lanes_set_ordinal_unique" ON "living_memory_envelope_generation_lanes" USING btree ("generation_set_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_lanes_participant_owner_unique" ON "living_memory_envelope_generation_lanes" USING btree ("fixture_namespace","generation_set_id","owner_user_id") WHERE "living_memory_envelope_generation_lanes"."role" = 'participant_support_input';--> statement-breakpoint
CREATE INDEX "living_memory_envelope_lanes_projection_idx" ON "living_memory_envelope_generation_lanes" USING btree ("projection_id","projection_version","projection_content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_sets_generation_unique" ON "living_memory_envelope_generation_sets" USING btree ("fixture_namespace","relationship_id","generation_set_digest");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_sets_idempotency_unique" ON "living_memory_envelope_generation_sets" USING btree ("fixture_namespace","relationship_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_envelope_sets_exact_scope_unique" ON "living_memory_envelope_generation_sets" USING btree ("fixture_namespace","id","relationship_id");--> statement-breakpoint
CREATE INDEX "living_memory_envelope_sets_relationship_created_idx" ON "living_memory_envelope_generation_sets" USING btree ("fixture_namespace","relationship_id","created_at");
