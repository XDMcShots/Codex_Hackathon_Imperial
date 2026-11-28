CREATE TABLE "living_memory_owner_private_sidecar_candidates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_run_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"direct_mention_message_id" uuid NOT NULL,
	"direct_mention_message_version" bigint NOT NULL,
	"direct_mention_content_hash" text NOT NULL,
	"display_message_id" uuid NOT NULL,
	"display_message_version" bigint NOT NULL,
	"display_content_hash" text NOT NULL,
	"shared_authority_digest" text NOT NULL,
	"contract_version" text NOT NULL,
	"output_type" text NOT NULL,
	"source_set_digest" text NOT NULL,
	"request_digest" text NOT NULL,
	"output_hash" text NOT NULL,
	"output" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_sidecars_shape" CHECK ("living_memory_owner_private_sidecar_candidates"."direct_mention_message_version" > 0
        and "living_memory_owner_private_sidecar_candidates"."display_message_version" > 0
        and "living_memory_owner_private_sidecar_candidates"."direct_mention_content_hash" ~ '^[a-f0-9]{64}$'
        and "living_memory_owner_private_sidecar_candidates"."display_content_hash" ~ '^[a-f0-9]{64}$'
        and "living_memory_owner_private_sidecar_candidates"."shared_authority_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_owner_private_sidecar_candidates"."contract_version" = 'living_memory_owner_private_sidecar.v1'
        and "living_memory_owner_private_sidecar_candidates"."output_type" = 'owner_private_shared_sidecar'
        and "living_memory_owner_private_sidecar_candidates"."source_set_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_owner_private_sidecar_candidates"."request_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_owner_private_sidecar_candidates"."output_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "living_memory_owner_private_sidecar_sources" (
	"candidate_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"item_version" bigint NOT NULL,
	"source_content_hash" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_owner_private_sidecar_sources_candidate_id_ordinal_pk" PRIMARY KEY("candidate_id","ordinal"),
	CONSTRAINT "living_memory_sidecar_sources_shape" CHECK ("living_memory_owner_private_sidecar_sources"."ordinal" between 0 and 7
        and "living_memory_owner_private_sidecar_sources"."item_version" > 0
        and "living_memory_owner_private_sidecar_sources"."source_content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_candidates" ADD CONSTRAINT "living_memory_owner_private_sidecar_candidates_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_candidates" ADD CONSTRAINT "living_memory_owner_private_sidecar_candidates_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_candidates" ADD CONSTRAINT "living_memory_owner_private_sidecar_candidates_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_candidates" ADD CONSTRAINT "living_memory_sidecars_public_run_scope_fk" FOREIGN KEY ("fixture_namespace","public_run_id","relationship_id","case_id","room_id") REFERENCES "public"."living_memory_public_response_runs"("fixture_namespace","id","relationship_id","case_id","room_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_candidates" ADD CONSTRAINT "living_memory_sidecars_direct_message_version_fk" FOREIGN KEY ("direct_mention_message_id","direct_mention_message_version") REFERENCES "public"."room_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_candidates" ADD CONSTRAINT "living_memory_sidecars_display_message_version_fk" FOREIGN KEY ("display_message_id","display_message_version") REFERENCES "public"."room_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_candidates" ADD CONSTRAINT "living_memory_sidecars_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_sources" ADD CONSTRAINT "living_memory_sidecar_sources_candidate_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."living_memory_owner_private_sidecar_candidates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_sources" ADD CONSTRAINT "living_memory_sidecar_sources_item_version_fk" FOREIGN KEY ("item_id","item_version") REFERENCES "public"."living_memory_item_versions"("item_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_sources" ADD CONSTRAINT "living_memory_sidecar_sources_item_fk" FOREIGN KEY ("item_id") REFERENCES "public"."living_memory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_sidecars_run_owner_unique" ON "living_memory_owner_private_sidecar_candidates" USING btree ("fixture_namespace","public_run_id","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_sidecars_namespace_id_unique" ON "living_memory_owner_private_sidecar_candidates" USING btree ("fixture_namespace","id");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_sidecars_exact_owner_unique" ON "living_memory_owner_private_sidecar_candidates" USING btree ("fixture_namespace","id","owner_user_id");--> statement-breakpoint
CREATE INDEX "living_memory_sidecars_owner_created_idx" ON "living_memory_owner_private_sidecar_candidates" USING btree ("fixture_namespace","owner_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_sidecar_sources_item_unique" ON "living_memory_owner_private_sidecar_sources" USING btree ("candidate_id","item_id","item_version");
