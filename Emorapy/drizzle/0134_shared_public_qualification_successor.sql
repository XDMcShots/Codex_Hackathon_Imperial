CREATE TABLE "provider_public_qualifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"predecessor_breaker_id" uuid NOT NULL,
	"predecessor_revision" bigint NOT NULL,
	"predecessor_profile_digest" text NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"decision_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_public_qualifications_profile_identity" UNIQUE("fixture_namespace","id","provider_execution_profile_digest"),
	CONSTRAINT "provider_public_qualifications_predecessor_unique" UNIQUE("fixture_namespace","predecessor_breaker_id","predecessor_revision"),
	CONSTRAINT "provider_public_qualifications_decision_unique" UNIQUE("fixture_namespace","decision_digest"),
	CONSTRAINT "provider_public_qualifications_identity_check" CHECK (
      length("provider_public_qualifications"."fixture_namespace") between 1 and 128
      and "provider_public_qualifications"."predecessor_revision" > 0 and "provider_public_qualifications"."predecessor_revision" <= 9007199254740991
      and "provider_public_qualifications"."predecessor_profile_digest" ~ '^[a-f0-9]{64}$'
      and "provider_public_qualifications"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
      and "provider_public_qualifications"."decision_digest" ~ '^[a-f0-9]{64}$'
    )
);
--> statement-breakpoint
DROP INDEX "provider_semantic_breakers_scope_unique";--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD COLUMN "public_qualification_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_public_qualifications" ADD CONSTRAINT "provider_public_qualifications_predecessor_fk" FOREIGN KEY ("fixture_namespace","predecessor_breaker_id") REFERENCES "public"."provider_semantic_breakers"("fixture_namespace","breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD CONSTRAINT "provider_semantic_breakers_public_qualification_fk" FOREIGN KEY ("fixture_namespace","public_qualification_id","provider_execution_profile_digest") REFERENCES "public"."provider_public_qualifications"("fixture_namespace","id","provider_execution_profile_digest") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_semantic_breakers_public_qualification_unique" ON "provider_semantic_breakers" USING btree ("fixture_namespace","public_qualification_id") WHERE "provider_semantic_breakers"."public_qualification_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_semantic_breakers_scope_unique" ON "provider_semantic_breakers" USING btree ("fixture_namespace","credential_profile_key","project_key_digest","endpoint_class","approved_model_mapping_digest","config_family_key","breaker_class") WHERE "provider_semantic_breakers"."qualification_epoch_id" is null and "provider_semantic_breakers"."public_qualification_id" is null;--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD CONSTRAINT "provider_semantic_breakers_public_qualification_shape" CHECK ("provider_semantic_breakers"."public_qualification_id" is null or ("provider_semantic_breakers"."qualification_epoch_id" is null and "provider_semantic_breakers"."breaker_class" = 'base_transport' and "provider_semantic_breakers"."continuity_profile_digest" is null));
--> statement-breakpoint
CREATE FUNCTION provider_public_qualification_admission_v1() RETURNS trigger AS $$
DECLARE predecessor provider_semantic_breakers%ROWTYPE;
BEGIN
  SELECT * INTO predecessor FROM provider_semantic_breakers
    WHERE fixture_namespace = NEW.fixture_namespace AND breaker_id = NEW.predecessor_breaker_id FOR UPDATE;
  IF NOT FOUND OR predecessor.state <> 'open' OR predecessor.breaker_class <> 'base_transport'
    OR predecessor.qualification_epoch_id IS NOT NULL OR predecessor.continuity_profile_digest IS NOT NULL
    OR predecessor.config_family_key <> 'shared_direct_mention_v1'
    OR predecessor.revision <> NEW.predecessor_revision
    OR predecessor.provider_execution_profile_digest <> NEW.predecessor_profile_digest THEN
    RAISE EXCEPTION 'public_qualification_predecessor_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_public_qualification_admission BEFORE INSERT ON provider_public_qualifications
FOR EACH ROW EXECUTE FUNCTION provider_public_qualification_admission_v1();
--> statement-breakpoint
CREATE TRIGGER provider_public_qualification_immutable BEFORE UPDATE OR DELETE ON provider_public_qualifications
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE FUNCTION provider_public_qualification_breaker_admission_v1() RETURNS trigger AS $$
DECLARE qualification provider_public_qualifications%ROWTYPE;
DECLARE predecessor provider_semantic_breakers%ROWTYPE;
BEGIN
  IF NEW.public_qualification_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO qualification FROM provider_public_qualifications
    WHERE fixture_namespace = NEW.fixture_namespace AND id = NEW.public_qualification_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'public_qualification_missing'; END IF;
  SELECT * INTO predecessor FROM provider_semantic_breakers
    WHERE fixture_namespace = NEW.fixture_namespace AND breaker_id = qualification.predecessor_breaker_id FOR SHARE;
  IF NOT FOUND OR predecessor.state <> 'open' OR predecessor.revision <> qualification.predecessor_revision
    OR predecessor.provider_execution_profile_digest <> qualification.predecessor_profile_digest
    OR predecessor.breaker_class <> 'base_transport' OR predecessor.qualification_epoch_id IS NOT NULL
    OR NEW.breaker_id = predecessor.breaker_id
    OR NEW.provider_execution_profile_digest <> qualification.provider_execution_profile_digest
    OR NEW.decision_digest <> qualification.decision_digest
    OR NEW.credential_profile_key <> predecessor.credential_profile_key
    OR NEW.project_key_digest <> predecessor.project_key_digest
    OR NEW.endpoint_class <> predecessor.endpoint_class
    OR NEW.approved_model_mapping_digest <> predecessor.approved_model_mapping_digest
    OR NEW.config_family_key <> predecessor.config_family_key
    OR NEW.breaker_class <> 'base_transport' OR NEW.continuity_profile_digest IS NOT NULL
    OR NEW.qualification_epoch_id IS NOT NULL OR NEW.state <> 'closed' OR NEW.revision <> 1 THEN
    RAISE EXCEPTION 'public_qualification_breaker_not_bound';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_public_qualification_breaker_admission BEFORE INSERT ON provider_semantic_breakers
FOR EACH ROW EXECUTE FUNCTION provider_public_qualification_breaker_admission_v1();
--> statement-breakpoint
CREATE FUNCTION provider_public_qualification_link_immutable_v1() RETURNS trigger AS $$
BEGIN
  IF NEW.public_qualification_id IS DISTINCT FROM OLD.public_qualification_id THEN
    RAISE EXCEPTION 'public_qualification_link_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_public_qualification_link_immutable BEFORE UPDATE ON provider_semantic_breakers
FOR EACH ROW EXECUTE FUNCTION provider_public_qualification_link_immutable_v1();
