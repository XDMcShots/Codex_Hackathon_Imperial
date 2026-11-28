CREATE TABLE "shared_runtime_case_brief_maintenance_receipts" (
	"fixture_namespace" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"request_digest" text NOT NULL,
	"base_revision" bigint NOT NULL,
	"resulting_revision" bigint NOT NULL,
	"outcome" text NOT NULL,
	"committed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_runtime_case_brief_maintenance_receipts_pk" PRIMARY KEY("fixture_namespace","operation_id"),
	CONSTRAINT "shared_runtime_case_brief_maintenance_receipts_identity_check" CHECK (char_length(btrim("shared_runtime_case_brief_maintenance_receipts"."fixture_namespace")) > 0
        and "shared_runtime_case_brief_maintenance_receipts"."request_digest" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_case_brief_maintenance_receipts"."base_revision" >= 0
        and "shared_runtime_case_brief_maintenance_receipts"."resulting_revision" >= 0),
	CONSTRAINT "shared_runtime_case_brief_maintenance_receipts_result_check" CHECK (case
        when "shared_runtime_case_brief_maintenance_receipts"."outcome" = 'applied' then
          "shared_runtime_case_brief_maintenance_receipts"."resulting_revision"::numeric = "shared_runtime_case_brief_maintenance_receipts"."base_revision"::numeric + 1
        when "shared_runtime_case_brief_maintenance_receipts"."outcome" = 'noop' then
          "shared_runtime_case_brief_maintenance_receipts"."resulting_revision"::numeric = "shared_runtime_case_brief_maintenance_receipts"."base_revision"::numeric
        else false
      end)
);
--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_receipts" ADD CONSTRAINT "shared_runtime_case_brief_maintenance_receipts_publication_fk" FOREIGN KEY ("fixture_namespace","operation_id") REFERENCES "public"."shared_runtime_publications"("fixture_namespace","operation_id") ON DELETE restrict ON UPDATE no action;