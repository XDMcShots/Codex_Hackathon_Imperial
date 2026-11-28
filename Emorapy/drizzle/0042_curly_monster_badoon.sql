ALTER TABLE "model_execution_receipts" DROP CONSTRAINT "model_execution_receipts_token_shape";--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD CONSTRAINT "model_execution_receipts_task_check" CHECK ("model_execution_receipts"."task_id" in ('AI-PRI-REFLECT-001', 'AI-PRI-CAPSULE-001', 'AI-SHR-FRAME-001', 'AI-SHR-INTERVENE-001', 'AI-SHR-AGREEMENT-001', 'AI-SHR-ACTIVITY-001', 'AI-PRI-LEARNING-001'));--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD CONSTRAINT "model_execution_receipts_version_check" CHECK ("model_execution_receipts"."task_version" = '1.0.0' and "model_execution_receipts"."prompt_version" = 'p1' and "model_execution_receipts"."schema_version" in ('1', '2'));--> statement-breakpoint
ALTER TABLE "model_execution_receipts" ADD CONSTRAINT "model_execution_receipts_token_shape" CHECK ((
        "model_execution_receipts"."input_tokens" is null
        and "model_execution_receipts"."cached_input_tokens" is null
        and "model_execution_receipts"."cache_write_tokens" is null
        and "model_execution_receipts"."output_tokens" is null
        and "model_execution_receipts"."reasoning_tokens" is null
        and "model_execution_receipts"."total_tokens" is null
      ) or (
        "model_execution_receipts"."input_tokens" is not null and "model_execution_receipts"."input_tokens" >= 0
        and "model_execution_receipts"."cached_input_tokens" is not null and "model_execution_receipts"."cached_input_tokens" >= 0
        and "model_execution_receipts"."cache_write_tokens" is not null and "model_execution_receipts"."cache_write_tokens" >= 0
        and "model_execution_receipts"."output_tokens" is not null and "model_execution_receipts"."output_tokens" >= 0
        and "model_execution_receipts"."reasoning_tokens" is not null and "model_execution_receipts"."reasoning_tokens" >= 0
        and "model_execution_receipts"."total_tokens" is not null and "model_execution_receipts"."total_tokens" >= 0
      ));