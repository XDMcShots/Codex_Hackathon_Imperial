CREATE TABLE "provider_scoped_rollout_authorities" (
	"rollout_id" uuid PRIMARY KEY NOT NULL,
	"fixture_namespace" text NOT NULL,
	"scope_digest" text NOT NULL,
	"provider_execution_profile_digest" text NOT NULL,
	"task_id" text NOT NULL,
	"revision" bigint NOT NULL,
	"state" text DEFAULT 'disabled' NOT NULL,
	"not_before" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ceiling_nano_usd" bigint NOT NULL,
	"claimed_operation_id" uuid,
	"reserved_nano_usd" bigint,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_scoped_rollout_identity_check" CHECK (
      length("provider_scoped_rollout_authorities"."fixture_namespace") between 1 and 128
      and "provider_scoped_rollout_authorities"."scope_digest" ~ '^[a-f0-9]{64}$'
      and "provider_scoped_rollout_authorities"."provider_execution_profile_digest" ~ '^[a-f0-9]{64}$'
      and "provider_scoped_rollout_authorities"."task_id" = 'AI-SHR-CONVERSE-001'
      and "provider_scoped_rollout_authorities"."revision" > 0 and "provider_scoped_rollout_authorities"."revision" <= 9007199254740991),
	CONSTRAINT "provider_scoped_rollout_state_check" CHECK ("provider_scoped_rollout_authorities"."state" in ('disabled','active','revoked','consumed')),
	CONSTRAINT "provider_scoped_rollout_window_check" CHECK ("provider_scoped_rollout_authorities"."expires_at" > "provider_scoped_rollout_authorities"."not_before" and "provider_scoped_rollout_authorities"."expires_at" <= "provider_scoped_rollout_authorities"."not_before" + interval '1 hour'),
	CONSTRAINT "provider_scoped_rollout_ceiling_check" CHECK ("provider_scoped_rollout_authorities"."ceiling_nano_usd" > 0 and "provider_scoped_rollout_authorities"."ceiling_nano_usd" <= 9007199254740991),
	CONSTRAINT "provider_scoped_rollout_claim_check" CHECK (
      ("provider_scoped_rollout_authorities"."claimed_operation_id" is null and "provider_scoped_rollout_authorities"."reserved_nano_usd" is null and "provider_scoped_rollout_authorities"."claimed_at" is null and "provider_scoped_rollout_authorities"."state" <> 'consumed')
      or ("provider_scoped_rollout_authorities"."claimed_operation_id" is not null and "provider_scoped_rollout_authorities"."reserved_nano_usd" is not null and "provider_scoped_rollout_authorities"."claimed_at" is not null and "provider_scoped_rollout_authorities"."reserved_nano_usd" > 0
        and "provider_scoped_rollout_authorities"."reserved_nano_usd" <= "provider_scoped_rollout_authorities"."ceiling_nano_usd"
        and "provider_scoped_rollout_authorities"."claimed_at" >= "provider_scoped_rollout_authorities"."not_before" and "provider_scoped_rollout_authorities"."claimed_at" < "provider_scoped_rollout_authorities"."expires_at"
        and "provider_scoped_rollout_authorities"."state" in ('consumed','revoked')))
);
--> statement-breakpoint
ALTER TABLE "provider_scoped_rollout_authorities" ADD CONSTRAINT "provider_scoped_rollout_operation_fk" FOREIGN KEY ("fixture_namespace","claimed_operation_id") REFERENCES "public"."provider_operation_graphs"("fixture_namespace","operation_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_scoped_rollout_active_scope_unique" ON "provider_scoped_rollout_authorities" USING btree ("fixture_namespace","scope_digest","provider_execution_profile_digest") WHERE "provider_scoped_rollout_authorities"."state" = 'active';