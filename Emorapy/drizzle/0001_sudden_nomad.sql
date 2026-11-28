CREATE TYPE "public"."relationship_decision_value" AS ENUM('accept', 'decline');--> statement-breakpoint
CREATE TYPE "public"."relationship_proposal_status" AS ENUM('proposed', 'accepted_by_one', 'confirmed', 'rejected', 'expired', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."relationship_status" AS ENUM('linked', 'paused', 'unlinked');--> statement-breakpoint
CREATE TABLE "operation_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"command_type" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"target_id" uuid NOT NULL,
	"resulting_version" bigint NOT NULL,
	"committed_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "operation_receipts_resulting_version_positive" CHECK ("operation_receipts"."resulting_version" > 0),
	CONSTRAINT "operation_receipts_key_length" CHECK (char_length("operation_receipts"."idempotency_key") between 8 and 128),
	CONSTRAINT "operation_receipts_fingerprint_shape" CHECK ("operation_receipts"."request_fingerprint" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "relationship_participants" (
	"relationship_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"access_ended_at" timestamp with time zone,
	"version" bigint DEFAULT 1 NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "relationship_participants_relationship_id_user_id_pk" PRIMARY KEY("relationship_id","user_id"),
	CONSTRAINT "relationship_participants_version_positive" CHECK ("relationship_participants"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "relationship_proposal_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"user_id" uuid NOT NULL,
	"decision" "relationship_decision_value" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relationship_proposal_decisions_version_positive" CHECK ("relationship_proposal_decisions"."proposal_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "relationship_proposal_versions" (
	"proposal_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"neutral_label" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relationship_proposal_versions_proposal_id_version_pk" PRIMARY KEY("proposal_id","version"),
	CONSTRAINT "relationship_proposal_versions_version_positive" CHECK ("relationship_proposal_versions"."version" > 0),
	CONSTRAINT "relationship_proposal_versions_label_length" CHECK (char_length("relationship_proposal_versions"."neutral_label") between 1 and 80),
	CONSTRAINT "relationship_proposal_versions_expiry_after_creation" CHECK ("relationship_proposal_versions"."expires_at" > "relationship_proposal_versions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "relationship_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"initiator_user_id" uuid NOT NULL,
	"invitee_user_id" uuid NOT NULL,
	"participant_pair_key" text NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"status" "relationship_proposal_status" DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "relationship_proposals_distinct_participants" CHECK ("relationship_proposals"."initiator_user_id" <> "relationship_proposals"."invitee_user_id"),
	CONSTRAINT "relationship_proposals_version_positive" CHECK ("relationship_proposals"."current_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "relationships" (
	"id" uuid PRIMARY KEY NOT NULL,
	"status" "relationship_status" DEFAULT 'linked' NOT NULL,
	"established_by_proposal_id" uuid NOT NULL,
	"established_by_proposal_version" bigint NOT NULL,
	"paused_at" timestamp with time zone,
	"unlinked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "relationships_version_positive" CHECK ("relationships"."version" > 0),
	CONSTRAINT "relationships_established_version_positive" CHECK ("relationships"."established_by_proposal_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "operation_receipts" ADD CONSTRAINT "operation_receipts_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_participants" ADD CONSTRAINT "relationship_participants_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_participants" ADD CONSTRAINT "relationship_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_proposal_decisions" ADD CONSTRAINT "relationship_proposal_decisions_proposal_id_relationship_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."relationship_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_proposal_decisions" ADD CONSTRAINT "relationship_proposal_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_proposal_versions" ADD CONSTRAINT "relationship_proposal_versions_proposal_id_relationship_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."relationship_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_proposal_versions" ADD CONSTRAINT "relationship_proposal_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_proposals" ADD CONSTRAINT "relationship_proposals_initiator_user_id_users_id_fk" FOREIGN KEY ("initiator_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationship_proposals" ADD CONSTRAINT "relationship_proposals_invitee_user_id_users_id_fk" FOREIGN KEY ("invitee_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationships" ADD CONSTRAINT "relationships_established_by_proposal_id_relationship_proposals_id_fk" FOREIGN KEY ("established_by_proposal_id") REFERENCES "public"."relationship_proposals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_receipts_actor_command_key_unique" ON "operation_receipts" USING btree ("fixture_namespace","actor_user_id","command_type","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_participants_active_user_unique" ON "relationship_participants" USING btree ("fixture_namespace","user_id") WHERE "relationship_participants"."access_ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_proposal_decision_user_unique" ON "relationship_proposal_decisions" USING btree ("proposal_id","proposal_version","user_id");--> statement-breakpoint
CREATE INDEX "relationship_proposal_decisions_version_idx" ON "relationship_proposal_decisions" USING btree ("proposal_id","proposal_version");--> statement-breakpoint
CREATE UNIQUE INDEX "relationship_proposals_active_pair_unique" ON "relationship_proposals" USING btree ("fixture_namespace","participant_pair_key") WHERE "relationship_proposals"."status" in ('proposed', 'accepted_by_one', 'confirmed');--> statement-breakpoint
CREATE INDEX "relationship_proposals_initiator_idx" ON "relationship_proposals" USING btree ("fixture_namespace","initiator_user_id");--> statement-breakpoint
CREATE INDEX "relationship_proposals_invitee_idx" ON "relationship_proposals" USING btree ("fixture_namespace","invitee_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "relationships_established_proposal_unique" ON "relationships" USING btree ("established_by_proposal_id");