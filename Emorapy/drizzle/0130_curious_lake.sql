CREATE TABLE "analytics_preferences" (
	"fixture_namespace" text NOT NULL,
	"principal_id" uuid NOT NULL,
	"choice" text NOT NULL,
	"policy_version" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "analytics_preferences_namespace_principal_pk" PRIMARY KEY("fixture_namespace","principal_id"),
	CONSTRAINT "analytics_preferences_choice_check" CHECK ("analytics_preferences"."choice" in ('granted', 'denied')),
	CONSTRAINT "analytics_preferences_policy_version_check" CHECK ("analytics_preferences"."policy_version" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "analytics_preferences" ADD CONSTRAINT "analytics_preferences_principal_scope_fk" FOREIGN KEY ("fixture_namespace","principal_id") REFERENCES "public"."users"("fixture_namespace","id") ON DELETE restrict ON UPDATE no action;
