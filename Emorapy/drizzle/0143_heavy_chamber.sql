ALTER TABLE "private_runtime_checkpoints" ADD COLUMN "generation_proof" jsonb;--> statement-breakpoint
ALTER TABLE "private_runtime_checkpoints" ADD CONSTRAINT "private_runtime_checkpoints_generation_proof_shape" CHECK ("private_runtime_checkpoints"."generation_proof" is null or (
        jsonb_typeof("private_runtime_checkpoints"."generation_proof") = 'object'
        and coalesce(
          "private_runtime_checkpoints"."generation_proof" ->> 'schemaVersion' = 'ecr_private_checkpoint_generation/1',
          false
        )
      ));