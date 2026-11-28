ALTER TABLE "private_model_runs" DROP CONSTRAINT "private_model_runs_manifest_hash_shape";--> statement-breakpoint
ALTER TABLE "private_model_runs" DROP CONSTRAINT "private_model_runs_result_shape";--> statement-breakpoint
DROP INDEX "private_model_runs_conversation_source_unique";--> statement-breakpoint
ALTER TABLE "private_model_runs" ALTER COLUMN "input_manifest_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "private_model_runs" ALTER COLUMN "completed_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "private_model_runs" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "private_model_runs_conversation_source_unique" ON "private_model_runs" USING btree ("fixture_namespace","owner_user_id","source_message_id","task_id","task_version") WHERE "private_model_runs"."task_id" = 'AI-PRI-CONVERSE-001';--> statement-breakpoint
ALTER TABLE "private_model_runs" ADD CONSTRAINT "private_model_runs_manifest_hash_shape" CHECK ("private_model_runs"."input_manifest_hash" is null or "private_model_runs"."input_manifest_hash" ~ '^[a-f0-9]{64}$');--> statement-breakpoint
ALTER TABLE "private_model_runs" ADD CONSTRAINT "private_model_runs_result_shape" CHECK (("private_model_runs"."status" = 'withheld' and "private_model_runs"."failure_kind" = 'pending_execution' and "private_model_runs"."returned_model" is null and "private_model_runs"."latency_ms" is null and "private_model_runs"."completed_at" is null)
        or ("private_model_runs"."status" = 'validated' and "private_model_runs"."input_manifest_hash" is not null and "private_model_runs"."failure_kind" is null and "private_model_runs"."returned_model" is not null and "private_model_runs"."latency_ms" is not null and "private_model_runs"."completed_at" is not null)
        or ("private_model_runs"."status" = 'withheld' and "private_model_runs"."failure_kind" is not null and "private_model_runs"."failure_kind" <> 'pending_execution' and "private_model_runs"."input_manifest_hash" is not null and "private_model_runs"."returned_model" is null and "private_model_runs"."latency_ms" is null and "private_model_runs"."completed_at" is not null));
