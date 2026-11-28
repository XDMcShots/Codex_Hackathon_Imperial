CREATE SCHEMA "usage_entitlements";
--> statement-breakpoint
CREATE TABLE "usage_entitlements"."approved_periods" (
	"fixture_namespace" text NOT NULL,
	"id" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"payer_user_id" uuid NOT NULL,
	"relationship_id" uuid,
	"pool_kind" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_until" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"account_id" text NOT NULL,
	"cycle_id" text NOT NULL,
	"ledger_id" text NOT NULL,
	"grant_id" text NOT NULL,
	"pool_id" text NOT NULL,
	"policy_version" text NOT NULL,
	"approval_ref" text NOT NULL,
	CONSTRAINT "usage_entitlements_approved_periods_pk" PRIMARY KEY("fixture_namespace","id"),
	CONSTRAINT "usage_entitlements_approved_periods_identity_nonblank" CHECK (char_length(btrim("usage_entitlements"."approved_periods"."fixture_namespace")) between 1 and 128
        and char_length(btrim("usage_entitlements"."approved_periods"."id")) between 1 and 128
        and char_length(btrim("usage_entitlements"."approved_periods"."account_id")) > 0
        and char_length(btrim("usage_entitlements"."approved_periods"."cycle_id")) > 0
        and char_length(btrim("usage_entitlements"."approved_periods"."ledger_id")) > 0
        and char_length(btrim("usage_entitlements"."approved_periods"."grant_id")) > 0
        and char_length(btrim("usage_entitlements"."approved_periods"."pool_id")) > 0
        and char_length(btrim("usage_entitlements"."approved_periods"."policy_version")) > 0
        and char_length(btrim("usage_entitlements"."approved_periods"."approval_ref")) > 0),
	CONSTRAINT "usage_entitlements_approved_periods_pool_kind" CHECK ("usage_entitlements"."approved_periods"."pool_kind" in ('private', 'shared')),
	CONSTRAINT "usage_entitlements_approved_periods_time_range" CHECK ("usage_entitlements"."approved_periods"."effective_until" > "usage_entitlements"."approved_periods"."effective_from"),
	CONSTRAINT "usage_entitlements_approved_periods_relationship_required" CHECK ("usage_entitlements"."approved_periods"."relationship_id" is not null
        or ("usage_entitlements"."approved_periods"."pool_kind" = 'private' and "usage_entitlements"."approved_periods"."actor_user_id" = "usage_entitlements"."approved_periods"."payer_user_id"))
);
--> statement-breakpoint
ALTER TABLE "usage_entitlements"."approved_periods" ADD CONSTRAINT "usage_entitlements_approved_periods_actor_fk" FOREIGN KEY ("fixture_namespace","actor_user_id") REFERENCES "public"."users"("fixture_namespace","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_entitlements"."approved_periods" ADD CONSTRAINT "usage_entitlements_approved_periods_payer_fk" FOREIGN KEY ("fixture_namespace","payer_user_id") REFERENCES "public"."users"("fixture_namespace","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_entitlements"."approved_periods" ADD CONSTRAINT "usage_entitlements_approved_periods_relationship_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_entitlements_approved_periods_lookup_idx" ON "usage_entitlements"."approved_periods" USING btree ("fixture_namespace","actor_user_id","pool_kind","effective_from","effective_until");