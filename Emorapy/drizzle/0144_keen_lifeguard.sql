ALTER TABLE "private_runtime_operations" DROP CONSTRAINT "private_runtime_operations_state_shape";--> statement-breakpoint
ALTER TABLE "private_runtime_operations" DROP CONSTRAINT "private_runtime_operations_state_value";--> statement-breakpoint
ALTER TABLE "private_runtime_operations" ADD CONSTRAINT "private_runtime_operations_state_shape" CHECK ((
          "private_runtime_operations"."state" = 'queued'
          and 
      "private_runtime_operations"."fence" is null
      and "private_runtime_operations"."worker_id" is null
      and "private_runtime_operations"."lease_expires_at" is null
      and "private_runtime_operations"."claimed_run_started_at" is null
        ) or (
          "private_runtime_operations"."state" in ('preparing', 'effect_pending', 'reconciliation_required')
          and 
      "private_runtime_operations"."fence" is not null
      and "private_runtime_operations"."fence" > 0
      and "private_runtime_operations"."worker_id" is not null
      and btrim("private_runtime_operations"."worker_id") <> ''
      and "private_runtime_operations"."lease_expires_at" is not null
      and "private_runtime_operations"."claimed_run_started_at" is not null
        ) or (
          "private_runtime_operations"."state" in ('completed', 'cancelled')
          and (
      "private_runtime_operations"."fence" is null
      and "private_runtime_operations"."worker_id" is null
      and "private_runtime_operations"."lease_expires_at" is null
      and "private_runtime_operations"."claimed_run_started_at" is null or 
      "private_runtime_operations"."fence" is not null
      and "private_runtime_operations"."fence" > 0
      and "private_runtime_operations"."worker_id" is not null
      and btrim("private_runtime_operations"."worker_id") <> ''
      and "private_runtime_operations"."lease_expires_at" is not null
      and "private_runtime_operations"."claimed_run_started_at" is not null)
        ) or (
          "private_runtime_operations"."state" = 'failed'
          and 
      "private_runtime_operations"."fence" is not null
      and "private_runtime_operations"."fence" > 0
      and "private_runtime_operations"."worker_id" is not null
      and btrim("private_runtime_operations"."worker_id") <> ''
      and "private_runtime_operations"."lease_expires_at" is not null
      and "private_runtime_operations"."claimed_run_started_at" is not null
        ));--> statement-breakpoint
ALTER TABLE "private_runtime_operations" ADD CONSTRAINT "private_runtime_operations_state_value" CHECK ("private_runtime_operations"."state" in ('queued', 'preparing', 'effect_pending', 'reconciliation_required', 'completed', 'cancelled', 'failed'));