ALTER TABLE "provider_semantic_validation_receipts" DROP CONSTRAINT "provider_semantic_validation_receipts_evidence_check";--> statement-breakpoint
ALTER TABLE "provider_semantic_validation_receipts" ADD COLUMN IF NOT EXISTS "semantic_evidence_digest" text NOT NULL DEFAULT '88547bd26490923f0900c2680bac35b1daa88d900ea2411d4e6ea4b8574b7638';--> statement-breakpoint
ALTER TABLE "provider_semantic_validation_receipts" ALTER COLUMN "semantic_evidence_digest" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "provider_semantic_validation_receipts" ADD CONSTRAINT "provider_semantic_validation_receipts_evidence_check" CHECK ("provider_semantic_validation_receipts"."evidence_version" = 'provider_semantic_evidence.v1'
        and "provider_semantic_validation_receipts"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
        and "provider_semantic_validation_receipts"."semantic_evidence_digest" ~ '^[a-f0-9]{64}$'
        and "provider_semantic_validation_receipts"."returned_model" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
        and "provider_semantic_validation_receipts"."effective_service_tier" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."store_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."conversation_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."previous_response_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."background_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."truncation_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."reasoning_context_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."reasoning_mode_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."reasoning_effort_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."reasoning_summary_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
        and "provider_semantic_validation_receipts"."text_verbosity_evidence" ~ '^[a-z0-9]+(_[a-z0-9]+)*$');
