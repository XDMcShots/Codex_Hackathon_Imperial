ALTER TABLE "model_execution_receipts" ADD COLUMN "attempt_number" integer;--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD COLUMN "max_output_tokens" integer;--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD CONSTRAINT "model_execution_receipts_attempt_check" CHECK (("model_execution_receipts"."attempt_number" is null and "model_execution_receipts"."max_output_tokens" is null)
        or ("model_execution_receipts"."attempt_number" between 1 and 2 and "model_execution_receipts"."max_output_tokens" > 0));