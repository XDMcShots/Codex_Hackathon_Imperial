ALTER TABLE "model_execution_receipts" DROP CONSTRAINT "model_execution_receipts_pkey";--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD COLUMN "receipt_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
CREATE INDEX "model_execution_receipts_operation_created_idx" ON "model_execution_receipts" USING btree ("operation_id","created_at");
