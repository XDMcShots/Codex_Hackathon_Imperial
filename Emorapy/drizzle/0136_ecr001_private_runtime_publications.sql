CREATE TABLE "private_runtime_publications" (
	"receipt_id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"revision" bigint NOT NULL,
	"state" text NOT NULL,
	"context_segment_id" uuid NOT NULL,
	"epoch" bigint NOT NULL,
	"runtime_revision" text NOT NULL,
	"source_manifest_digest" text NOT NULL,
	"output_message_id" uuid NOT NULL,
	"output_revision" bigint NOT NULL,
	"output_seq" bigint NOT NULL,
	"run_id" uuid NOT NULL,
	"trigger" jsonb NOT NULL,
	"dependencies" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_runtime_publications_identity_nonempty" CHECK (btrim("private_runtime_publications"."fixture_namespace") <> ''
        and btrim("private_runtime_publications"."runtime_revision") <> ''),
	CONSTRAINT "private_runtime_publications_state_value" CHECK ("private_runtime_publications"."state" in ('published', 'revoked')),
	CONSTRAINT "private_runtime_publications_positive_counters" CHECK ("private_runtime_publications"."revision" > 0
        and "private_runtime_publications"."epoch" > 0
        and "private_runtime_publications"."output_revision" > 0
        and "private_runtime_publications"."output_seq" > 0),
	CONSTRAINT "private_runtime_publications_digest_shape" CHECK ("private_runtime_publications"."source_manifest_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "private_runtime_publications_json_shape" CHECK (jsonb_typeof("private_runtime_publications"."trigger") = 'object'
        and jsonb_typeof("private_runtime_publications"."dependencies") = 'array')
);
--> statement-breakpoint
ALTER TABLE "private_runtime_publications" ADD CONSTRAINT "private_runtime_publications_thread_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id") REFERENCES "public"."private_threads"("fixture_namespace","owner_user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_runtime_publications" ADD CONSTRAINT "private_runtime_publications_output_scope_fk" FOREIGN KEY ("fixture_namespace","owner_user_id","thread_id","output_message_id") REFERENCES "public"."private_messages"("fixture_namespace","owner_user_id","thread_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_runtime_publications" ADD CONSTRAINT "private_runtime_publications_run_scope_fk" FOREIGN KEY ("fixture_namespace","run_id","owner_user_id") REFERENCES "public"."private_model_runs"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_runtime_publications_namespace_output_unique" ON "private_runtime_publications" USING btree ("fixture_namespace","output_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_runtime_publications_namespace_run_unique" ON "private_runtime_publications" USING btree ("fixture_namespace","run_id");