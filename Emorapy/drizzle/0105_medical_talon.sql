CREATE TYPE "public"."living_memory_assertion_authority" AS ENUM('owner_self_statement', 'owner_attributed_perspective', 'provisional_inference', 'shared_visible_observation', 'bilateral_shared_fact', 'bilateral_shared_agreement');--> statement-breakpoint
CREATE TYPE "public"."living_memory_class" AS ENUM('communication_preference', 'support_preference', 'value', 'goal', 'need', 'boundary', 'sensitivity', 'strength', 'coping_strategy', 'owner_attributed_perspective', 'relationship_support_pattern', 'unresolved_hypothesis');--> statement-breakpoint
CREATE TYPE "public"."living_memory_dependency_role" AS ENUM('primary_source', 'corroborating_source', 'owner_confirmation');--> statement-breakpoint
CREATE TYPE "public"."living_memory_projection_kind" AS ENUM('personal_model', 'relationship_model');--> statement-breakpoint
CREATE TYPE "public"."living_memory_projection_operation" AS ENUM('create', 'rebuild', 'mark_stale');--> statement-breakpoint
CREATE TYPE "public"."living_memory_projection_source_authority" AS ENUM('living_memory', 'legacy_personal_context', 'legacy_private_memory', 'legacy_shared_memory');--> statement-breakpoint
CREATE TYPE "public"."living_memory_projection_state" AS ENUM('current', 'stale');--> statement-breakpoint
CREATE TYPE "public"."living_memory_provider_exposure" AS ENUM('eligible', 'withheld');--> statement-breakpoint
CREATE TYPE "public"."living_memory_scope" AS ENUM('owner_private', 'relationship');--> statement-breakpoint
CREATE TYPE "public"."living_memory_sensitivity" AS ENUM('low', 'moderate', 'high', 'restricted');--> statement-breakpoint
CREATE TYPE "public"."living_memory_source_kind" AS ENUM('owner_entry', 'private_message', 'room_message', 'legacy_personal_context', 'legacy_private_memory', 'legacy_shared_memory', 'context_capsule');--> statement-breakpoint
CREATE TYPE "public"."living_memory_state" AS ENUM('provisional', 'active', 'withdrawn', 'invalidated', 'expired');--> statement-breakpoint
CREATE TYPE "public"."living_memory_time_horizon" AS ENUM('episodic', 'semantic');--> statement-breakpoint
CREATE TYPE "public"."living_memory_version_operation" AS ENUM('create', 'correct', 'promote', 'withdraw', 'invalidate', 'expire');--> statement-breakpoint
CREATE TYPE "public"."memory_processing_authority_decision" AS ENUM('grant', 'withdraw', 'regrant');--> statement-breakpoint
CREATE TYPE "public"."memory_processing_authority_state" AS ENUM('granted', 'withdrawn');--> statement-breakpoint
CREATE TABLE "living_memory_dependencies" (
	"item_id" uuid NOT NULL,
	"item_version" bigint NOT NULL,
	"source_kind" "living_memory_source_kind" NOT NULL,
	"source_id" uuid NOT NULL,
	"source_version" bigint NOT NULL,
	"source_content_hash" text NOT NULL,
	"source_owner_user_id" uuid,
	"relationship_id" uuid,
	"role" "living_memory_dependency_role" NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_dependencies_item_id_item_version_source_kind_source_id_source_version_pk" PRIMARY KEY("item_id","item_version","source_kind","source_id","source_version"),
	CONSTRAINT "living_memory_dependencies_shape" CHECK ("living_memory_dependencies"."item_version" > 0
        and "living_memory_dependencies"."source_version" > 0
        and "living_memory_dependencies"."source_content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "living_memory_item_versions" (
	"item_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"scope" "living_memory_scope" NOT NULL,
	"owner_user_id" uuid,
	"subject_user_id" uuid,
	"relationship_id" uuid,
	"state" "living_memory_state" NOT NULL,
	"statement" text NOT NULL,
	"support_implication" text NOT NULL,
	"memory_class" "living_memory_class" NOT NULL,
	"sensitivity" "living_memory_sensitivity" NOT NULL,
	"assertion_authority" "living_memory_assertion_authority" NOT NULL,
	"time_horizon" "living_memory_time_horizon" NOT NULL,
	"confidence_permille" integer NOT NULL,
	"source_diversity" integer NOT NULL,
	"purposes" jsonb NOT NULL,
	"consumers" jsonb NOT NULL,
	"provider_exposure" "living_memory_provider_exposure" NOT NULL,
	"review_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"content_hash" text NOT NULL,
	"operation" "living_memory_version_operation" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_item_versions_item_id_version_pk" PRIMARY KEY("item_id","version"),
	CONSTRAINT "living_memory_item_versions_shape" CHECK ("living_memory_item_versions"."version" > 0
        and char_length("living_memory_item_versions"."statement") between 1 and 1500
        and char_length("living_memory_item_versions"."support_implication") between 1 and 600
        and "living_memory_item_versions"."confidence_permille" between 0 and 1000
        and "living_memory_item_versions"."source_diversity" between 1 and 100
        and "living_memory_item_versions"."content_hash" ~ '^[a-f0-9]{64}$'
        and (
          ("living_memory_item_versions"."scope" = 'owner_private' and "living_memory_item_versions"."owner_user_id" is not null and "living_memory_item_versions"."subject_user_id" = "living_memory_item_versions"."owner_user_id" and "living_memory_item_versions"."relationship_id" is null)
          or ("living_memory_item_versions"."scope" = 'relationship' and "living_memory_item_versions"."owner_user_id" is null and "living_memory_item_versions"."relationship_id" is not null)
        )
        and (
          ("living_memory_item_versions"."version" = 1 and "living_memory_item_versions"."operation" = 'create')
          or ("living_memory_item_versions"."version" > 1 and "living_memory_item_versions"."operation" in ('correct', 'promote', 'withdraw', 'invalidate', 'expire'))
        )
        and ("living_memory_item_versions"."expires_at" is null or "living_memory_item_versions"."expires_at" > "living_memory_item_versions"."created_at"))
);
--> statement-breakpoint
CREATE TABLE "living_memory_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope" "living_memory_scope" NOT NULL,
	"owner_user_id" uuid,
	"subject_user_id" uuid,
	"relationship_id" uuid,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"current_state" "living_memory_state" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_items_scope_shape" CHECK ((
          "living_memory_items"."scope" = 'owner_private'
          and "living_memory_items"."owner_user_id" is not null
          and "living_memory_items"."subject_user_id" = "living_memory_items"."owner_user_id"
          and "living_memory_items"."relationship_id" is null
        ) or (
          "living_memory_items"."scope" = 'relationship'
          and "living_memory_items"."owner_user_id" is null
          and "living_memory_items"."relationship_id" is not null
        )),
	CONSTRAINT "living_memory_items_lifecycle_shape" CHECK ("living_memory_items"."current_version" > 0 and (
        ("living_memory_items"."current_state" in ('active', 'provisional') and "living_memory_items"."withdrawn_at" is null and "living_memory_items"."invalidated_at" is null and "living_memory_items"."expired_at" is null)
        or ("living_memory_items"."current_state" = 'withdrawn' and "living_memory_items"."withdrawn_at" is not null and "living_memory_items"."invalidated_at" is null and "living_memory_items"."expired_at" is null)
        or ("living_memory_items"."current_state" = 'invalidated' and "living_memory_items"."withdrawn_at" is null and "living_memory_items"."invalidated_at" is not null and "living_memory_items"."expired_at" is null)
        or ("living_memory_items"."current_state" = 'expired' and "living_memory_items"."withdrawn_at" is null and "living_memory_items"."invalidated_at" is null and "living_memory_items"."expired_at" is not null)
      ))
);
--> statement-breakpoint
CREATE TABLE "living_memory_projection_dependencies" (
	"projection_id" uuid NOT NULL,
	"projection_version" bigint NOT NULL,
	"source_authority" "living_memory_projection_source_authority" NOT NULL,
	"source_id" uuid NOT NULL,
	"source_version" bigint NOT NULL,
	"source_content_hash" text NOT NULL,
	"owner_user_id" uuid,
	"relationship_id" uuid,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_projection_dependencies_projection_id_projection_version_source_authority_source_id_source_version_pk" PRIMARY KEY("projection_id","projection_version","source_authority","source_id","source_version"),
	CONSTRAINT "living_memory_projection_dependencies_shape" CHECK ("living_memory_projection_dependencies"."projection_version" > 0
        and "living_memory_projection_dependencies"."source_version" > 0
        and "living_memory_projection_dependencies"."source_content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "living_memory_projection_versions" (
	"projection_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"state" "living_memory_projection_state" NOT NULL,
	"snapshot" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"operation" "living_memory_projection_operation" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_projection_versions_projection_id_version_pk" PRIMARY KEY("projection_id","version"),
	CONSTRAINT "living_memory_projection_versions_shape" CHECK ("living_memory_projection_versions"."version" > 0
        and "living_memory_projection_versions"."content_hash" ~ '^[a-f0-9]{64}$'
        and (
          ("living_memory_projection_versions"."version" = 1 and "living_memory_projection_versions"."operation" = 'create')
          or ("living_memory_projection_versions"."version" > 1 and "living_memory_projection_versions"."operation" in ('rebuild', 'mark_stale'))
        ))
);
--> statement-breakpoint
CREATE TABLE "living_memory_projections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "living_memory_projection_kind" NOT NULL,
	"owner_user_id" uuid,
	"relationship_id" uuid,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"current_state" "living_memory_projection_state" DEFAULT 'current' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_projections_target_shape" CHECK ("living_memory_projections"."current_version" > 0 and (
        ("living_memory_projections"."kind" = 'personal_model' and "living_memory_projections"."owner_user_id" is not null and "living_memory_projections"."relationship_id" is null)
        or ("living_memory_projections"."kind" = 'relationship_model' and "living_memory_projections"."owner_user_id" is null and "living_memory_projections"."relationship_id" is not null)
      ))
);
--> statement-breakpoint
CREATE TABLE "memory_processing_authorities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"contract_version" text NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"current_state" "memory_processing_authority_state" DEFAULT 'granted' NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "memory_processing_authorities_shape" CHECK ("memory_processing_authorities"."current_version" > 0
        and "memory_processing_authorities"."contract_version" = 'living_memory_service_consent.v1'
        and (
          ("memory_processing_authorities"."current_state" = 'granted' and "memory_processing_authorities"."withdrawn_at" is null)
          or ("memory_processing_authorities"."current_state" = 'withdrawn' and "memory_processing_authorities"."withdrawn_at" is not null)
        ))
);
--> statement-breakpoint
CREATE TABLE "memory_processing_authority_versions" (
	"authority_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"contract_version" text NOT NULL,
	"decision" "memory_processing_authority_decision" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "memory_processing_authority_versions_authority_id_version_pk" PRIMARY KEY("authority_id","version"),
	CONSTRAINT "memory_processing_authority_versions_shape" CHECK ("memory_processing_authority_versions"."version" > 0
        and "memory_processing_authority_versions"."contract_version" = 'living_memory_service_consent.v1'
        and (
          ("memory_processing_authority_versions"."version" = 1 and "memory_processing_authority_versions"."decision" = 'grant')
          or ("memory_processing_authority_versions"."version" > 1 and "memory_processing_authority_versions"."decision" in ('withdraw', 'regrant'))
        ))
);
--> statement-breakpoint
ALTER TABLE "living_memory_dependencies" ADD CONSTRAINT "living_memory_dependencies_item_version_fk" FOREIGN KEY ("item_id","item_version") REFERENCES "public"."living_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD CONSTRAINT "living_memory_item_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD CONSTRAINT "living_memory_item_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD CONSTRAINT "living_memory_item_versions_item_id_living_memory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."living_memory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_items" ADD CONSTRAINT "living_memory_items_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_items" ADD CONSTRAINT "living_memory_items_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_items" ADD CONSTRAINT "living_memory_items_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_projection_dependencies" ADD CONSTRAINT "living_memory_projection_dependencies_version_fk" FOREIGN KEY ("projection_id","projection_version") REFERENCES "public"."living_memory_projection_versions"("projection_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_projection_versions" ADD CONSTRAINT "living_memory_projection_versions_projection_id_living_memory_projections_id_fk" FOREIGN KEY ("projection_id") REFERENCES "public"."living_memory_projections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_projection_versions" ADD CONSTRAINT "living_memory_projection_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_projections" ADD CONSTRAINT "living_memory_projections_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_projections" ADD CONSTRAINT "living_memory_projections_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_processing_authorities" ADD CONSTRAINT "memory_processing_authorities_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_processing_authority_versions" ADD CONSTRAINT "memory_processing_authority_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "memory_processing_authorities_exact_owner_unique" ON "memory_processing_authorities" USING btree ("fixture_namespace","id","owner_user_id");--> statement-breakpoint
ALTER TABLE "memory_processing_authority_versions" ADD CONSTRAINT "memory_processing_authority_versions_exact_owner_fk" FOREIGN KEY ("fixture_namespace","authority_id","owner_user_id") REFERENCES "public"."memory_processing_authorities"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "living_memory_dependencies_source_idx" ON "living_memory_dependencies" USING btree ("fixture_namespace","source_kind","source_id","source_version");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_item_versions_exact_target_unique" ON "living_memory_item_versions" USING btree ("fixture_namespace","item_id","version","owner_user_id","relationship_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_items_exact_target_unique" ON "living_memory_items" USING btree ("fixture_namespace","id","owner_user_id","relationship_id");--> statement-breakpoint
CREATE INDEX "living_memory_items_owner_state_idx" ON "living_memory_items" USING btree ("fixture_namespace","owner_user_id","current_state","updated_at");--> statement-breakpoint
CREATE INDEX "living_memory_items_relationship_state_idx" ON "living_memory_items" USING btree ("fixture_namespace","relationship_id","current_state","updated_at");--> statement-breakpoint
CREATE INDEX "living_memory_projection_dependencies_source_idx" ON "living_memory_projection_dependencies" USING btree ("fixture_namespace","source_authority","source_id","source_version");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_personal_projection_owner_unique" ON "living_memory_projections" USING btree ("fixture_namespace","owner_user_id") WHERE "living_memory_projections"."kind" = 'personal_model';--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_relationship_projection_unique" ON "living_memory_projections" USING btree ("fixture_namespace","relationship_id") WHERE "living_memory_projections"."kind" = 'relationship_model';--> statement-breakpoint
CREATE UNIQUE INDEX "memory_processing_authorities_owner_unique" ON "memory_processing_authorities" USING btree ("fixture_namespace","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "memory_processing_authority_versions_operation_unique" ON "memory_processing_authority_versions" USING btree ("operation_id");
