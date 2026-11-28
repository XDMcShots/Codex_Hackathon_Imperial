DROP INDEX "private_model_runs_source_task_unique";--> statement-breakpoint
ALTER TABLE "private_model_runs" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
UPDATE "private_model_runs"
SET "idempotency_key" = 'legacy_' || replace("id"::text, '-', '')
WHERE "idempotency_key" IS NULL;--> statement-breakpoint
ALTER TABLE "private_model_runs" ALTER COLUMN "idempotency_key" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "private_model_runs_source_task_key_unique" ON "private_model_runs" USING btree ("fixture_namespace","owner_user_id","source_message_id","task_id","idempotency_key");--> statement-breakpoint
ALTER TABLE "private_model_runs" ADD CONSTRAINT "private_model_runs_idempotency_key_length" CHECK (char_length("private_model_runs"."idempotency_key") between 8 and 128);
