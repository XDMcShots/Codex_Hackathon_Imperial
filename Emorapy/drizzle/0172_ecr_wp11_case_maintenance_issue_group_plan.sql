ALTER TABLE "shared_runtime_case_brief_maintenance_work" DROP CONSTRAINT "shared_runtime_case_brief_maintenance_work_prepared_count_plan_check";--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" DROP CONSTRAINT "shared_runtime_case_brief_maintenance_work_capacity_evidence_check";--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" ADD CONSTRAINT "shared_runtime_case_brief_maintenance_work_prepared_count_plan_check" CHECK (case
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan" is null then true
        when "shared_runtime_case_brief_maintenance_work"."mode" <> 'ordinary' then false
        when jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan") is distinct from 'object' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_full_candidate_v1'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_index_v2'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_group_v3' then false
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
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' = 'pending'
          and ("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'projection' is not null
            or "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'indexFocus' is not null
            or "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'issueItems' is not null) then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' = 'counted'
          and jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'projection') is distinct from 'string' then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' = 'counted'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'projection' not in ('full', 'issue_index') then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'indexFocus' is not null
          and ("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'projection' is distinct from 'issue_index'
            or jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'indexFocus') is distinct from 'object'
            or jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'indexFocus'->'issueId') is distinct from 'string'
            or char_length(btrim("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'indexFocus'->>'issueId')) = 0
            or jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'indexFocus'->'proofDigest') is distinct from 'string'
            or "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'indexFocus'->>'proofDigest' !~ '^[a-f0-9]{64}$'
            or jsonb_array_length("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'selectedSourceIds') <> 1
            or "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'issueItems' is not null) then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'issueItems' is not null
          and ("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'state' is distinct from 'counted'
            or "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'projection' is distinct from 'issue_index'
            or jsonb_typeof("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'issueItems') is distinct from 'array'
            or jsonb_array_length("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'selectedSourceIds') <> 1
            or "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'indexFocus' is not null) then false
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' = 'ecr_case_maintenance_issue_group_v3'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'issueItems' is not null
          and (jsonb_array_length("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'issueItems') = 0
            or jsonb_array_length("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'issueItems') <> jsonb_array_length(
              jsonb_path_query_array(
                "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->'issueItems',
                'strict $[*] ? (@.type() == "object" && exists(@.issueId ? (@.type() == "string" && @ like_regex "[^[:space:]]")) && exists(@.contentDigest ? (@.type() == "string" && @ like_regex "^[a-f0-9]{64}$")))',
                '{}'::jsonb,
                true
              )
            )) then false
        else true
      end);--> statement-breakpoint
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
        when "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_index_v2'
          and "shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_group_v3' then false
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
        when ("shared_runtime_case_brief_maintenance_work"."capacity_evidence" ? 'issueGroup')
          and ("shared_runtime_case_brief_maintenance_work"."prepared_count_plan"->>'schemaVersion' is distinct from 'ecr_case_maintenance_issue_group_v3'
            or "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->>'projection' is distinct from 'issue_index'
            or jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'issueGroup') is distinct from 'object'
            or jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'issueGroup'->'issueId') is distinct from 'string'
            or char_length(btrim("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'issueGroup'->>'issueId')) = 0
            or jsonb_typeof("shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'issueGroup'->'contentDigest') is distinct from 'string'
            or "shared_runtime_case_brief_maintenance_work"."capacity_evidence"->'issueGroup'->>'contentDigest' !~ '^[a-f0-9]{64}$'
            or "shared_runtime_case_brief_maintenance_work"."capacity_evidence" ? 'indexFocus') then false
        else true
      end);