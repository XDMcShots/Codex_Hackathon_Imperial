CREATE TYPE "public"."shared_personalization_authority_decision" AS ENUM('grant', 'withdraw', 'regrant');--> statement-breakpoint
CREATE TYPE "public"."shared_personalization_authority_state" AS ENUM('granted', 'withdrawn');--> statement-breakpoint
CREATE TABLE "shared_personalization_authorities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"relationship_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 1 NOT NULL,
	"current_state" "shared_personalization_authority_state" DEFAULT 'granted' NOT NULL,
	"contract_version" text NOT NULL,
	"purpose" text NOT NULL,
	"data_class_policy_version" text NOT NULL,
	"provider_policy_version" text NOT NULL,
	"relationship_version" bigint NOT NULL,
	"participant_version" bigint NOT NULL,
	"memory_authority_id" uuid NOT NULL,
	"memory_authority_version" bigint NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_personalization_authorities_shape" CHECK ("shared_personalization_authorities"."current_version" > 0
        and "shared_personalization_authorities"."relationship_version" > 0
        and "shared_personalization_authorities"."participant_version" > 0
        and "shared_personalization_authorities"."memory_authority_version" > 0
        and "shared_personalization_authorities"."contract_version" = 'shared_personalization.v1'
        and "shared_personalization_authorities"."purpose" = 'shared_support_adaptation'
        and "shared_personalization_authorities"."data_class_policy_version" = 'shared_personalization_data_classes.v1'
        and "shared_personalization_authorities"."provider_policy_version" = 'shared_personalization_provider_policy.v1'
        and (
          ("shared_personalization_authorities"."current_state" = 'granted' and "shared_personalization_authorities"."withdrawn_at" is null)
          or ("shared_personalization_authorities"."current_state" = 'withdrawn' and "shared_personalization_authorities"."withdrawn_at" is not null)
        ))
);
--> statement-breakpoint
CREATE TABLE "shared_personalization_authority_versions" (
	"authority_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"relationship_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"decision" "shared_personalization_authority_decision" NOT NULL,
	"contract_version" text NOT NULL,
	"purpose" text NOT NULL,
	"data_class_policy_version" text NOT NULL,
	"provider_policy_version" text NOT NULL,
	"relationship_version" bigint NOT NULL,
	"participant_version" bigint NOT NULL,
	"memory_authority_id" uuid NOT NULL,
	"memory_authority_version" bigint NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_personalization_authority_versions_authority_id_version_pk" PRIMARY KEY("authority_id","version"),
	CONSTRAINT "shared_personalization_authority_versions_shape" CHECK ("shared_personalization_authority_versions"."version" > 0
        and "shared_personalization_authority_versions"."relationship_version" > 0
        and "shared_personalization_authority_versions"."participant_version" > 0
        and "shared_personalization_authority_versions"."memory_authority_version" > 0
        and "shared_personalization_authority_versions"."contract_version" = 'shared_personalization.v1'
        and "shared_personalization_authority_versions"."purpose" = 'shared_support_adaptation'
        and "shared_personalization_authority_versions"."data_class_policy_version" = 'shared_personalization_data_classes.v1'
        and "shared_personalization_authority_versions"."provider_policy_version" = 'shared_personalization_provider_policy.v1'
        and (
          ("shared_personalization_authority_versions"."version" = 1 and "shared_personalization_authority_versions"."decision" = 'grant')
          or ("shared_personalization_authority_versions"."version" > 1 and "shared_personalization_authority_versions"."decision" in ('withdraw', 'regrant'))
        ))
);
--> statement-breakpoint
ALTER TABLE "shared_personalization_authorities" ADD CONSTRAINT "shared_personalization_authorities_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_personalization_authorities" ADD CONSTRAINT "shared_personalization_authorities_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_personalization_authorities" ADD CONSTRAINT "shared_personalization_authorities_participant_fk" FOREIGN KEY ("relationship_id","owner_user_id") REFERENCES "public"."relationship_participants"("relationship_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_personalization_authorities" ADD CONSTRAINT "shared_personalization_authorities_memory_owner_fk" FOREIGN KEY ("fixture_namespace","memory_authority_id","owner_user_id") REFERENCES "public"."memory_processing_authorities"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_personalization_authorities_owner_unique" ON "shared_personalization_authorities" USING btree ("fixture_namespace","relationship_id","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_personalization_authorities_exact_owner_unique" ON "shared_personalization_authorities" USING btree ("fixture_namespace","id","owner_user_id");--> statement-breakpoint
ALTER TABLE "shared_personalization_authority_versions" ADD CONSTRAINT "shared_personalization_authority_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_personalization_authority_versions" ADD CONSTRAINT "shared_personalization_authority_versions_owner_fk" FOREIGN KEY ("fixture_namespace","authority_id","owner_user_id") REFERENCES "public"."shared_personalization_authorities"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_personalization_authority_versions" ADD CONSTRAINT "shared_personalization_authority_versions_participant_fk" FOREIGN KEY ("relationship_id","owner_user_id") REFERENCES "public"."relationship_participants"("relationship_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_personalization_authority_versions" ADD CONSTRAINT "shared_personalization_authority_versions_memory_version_fk" FOREIGN KEY ("memory_authority_id","memory_authority_version") REFERENCES "public"."memory_processing_authority_versions"("authority_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_personalization_authority_versions" ADD CONSTRAINT "shared_personalization_authority_versions_memory_owner_fk" FOREIGN KEY ("fixture_namespace","memory_authority_id","owner_user_id") REFERENCES "public"."memory_processing_authorities"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_personalization_authority_versions_operation_unique" ON "shared_personalization_authority_versions" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "shared_personalization_authority_versions_relationship_idx" ON "shared_personalization_authority_versions" USING btree ("fixture_namespace","relationship_id","owner_user_id","version");
