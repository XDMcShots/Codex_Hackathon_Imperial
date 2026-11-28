ALTER TABLE "ai_interventions" ADD COLUMN "direct_mention_claim_runtime" text;--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_direct_mention_claim_runtime_check" CHECK ("ai_interventions"."direct_mention_claim_runtime" is null or (
        "ai_interventions"."direct_mention_claim_runtime" = 'local_fake_p1_v1'
        and "ai_interventions"."trigger_type"::text = 'direct_mention'
        and "ai_interventions"."task_id"::text = 'AI-SHR-CONVERSE-001'
        and "ai_interventions"."prompt_version" = 'p1'
        and "ai_interventions"."started_at" is not null
      ) is true);