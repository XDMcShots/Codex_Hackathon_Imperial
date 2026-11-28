CREATE TABLE "private_runtime_checkpoints" (
	"id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"epoch" bigint NOT NULL,
	"runtime_revision" text NOT NULL,
	"policy_revision" text NOT NULL,
	"revision" bigint NOT NULL,
	"through_seq" bigint NOT NULL,
	"prefix_digest" text NOT NULL,
	"summary" text NOT NULL,
	"source_refs" jsonb NOT NULL,
	"last_commit_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_runtime_checkpoints_identity_nonempty" CHECK (btrim("private_runtime_checkpoints"."fixture_namespace") <> ''
        and btrim("private_runtime_checkpoints"."runtime_revision") <> ''
        and btrim("private_runtime_checkpoints"."policy_revision") <> ''),
	CONSTRAINT "private_runtime_checkpoints_counter_shape" CHECK ("private_runtime_checkpoints"."epoch" >= 0
        and "private_runtime_checkpoints"."revision" > 0
        and "private_runtime_checkpoints"."through_seq" > 0),
	CONSTRAINT "private_runtime_checkpoints_digest_shape" CHECK ("private_runtime_checkpoints"."prefix_digest" ~ '^[a-f0-9]{64}$'
        and "private_runtime_checkpoints"."last_commit_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "private_runtime_checkpoints_payload_shape" CHECK (btrim("private_runtime_checkpoints"."summary") <> ''
        and jsonb_typeof("private_runtime_checkpoints"."source_refs") = 'array')
);
--> statement-breakpoint
ALTER TABLE "private_runtime_checkpoints" ADD CONSTRAINT "private_runtime_checkpoints_thread_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id") REFERENCES "public"."private_threads"("fixture_namespace","owner_user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_runtime_checkpoints_partition_unique" ON "private_runtime_checkpoints" USING btree ("fixture_namespace","owner_user_id","thread_id","epoch","runtime_revision","policy_revision");