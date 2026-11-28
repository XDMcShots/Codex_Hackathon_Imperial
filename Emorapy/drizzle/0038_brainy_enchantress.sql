CREATE TYPE "public"."relationship_lifecycle_action" AS ENUM('pause', 'resume', 'unlink');--> statement-breakpoint
CREATE TYPE "public"."relationship_resume_proposal_status" AS ENUM('proposed', 'accepted_by_one', 'confirmed', 'rejected', 'expired', 'withdrawn', 'superseded');--> statement-breakpoint
CREATE TABLE "relationship_lifecycle_transitions" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"relationship_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"action" "relationship_lifecycle_action" NOT NULL,
	"from_status" "relationship_status" NOT NULL,
	"to_status" "relationship_status" NOT NULL,
	"from_version" bigint NOT NULL,
	"to_version" bigint NOT NULL,
	"invalidated_frame_count" integer DEFAULT 0 NOT NULL,
	"invalidated_intervention_count" integer DEFAULT 0 NOT NULL,
	"invalidated_memory_count" integer DEFAULT 0 NOT NULL,
	"suppressed_notification_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "relationship_lifecycle_transitions_shape" CHECK ("relationship_lifecycle_transitions"."from_version" > 0
        and "relationship_lifecycle_transitions"."to_version" = "relationship_lifecycle_transitions"."from_version" + 1
        and "relationship_lifecycle_transitions"."invalidated_frame_count" >= 0
        and "relationship_lifecycle_transitions"."invalidated_intervention_count" >= 0
        and "relationship_lifecycle_transitions"."invalidated_memory_count" >= 0
        and "relationship_lifecycle_transitions"."suppressed_notification_count" >= 0
        and (
          ("relationship_lifecycle_transitions"."action" = 'pause' and "relationship_lifecycle_transitions"."from_status" = 'linked' and "relationship_lifecycle_transitions"."to_status" = 'paused')
          or ("relationship_lifecycle_transitions"."action" = 'resume' and "relationship_lifecycle_transitions"."from_status" = 'paused' and "relationship_lifecycle_transitions"."to_status" = 'linked')
          or ("relationship_lifecycle_transitions"."action" = 'unlink' and "relationship_lifecycle_transitions"."from_status" in ('linked', 'paused') and "relationship_lifecycle_transitions"."to_status" = 'unlinked')
        ))
);
--> statement-breakpoint
CREATE TABLE "relationship_resume_proposal_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"user_id" uuid NOT NULL,
	"decision" "relationship_decision_value" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "relationship_resume_decisions_version_positive" CHECK ("relationship_resume_proposal_decisions"."proposal_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "relationship_resume_proposal_versions" (
	"proposal_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"relationship_version" bigint NOT NULL,
	"effect_copy" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relationship_resume_proposal_versions_proposal_id_version_pk" PRIMARY KEY("proposal_id","version"),
	CONSTRAINT "relationship_resume_proposal_versions_shape" CHECK ("relationship_resume_proposal_versions"."version" > 0
        and "relationship_resume_proposal_versions"."relationship_version" > 0
        and char_length("relationship_resume_proposal_versions"."effect_copy") between 1 and 300
        and "relationship_resume_proposal_versions"."expires_at" > "relationship_resume_proposal_versions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "relationship_resume_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"relationship_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"status" "relationship_resume_proposal_status" DEFAULT 'proposed' NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "relationship_resume_proposals_version_positive" CHECK ("relationship_resume_proposals"."current_version" > 0),
	CONSTRAINT "relationship_resume_proposals_resolution_shape" CHECK (("relationship_resume_proposals"."status" in ('proposed', 'accepted_by_one') and "relationship_resume_proposals"."resolved_at" is null)
        or ("relationship_resume_proposals"."status" in ('confirmed', 'rejected', 'expired', 'withdrawn', 'superseded') and "relationship_resume_proposals"."resolved_at" is not null))
);
--> statement-breakpoint
DROP INDEX "relationship_proposals_active_pair_unique";--> statement-breakpoint
ALTER TABLE "relationship_lifecycle_transitions" ADD CONSTRAINT "relationship_lifecycle_transitions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_lifecycle_transitions" ADD CONSTRAINT "relationship_lifecycle_transitions_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_lifecycle_transitions" ADD CONSTRAINT "relationship_lifecycle_transitions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_resume_proposal_decisions" ADD CONSTRAINT "relationship_resume_proposal_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_resume_proposal_decisions" ADD CONSTRAINT "relationship_resume_decisions_proposal_version_fk" FOREIGN KEY ("proposal_id","proposal_version") REFERENCES "public"."relationship_resume_proposal_versions"("proposal_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_resume_proposal_versions" ADD CONSTRAINT "relationship_resume_proposal_versions_proposal_id_relationship_resume_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."relationship_resume_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_resume_proposal_versions" ADD CONSTRAINT "relationship_resume_proposal_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_resume_proposals" ADD CONSTRAINT "relationship_resume_proposals_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_resume_proposals" ADD CONSTRAINT "relationship_resume_proposals_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "relationship_lifecycle_transitions_relationship_idx" ON "relationship_lifecycle_transitions" USING btree ("fixture_namespace","relationship_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_resume_decisions_user_unique" ON "relationship_resume_proposal_decisions" USING btree ("fixture_namespace","proposal_id","proposal_version","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_resume_proposals_one_current_unique" ON "relationship_resume_proposals" USING btree ("fixture_namespace","relationship_id") WHERE "relationship_resume_proposals"."status" in ('proposed', 'accepted_by_one');--> statement-breakpoint
CREATE INDEX "relationship_resume_proposals_relationship_idx" ON "relationship_resume_proposals" USING btree ("fixture_namespace","relationship_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_proposals_active_pair_unique" ON "relationship_proposals" USING btree ("fixture_namespace","participant_pair_key") WHERE "relationship_proposals"."status" in ('proposed', 'accepted_by_one');