CREATE TABLE "runtime_api_token_buckets" (
	"profile_version" text NOT NULL,
	"environment_name" text NOT NULL,
	"boundary" text NOT NULL,
	"scope_hash" text NOT NULL,
	"available_microunits" bigint NOT NULL,
	"last_refill_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runtime_api_token_buckets_pk" PRIMARY KEY("profile_version","environment_name","boundary","scope_hash"),
	CONSTRAINT "runtime_api_token_buckets_boundary_check" CHECK ("runtime_api_token_buckets"."boundary" in ('actor', 'environment')),
	CONSTRAINT "runtime_api_token_buckets_available_check" CHECK ("runtime_api_token_buckets"."available_microunits" >= 0)
);
--> statement-breakpoint
CREATE TABLE "runtime_model_budget_counters" (
	"profile_version" text NOT NULL,
	"environment_name" text NOT NULL,
	"boundary" text NOT NULL,
	"scope_hash" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"used_units" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runtime_model_budget_counters_pk" PRIMARY KEY("profile_version","environment_name","boundary","scope_hash","window_start"),
	CONSTRAINT "runtime_model_budget_counters_boundary_check" CHECK ("runtime_model_budget_counters"."boundary" in ('scope_hour', 'scope_day', 'environment_hour', 'environment_day', 'environment_spend_day')),
	CONSTRAINT "runtime_model_budget_counters_used_check" CHECK ("runtime_model_budget_counters"."used_units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "runtime_model_budget_decisions" (
	"decision_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_version" text NOT NULL,
	"environment_name" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"scope_hash" text NOT NULL,
	"hour_window_start" timestamp with time zone NOT NULL,
	"day_window_start" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"reserved_nano_usd" bigint DEFAULT 0 NOT NULL,
	"settled_nano_usd" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "runtime_model_budget_decisions_state_check" CHECK ("runtime_model_budget_decisions"."state" in ('denied', 'reserved', 'settled')),
	CONSTRAINT "runtime_model_budget_decisions_amount_check" CHECK ("runtime_model_budget_decisions"."reserved_nano_usd" >= 0 and ("runtime_model_budget_decisions"."settled_nano_usd" is null or "runtime_model_budget_decisions"."settled_nano_usd" >= 0)),
	CONSTRAINT "runtime_model_budget_decisions_shape_check" CHECK ((
        "runtime_model_budget_decisions"."state" = 'denied'
        and "runtime_model_budget_decisions"."reserved_nano_usd" = 0
        and "runtime_model_budget_decisions"."settled_nano_usd" is null
        and "runtime_model_budget_decisions"."settled_at" is null
      ) or (
        "runtime_model_budget_decisions"."state" = 'reserved'
        and "runtime_model_budget_decisions"."reserved_nano_usd" > 0
        and "runtime_model_budget_decisions"."settled_nano_usd" is null
        and "runtime_model_budget_decisions"."settled_at" is null
      ) or (
        "runtime_model_budget_decisions"."state" = 'settled'
        and "runtime_model_budget_decisions"."reserved_nano_usd" > 0
        and "runtime_model_budget_decisions"."settled_nano_usd" is not null
        and "runtime_model_budget_decisions"."settled_at" is not null
      ))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_model_budget_decisions_operation_attempt_uniq" ON "runtime_model_budget_decisions" USING btree ("profile_version","environment_name","operation_id","attempt_number");--> statement-breakpoint
CREATE INDEX "runtime_model_budget_decisions_created_idx" ON "runtime_model_budget_decisions" USING btree ("profile_version","environment_name","created_at");