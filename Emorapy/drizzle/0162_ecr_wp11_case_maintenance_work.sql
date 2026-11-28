CREATE TABLE "shared_runtime_case_brief_maintenance_work" (
	"fixture_namespace" text NOT NULL,
	"publication_operation_id" uuid NOT NULL,
	"publication_receipt_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"maintenance_operation_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"epoch" bigint NOT NULL,
	"runtime_revision" text NOT NULL,
	"policy_revision" text NOT NULL,
	"mode" text NOT NULL,
	"expected_brief_revision" bigint NOT NULL,
	"selected_source_refs" jsonb NOT NULL,
	"scope_digest" text NOT NULL,
	"request_digest" text NOT NULL,
	"state" text NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"claim_fence" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_runtime_case_brief_maintenance_work_pk" PRIMARY KEY("fixture_namespace","publication_operation_id"),
	CONSTRAINT "shared_runtime_case_brief_maintenance_work_identity_check" CHECK (char_length(btrim("shared_runtime_case_brief_maintenance_work"."fixture_namespace")) > 0
        and char_length(btrim("shared_runtime_case_brief_maintenance_work"."runtime_revision")) > 0
        and char_length(btrim("shared_runtime_case_brief_maintenance_work"."policy_revision")) > 0
        and "shared_runtime_case_brief_maintenance_work"."epoch" >= 0
        and "shared_runtime_case_brief_maintenance_work"."expected_brief_revision" >= 0
        and "shared_runtime_case_brief_maintenance_work"."claim_fence" >= 0
        and "shared_runtime_case_brief_maintenance_work"."scope_digest" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_case_brief_maintenance_work"."request_digest" ~ '^[a-f0-9]{64}$'
        and jsonb_typeof("shared_runtime_case_brief_maintenance_work"."selected_source_refs") = 'array'
        and jsonb_array_length("shared_runtime_case_brief_maintenance_work"."selected_source_refs") > 0),
	CONSTRAINT "shared_runtime_case_brief_maintenance_work_mode_check" CHECK ("shared_runtime_case_brief_maintenance_work"."mode" in ('ordinary', 'rebuild')),
	CONSTRAINT "shared_runtime_case_brief_maintenance_work_lease_check" CHECK (case
        when "shared_runtime_case_brief_maintenance_work"."state" = 'queued' then
          "shared_runtime_case_brief_maintenance_work"."lease_owner" is null
          and "shared_runtime_case_brief_maintenance_work"."lease_expires_at" is null
          and "shared_runtime_case_brief_maintenance_work"."claim_fence" = 0
        when "shared_runtime_case_brief_maintenance_work"."state" = 'claimed' then
          "shared_runtime_case_brief_maintenance_work"."lease_owner" is not null
          and char_length(btrim("shared_runtime_case_brief_maintenance_work"."lease_owner")) > 0
          and "shared_runtime_case_brief_maintenance_work"."lease_expires_at" is not null
          and "shared_runtime_case_brief_maintenance_work"."claim_fence" > 0
        else false
      end)
);
--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" ADD CONSTRAINT "shared_runtime_case_brief_maintenance_work_publication_fk" FOREIGN KEY ("fixture_namespace","publication_operation_id") REFERENCES "public"."shared_runtime_publications"("fixture_namespace","operation_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_case_brief_maintenance_work_namespace_operation_unique" ON "shared_runtime_case_brief_maintenance_work" USING btree ("fixture_namespace","maintenance_operation_id");