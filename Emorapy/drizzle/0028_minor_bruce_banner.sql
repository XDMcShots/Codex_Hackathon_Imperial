ALTER TABLE "agreement_versions" DROP CONSTRAINT "agreement_versions_shape";--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD COLUMN "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
UPDATE "agreement_versions" SET "activated_at" = "resolved_at" WHERE "status" = 'active';--> statement-breakpoint
UPDATE "agreement_versions" SET "activated_at" = "resolved_at", "retired_at" = "resolved_at" WHERE "status" = 'retired';--> statement-breakpoint
UPDATE "agreement_versions" SET "superseded_at" = "resolved_at" WHERE "status" = 'superseded';--> statement-breakpoint
ALTER TABLE "agreement_unresolved_records" ADD CONSTRAINT "agreement_unresolved_records_source_frame_id_shared_frames_id_fk" FOREIGN KEY ("source_frame_id") REFERENCES "public"."shared_frames"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_source_frame_id_shared_frames_id_fk" FOREIGN KEY ("source_frame_id") REFERENCES "public"."shared_frames"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_shape" CHECK ("agreement_versions"."version" > 0
        and "agreement_versions"."source_frame_version" > 0
        and ("agreement_versions"."supersedes_version" is null or "agreement_versions"."supersedes_version" < "agreement_versions"."version")
        and "agreement_versions"."source_manifest_hash" ~ '^[a-f0-9]{64}$'
        and char_length("agreement_versions"."exact_text") between 1 and 1500
        and char_length("agreement_versions"."purpose") between 1 and 500
        and char_length("agreement_versions"."expected_action") between 1 and 500
        and char_length("agreement_versions"."trigger") between 1 and 500
        and char_length("agreement_versions"."fallback") between 1 and 500
        and char_length("agreement_versions"."review_condition") between 1 and 500
        and (("agreement_versions"."responsibility_kind" = 'both' and "agreement_versions"."responsible_user_id" is null) or ("agreement_versions"."responsibility_kind" = 'participant' and "agreement_versions"."responsible_user_id" is not null))
        and (("agreement_versions"."author_kind" = 'participant' and "agreement_versions"."proposer_user_id" is not null and "agreement_versions"."ai_run_id" is null)
          or ("agreement_versions"."author_kind" = 'ai_draft' and "agreement_versions"."proposer_user_id" is null and "agreement_versions"."ai_run_id" is not null)
          or ("agreement_versions"."author_kind" = 'participant_from_ai_draft' and "agreement_versions"."proposer_user_id" is not null and "agreement_versions"."ai_run_id" is not null))
        and (
          ("agreement_versions"."status" = 'proposed' and "agreement_versions"."resolved_at" is null and "agreement_versions"."activated_at" is null and "agreement_versions"."retired_at" is null and "agreement_versions"."superseded_at" is null)
          or ("agreement_versions"."status" in ('revision_requested', 'rejected', 'unresolved') and "agreement_versions"."resolved_at" is not null and "agreement_versions"."activated_at" is null and "agreement_versions"."retired_at" is null and "agreement_versions"."superseded_at" is null)
          or ("agreement_versions"."status" = 'active' and "agreement_versions"."resolved_at" is not null and "agreement_versions"."activated_at" is not null and "agreement_versions"."retired_at" is null and "agreement_versions"."superseded_at" is null)
          or ("agreement_versions"."status" = 'retired' and "agreement_versions"."resolved_at" is not null and "agreement_versions"."activated_at" is not null and "agreement_versions"."retired_at" is not null and "agreement_versions"."superseded_at" is null)
          or ("agreement_versions"."status" = 'superseded' and "agreement_versions"."resolved_at" is not null and "agreement_versions"."retired_at" is null and "agreement_versions"."superseded_at" is not null)
        ));
