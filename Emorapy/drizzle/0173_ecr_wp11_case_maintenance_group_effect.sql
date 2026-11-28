ALTER TABLE "shared_runtime_case_brief_maintenance_receipts" ADD COLUMN "group_effect_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_receipts" ADD CONSTRAINT "shared_runtime_case_brief_receipts_group_effect_check" CHECK (case
        when "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence" is null then true
        when jsonb_typeof("shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence") is distinct from 'object' then false
        when "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence" <> jsonb_build_object(
          'schemaVersion', "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->'schemaVersion',
          'issueId', "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->'issueId',
          'beforeContentDigest', "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->'beforeContentDigest',
          'afterContentDigest', "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->'afterContentDigest'
        ) then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->'schemaVersion') is distinct from 'string' then false
        when "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->>'schemaVersion' is distinct from 'ecr_case_maintenance_group_effect_v1' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->'issueId') is distinct from 'string' then false
        when "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->>'issueId' !~ '[^[:space:]]' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->'beforeContentDigest') is distinct from 'string' then false
        when "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->>'beforeContentDigest' !~ '^[a-f0-9]{64}$' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->'afterContentDigest') is distinct from 'string' then false
        when "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->>'afterContentDigest' !~ '^[a-f0-9]{64}$' then false
        when "shared_runtime_case_brief_maintenance_receipts"."outcome" = 'noop'
          and "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->>'beforeContentDigest' is distinct from "shared_runtime_case_brief_maintenance_receipts"."group_effect_evidence"->>'afterContentDigest' then false
        else true
      end);