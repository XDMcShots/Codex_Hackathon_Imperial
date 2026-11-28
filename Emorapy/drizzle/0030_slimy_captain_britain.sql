ALTER TABLE "activity_rounds" DROP CONSTRAINT "activity_rounds_shape";--> statement-breakpoint
ALTER TABLE "activity_rounds" ADD COLUMN "source_agreement_latest_version" bigint NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_rounds" ADD COLUMN "source_agreement_active_version" bigint;--> statement-breakpoint
ALTER TABLE "activity_rounds" ADD COLUMN "source_agreement_unresolved_id" uuid;--> statement-breakpoint
ALTER TABLE "activity_rounds" ADD CONSTRAINT "activity_rounds_source_agreement_unresolved_id_agreement_unresolved_records_id_fk" FOREIGN KEY ("source_agreement_unresolved_id") REFERENCES "public"."agreement_unresolved_records"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_rounds" ADD CONSTRAINT "activity_rounds_shape" CHECK ("activity_rounds"."version" > 0
        and "activity_rounds"."source_agreement_latest_version" >= 0
        and (("activity_rounds"."source_agreement_active_version" is not null and "activity_rounds"."source_agreement_unresolved_id" is null)
          or ("activity_rounds"."source_agreement_active_version" is null and "activity_rounds"."source_agreement_unresolved_id" is not null))
        and char_length("activity_rounds"."catalog_version") between 1 and 80
        and (
          ("activity_rounds"."status" = 'open' and "activity_rounds"."matched_candidate_id" is null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is null)
          or ("activity_rounds"."status" = 'awaiting_confirmation' and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is null)
          or ("activity_rounds"."status" = 'no_plan' and "activity_rounds"."matched_candidate_id" is null and "activity_rounds"."plan_id" is null and "activity_rounds"."resolved_at" is not null)
          or ("activity_rounds"."status" = 'plan_active' and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is not null and "activity_rounds"."resolved_at" is not null)
          or ("activity_rounds"."status" = 'cancelled' and "activity_rounds"."matched_candidate_id" is not null and "activity_rounds"."plan_id" is not null and "activity_rounds"."resolved_at" is not null)
        ));