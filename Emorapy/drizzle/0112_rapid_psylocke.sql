CREATE TYPE "public"."living_memory_relationship_decision" AS ENUM('accept', 'decline');--> statement-breakpoint
CREATE TYPE "public"."living_memory_relationship_resolution_outcome" AS ENUM('accepted', 'declined');--> statement-breakpoint
CREATE TABLE "living_memory_relationship_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"item_version" bigint NOT NULL,
	"relationship_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"decision" "living_memory_relationship_decision" NOT NULL,
	"relationship_version" bigint NOT NULL,
	"participant_version" bigint NOT NULL,
	"memory_authority_version" bigint,
	"contract_version" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_relationship_decisions_shape" CHECK ("living_memory_relationship_decisions"."item_version" > 0
        and "living_memory_relationship_decisions"."relationship_version" > 0
        and "living_memory_relationship_decisions"."participant_version" > 0
        and "living_memory_relationship_decisions"."contract_version" = 'living_memory_relationship_decision.v1'
        and (
          ("living_memory_relationship_decisions"."decision" = 'accept' and "living_memory_relationship_decisions"."memory_authority_version" is not null and "living_memory_relationship_decisions"."memory_authority_version" > 0)
          or "living_memory_relationship_decisions"."decision" = 'decline'
        ))
);
--> statement-breakpoint
CREATE TABLE "living_memory_relationship_resolution_decisions" (
	"item_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_relationship_resolution_decisions_item_id_proposal_version_actor_user_id_pk" PRIMARY KEY("item_id","proposal_version","actor_user_id")
);
--> statement-breakpoint
CREATE TABLE "living_memory_relationship_resolutions" (
	"item_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"resulting_version" bigint NOT NULL,
	"relationship_id" uuid NOT NULL,
	"outcome" "living_memory_relationship_resolution_outcome" NOT NULL,
	"operation_id" uuid NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_relationship_resolutions_item_id_proposal_version_pk" PRIMARY KEY("item_id","proposal_version"),
	CONSTRAINT "living_memory_relationship_resolutions_shape" CHECK ("living_memory_relationship_resolutions"."proposal_version" > 0
        and "living_memory_relationship_resolutions"."resulting_version" = "living_memory_relationship_resolutions"."proposal_version" + 1)
);
--> statement-breakpoint
ALTER TABLE "living_memory_relationship_decisions" ADD CONSTRAINT "living_memory_relationship_decisions_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_decisions" ADD CONSTRAINT "living_memory_relationship_decisions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_decisions" ADD CONSTRAINT "living_memory_relationship_decisions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_decisions" ADD CONSTRAINT "living_memory_relationship_decisions_item_version_fk" FOREIGN KEY ("item_id","item_version") REFERENCES "public"."living_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_decisions" ADD CONSTRAINT "living_memory_relationship_decisions_participant_fk" FOREIGN KEY ("relationship_id","actor_user_id") REFERENCES "public"."relationship_participants"("relationship_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_resolution_decisions" ADD CONSTRAINT "living_memory_relationship_resolution_decisions_decision_id_living_memory_relationship_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."living_memory_relationship_decisions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_resolution_decisions" ADD CONSTRAINT "living_memory_relationship_resolution_decisions_resolution_fk" FOREIGN KEY ("item_id","proposal_version") REFERENCES "public"."living_memory_relationship_resolutions"("item_id","proposal_version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_resolutions" ADD CONSTRAINT "living_memory_relationship_resolutions_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_resolutions" ADD CONSTRAINT "living_memory_relationship_resolutions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_resolutions" ADD CONSTRAINT "living_memory_relationship_resolutions_proposal_fk" FOREIGN KEY ("item_id","proposal_version") REFERENCES "public"."living_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_relationship_resolutions" ADD CONSTRAINT "living_memory_relationship_resolutions_result_fk" FOREIGN KEY ("item_id","resulting_version") REFERENCES "public"."living_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_relationship_decisions_operation_unique" ON "living_memory_relationship_decisions" USING btree ("operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_relationship_decisions_epoch_unique" ON "living_memory_relationship_decisions" USING btree ("fixture_namespace","item_id","item_version","actor_user_id","relationship_version","participant_version","memory_authority_version");--> statement-breakpoint
CREATE INDEX "living_memory_relationship_decisions_item_idx" ON "living_memory_relationship_decisions" USING btree ("fixture_namespace","item_id","item_version","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_relationship_resolution_decisions_decision_unique" ON "living_memory_relationship_resolution_decisions" USING btree ("decision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_relationship_resolutions_result_unique" ON "living_memory_relationship_resolutions" USING btree ("item_id","resulting_version");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_relationship_resolutions_operation_unique" ON "living_memory_relationship_resolutions" USING btree ("operation_id");