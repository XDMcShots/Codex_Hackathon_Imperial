CREATE TABLE "model_execution_receipts" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"provider" text NOT NULL,
	"requested_model" text NOT NULL,
	"returned_model" text,
	"reasoning_effort" text NOT NULL,
	"store" boolean NOT NULL,
	"result_class" text NOT NULL,
	"failure_kind" text,
	"latency_ms" bigint NOT NULL,
	"retry_after_ms" bigint,
	"input_tokens" bigint,
	"cached_input_tokens" bigint,
	"cache_write_tokens" bigint,
	"output_tokens" bigint,
	"reasoning_tokens" bigint,
	"total_tokens" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "model_execution_receipts_provider_check" CHECK ("model_execution_receipts"."provider" in ('fake', 'openai')),
	CONSTRAINT "model_execution_receipts_reasoning_check" CHECK ("model_execution_receipts"."reasoning_effort" in ('none', 'low', 'medium')),
	CONSTRAINT "model_execution_receipts_store_check" CHECK ("model_execution_receipts"."store" = false),
	CONSTRAINT "model_execution_receipts_result_class_check" CHECK ("model_execution_receipts"."result_class" in ('completed', 'refusal', 'incomplete', 'timeout', 'rate_limited', 'provider_error')),
	CONSTRAINT "model_execution_receipts_result_shape" CHECK ((
        "model_execution_receipts"."result_class" = 'completed'
        and "model_execution_receipts"."returned_model" is not null
        and "model_execution_receipts"."failure_kind" is null
        and "model_execution_receipts"."retry_after_ms" is null
      ) or (
        "model_execution_receipts"."result_class" <> 'completed'
        and "model_execution_receipts"."returned_model" is null
        and "model_execution_receipts"."failure_kind" is not null
        and (("model_execution_receipts"."result_class" = 'rate_limited' and "model_execution_receipts"."retry_after_ms" is not null)
          or ("model_execution_receipts"."result_class" <> 'rate_limited' and "model_execution_receipts"."retry_after_ms" is null))
      )),
	CONSTRAINT "model_execution_receipts_token_shape" CHECK ((
        "model_execution_receipts"."input_tokens" is null
        and "model_execution_receipts"."cached_input_tokens" is null
        and "model_execution_receipts"."cache_write_tokens" is null
        and "model_execution_receipts"."output_tokens" is null
        and "model_execution_receipts"."reasoning_tokens" is null
        and "model_execution_receipts"."total_tokens" is null
      ) or (
        "model_execution_receipts"."input_tokens" >= 0
        and "model_execution_receipts"."cached_input_tokens" >= 0
        and "model_execution_receipts"."cache_write_tokens" >= 0
        and "model_execution_receipts"."output_tokens" >= 0
        and "model_execution_receipts"."reasoning_tokens" >= 0
        and "model_execution_receipts"."total_tokens" >= 0
      )),
	CONSTRAINT "model_execution_receipts_latency_nonnegative" CHECK ("model_execution_receipts"."latency_ms" >= 0),
	CONSTRAINT "model_execution_receipts_retry_nonnegative" CHECK ("model_execution_receipts"."retry_after_ms" is null or "model_execution_receipts"."retry_after_ms" >= 0)
);
--> statement-breakpoint
CREATE INDEX "model_execution_receipts_task_created_idx" ON "model_execution_receipts" USING btree ("fixture_namespace","task_id","created_at");