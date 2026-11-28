ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_authority_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_authority_shape" CHECK ("ai_interventions"."charter_version" > 0
        and (
          ("ai_interventions"."trigger_type"::text = 'direct_mention'
            and "ai_interventions"."task_id"::text in ('AI-SHR-CONVERSE-001', 'AI-SHR-INTERVENE-001')
            and "ai_interventions"."initiator_type" = 'participant'
            and "ai_interventions"."actor_user_id" is not null
            and "ai_interventions"."direct_mention_message_id" is not null
            and "ai_interventions"."trigger_candidate_key" is null
            and "ai_interventions"."boundary_message_id" is null
            and "ai_interventions"."boundary_room_version" is null
            and "ai_interventions"."boundary_eligible_at" is null)
          or ("ai_interventions"."trigger_type"::text in ('clarify_fact_perspective_boundary', 'offer_perspective_exchange')
            and "ai_interventions"."task_id"::text = 'AI-SHR-INTERVENE-001'
            and "ai_interventions"."initiator_type" = 'server_policy'
            and "ai_interventions"."actor_user_id" is null
            and "ai_interventions"."direct_mention_message_id" is null
            and "ai_interventions"."trigger_candidate_key" ~ '^[a-f0-9]{64}$'
            and "ai_interventions"."boundary_message_id" is not null
            and "ai_interventions"."boundary_room_version" > 0
            and "ai_interventions"."boundary_eligible_at" is not null)
          or ("ai_interventions"."trigger_type"::text = 'clarify_fact_perspective_boundary'
            and "ai_interventions"."task_id"::text = 'AI-SHR-INTERVENE-001'
            and "ai_interventions"."initiator_type" = 'participant'
            and "ai_interventions"."actor_user_id" is not null
            and "ai_interventions"."direct_mention_message_id" is null
            and "ai_interventions"."trigger_candidate_key" ~ '^[a-f0-9]{64}$'
            and "ai_interventions"."boundary_message_id" is not null
            and "ai_interventions"."boundary_room_version" > 0
            and "ai_interventions"."boundary_eligible_at" is null)
        ));