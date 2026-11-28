CREATE TYPE "public"."case_closure_actor_category" AS ENUM('participant');--> statement-breakpoint
CREATE TYPE "public"."case_closure_reason" AS ENUM('administrative_close', 'paused_then_closed', 'closed_for_safety', 'declined', 'invitation_expired', 'withdrawn', 'relationship_unlinked');--> statement-breakpoint
CREATE TABLE "case_closure_versions" (
	"closure_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"case_version" bigint NOT NULL,
	"relationship_version" bigint NOT NULL,
	"reason" "case_closure_reason" NOT NULL,
	"public_case_status" "repair_case_status" NOT NULL,
	"stage_manifest" jsonb NOT NULL,
	"shared_frame_references" jsonb NOT NULL,
	"agreement_references" jsonb NOT NULL,
	"repair_plan_reference" jsonb,
	"shared_memory_references" jsonb NOT NULL,
	"consent_references" jsonb NOT NULL,
	"unresolved_references" jsonb NOT NULL,
	"consent_manifest_hash" text NOT NULL,
	"view_basis_version" bigint DEFAULT 1 NOT NULL,
	"actor_category" "case_closure_actor_category" NOT NULL,
	"invalidated_frame_count" integer DEFAULT 0 NOT NULL,
	"invalidated_intervention_count" integer DEFAULT 0 NOT NULL,
	"suppressed_notification_count" integer DEFAULT 0 NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_closure_versions_closure_id_version_pk" PRIMARY KEY("closure_id","version"),
	CONSTRAINT "case_closure_versions_shape" CHECK ("case_closure_versions"."version" > 0
        and "case_closure_versions"."case_version" > 0
        and "case_closure_versions"."relationship_version" > 0
        and "case_closure_versions"."view_basis_version" > 0
        and "case_closure_versions"."consent_manifest_hash" ~ '^[a-f0-9]{64}$'
        and "case_closure_versions"."invalidated_frame_count" >= 0
        and "case_closure_versions"."invalidated_intervention_count" >= 0
        and "case_closure_versions"."suppressed_notification_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "case_closures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"reason" "case_closure_reason" NOT NULL,
	"public_case_status" "repair_case_status" NOT NULL,
	"closed_case_version" bigint NOT NULL,
	"relationship_version" bigint NOT NULL,
	"actor_category" "case_closure_actor_category" NOT NULL,
	"view_basis_version" bigint DEFAULT 1 NOT NULL,
	"operation_id" uuid NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_closures_versions_positive" CHECK ("case_closures"."current_version" > 0
        and "case_closures"."closed_case_version" > 0
        and "case_closures"."relationship_version" > 0
        and "case_closures"."view_basis_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "case_closure_versions" ADD CONSTRAINT "case_closure_versions_closure_id_case_closures_id_fk" FOREIGN KEY ("closure_id") REFERENCES "public"."case_closures"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_closure_versions" ADD CONSTRAINT "case_closure_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_closures" ADD CONSTRAINT "case_closures_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_closures" ADD CONSTRAINT "case_closures_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_closures" ADD CONSTRAINT "case_closures_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "case_closure_versions_operation_unique" ON "case_closure_versions" USING btree ("operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_closures_case_unique" ON "case_closures" USING btree ("fixture_namespace","case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_closures_operation_unique" ON "case_closures" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "case_closures_relationship_closed_idx" ON "case_closures" USING btree ("fixture_namespace","relationship_id","closed_at");