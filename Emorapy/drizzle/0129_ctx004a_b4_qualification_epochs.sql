CREATE TABLE "provider_semantic_qualification_epochs" (
	"epoch_id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"predecessor_breaker_id" uuid NOT NULL,
	"predecessor_revision" bigint NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"scope_digest" text NOT NULL,
	"operation_scope_key_digest" text NOT NULL,
	"task_id" text NOT NULL,
	"decision_digest" text NOT NULL,
	"not_before" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ceiling_nano_usd" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_semantic_epochs_namespace_identity_unique" UNIQUE("fixture_namespace","epoch_id"),
	CONSTRAINT "provider_semantic_epochs_identity_check" CHECK (
      length("provider_semantic_qualification_epochs"."fixture_namespace") between 1 and 128
      and "provider_semantic_qualification_epochs"."predecessor_revision" > 0 and "provider_semantic_qualification_epochs"."predecessor_revision" <= 9007199254740991
      and "provider_semantic_qualification_epochs"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
      and "provider_semantic_qualification_epochs"."scope_digest" ~ '^[a-f0-9]{64}$'
      and "provider_semantic_qualification_epochs"."operation_scope_key_digest" ~ '^[a-f0-9]{64}$'
      and "provider_semantic_qualification_epochs"."decision_digest" ~ '^[a-f0-9]{64}$'
      and "provider_semantic_qualification_epochs"."task_id" = 'AI-SHR-CONVERSE-001'),
	CONSTRAINT "provider_semantic_epochs_window_check" CHECK ("provider_semantic_qualification_epochs"."expires_at" > "provider_semantic_qualification_epochs"."not_before" and "provider_semantic_qualification_epochs"."expires_at" <= "provider_semantic_qualification_epochs"."not_before" + interval '1 hour'),
	CONSTRAINT "provider_semantic_epochs_ceiling_check" CHECK ("provider_semantic_qualification_epochs"."ceiling_nano_usd" > 0 and "provider_semantic_qualification_epochs"."ceiling_nano_usd" <= 9007199254740991)
);
--> statement-breakpoint
DROP INDEX "provider_semantic_breakers_scope_unique";--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD COLUMN "qualification_epoch_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_scoped_rollout_authorities" ADD COLUMN "qualification_epoch_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_scoped_rollout_authorities" ADD COLUMN "claimed_projection_hash" text;--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD COLUMN "qualification_epoch_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_semantic_qualification_epochs" ADD CONSTRAINT "provider_semantic_qualification_epochs_predecessor_breaker_id_provider_semantic_breakers_breaker_id_fk" FOREIGN KEY ("predecessor_breaker_id") REFERENCES "public"."provider_semantic_breakers"("breaker_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_semantic_epochs_decision_unique" ON "provider_semantic_qualification_epochs" USING btree ("fixture_namespace","decision_digest");--> statement-breakpoint
ALTER TABLE "provider_exposure_attempts" ADD CONSTRAINT "provider_exposure_attempts_qualification_epoch_id_provider_semantic_qualification_epochs_epoch_id_fk" FOREIGN KEY ("qualification_epoch_id") REFERENCES "public"."provider_semantic_qualification_epochs"("epoch_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_scoped_rollout_authorities" ADD CONSTRAINT "provider_scoped_rollout_authorities_qualification_epoch_id_provider_semantic_qualification_epochs_epoch_id_fk" FOREIGN KEY ("qualification_epoch_id") REFERENCES "public"."provider_semantic_qualification_epochs"("epoch_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD CONSTRAINT "provider_semantic_breakers_qualification_epoch_id_provider_semantic_qualification_epochs_epoch_id_fk" FOREIGN KEY ("qualification_epoch_id") REFERENCES "public"."provider_semantic_qualification_epochs"("epoch_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_exposure_attempts_epoch_unique" ON "provider_exposure_attempts" USING btree ("fixture_namespace","qualification_epoch_id") WHERE "provider_exposure_attempts"."qualification_epoch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_scoped_rollout_epoch_unique" ON "provider_scoped_rollout_authorities" USING btree ("fixture_namespace","qualification_epoch_id") WHERE "provider_scoped_rollout_authorities"."qualification_epoch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_semantic_breakers_epoch_unique" ON "provider_semantic_breakers" USING btree ("fixture_namespace","qualification_epoch_id") WHERE "provider_semantic_breakers"."qualification_epoch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_semantic_breakers_scope_unique" ON "provider_semantic_breakers" USING btree ("fixture_namespace","credential_profile_key","project_key_digest","endpoint_class","approved_model_mapping_digest","config_family_key","breaker_class") WHERE "provider_semantic_breakers"."qualification_epoch_id" is null;--> statement-breakpoint
ALTER TABLE "provider_scoped_rollout_authorities" ADD CONSTRAINT "provider_scoped_rollout_epoch_claim_check" CHECK (
      ("provider_scoped_rollout_authorities"."claimed_projection_hash" is null or "provider_scoped_rollout_authorities"."claimed_projection_hash" ~ '^[a-f0-9]{64}$')
      and ("provider_scoped_rollout_authorities"."qualification_epoch_id" is null or
        (("provider_scoped_rollout_authorities"."claimed_operation_id" is null and "provider_scoped_rollout_authorities"."claimed_projection_hash" is null)
        or ("provider_scoped_rollout_authorities"."claimed_operation_id" is not null and "provider_scoped_rollout_authorities"."claimed_projection_hash" is not null))));--> statement-breakpoint
ALTER TABLE "provider_semantic_breakers" ADD CONSTRAINT "provider_semantic_breakers_epoch_class_check" CHECK ("provider_semantic_breakers"."qualification_epoch_id" is null or ("provider_semantic_breakers"."breaker_class" = 'base_transport' and "provider_semantic_breakers"."continuity_profile_digest" is null));

--> statement-breakpoint
-- Qualification epochs are append-only prospective authority, not wire-profile resets.
CREATE FUNCTION provider_qualification_epoch_admission_v1() RETURNS trigger AS $$
DECLARE predecessor provider_semantic_breakers%ROWTYPE;
BEGIN
  SELECT * INTO predecessor FROM provider_semantic_breakers
  WHERE breaker_id = NEW.predecessor_breaker_id AND fixture_namespace = NEW.fixture_namespace FOR SHARE;
  IF NOT FOUND OR predecessor.state <> 'open'
    OR predecessor.breaker_class <> 'base_transport'
    OR predecessor.revision <> NEW.predecessor_revision
    OR predecessor.provider_execution_profile_digest <> NEW.provider_execution_profile_digest THEN
    RAISE EXCEPTION 'qualification_predecessor_not_current';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_qualification_epochs_admission BEFORE INSERT ON provider_semantic_qualification_epochs
FOR EACH ROW EXECUTE FUNCTION provider_qualification_epoch_admission_v1();
--> statement-breakpoint
CREATE TRIGGER provider_qualification_epochs_immutable BEFORE UPDATE OR DELETE ON provider_semantic_qualification_epochs
FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable_record_v1();
--> statement-breakpoint
CREATE FUNCTION provider_qualification_breaker_admission_v1() RETURNS trigger AS $$
DECLARE epoch provider_semantic_qualification_epochs%ROWTYPE;
DECLARE predecessor provider_semantic_breakers%ROWTYPE;
BEGIN
  IF NEW.qualification_epoch_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO epoch FROM provider_semantic_qualification_epochs
    WHERE epoch_id = NEW.qualification_epoch_id AND fixture_namespace = NEW.fixture_namespace;
  IF NOT FOUND THEN RAISE EXCEPTION 'qualification_epoch_missing'; END IF;
  SELECT * INTO predecessor FROM provider_semantic_breakers
    WHERE breaker_id = epoch.predecessor_breaker_id AND fixture_namespace = NEW.fixture_namespace;
  IF predecessor.state <> 'open' OR predecessor.revision <> epoch.predecessor_revision
    OR NEW.breaker_id = predecessor.breaker_id
    OR NEW.provider_execution_profile_digest <> epoch.provider_execution_profile_digest
    OR NEW.credential_profile_key <> predecessor.credential_profile_key
    OR NEW.project_key_digest <> predecessor.project_key_digest
    OR NEW.endpoint_class <> predecessor.endpoint_class
    OR NEW.approved_model_mapping_digest <> predecessor.approved_model_mapping_digest
    OR NEW.config_family_key <> predecessor.config_family_key
    OR NEW.breaker_class <> 'base_transport' OR NEW.continuity_profile_digest IS NOT NULL
    OR NEW.state <> 'closed' OR NEW.revision <> 1 OR NEW.decision_digest <> epoch.decision_digest THEN
    RAISE EXCEPTION 'qualification_breaker_not_bound';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_qualification_breakers_admission BEFORE INSERT ON provider_semantic_breakers
FOR EACH ROW EXECUTE FUNCTION provider_qualification_breaker_admission_v1();
--> statement-breakpoint
CREATE FUNCTION provider_qualification_identity_immutable_v1() RETURNS trigger AS $$
BEGIN
  IF NEW.qualification_epoch_id IS DISTINCT FROM OLD.qualification_epoch_id THEN
    RAISE EXCEPTION 'qualification_identity_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_qualification_breaker_identity BEFORE UPDATE ON provider_semantic_breakers
FOR EACH ROW EXECUTE FUNCTION provider_qualification_identity_immutable_v1();
--> statement-breakpoint
CREATE TRIGGER provider_qualification_attempt_identity BEFORE UPDATE ON provider_exposure_attempts
FOR EACH ROW EXECUTE FUNCTION provider_qualification_identity_immutable_v1();
--> statement-breakpoint
CREATE FUNCTION provider_qualification_rollout_guard_v1() RETURNS trigger AS $$
DECLARE epoch provider_semantic_qualification_epochs%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.qualification_epoch_id IS NOT NULL THEN RAISE EXCEPTION 'qualification_rollout_delete_forbidden'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.qualification_epoch_id IS DISTINCT FROM OLD.qualification_epoch_id THEN
    RAISE EXCEPTION 'qualification_rollout_identity_immutable';
  END IF;
  IF NEW.qualification_epoch_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO epoch FROM provider_semantic_qualification_epochs
    WHERE epoch_id = NEW.qualification_epoch_id AND fixture_namespace = NEW.fixture_namespace;
  IF NOT FOUND OR NEW.provider_execution_profile_digest <> epoch.provider_execution_profile_digest
    OR NEW.scope_digest <> epoch.scope_digest OR NEW.task_id <> epoch.task_id
    OR NEW.not_before < epoch.not_before OR NEW.expires_at > epoch.expires_at
    OR NEW.ceiling_nano_usd > epoch.ceiling_nano_usd THEN
    RAISE EXCEPTION 'qualification_rollout_not_bound';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'disabled' OR NEW.claimed_operation_id IS NOT NULL THEN
      RAISE EXCEPTION 'qualification_rollout_must_start_disabled';
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.rollout_id, NEW.fixture_namespace, NEW.scope_digest, NEW.provider_execution_profile_digest,
      NEW.task_id, NEW.not_before, NEW.expires_at, NEW.ceiling_nano_usd, NEW.created_at)
    IS DISTINCT FROM ROW(OLD.rollout_id, OLD.fixture_namespace, OLD.scope_digest, OLD.provider_execution_profile_digest,
      OLD.task_id, OLD.not_before, OLD.expires_at, OLD.ceiling_nano_usd, OLD.created_at) THEN
    RAISE EXCEPTION 'qualification_rollout_identity_immutable';
  END IF;
  IF OLD.state = 'active' AND NEW.state = 'consumed' AND NEW.revision = OLD.revision
      AND OLD.claimed_operation_id IS NULL AND NEW.claimed_operation_id IS NOT NULL
      AND NEW.claimed_projection_hash IS NOT NULL THEN RETURN NEW; END IF;
  IF ROW(NEW.claimed_operation_id, NEW.claimed_projection_hash, NEW.reserved_nano_usd, NEW.claimed_at)
      IS DISTINCT FROM ROW(OLD.claimed_operation_id, OLD.claimed_projection_hash, OLD.reserved_nano_usd, OLD.claimed_at) THEN
    RAISE EXCEPTION 'qualification_claim_immutable';
  END IF;
  IF NEW.revision = OLD.revision + 1 AND (
      (OLD.state = 'disabled' AND NEW.state IN ('active','revoked')) OR
      (OLD.state IN ('active','consumed') AND NEW.state = 'revoked')) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'qualification_rollout_transition_invalid';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_qualification_rollouts_guard BEFORE INSERT OR UPDATE OR DELETE ON provider_scoped_rollout_authorities
FOR EACH ROW EXECUTE FUNCTION provider_qualification_rollout_guard_v1();
--> statement-breakpoint
CREATE FUNCTION provider_qualification_binding_admission_v1() RETURNS trigger AS $$
DECLARE breaker provider_semantic_breakers%ROWTYPE;
DECLARE epoch provider_semantic_qualification_epochs%ROWTYPE;
DECLARE graph provider_operation_graphs%ROWTYPE;
DECLARE node provider_operation_nodes%ROWTYPE;
BEGIN
  SELECT * INTO breaker FROM provider_semantic_breakers WHERE breaker_id = NEW.breaker_id AND fixture_namespace = NEW.fixture_namespace;
  IF breaker.qualification_epoch_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO epoch FROM provider_semantic_qualification_epochs WHERE epoch_id = breaker.qualification_epoch_id AND fixture_namespace = NEW.fixture_namespace;
  SELECT * INTO graph FROM provider_operation_graphs WHERE graph_id = NEW.graph_id AND fixture_namespace = NEW.fixture_namespace;
  SELECT * INTO node FROM provider_operation_nodes WHERE node_id = NEW.node_id AND graph_id = NEW.graph_id AND fixture_namespace = NEW.fixture_namespace;
  IF epoch.epoch_id IS NULL OR graph.task_id IS DISTINCT FROM epoch.task_id
    OR graph.input_profile_id IS DISTINCT FROM 'shared_direct_mention_v2'
    OR graph.scope_key_digest IS DISTINCT FROM epoch.operation_scope_key_digest
    OR node.endpoint_class IS DISTINCT FROM 'responses' OR node.purpose IS DISTINCT FROM 'generation'
    OR NOT EXISTS (SELECT 1 FROM provider_scoped_rollout_authorities a
      WHERE a.fixture_namespace = NEW.fixture_namespace AND a.qualification_epoch_id = epoch.epoch_id
        AND a.state = 'active' AND a.claimed_operation_id IS NULL
        AND a.scope_digest = epoch.scope_digest AND a.provider_execution_profile_digest = epoch.provider_execution_profile_digest) THEN
    RAISE EXCEPTION 'qualification_binding_not_authorized';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_qualification_bindings_admission BEFORE INSERT ON provider_operation_semantic_bindings
FOR EACH ROW EXECUTE FUNCTION provider_qualification_binding_admission_v1();
--> statement-breakpoint
CREATE FUNCTION provider_qualification_attempt_admission_v1() RETURNS trigger AS $$
DECLARE breaker provider_semantic_breakers%ROWTYPE;
DECLARE epoch provider_semantic_qualification_epochs%ROWTYPE;
DECLARE graph provider_operation_graphs%ROWTYPE;
DECLARE node provider_operation_nodes%ROWTYPE;
DECLARE authority provider_scoped_rollout_authorities%ROWTYPE;
BEGIN
  SELECT * INTO breaker FROM provider_semantic_breakers WHERE breaker_id = NEW.semantic_breaker_id AND fixture_namespace = NEW.fixture_namespace;
  IF breaker.qualification_epoch_id IS NULL THEN
    IF NEW.qualification_epoch_id IS NOT NULL THEN RAISE EXCEPTION 'qualification_attempt_unexpected'; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO epoch FROM provider_semantic_qualification_epochs WHERE epoch_id = breaker.qualification_epoch_id AND fixture_namespace = NEW.fixture_namespace;
  SELECT * INTO graph FROM provider_operation_graphs WHERE graph_id = NEW.graph_id AND fixture_namespace = NEW.fixture_namespace;
  SELECT * INTO node FROM provider_operation_nodes WHERE node_id = NEW.node_id AND graph_id = NEW.graph_id AND fixture_namespace = NEW.fixture_namespace;
  SELECT * INTO authority FROM provider_scoped_rollout_authorities
    WHERE fixture_namespace = NEW.fixture_namespace AND qualification_epoch_id = epoch.epoch_id;
  IF NEW.qualification_epoch_id IS DISTINCT FROM epoch.epoch_id
    OR NEW.provider_execution_profile_digest IS DISTINCT FROM epoch.provider_execution_profile_digest
    OR graph.task_id IS DISTINCT FROM epoch.task_id
    OR graph.scope_key_digest IS DISTINCT FROM epoch.operation_scope_key_digest
    OR graph.input_profile_id IS DISTINCT FROM 'shared_direct_mention_v2'
    OR authority.state IS DISTINCT FROM 'consumed'
    OR authority.claimed_operation_id IS DISTINCT FROM graph.operation_id
    OR authority.claimed_projection_hash IS DISTINCT FROM node.projection_hash
    OR graph.authorization_decision_digest IS DISTINCT FROM node.projection_hash
    OR authority.reserved_nano_usd IS DISTINCT FROM node.worst_case_nano_usd
    OR authority.reserved_nano_usd > epoch.ceiling_nano_usd
    OR authority.claimed_at > NEW.dispatched_at
    OR NEW.dispatched_at < epoch.not_before OR NEW.dispatched_at >= epoch.expires_at
    OR NEW.dispatched_at < authority.not_before OR NEW.dispatched_at >= authority.expires_at THEN
    RAISE EXCEPTION 'qualification_attempt_not_authorized';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER provider_qualification_attempts_admission BEFORE INSERT ON provider_exposure_attempts
FOR EACH ROW EXECUTE FUNCTION provider_qualification_attempt_admission_v1();
