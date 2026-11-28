ALTER TABLE "ai_interventions" DROP CONSTRAINT "ai_interventions_source_time_shape";--> statement-breakpoint
ALTER TABLE "ai_interventions" ADD CONSTRAINT "ai_interventions_source_time_shape" CHECK (((
          "ai_interventions"."source_time_compatibility_revision" is null
          and "ai_interventions"."source_time_selector_revision" is null
          and "ai_interventions"."source_time_source_set_digest" is null
        ) or (
          "ai_interventions"."source_time_compatibility_revision" is not null
          and "ai_interventions"."source_time_compatibility_revision" > 0
          and "ai_interventions"."source_time_selector_revision" is not null
          and "ai_interventions"."source_time_selector_revision" = 'ctx004a.v1'
          and "ai_interventions"."source_time_source_set_digest" is not null
          and "ai_interventions"."source_time_source_set_digest" ~ '^[a-f0-9]{64}$'
        )) is true);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ai_interventions_guard_source_time_authority"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."source_time_compatibility_revision" IS NULL
      OR NEW."source_time_selector_revision" IS NULL
      OR NEW."source_time_source_set_digest" IS NULL THEN
      RAISE EXCEPTION 'ctx004a_write_fence: New AI intervention source-time authority is required';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."source_time_compatibility_revision" IS DISTINCT FROM OLD."source_time_compatibility_revision"
    OR NEW."source_time_selector_revision" IS DISTINCT FROM OLD."source_time_selector_revision"
    OR NEW."source_time_source_set_digest" IS DISTINCT FROM OLD."source_time_source_set_digest"
  THEN
    RAISE EXCEPTION 'ctx004a_write_fence: AI intervention source-time authority is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "ai_interventions_require_source_time_authority"
BEFORE INSERT
ON "ai_interventions"
FOR EACH ROW
EXECUTE FUNCTION "ai_interventions_guard_source_time_authority"();
