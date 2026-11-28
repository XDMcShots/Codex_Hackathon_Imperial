CREATE TYPE "public"."case_participant_readiness_action" AS ENUM('mark_ready', 'return_to_preparation', 'invalidate');--> statement-breakpoint
CREATE TABLE "case_participant_readiness" (
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"current_version" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_participant_readiness_case_id_owner_user_id_pk" PRIMARY KEY("case_id","owner_user_id"),
	CONSTRAINT "case_participant_readiness_version_nonnegative" CHECK ("case_participant_readiness"."current_version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "case_participant_readiness_capsules" (
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"readiness_version" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"capsule_id" uuid NOT NULL,
	"capsule_version" bigint NOT NULL,
	CONSTRAINT "case_participant_readiness_capsules_case_id_owner_user_id_readiness_version_ordinal_pk" PRIMARY KEY("case_id","owner_user_id","readiness_version","ordinal"),
	CONSTRAINT "case_participant_readiness_capsules_positive" CHECK ("case_participant_readiness_capsules"."readiness_version" > 0 and "case_participant_readiness_capsules"."capsule_version" > 0 and "case_participant_readiness_capsules"."ordinal" >= 0)
);
--> statement-breakpoint
CREATE TABLE "case_participant_readiness_versions" (
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"action" "case_participant_readiness_action" NOT NULL,
	"preparation_version" bigint,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_participant_readiness_versions_case_id_owner_user_id_version_pk" PRIMARY KEY("case_id","owner_user_id","version"),
	CONSTRAINT "case_participant_readiness_versions_shape" CHECK ("case_participant_readiness_versions"."version" > 0 and (
        ("case_participant_readiness_versions"."action" = 'mark_ready' and "case_participant_readiness_versions"."preparation_version" > 0)
        or ("case_participant_readiness_versions"."action" in ('return_to_preparation', 'invalidate') and "case_participant_readiness_versions"."preparation_version" is null)
      ))
);
--> statement-breakpoint
ALTER TABLE "case_participant_readiness" ADD CONSTRAINT "case_participant_readiness_participant_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participant_readiness" ADD CONSTRAINT "case_participant_readiness_preparation_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_private_preparations"("case_id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participant_readiness_capsules" ADD CONSTRAINT "case_participant_readiness_capsules_readiness_fk" FOREIGN KEY ("case_id","owner_user_id","readiness_version") REFERENCES "public"."case_participant_readiness_versions"("case_id","owner_user_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participant_readiness_capsules" ADD CONSTRAINT "case_participant_readiness_capsules_capsule_version_fk" FOREIGN KEY ("capsule_id","capsule_version") REFERENCES "public"."context_capsule_versions"("capsule_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participant_readiness_versions" ADD CONSTRAINT "case_participant_readiness_versions_stable_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participant_readiness"("case_id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_participant_readiness_owner_idx" ON "case_participant_readiness" USING btree ("fixture_namespace","owner_user_id","case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_participant_readiness_capsules_exact_unique" ON "case_participant_readiness_capsules" USING btree ("case_id","owner_user_id","readiness_version","capsule_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_participant_readiness_versions_operation_unique" ON "case_participant_readiness_versions" USING btree ("fixture_namespace","operation_id");
