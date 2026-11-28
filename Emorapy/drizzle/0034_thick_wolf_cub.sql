CREATE TYPE "public"."private_outcome_answer" AS ENUM('yes', 'partly', 'no', 'not_applicable', 'prefer_not_to_answer');--> statement-breakpoint
CREATE TYPE "public"."private_outcome_classification" AS ENUM('unclassified', 'mixed', 'incomplete', 'negative');--> statement-breakpoint
CREATE TYPE "public"."private_outcome_effect" AS ENUM('helped', 'no_effect', 'added_stress', 'mixed', 'not_applicable', 'prefer_not_to_answer');--> statement-breakpoint
CREATE TYPE "public"."private_outcome_status" AS ENUM('awaiting_completion_report', 'available', 'draft', 'submitted', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."repair_plan_completion_value" AS ENUM('completed', 'not_completed', 'uncertain', 'prefer_not_to_answer');--> statement-breakpoint
CREATE TABLE "private_outcome_versions" (
	"outcome_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"status" "private_outcome_status" NOT NULL,
	"felt_heard" "private_outcome_answer",
	"accurate_representation" "private_outcome_answer",
	"agreement_realistic" "private_outcome_answer",
	"activity_effect" "private_outcome_effect",
	"communication_behavior" "private_outcome_answer",
	"private_reflection" text,
	"shareable_insight_draft" text,
	"private_support_requested" boolean DEFAULT false NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_outcome_versions_outcome_id_version_pk" PRIMARY KEY("outcome_id","version"),
	CONSTRAINT "private_outcome_versions_shape" CHECK ("private_outcome_versions"."version" > 0
        and (("private_outcome_versions"."status" in ('draft', 'submitted')
          and "private_outcome_versions"."felt_heard" is not null
          and "private_outcome_versions"."accurate_representation" is not null
          and "private_outcome_versions"."agreement_realistic" is not null
          and "private_outcome_versions"."activity_effect" is not null
          and "private_outcome_versions"."communication_behavior" is not null
          and ("private_outcome_versions"."private_reflection" is null or char_length("private_outcome_versions"."private_reflection") <= 2000)
          and ("private_outcome_versions"."shareable_insight_draft" is null or char_length("private_outcome_versions"."shareable_insight_draft") <= 1000))
        or ("private_outcome_versions"."status" in ('awaiting_completion_report', 'available', 'skipped')
          and "private_outcome_versions"."felt_heard" is null
          and "private_outcome_versions"."accurate_representation" is null
          and "private_outcome_versions"."agreement_realistic" is null
          and "private_outcome_versions"."activity_effect" is null
          and "private_outcome_versions"."communication_behavior" is null
          and "private_outcome_versions"."private_reflection" is null
          and "private_outcome_versions"."shareable_insight_draft" is null
          and "private_outcome_versions"."private_support_requested" = false)))
);
--> statement-breakpoint
CREATE TABLE "private_outcomes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"source_round_id" uuid NOT NULL,
	"source_round_version" bigint NOT NULL,
	"source_plan_id" uuid,
	"source_plan_version" bigint,
	"prompt_schema_version" text NOT NULL,
	"current_version" bigint NOT NULL,
	"current_status" "private_outcome_status" NOT NULL,
	"internal_classification" "private_outcome_classification",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"skipped_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_outcomes_shape" CHECK ("private_outcomes"."current_version" > 0
        and "private_outcomes"."source_round_version" > 0
        and "private_outcomes"."prompt_schema_version" = 'private_outcome_v1'
        and (("private_outcomes"."source_plan_id" is null and "private_outcomes"."source_plan_version" is null)
          or ("private_outcomes"."source_plan_id" is not null and "private_outcomes"."source_plan_version" is not null and "private_outcomes"."source_plan_version" > 0))
        and (("private_outcomes"."current_status" = 'submitted' and "private_outcomes"."submitted_at" is not null and "private_outcomes"."skipped_at" is null and "private_outcomes"."internal_classification" is not null)
          or ("private_outcomes"."current_status" = 'skipped' and "private_outcomes"."skipped_at" is not null and "private_outcomes"."submitted_at" is null and "private_outcomes"."internal_classification" = 'incomplete')
          or ("private_outcomes"."current_status" in ('awaiting_completion_report', 'available', 'draft') and "private_outcomes"."submitted_at" is null and "private_outcomes"."skipped_at" is null and "private_outcomes"."internal_classification" is null)))
);
--> statement-breakpoint
CREATE TABLE "repair_plan_completion_report_versions" (
	"report_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"outcome_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"plan_version" bigint NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"value" "repair_plan_completion_value" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_completion_report_versions_report_id_version_pk" PRIMARY KEY("report_id","version"),
	CONSTRAINT "repair_plan_completion_report_versions_shape" CHECK ("repair_plan_completion_report_versions"."version" > 0 and "repair_plan_completion_report_versions"."plan_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "repair_plan_completion_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"outcome_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"current_version" bigint NOT NULL,
	"current_value" "repair_plan_completion_value" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "repair_plan_completion_reports_version_positive" CHECK ("repair_plan_completion_reports"."current_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "private_outcome_versions" ADD CONSTRAINT "private_outcome_versions_outcome_id_private_outcomes_id_fk" FOREIGN KEY ("outcome_id") REFERENCES "public"."private_outcomes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_outcome_versions" ADD CONSTRAINT "private_outcome_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_outcomes" ADD CONSTRAINT "private_outcomes_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_outcomes" ADD CONSTRAINT "private_outcomes_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_outcomes" ADD CONSTRAINT "private_outcomes_source_round_id_activity_rounds_id_fk" FOREIGN KEY ("source_round_id") REFERENCES "public"."activity_rounds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_outcomes" ADD CONSTRAINT "private_outcomes_source_plan_id_repair_plans_id_fk" FOREIGN KEY ("source_plan_id") REFERENCES "public"."repair_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_outcomes" ADD CONSTRAINT "private_outcomes_participant_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_report_versions" ADD CONSTRAINT "repair_plan_completion_report_versions_report_id_repair_plan_completion_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."repair_plan_completion_reports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_report_versions" ADD CONSTRAINT "repair_plan_completion_report_versions_outcome_id_private_outcomes_id_fk" FOREIGN KEY ("outcome_id") REFERENCES "public"."private_outcomes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_report_versions" ADD CONSTRAINT "repair_plan_completion_report_versions_plan_id_repair_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."repair_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_report_versions" ADD CONSTRAINT "repair_plan_completion_report_versions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_report_versions" ADD CONSTRAINT "repair_plan_completion_report_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_reports" ADD CONSTRAINT "repair_plan_completion_reports_outcome_id_private_outcomes_id_fk" FOREIGN KEY ("outcome_id") REFERENCES "public"."private_outcomes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_reports" ADD CONSTRAINT "repair_plan_completion_reports_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_reports" ADD CONSTRAINT "repair_plan_completion_reports_plan_id_repair_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."repair_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_reports" ADD CONSTRAINT "repair_plan_completion_reports_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_plan_completion_reports" ADD CONSTRAINT "repair_plan_completion_participant_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "private_outcome_versions_operation_idx" ON "private_outcome_versions" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_outcomes_case_owner_unique" ON "private_outcomes" USING btree ("fixture_namespace","case_id","owner_user_id");--> statement-breakpoint
CREATE INDEX "private_outcomes_owner_status_idx" ON "private_outcomes" USING btree ("fixture_namespace","owner_user_id","current_status");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_completion_owner_unique" ON "repair_plan_completion_reports" USING btree ("fixture_namespace","plan_id","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_plan_completion_outcome_unique" ON "repair_plan_completion_reports" USING btree ("fixture_namespace","outcome_id");