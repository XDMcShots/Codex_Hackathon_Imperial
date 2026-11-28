ALTER TABLE "shared_runtime_case_brief_maintenance_work" ADD COLUMN "capacity_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" ADD CONSTRAINT "shared_runtime_case_brief_maintenance_work_capacity_evidence_check" CHECK (case
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence" is null then true
        when "shared_runtime_case_brief_maintenance_work"."mode" is distinct from 'ordinary' then false
        when "shared_runtime_case_brief_maintenance_work"."state" is distinct from 'capacity_exceeded_before_dispatch' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence") is distinct from 'object' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'schemaVersion' is distinct from 'ecr_case_maintenance_single_source_capacity_v1' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'workRequestDigest' is null then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'workRequestDigest' !~ '^[a-f0-9]{64}$' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'workRequestDigest' is distinct from "shared_runtime_case_brief_maintenance_work"."request_digest" then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef') is distinct from 'object' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef'->>'sourceId' is null then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef'->>'sourceId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef'->>'threadId' is distinct from "shared_runtime_case_brief_maintenance_work"."room_id"::text then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef'->'author') is distinct from 'object' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef'->'author'->>'kind' is distinct from 'human' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef'->'author'->'actorId') is distinct from 'string' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'sourceContentHash' is null then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'sourceContentHash' !~ '^[a-f0-9]{64}$' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'projection' is distinct from 'full'
          and "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'projection' is distinct from 'issue_index' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'preparedRequestDigest' is null then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'preparedRequestDigest' !~ '^[a-f0-9]{64}$' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'preparedProjectionDigest' is null then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'preparedProjectionDigest' !~ '^[a-f0-9]{64}$' then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'profileDigest' is null then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'profileDigest' !~ '^[a-f0-9]{64}$' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'inputTokens') is distinct from 'number' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'maxInputTokens') is distinct from 'number' then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'inputTokens')::numeric <> trunc(("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'inputTokens')::numeric) then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'maxInputTokens')::numeric <> trunc(("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'maxInputTokens')::numeric) then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'inputTokens')::numeric < 0 then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'inputTokens')::numeric > 9007199254740991 then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'maxInputTokens')::numeric <= 0 then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'maxInputTokens')::numeric > 9007199254740991 then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'inputTokens')::numeric <= ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'maxInputTokens')::numeric then false
        when "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'method' is distinct from 'provider_input_tokens' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan") is distinct from 'object' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_index_v2' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' is distinct from 'pending' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'selectedSourceIds') is distinct from 'array' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'selectedSourceIds'->>0 is distinct from "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef'->>'sourceId' then false
        when not ("shared_runtime_case_brief_maintenance_work"."selected_source_refs" @> jsonb_build_array("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'selectedSourceRef')) then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence" ? 'indexFocus')
          and "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'projection' is distinct from 'issue_index' then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence" ? 'indexFocus')
          and jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'indexFocus') is distinct from 'object' then false
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence" ? 'indexFocus')
          and ("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'indexFocus'->>'issueId' is null
            or char_length(btrim("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'indexFocus'->>'issueId')) = 0
            or "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'indexFocus'->>'proofDigest' is null
            or "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'indexFocus'->>'proofDigest' !~ '^[a-f0-9]{64}$') then false
        else true
      end);