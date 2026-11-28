CREATE TABLE "shared_runtime_checkpoints" (
	"id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"room_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"epoch" bigint NOT NULL,
	"runtime_revision" text NOT NULL,
	"policy_revision" text NOT NULL,
	"revision" bigint NOT NULL,
	"through_seq" bigint NOT NULL,
	"prefix_digest" text NOT NULL,
	"summary" text NOT NULL,
	"source_refs" jsonb NOT NULL,
	"generation_proof" jsonb NOT NULL,
	"last_commit_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_runtime_checkpoints_identity_check" CHECK (char_length(btrim("shared_runtime_checkpoints"."fixture_namespace")) > 0
        and "shared_runtime_checkpoints"."epoch" > 0
        and char_length(btrim("shared_runtime_checkpoints"."runtime_revision")) > 0
        and char_length(btrim("shared_runtime_checkpoints"."policy_revision")) > 0
        and "shared_runtime_checkpoints"."revision" > 0
        and "shared_runtime_checkpoints"."through_seq" > 0
        and "shared_runtime_checkpoints"."prefix_digest" ~ '^[a-f0-9]{64}$'
        and char_length(btrim("shared_runtime_checkpoints"."summary")) > 0
        and "shared_runtime_checkpoints"."last_commit_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "shared_runtime_checkpoints_source_refs_check" CHECK ((case
        when jsonb_typeof("shared_runtime_checkpoints"."source_refs") = 'array' then
          jsonb_array_length("shared_runtime_checkpoints"."source_refs") > 0
        else false
      end) is true),
	CONSTRAINT "shared_runtime_checkpoints_generation_proof_check" CHECK ((case
        when jsonb_typeof("shared_runtime_checkpoints"."generation_proof") = 'object' then
          "shared_runtime_checkpoints"."generation_proof" ->> 'schemaVersion' = 'ecr_shared_checkpoint_generation/1'
        else false
      end) is true)
);
--> statement-breakpoint
ALTER TABLE "shared_runtime_checkpoints" ADD CONSTRAINT "shared_runtime_checkpoints_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_checkpoints" ADD CONSTRAINT "shared_runtime_checkpoints_head_scope_fk" FOREIGN KEY ("fixture_namespace","room_id") REFERENCES "public"."shared_runtime_room_heads"("fixture_namespace","room_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_checkpoints_partition_unique" ON "shared_runtime_checkpoints" USING btree ("fixture_namespace","room_id","epoch","runtime_revision","policy_revision");