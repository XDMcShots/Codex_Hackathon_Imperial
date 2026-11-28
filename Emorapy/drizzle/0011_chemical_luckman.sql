CREATE TABLE "case_private_preparations" (
	"case_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"private_title" text,
	"incident_prompt_private" text,
	"desired_outcome_private" text,
	"readiness" "private_case_readiness" DEFAULT 'drafting' NOT NULL,
	"started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "case_private_preparations_case_id_owner_user_id_pk" PRIMARY KEY("case_id","owner_user_id"),
	CONSTRAINT "case_private_preparations_content_shape" CHECK (("case_private_preparations"."started_at" is null
          and "case_private_preparations"."private_title" is null
          and "case_private_preparations"."incident_prompt_private" is null
          and "case_private_preparations"."desired_outcome_private" is null)
        or ("case_private_preparations"."started_at" is not null
          and "case_private_preparations"."private_title" is not null
          and "case_private_preparations"."incident_prompt_private" is not null
          and "case_private_preparations"."desired_outcome_private" is not null
          and char_length("case_private_preparations"."private_title") between 1 and 120
          and char_length("case_private_preparations"."incident_prompt_private") between 1 and 4000
          and char_length("case_private_preparations"."desired_outcome_private") between 1 and 1000)),
	CONSTRAINT "case_private_preparations_version_positive" CHECK ("case_private_preparations"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "case_private_preparations" ADD CONSTRAINT "case_private_preparations_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_private_preparations" ADD CONSTRAINT "case_private_preparations_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_private_preparations" ADD CONSTRAINT "case_private_preparations_participant_fk" FOREIGN KEY ("case_id","owner_user_id") REFERENCES "public"."case_participants"("case_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_private_preparations_owner_updated_idx" ON "case_private_preparations" USING btree ("fixture_namespace","owner_user_id","updated_at");
--> statement-breakpoint
INSERT INTO "case_private_preparations" (
	"case_id",
	"owner_user_id",
	"private_title",
	"incident_prompt_private",
	"desired_outcome_private",
	"readiness",
	"started_at",
	"created_at",
	"updated_at",
	"version",
	"fixture_namespace"
)
SELECT
	rc."id",
	rc."created_by_user_id",
	rc."private_title",
	rc."incident_prompt_private",
	rc."desired_outcome_private",
	rc."readiness",
	rc."created_at",
	rc."created_at",
	rc."updated_at",
	rc."version",
	rc."fixture_namespace"
FROM "repair_cases" rc
INNER JOIN "case_participants" cp
	ON cp."case_id" = rc."id"
	AND cp."user_id" = rc."created_by_user_id"
	AND cp."fixture_namespace" = rc."fixture_namespace"
ON CONFLICT ("case_id", "owner_user_id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "case_private_preparations" (
	"case_id",
	"owner_user_id",
	"private_title",
	"incident_prompt_private",
	"desired_outcome_private",
	"readiness",
	"started_at",
	"created_at",
	"updated_at",
	"version",
	"fixture_namespace"
)
SELECT
	cp."case_id",
	cp."user_id",
	NULL,
	NULL,
	NULL,
	'drafting',
	NULL,
	COALESCE(cp."joined_at", now()),
	COALESCE(cp."joined_at", now()),
	1,
	cp."fixture_namespace"
FROM "case_participants" cp
INNER JOIN "repair_cases" rc
	ON rc."id" = cp."case_id"
	AND rc."fixture_namespace" = cp."fixture_namespace"
LEFT JOIN "case_private_preparations" cpp
	ON cpp."case_id" = cp."case_id"
	AND cpp."owner_user_id" = cp."user_id"
WHERE cp."status" IN ('joined', 'preparing')
	AND cpp."case_id" IS NULL
ON CONFLICT ("case_id", "owner_user_id") DO NOTHING;
