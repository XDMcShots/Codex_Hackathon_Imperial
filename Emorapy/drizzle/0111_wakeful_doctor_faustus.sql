CREATE TABLE "private_projection_run_selection_entries" (
	"run_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"projection_id" uuid NOT NULL,
	"projection_version" bigint NOT NULL,
	"source_authority" "living_memory_projection_source_authority" NOT NULL,
	"source_id" uuid NOT NULL,
	"source_version" bigint NOT NULL,
	"source_content_hash" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_projection_run_selection_entries_run_id_ordinal_pk" PRIMARY KEY("run_id","ordinal"),
	CONSTRAINT "private_projection_entry_shape" CHECK ("private_projection_run_selection_entries"."ordinal" between 0 and 7
        and "private_projection_run_selection_entries"."projection_version" > 0
        and "private_projection_run_selection_entries"."source_version" > 0
        and "private_projection_run_selection_entries"."source_content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "private_projection_run_selections" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"projection_id" uuid NOT NULL,
	"projection_version" bigint NOT NULL,
	"projection_content_hash" text NOT NULL,
	"selection_policy_version" text NOT NULL,
	"selection_digest" text NOT NULL,
	"selected_characters" integer NOT NULL,
	"selected_entry_count" integer NOT NULL,
	"eligible_entry_count" integer NOT NULL,
	"omitted_by_budget_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "private_projection_selection_shape" CHECK ("private_projection_run_selections"."projection_version" > 0
        and "private_projection_run_selections"."projection_content_hash" ~ '^[a-f0-9]{64}$'
        and "private_projection_run_selections"."selection_policy_version" = 'private_personal_projection_selection.v1'
        and "private_projection_run_selections"."selection_digest" ~ '^[a-f0-9]{64}$'
        and "private_projection_run_selections"."selected_characters" between 0 and 8000
        and "private_projection_run_selections"."selected_entry_count" between 0 and 8
        and "private_projection_run_selections"."eligible_entry_count" >= "private_projection_run_selections"."selected_entry_count"
        and "private_projection_run_selections"."omitted_by_budget_count" = "private_projection_run_selections"."eligible_entry_count" - "private_projection_run_selections"."selected_entry_count")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "private_projection_selection_exact_unique" ON "private_projection_run_selections" USING btree ("run_id","projection_id","projection_version");--> statement-breakpoint
ALTER TABLE "private_projection_run_selection_entries" ADD CONSTRAINT "private_projection_entry_selection_fk" FOREIGN KEY ("run_id","projection_id","projection_version") REFERENCES "public"."private_projection_run_selections"("run_id","projection_id","projection_version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_projection_run_selection_entries" ADD CONSTRAINT "private_projection_entry_dependency_fk" FOREIGN KEY ("projection_id","projection_version","source_authority","source_id","source_version") REFERENCES "public"."living_memory_projection_dependencies"("projection_id","projection_version","source_authority","source_id","source_version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_projection_run_selections" ADD CONSTRAINT "private_projection_selection_run_owner_fk" FOREIGN KEY ("fixture_namespace","run_id","owner_user_id") REFERENCES "public"."private_model_runs"("fixture_namespace","id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_projection_run_selections" ADD CONSTRAINT "private_projection_selection_version_fk" FOREIGN KEY ("projection_id","projection_version") REFERENCES "public"."living_memory_projection_versions"("projection_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "private_projection_entry_source_unique" ON "private_projection_run_selection_entries" USING btree ("run_id","source_authority","source_id","source_version");
