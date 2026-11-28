CREATE TYPE "public"."living_memory_version_origin_kind" AS ENUM('owner_direct', 'private_model_extracted');--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" DROP CONSTRAINT "living_memory_item_versions_shape";--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD COLUMN "version_origin_kind" "living_memory_version_origin_kind";--> statement-breakpoint
UPDATE "living_memory_item_versions" SET "version_origin_kind" = 'owner_direct' WHERE "version_origin_kind" IS NULL;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ALTER COLUMN "version_origin_kind" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD COLUMN "origin_private_model_run_id" uuid;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ALTER COLUMN "created_by_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD CONSTRAINT "living_memory_item_versions_origin_private_model_run_id_private_model_runs_id_fk" FOREIGN KEY ("origin_private_model_run_id") REFERENCES "public"."private_model_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" ADD CONSTRAINT "living_memory_item_versions_shape" CHECK ("living_memory_item_versions"."version" > 0
        and char_length("living_memory_item_versions"."statement") between 1 and 1500
        and char_length("living_memory_item_versions"."support_implication") between 1 and 600
        and "living_memory_item_versions"."confidence_permille" between 0 and 1000
        and "living_memory_item_versions"."source_diversity" between 1 and 100
        and "living_memory_item_versions"."content_hash" ~ '^[a-f0-9]{64}$'
        and (
          ("living_memory_item_versions"."scope" = 'owner_private' and "living_memory_item_versions"."owner_user_id" is not null and "living_memory_item_versions"."subject_user_id" = "living_memory_item_versions"."owner_user_id" and "living_memory_item_versions"."relationship_id" is null)
          or ("living_memory_item_versions"."scope" = 'relationship' and "living_memory_item_versions"."owner_user_id" is null and "living_memory_item_versions"."relationship_id" is not null)
        )
        and (
          ("living_memory_item_versions"."version" = 1 and "living_memory_item_versions"."operation" = 'create')
          or ("living_memory_item_versions"."version" > 1 and "living_memory_item_versions"."operation" in ('correct', 'promote', 'withdraw', 'invalidate', 'expire'))
        )
        and (
          ("living_memory_item_versions"."version_origin_kind" = 'owner_direct' and "living_memory_item_versions"."created_by_user_id" is not null and "living_memory_item_versions"."origin_private_model_run_id" is null)
          or ("living_memory_item_versions"."version_origin_kind" = 'private_model_extracted' and "living_memory_item_versions"."scope" = 'owner_private' and "living_memory_item_versions"."created_by_user_id" is null and "living_memory_item_versions"."origin_private_model_run_id" is not null)
        )
        and ("living_memory_item_versions"."expires_at" is null or "living_memory_item_versions"."expires_at" > "living_memory_item_versions"."created_at"));
