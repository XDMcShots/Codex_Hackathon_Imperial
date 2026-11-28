ALTER TABLE "shared_runtime_case_brief_maintenance_work" DROP CONSTRAINT "shared_runtime_case_brief_maintenance_work_identity_check";--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" DROP CONSTRAINT "shared_runtime_case_brief_maintenance_work_lease_check";--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" ADD COLUMN "dispatch_deadline_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" ADD CONSTRAINT "shared_runtime_case_brief_maintenance_work_identity_check" CHECK (char_length(btrim("shared_runtime_case_brief_maintenance_work"."fixture_namespace")) > 0
        and char_length(btrim("shared_runtime_case_brief_maintenance_work"."runtime_revision")) > 0
        and char_length(btrim("shared_runtime_case_brief_maintenance_work"."policy_revision")) > 0
        and "shared_runtime_case_brief_maintenance_work"."epoch" >= 0
        and "shared_runtime_case_brief_maintenance_work"."expected_brief_revision" >= 0
        and "shared_runtime_case_brief_maintenance_work"."claim_fence" >= 0
        and ("shared_runtime_case_brief_maintenance_work"."dispatch_deadline_at" is null or "shared_runtime_case_brief_maintenance_work"."dispatch_deadline_at" > "shared_runtime_case_brief_maintenance_work"."created_at")
        and "shared_runtime_case_brief_maintenance_work"."scope_digest" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_case_brief_maintenance_work"."request_digest" ~ '^[a-f0-9]{64}$'
        and jsonb_typeof("shared_runtime_case_brief_maintenance_work"."selected_source_refs") = 'array'
        and jsonb_array_length("shared_runtime_case_brief_maintenance_work"."selected_source_refs") > 0);--> statement-breakpoint
ALTER TABLE "shared_runtime_case_brief_maintenance_work" ADD CONSTRAINT "shared_runtime_case_brief_maintenance_work_lease_check" CHECK (case
        when "shared_runtime_case_brief_maintenance_work"."state" = 'queued' then
          "shared_runtime_case_brief_maintenance_work"."lease_owner" is null
          and "shared_runtime_case_brief_maintenance_work"."lease_expires_at" is null
          and "shared_runtime_case_brief_maintenance_work"."claim_fence" = 0
          and "shared_runtime_case_brief_maintenance_work"."terminal_attempt_id" is null
          and "shared_runtime_case_brief_maintenance_work"."terminal_result_digest" is null
          and "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" is null
          and "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" is null
        when "shared_runtime_case_brief_maintenance_work"."state" = 'claimed' then
          "shared_runtime_case_brief_maintenance_work"."lease_owner" is not null
          and char_length(btrim("shared_runtime_case_brief_maintenance_work"."lease_owner")) > 0
          and "shared_runtime_case_brief_maintenance_work"."lease_expires_at" is not null
          and "shared_runtime_case_brief_maintenance_work"."claim_fence" > 0
          and case
            when "shared_runtime_case_brief_maintenance_work"."terminal_attempt_id" is null then
              "shared_runtime_case_brief_maintenance_work"."terminal_result_digest" is null
              and "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" is null
              and "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" is null
            else
              "shared_runtime_case_brief_maintenance_work"."terminal_attempt_id" is not null
              and "shared_runtime_case_brief_maintenance_work"."terminal_result_digest" is not null
              and "shared_runtime_case_brief_maintenance_work"."terminal_result_digest" ~ '^[a-f0-9]{64}$'
              and "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" is not null
              and "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" = 'case_maintenance_proposal'
              and "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" is not null
              and "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" in (
                'applied', 'noop', 'replayed', 'conflict', 'stale',
                'authority_changed', 'invalid_input', 'not_required'
              )
          end
        when "shared_runtime_case_brief_maintenance_work"."state" in ('terminal', 'needs_reconciliation') then
          "shared_runtime_case_brief_maintenance_work"."lease_owner" is null
          and "shared_runtime_case_brief_maintenance_work"."lease_expires_at" is null
          and "shared_runtime_case_brief_maintenance_work"."claim_fence" > 0
          and "shared_runtime_case_brief_maintenance_work"."terminal_attempt_id" is not null
          and "shared_runtime_case_brief_maintenance_work"."terminal_result_digest" is not null
          and "shared_runtime_case_brief_maintenance_work"."terminal_result_digest" ~ '^[a-f0-9]{64}$'
          and "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" is not null
          and "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" in (
            'case_maintenance_proposal',
            'case_maintenance_no_change',
            'failed_known',
            'outcome_unknown',
            'not_sent',
            'recovery_without_result'
          )
          and case
            when "shared_runtime_case_brief_maintenance_work"."state" = 'needs_reconciliation' then
              "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" is not null
              and "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" = 'case_maintenance_proposal'
              and "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" is null
            when "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" = 'case_maintenance_proposal' then
              "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" is not null
              and "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" in (
                'applied', 'noop', 'replayed', 'conflict', 'stale',
                'authority_changed', 'invalid_input', 'not_required'
              )
            else "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" is null
          end
        when "shared_runtime_case_brief_maintenance_work"."state" = 'expired_before_dispatch' then
          "shared_runtime_case_brief_maintenance_work"."dispatch_deadline_at" is not null
          and "shared_runtime_case_brief_maintenance_work"."updated_at" >= "shared_runtime_case_brief_maintenance_work"."dispatch_deadline_at"
          and "shared_runtime_case_brief_maintenance_work"."lease_owner" is null
          and "shared_runtime_case_brief_maintenance_work"."lease_expires_at" is null
          and "shared_runtime_case_brief_maintenance_work"."terminal_attempt_id" is null
          and "shared_runtime_case_brief_maintenance_work"."terminal_result_digest" is null
          and "shared_runtime_case_brief_maintenance_work"."terminal_outcome_kind" is null
          and "shared_runtime_case_brief_maintenance_work"."terminal_effect_status" is null
        else false
      end);