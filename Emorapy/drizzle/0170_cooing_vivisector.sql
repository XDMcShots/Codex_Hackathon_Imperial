ALTER TABLE "shared_runtime_case_brief_maintenance_work" DROP CONSTRAINT "shared_runtime_case_brief_maintenance_work_prepared_count_plan_check";--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" ADD CONSTRAINT "shared_runtime_case_brief_maintenance_work_prepared_count_plan_check" CHECK (case
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan" is null then true
        when "shared_runtime_case_brief_maintenance_work"."mode" <> 'ordinary' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan") is distinct from 'object' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_full_candidate_v1'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_index_v2' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' is distinct from 'pending'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' is distinct from 'counted' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'workRequestDigest' is null then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'workRequestDigest' !~ '^[a-f0-9]{64}$' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'workRequestDigest' <> "shared_runtime_case_brief_maintenance_work"."request_digest" then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'selectedSourceIds') is distinct from 'array' then false
        when jsonb_array_length("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'selectedSourceIds') = 0 then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_index_v2'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' = 'pending'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'projection' is not null then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_index_v2'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' = 'counted'
          and jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'projection') is distinct from 'string' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_index_v2'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' = 'counted'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'projection' not in ('full', 'issue_index') then false
        else true
      end);