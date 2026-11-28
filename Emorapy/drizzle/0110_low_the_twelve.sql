ALTER TYPE "public"."living_memory_state" ADD VALUE 'rejected' BEFORE 'withdrawn';--> statement-breakpoint
ALTER TYPE "public"."living_memory_version_operation" ADD VALUE 'reject' BEFORE 'withdraw';--> statement-breakpoint
ALTER TABLE "living_memory_item_versions" DROP CONSTRAINT "living_memory_item_versions_shape";--> statement-breakpoint
ALTER TABLE "living_memory_items" DROP CONSTRAINT "living_memory_items_lifecycle_shape";--> statement-breakpoint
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
          or ("living_memory_item_versions"."version" > 1 and "living_memory_item_versions"."operation" in ('correct', 'promote', 'reject', 'withdraw', 'invalidate', 'expire'))
        )
        and (
          ("living_memory_item_versions"."operation" in ('create', 'correct') and "living_memory_item_versions"."state" in ('active', 'provisional'))
          or ("living_memory_item_versions"."operation" = 'promote' and "living_memory_item_versions"."state" = 'active')
          or ("living_memory_item_versions"."operation" = 'reject' and "living_memory_item_versions"."state" = 'rejected')
          or ("living_memory_item_versions"."operation" = 'withdraw' and "living_memory_item_versions"."state" = 'withdrawn')
          or ("living_memory_item_versions"."operation" = 'invalidate' and "living_memory_item_versions"."state" = 'invalidated')
          or ("living_memory_item_versions"."operation" = 'expire' and "living_memory_item_versions"."state" = 'expired')
        )
        and (
          ("living_memory_item_versions"."version_origin_kind" = 'owner_direct' and "living_memory_item_versions"."created_by_user_id" is not null and "living_memory_item_versions"."origin_private_model_run_id" is null)
          or ("living_memory_item_versions"."version_origin_kind" = 'private_model_extracted' and "living_memory_item_versions"."scope" = 'owner_private' and "living_memory_item_versions"."created_by_user_id" is null and "living_memory_item_versions"."origin_private_model_run_id" is not null)
        )
        and (
          "living_memory_item_versions"."expires_at" is null
          or "living_memory_item_versions"."operation" in ('reject', 'withdraw', 'invalidate', 'expire')
          or "living_memory_item_versions"."expires_at" > "living_memory_item_versions"."created_at"
        ));--> statement-breakpoint
ALTER TABLE "living_memory_items" ADD CONSTRAINT "living_memory_items_lifecycle_shape" CHECK ("living_memory_items"."current_version" > 0 and (
        ("living_memory_items"."current_state" in ('active', 'provisional', 'rejected') and "living_memory_items"."withdrawn_at" is null and "living_memory_items"."invalidated_at" is null and "living_memory_items"."expired_at" is null)
        or ("living_memory_items"."current_state" = 'withdrawn' and "living_memory_items"."withdrawn_at" is not null and "living_memory_items"."invalidated_at" is null and "living_memory_items"."expired_at" is null)
        or ("living_memory_items"."current_state" = 'invalidated' and "living_memory_items"."withdrawn_at" is null and "living_memory_items"."invalidated_at" is not null and "living_memory_items"."expired_at" is null)
        or ("living_memory_items"."current_state" = 'expired' and "living_memory_items"."withdrawn_at" is null and "living_memory_items"."invalidated_at" is null and "living_memory_items"."expired_at" is not null)
      ));