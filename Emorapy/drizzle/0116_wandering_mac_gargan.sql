CREATE TYPE "public"."living_memory_shared_context_shadow_dependency_lane" AS ENUM('shared_evidence', 'relationship_support');--> statement-breakpoint
CREATE TYPE "public"."living_memory_shared_context_shadow_receipt_outcome" AS ENUM('compiled', 'matched', 'mismatched', 'unavailable');--> statement-breakpoint
CREATE TYPE "public"."living_memory_shared_context_shadow_receipt_phase" AS ENUM('selection', 'dispatch', 'publication');--> statement-breakpoint
CREATE TABLE "living_memory_shared_context_shadow_dependencies" (
	"receipt_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"lane" "living_memory_shared_context_shadow_dependency_lane" NOT NULL,
	"source_authority" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_version" bigint NOT NULL,
	"source_content_hash" text NOT NULL,
	CONSTRAINT "living_memory_shared_context_shadow_dependencies_receipt_id_ordinal_pk" PRIMARY KEY("receipt_id","ordinal"),
	CONSTRAINT "living_memory_shared_shadow_dependency_shape" CHECK ("living_memory_shared_context_shadow_dependencies"."ordinal" >= 0
        and "living_memory_shared_context_shadow_dependencies"."source_version" > 0
        and "living_memory_shared_context_shadow_dependencies"."source_content_hash" ~ '^[a-f0-9]{64}$'
        and (
          ("living_memory_shared_context_shadow_dependencies"."lane" = 'shared_evidence' and "living_memory_shared_context_shadow_dependencies"."source_authority" = 'legacy_shared_memory')
          or ("living_memory_shared_context_shadow_dependencies"."lane" = 'relationship_support' and "living_memory_shared_context_shadow_dependencies"."source_authority" = 'living_memory')
        ))
);
--> statement-breakpoint
CREATE TABLE "living_memory_shared_context_shadow_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"intervention_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"phase" "living_memory_shared_context_shadow_receipt_phase" NOT NULL,
	"policy_version" text NOT NULL,
	"relationship_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"projection_id" uuid,
	"projection_version" bigint,
	"projection_content_hash" text,
	"selection_digest" text,
	"request_digest" text NOT NULL,
	"evidence_indexed_count" integer DEFAULT 0 NOT NULL,
	"evidence_selected_count" integer DEFAULT 0 NOT NULL,
	"evidence_omitted_count" integer DEFAULT 0 NOT NULL,
	"support_eligible_count" integer DEFAULT 0 NOT NULL,
	"support_selected_count" integer DEFAULT 0 NOT NULL,
	"support_omitted_count" integer DEFAULT 0 NOT NULL,
	"support_characters" integer DEFAULT 0 NOT NULL,
	"outcome" "living_memory_shared_context_shadow_receipt_outcome" NOT NULL,
	"reason_code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_shared_shadow_receipt_shape" CHECK ("living_memory_shared_context_shadow_receipts"."attempt_number" > 0
        and "living_memory_shared_context_shadow_receipts"."policy_version" = 'shared_relationship_context_shadow.v1'
        and "living_memory_shared_context_shadow_receipts"."request_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_shared_context_shadow_receipts"."evidence_indexed_count" >= 0
        and "living_memory_shared_context_shadow_receipts"."evidence_selected_count" >= 0
        and "living_memory_shared_context_shadow_receipts"."evidence_omitted_count" >= 0
        and "living_memory_shared_context_shadow_receipts"."support_eligible_count" >= 0
        and "living_memory_shared_context_shadow_receipts"."support_selected_count" >= 0
        and "living_memory_shared_context_shadow_receipts"."support_omitted_count" >= 0
        and "living_memory_shared_context_shadow_receipts"."support_characters" >= 0
        and (
          ("living_memory_shared_context_shadow_receipts"."outcome" = 'unavailable'
            and "living_memory_shared_context_shadow_receipts"."projection_id" is null
            and "living_memory_shared_context_shadow_receipts"."projection_version" is null
            and "living_memory_shared_context_shadow_receipts"."projection_content_hash" is null
            and "living_memory_shared_context_shadow_receipts"."selection_digest" is null
            and "living_memory_shared_context_shadow_receipts"."evidence_indexed_count" = 0
            and "living_memory_shared_context_shadow_receipts"."evidence_selected_count" = 0
            and "living_memory_shared_context_shadow_receipts"."evidence_omitted_count" = 0
            and "living_memory_shared_context_shadow_receipts"."support_eligible_count" = 0
            and "living_memory_shared_context_shadow_receipts"."support_selected_count" = 0
            and "living_memory_shared_context_shadow_receipts"."support_omitted_count" = 0
            and "living_memory_shared_context_shadow_receipts"."support_characters" = 0)
          or ("living_memory_shared_context_shadow_receipts"."outcome" in ('compiled', 'matched', 'mismatched')
            and "living_memory_shared_context_shadow_receipts"."projection_id" is not null
            and "living_memory_shared_context_shadow_receipts"."projection_version" > 0
            and "living_memory_shared_context_shadow_receipts"."projection_content_hash" ~ '^[a-f0-9]{64}$'
            and "living_memory_shared_context_shadow_receipts"."selection_digest" ~ '^[a-f0-9]{64}$')
        )
        and (
          ("living_memory_shared_context_shadow_receipts"."phase" = 'selection' and "living_memory_shared_context_shadow_receipts"."outcome" in ('compiled', 'unavailable'))
          or ("living_memory_shared_context_shadow_receipts"."phase" in ('dispatch', 'publication') and "living_memory_shared_context_shadow_receipts"."outcome" in ('matched', 'mismatched', 'unavailable'))
        ))
);
--> statement-breakpoint
ALTER TABLE "living_memory_shared_context_shadow_dependencies" ADD CONSTRAINT "living_memory_shared_context_shadow_dependencies_receipt_id_living_memory_shared_context_shadow_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."living_memory_shared_context_shadow_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_shared_context_shadow_receipts" ADD CONSTRAINT "living_memory_shared_context_shadow_receipts_intervention_id_ai_interventions_id_fk" FOREIGN KEY ("intervention_id") REFERENCES "public"."ai_interventions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_shared_context_shadow_receipts" ADD CONSTRAINT "living_memory_shared_context_shadow_receipts_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_shared_context_shadow_receipts" ADD CONSTRAINT "living_memory_shared_context_shadow_receipts_projection_id_living_memory_projections_id_fk" FOREIGN KEY ("projection_id") REFERENCES "public"."living_memory_projections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_shared_context_shadow_receipts" ADD CONSTRAINT "living_memory_shared_shadow_receipt_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "living_memory_shared_shadow_dependency_source_idx" ON "living_memory_shared_context_shadow_dependencies" USING btree ("source_authority","source_id","source_version");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_shared_shadow_receipt_attempt_phase_unique" ON "living_memory_shared_context_shadow_receipts" USING btree ("fixture_namespace","intervention_id","attempt_number","phase");--> statement-breakpoint
CREATE INDEX "living_memory_shared_shadow_receipt_scope_idx" ON "living_memory_shared_context_shadow_receipts" USING btree ("fixture_namespace","relationship_id","created_at");