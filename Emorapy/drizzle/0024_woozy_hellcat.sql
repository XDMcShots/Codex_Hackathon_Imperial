CREATE TYPE "public"."agreement_author_kind" AS ENUM('participant', 'ai_draft', 'participant_from_ai_draft');--> statement-breakpoint
CREATE TYPE "public"."agreement_decision_kind" AS ENUM('accept', 'request_revision', 'reject');--> statement-breakpoint
CREATE TYPE "public"."agreement_resolution_kind" AS ENUM('skipped', 'revision_requested', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."agreement_responsibility_kind" AS ENUM('both', 'participant');--> statement-breakpoint
CREATE TYPE "public"."agreement_version_status" AS ENUM('proposed', 'revision_requested', 'active', 'rejected', 'unresolved', 'retired', 'superseded');--> statement-breakpoint
ALTER TYPE "public"."decision_core_task" ADD VALUE 'AI-SHR-AGREEMENT-001';--> statement-breakpoint
CREATE TABLE "agreement_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"agreement_id" uuid NOT NULL,
	"agreement_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"decision" "agreement_decision_kind" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agreement_draft_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"manifest_id" uuid NOT NULL,
	"task_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"status" text NOT NULL,
	"failure_kind" text,
	"output" jsonb,
	"returned_model" text,
	"latency_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "agreement_draft_runs_shape" CHECK (char_length("agreement_draft_runs"."idempotency_key") between 8 and 128
        and "agreement_draft_runs"."request_fingerprint" ~ '^[a-f0-9]{64}$'
        and "agreement_draft_runs"."status" in ('pending', 'validated', 'withheld')
        and (("agreement_draft_runs"."status" = 'pending' and "agreement_draft_runs"."failure_kind" is null and "agreement_draft_runs"."output" is null and "agreement_draft_runs"."returned_model" is null and "agreement_draft_runs"."latency_ms" is null and "agreement_draft_runs"."completed_at" is null)
          or ("agreement_draft_runs"."status" = 'validated' and "agreement_draft_runs"."failure_kind" is null and "agreement_draft_runs"."output" is not null and "agreement_draft_runs"."returned_model" is not null and "agreement_draft_runs"."latency_ms" is not null and "agreement_draft_runs"."completed_at" is not null)
          or ("agreement_draft_runs"."status" = 'withheld' and "agreement_draft_runs"."failure_kind" is not null and "agreement_draft_runs"."output" is null and "agreement_draft_runs"."returned_model" is null and "agreement_draft_runs"."latency_ms" is null and "agreement_draft_runs"."completed_at" is not null)))
);
--> statement-breakpoint
CREATE TABLE "agreement_unresolved_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"agreement_id" uuid,
	"agreement_version" bigint,
	"issue_text" text NOT NULL,
	"resolution_kind" "agreement_resolution_kind" NOT NULL,
	"source_frame_id" uuid NOT NULL,
	"source_frame_version" bigint NOT NULL,
	"source_manifest_hash" text NOT NULL,
	"unresolved_items" jsonb NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "agreement_unresolved_shape" CHECK (char_length("agreement_unresolved_records"."issue_text") between 1 and 1500
        and "agreement_unresolved_records"."source_frame_version" > 0
        and "agreement_unresolved_records"."source_manifest_hash" ~ '^[a-f0-9]{64}$'
        and (("agreement_unresolved_records"."agreement_id" is null and "agreement_unresolved_records"."agreement_version" is null and "agreement_unresolved_records"."resolution_kind" = 'skipped')
          or ("agreement_unresolved_records"."agreement_id" is not null and "agreement_unresolved_records"."agreement_version" is not null and "agreement_unresolved_records"."resolution_kind" in ('revision_requested', 'rejected'))))
);
--> statement-breakpoint
CREATE TABLE "agreement_versions" (
	"agreement_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"case_id" uuid NOT NULL,
	"status" "agreement_version_status" NOT NULL,
	"exact_text" text NOT NULL,
	"purpose" text NOT NULL,
	"responsibility_kind" "agreement_responsibility_kind" NOT NULL,
	"responsible_user_id" uuid,
	"responsibilities" jsonb NOT NULL,
	"expected_action" text NOT NULL,
	"trigger" text NOT NULL,
	"exceptions" jsonb NOT NULL,
	"fallback" text NOT NULL,
	"review_condition" text NOT NULL,
	"unresolved_items" jsonb NOT NULL,
	"source_frame_id" uuid NOT NULL,
	"source_frame_version" bigint NOT NULL,
	"source_manifest_hash" text NOT NULL,
	"author_kind" "agreement_author_kind" NOT NULL,
	"proposer_user_id" uuid,
	"ai_run_id" uuid,
	"supersedes_version" bigint,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "agreement_versions_agreement_id_version_pk" PRIMARY KEY("agreement_id","version"),
	CONSTRAINT "agreement_versions_shape" CHECK ("agreement_versions"."version" > 0
        and "agreement_versions"."source_frame_version" > 0
        and ("agreement_versions"."supersedes_version" is null or "agreement_versions"."supersedes_version" < "agreement_versions"."version")
        and "agreement_versions"."source_manifest_hash" ~ '^[a-f0-9]{64}$'
        and char_length("agreement_versions"."exact_text") between 1 and 1500
        and char_length("agreement_versions"."purpose") between 1 and 500
        and char_length("agreement_versions"."expected_action") between 1 and 500
        and char_length("agreement_versions"."trigger") between 1 and 500
        and char_length("agreement_versions"."fallback") between 1 and 500
        and char_length("agreement_versions"."review_condition") between 1 and 500
        and (("agreement_versions"."responsibility_kind" = 'both' and "agreement_versions"."responsible_user_id" is null) or ("agreement_versions"."responsibility_kind" = 'participant' and "agreement_versions"."responsible_user_id" is not null))
        and (("agreement_versions"."author_kind" = 'participant' and "agreement_versions"."proposer_user_id" is not null and "agreement_versions"."ai_run_id" is null)
          or ("agreement_versions"."author_kind" = 'ai_draft' and "agreement_versions"."proposer_user_id" is null and "agreement_versions"."ai_run_id" is not null)
          or ("agreement_versions"."author_kind" = 'participant_from_ai_draft' and "agreement_versions"."proposer_user_id" is not null and "agreement_versions"."ai_run_id" is not null))
        and (("agreement_versions"."status" = 'proposed' and "agreement_versions"."resolved_at" is null) or ("agreement_versions"."status" <> 'proposed' and "agreement_versions"."resolved_at" is not null)))
);
--> statement-breakpoint
CREATE TABLE "agreements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"latest_version" bigint DEFAULT 1 NOT NULL,
	"pending_version" bigint,
	"active_version" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "agreements_version_shape" CHECK ("agreements"."latest_version" > 0
        and ("agreements"."pending_version" is null or "agreements"."pending_version" between 1 and "agreements"."latest_version")
        and ("agreements"."active_version" is null or "agreements"."active_version" between 1 and "agreements"."latest_version")
        and ("agreements"."pending_version" is null or "agreements"."active_version" is null or "agreements"."pending_version" <> "agreements"."active_version"))
);
--> statement-breakpoint
ALTER TABLE "agreement_decisions" ADD CONSTRAINT "agreement_decisions_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_decisions" ADD CONSTRAINT "agreement_decisions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_decisions" ADD CONSTRAINT "agreement_decisions_version_fk" FOREIGN KEY ("agreement_id","agreement_version") REFERENCES "public"."agreement_versions"("agreement_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_draft_runs" ADD CONSTRAINT "agreement_draft_runs_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_draft_runs" ADD CONSTRAINT "agreement_draft_runs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_draft_runs" ADD CONSTRAINT "agreement_draft_runs_manifest_id_decision_core_manifests_id_fk" FOREIGN KEY ("manifest_id") REFERENCES "public"."decision_core_manifests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_unresolved_records" ADD CONSTRAINT "agreement_unresolved_records_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_unresolved_records" ADD CONSTRAINT "agreement_unresolved_records_agreement_id_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."agreements"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_unresolved_records" ADD CONSTRAINT "agreement_unresolved_records_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_unresolved_records" ADD CONSTRAINT "agreement_unresolved_version_fk" FOREIGN KEY ("agreement_id","agreement_version") REFERENCES "public"."agreement_versions"("agreement_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_responsible_user_id_users_id_fk" FOREIGN KEY ("responsible_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_proposer_user_id_users_id_fk" FOREIGN KEY ("proposer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_ai_run_id_agreement_draft_runs_id_fk" FOREIGN KEY ("ai_run_id") REFERENCES "public"."agreement_draft_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_agreement_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."agreements"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_supersedes_fk" FOREIGN KEY ("agreement_id","supersedes_version") REFERENCES "public"."agreement_versions"("agreement_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agreement_decisions_actor_version_unique" ON "agreement_decisions" USING btree ("fixture_namespace","agreement_id","agreement_version","participant_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agreement_draft_runs_idempotency_unique" ON "agreement_draft_runs" USING btree ("fixture_namespace","actor_user_id","case_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "agreement_draft_runs_case_idx" ON "agreement_draft_runs" USING btree ("fixture_namespace","case_id","created_at");--> statement-breakpoint
CREATE INDEX "agreement_unresolved_case_idx" ON "agreement_unresolved_records" USING btree ("fixture_namespace","case_id","created_at");--> statement-breakpoint
CREATE INDEX "agreement_versions_case_idx" ON "agreement_versions" USING btree ("fixture_namespace","case_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "agreements_case_unique" ON "agreements" USING btree ("fixture_namespace","case_id");