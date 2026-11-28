CREATE TYPE "public"."shared_memory_acknowledgment" AS ENUM('pending', 'acknowledged', 'disputed', 'accepted');--> statement-breakpoint
CREATE TYPE "public"."shared_memory_authority" AS ENUM('shared_perspective', 'shared_dispute', 'shared_fact', 'shared_agreement');--> statement-breakpoint
CREATE TYPE "public"."shared_memory_claim_type" AS ENUM('source_perspective', 'fact', 'agreement');--> statement-breakpoint
CREATE TYPE "public"."shared_memory_decision" AS ENUM('source_approve', 'source_reject', 'acknowledge', 'dispute_and_store', 'accept', 'decline');--> statement-breakpoint
CREATE TYPE "public"."shared_memory_item_status" AS ENUM('active', 'correction_pending', 'withdrawn', 'invalidated');--> statement-breakpoint
CREATE TYPE "public"."shared_memory_proposal_status" AS ENUM('draft', 'awaiting_partner', 'active', 'rejected', 'invalidated', 'correction_pending');--> statement-breakpoint
CREATE TYPE "public"."shared_memory_target" AS ENUM('case_limited_perspective', 'durable_shared_perspective', 'durable_shared_fact', 'durable_shared_agreement');--> statement-breakpoint
CREATE TABLE "shared_memory_item_versions" (
	"item_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"status" "shared_memory_item_status" NOT NULL,
	"target" "shared_memory_target" NOT NULL,
	"authority" "shared_memory_authority" NOT NULL,
	"acknowledgment" "shared_memory_acknowledgment" NOT NULL,
	"exact_text" text NOT NULL,
	"claim_type" "shared_memory_claim_type" NOT NULL,
	"audience" text NOT NULL,
	"purpose" text NOT NULL,
	"visibility_scope" text NOT NULL,
	"duration" text NOT NULL,
	"expected_effect" text NOT NULL,
	"review_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_memory_item_versions_item_id_version_pk" PRIMARY KEY("item_id","version"),
	CONSTRAINT "shared_memory_item_versions_shape" CHECK ("shared_memory_item_versions"."version" > 0
        and "shared_memory_item_versions"."proposal_version" > 0
        and char_length("shared_memory_item_versions"."exact_text") between 1 and 1500
        and char_length("shared_memory_item_versions"."expected_effect") between 1 and 300
        and "shared_memory_item_versions"."expires_at" > "shared_memory_item_versions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "shared_memory_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"source_user_id" uuid NOT NULL,
	"source_outcome_id" uuid NOT NULL,
	"source_outcome_version" bigint NOT NULL,
	"target" "shared_memory_target" NOT NULL,
	"current_version" bigint NOT NULL,
	"current_status" "shared_memory_item_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_memory_items_shape" CHECK ("shared_memory_items"."proposal_version" > 0
        and "shared_memory_items"."source_outcome_version" > 0
        and "shared_memory_items"."current_version" > 0
        and (("shared_memory_items"."current_status" in ('active', 'correction_pending') and "shared_memory_items"."withdrawn_at" is null and "shared_memory_items"."invalidated_at" is null)
          or ("shared_memory_items"."current_status" = 'withdrawn' and "shared_memory_items"."withdrawn_at" is not null and "shared_memory_items"."invalidated_at" is null)
          or ("shared_memory_items"."current_status" = 'invalidated' and "shared_memory_items"."invalidated_at" is not null and "shared_memory_items"."withdrawn_at" is null)))
);
--> statement-breakpoint
CREATE TABLE "shared_memory_proposal_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"decision" "shared_memory_decision" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_memory_decisions_version_positive" CHECK ("shared_memory_proposal_decisions"."proposal_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "shared_memory_proposal_versions" (
	"proposal_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"status" "shared_memory_proposal_status" NOT NULL,
	"target" "shared_memory_target" NOT NULL,
	"exact_text" text NOT NULL,
	"claim_type" "shared_memory_claim_type" NOT NULL,
	"audience" text NOT NULL,
	"purpose" text NOT NULL,
	"visibility_scope" text NOT NULL,
	"duration" text NOT NULL,
	"expected_effect" text NOT NULL,
	"review_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_memory_proposal_versions_proposal_id_version_pk" PRIMARY KEY("proposal_id","version"),
	CONSTRAINT "shared_memory_proposal_versions_shape" CHECK ("shared_memory_proposal_versions"."version" > 0
        and char_length("shared_memory_proposal_versions"."exact_text") between 1 and 1500
        and char_length("shared_memory_proposal_versions"."expected_effect") between 1 and 300
        and "shared_memory_proposal_versions"."expires_at" > "shared_memory_proposal_versions"."created_at"
        and (
          ("shared_memory_proposal_versions"."target" = 'case_limited_perspective'
            and "shared_memory_proposal_versions"."claim_type" = 'source_perspective'
            and "shared_memory_proposal_versions"."audience" = 'case_participants'
            and "shared_memory_proposal_versions"."purpose" = 'repair_conversation'
            and "shared_memory_proposal_versions"."visibility_scope" = 'current_case'
            and "shared_memory_proposal_versions"."duration" = '30_days_or_case_end'
            and "shared_memory_proposal_versions"."review_at" is null)
          or ("shared_memory_proposal_versions"."target" = 'durable_shared_perspective'
            and "shared_memory_proposal_versions"."claim_type" = 'source_perspective'
            and "shared_memory_proposal_versions"."audience" = 'relationship_participants'
            and "shared_memory_proposal_versions"."purpose" = 'future_relationship_support'
            and "shared_memory_proposal_versions"."visibility_scope" = 'current_relationship'
            and "shared_memory_proposal_versions"."duration" = '90_days'
            and "shared_memory_proposal_versions"."review_at" is not null
            and "shared_memory_proposal_versions"."expires_at" > "shared_memory_proposal_versions"."review_at")
          or ("shared_memory_proposal_versions"."target" = 'durable_shared_fact'
            and "shared_memory_proposal_versions"."claim_type" = 'fact'
            and "shared_memory_proposal_versions"."audience" = 'relationship_participants'
            and "shared_memory_proposal_versions"."purpose" = 'future_relationship_support'
            and "shared_memory_proposal_versions"."visibility_scope" = 'current_relationship'
            and "shared_memory_proposal_versions"."duration" = '90_days'
            and "shared_memory_proposal_versions"."review_at" is not null
            and "shared_memory_proposal_versions"."expires_at" > "shared_memory_proposal_versions"."review_at")
          or ("shared_memory_proposal_versions"."target" = 'durable_shared_agreement'
            and "shared_memory_proposal_versions"."claim_type" = 'agreement'
            and "shared_memory_proposal_versions"."audience" = 'relationship_participants'
            and "shared_memory_proposal_versions"."purpose" = 'future_relationship_support'
            and "shared_memory_proposal_versions"."visibility_scope" = 'current_relationship'
            and "shared_memory_proposal_versions"."duration" = '90_days'
            and "shared_memory_proposal_versions"."review_at" is not null
            and "shared_memory_proposal_versions"."expires_at" > "shared_memory_proposal_versions"."review_at")
        ))
);
--> statement-breakpoint
CREATE TABLE "shared_memory_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"source_user_id" uuid NOT NULL,
	"source_outcome_id" uuid NOT NULL,
	"source_outcome_version" bigint NOT NULL,
	"source_private_proposal_id" uuid NOT NULL,
	"source_private_proposal_version" bigint NOT NULL,
	"target" "shared_memory_target" NOT NULL,
	"current_version" bigint NOT NULL,
	"current_status" "shared_memory_proposal_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_memory_proposals_shape" CHECK ("shared_memory_proposals"."source_outcome_version" > 0
        and "shared_memory_proposals"."source_private_proposal_version" > 0
        and "shared_memory_proposals"."current_version" > 0
        and (("shared_memory_proposals"."current_status" in ('draft', 'awaiting_partner', 'correction_pending') and "shared_memory_proposals"."resolved_at" is null)
          or ("shared_memory_proposals"."current_status" in ('active', 'rejected', 'invalidated') and "shared_memory_proposals"."resolved_at" is not null)))
);
--> statement-breakpoint
ALTER TABLE "shared_memory_item_versions" ADD CONSTRAINT "shared_memory_item_versions_item_id_shared_memory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."shared_memory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_item_versions" ADD CONSTRAINT "shared_memory_item_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_item_versions" ADD CONSTRAINT "shared_memory_item_versions_proposal_version_fk" FOREIGN KEY ("proposal_id","proposal_version") REFERENCES "public"."shared_memory_proposal_versions"("proposal_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_items" ADD CONSTRAINT "shared_memory_items_proposal_id_shared_memory_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."shared_memory_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_items" ADD CONSTRAINT "shared_memory_items_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_items" ADD CONSTRAINT "shared_memory_items_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_items" ADD CONSTRAINT "shared_memory_items_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_items" ADD CONSTRAINT "shared_memory_items_source_outcome_id_private_outcomes_id_fk" FOREIGN KEY ("source_outcome_id") REFERENCES "public"."private_outcomes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_items" ADD CONSTRAINT "shared_memory_items_proposal_version_fk" FOREIGN KEY ("proposal_id","proposal_version") REFERENCES "public"."shared_memory_proposal_versions"("proposal_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_items" ADD CONSTRAINT "shared_memory_items_outcome_version_fk" FOREIGN KEY ("source_outcome_id","source_outcome_version") REFERENCES "public"."private_outcome_versions"("outcome_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposal_decisions" ADD CONSTRAINT "shared_memory_proposal_decisions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposal_decisions" ADD CONSTRAINT "shared_memory_proposal_decisions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposal_decisions" ADD CONSTRAINT "shared_memory_decisions_proposal_version_fk" FOREIGN KEY ("proposal_id","proposal_version") REFERENCES "public"."shared_memory_proposal_versions"("proposal_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposal_versions" ADD CONSTRAINT "shared_memory_proposal_versions_proposal_id_shared_memory_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."shared_memory_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposal_versions" ADD CONSTRAINT "shared_memory_proposal_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposal_versions" ADD CONSTRAINT "shared_memory_proposal_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_source_outcome_id_private_outcomes_id_fk" FOREIGN KEY ("source_outcome_id") REFERENCES "public"."private_outcomes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_source_private_proposal_id_private_learning_proposals_id_fk" FOREIGN KEY ("source_private_proposal_id") REFERENCES "public"."private_learning_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_case_participant_fk" FOREIGN KEY ("case_id","source_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_relationship_participant_fk" FOREIGN KEY ("relationship_id","source_user_id") REFERENCES "public"."relationship_participants"("relationship_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_outcome_version_fk" FOREIGN KEY ("source_outcome_id","source_outcome_version") REFERENCES "public"."private_outcome_versions"("outcome_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_memory_proposals" ADD CONSTRAINT "shared_memory_proposals_private_proposal_version_fk" FOREIGN KEY ("source_private_proposal_id","source_private_proposal_version") REFERENCES "public"."private_learning_proposal_versions"("proposal_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_memory_items_proposal_unique" ON "shared_memory_items" USING btree ("fixture_namespace","proposal_id");--> statement-breakpoint
CREATE INDEX "shared_memory_items_relationship_status_idx" ON "shared_memory_items" USING btree ("fixture_namespace","relationship_id","current_status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_memory_decisions_actor_version_unique" ON "shared_memory_proposal_decisions" USING btree ("fixture_namespace","proposal_id","proposal_version","actor_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_memory_proposals_private_source_unique" ON "shared_memory_proposals" USING btree ("fixture_namespace","source_private_proposal_id");--> statement-breakpoint
CREATE INDEX "shared_memory_proposals_case_source_idx" ON "shared_memory_proposals" USING btree ("fixture_namespace","case_id","source_user_id");--> statement-breakpoint
CREATE INDEX "shared_memory_proposals_relationship_status_idx" ON "shared_memory_proposals" USING btree ("fixture_namespace","relationship_id","current_status");