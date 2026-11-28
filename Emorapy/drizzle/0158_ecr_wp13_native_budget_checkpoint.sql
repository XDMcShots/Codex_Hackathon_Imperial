CREATE TABLE "runtime_model_budget_settlement_checkpoints" (
	"fixture_namespace" text NOT NULL,
	"profile_version" text NOT NULL,
	"environment_name" text NOT NULL,
	"catalog_digest" text NOT NULL,
	"after_attempt_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runtime_model_budget_settlement_checkpoints_pk" PRIMARY KEY("fixture_namespace","profile_version","environment_name"),
	CONSTRAINT "runtime_model_budget_settlement_checkpoints_catalog_digest_check" CHECK ("runtime_model_budget_settlement_checkpoints"."catalog_digest" ~ '^[a-f0-9]{64}$')
);
