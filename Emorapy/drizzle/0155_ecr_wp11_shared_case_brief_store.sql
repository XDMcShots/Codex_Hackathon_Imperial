CREATE TABLE "shared_runtime_case_briefs" (
	"fixture_namespace" text NOT NULL,
	"room_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"epoch" bigint NOT NULL,
	"revision" bigint NOT NULL,
	"through_seq" bigint NOT NULL,
	"audience_user_ids" jsonb NOT NULL,
	"membership_revision" bigint NOT NULL,
	"eligibility_revision" bigint NOT NULL,
	"scope_digest" text NOT NULL,
	"case_brief" jsonb NOT NULL,
	"source_refs" jsonb NOT NULL,
	"last_operation_id" uuid NOT NULL,
	"last_base_revision" bigint NOT NULL,
	"last_delta_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_runtime_case_briefs_pk" PRIMARY KEY("fixture_namespace","room_id","epoch"),
	CONSTRAINT "shared_runtime_case_briefs_identity_check" CHECK (char_length(btrim("shared_runtime_case_briefs"."fixture_namespace")) > 0
        and "shared_runtime_case_briefs"."epoch" > 0
        and "shared_runtime_case_briefs"."revision" > 0
        and "shared_runtime_case_briefs"."through_seq" > 0
        and "shared_runtime_case_briefs"."membership_revision" > 0
        and "shared_runtime_case_briefs"."eligibility_revision" > 0
        and "shared_runtime_case_briefs"."last_base_revision" >= 0
        and "shared_runtime_case_briefs"."revision" = "shared_runtime_case_briefs"."last_base_revision" + 1
        and "shared_runtime_case_briefs"."scope_digest" ~ '^[a-f0-9]{64}$'
        and "shared_runtime_case_briefs"."last_delta_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "shared_runtime_case_briefs_audience_check" CHECK ((case
        when jsonb_typeof("shared_runtime_case_briefs"."audience_user_ids") = 'array' then
          jsonb_array_length("shared_runtime_case_briefs"."audience_user_ids") = 2
          and jsonb_typeof("shared_runtime_case_briefs"."audience_user_ids" -> 0) = 'string'
          and jsonb_typeof("shared_runtime_case_briefs"."audience_user_ids" -> 1) = 'string'
          and char_length(btrim("shared_runtime_case_briefs"."audience_user_ids" ->> 0)) > 0
          and char_length(btrim("shared_runtime_case_briefs"."audience_user_ids" ->> 1)) > 0
          and ("shared_runtime_case_briefs"."audience_user_ids" ->> 0) collate "C"
            < ("shared_runtime_case_briefs"."audience_user_ids" ->> 1) collate "C"
        else false
      end) is true),
	CONSTRAINT "shared_runtime_case_briefs_body_check" CHECK ((case
        when jsonb_typeof("shared_runtime_case_briefs"."case_brief") = 'object' then
          "shared_runtime_case_briefs"."case_brief" ->> 'schemaVersion' = 'case/1'
          and "shared_runtime_case_briefs"."case_brief" ->> 'threadId' = "shared_runtime_case_briefs"."room_id"::text
          and "shared_runtime_case_briefs"."case_brief" ->> 'revision' = "shared_runtime_case_briefs"."revision"::text
          and "shared_runtime_case_briefs"."case_brief" ->> 'epoch' = "shared_runtime_case_briefs"."epoch"::text
          and "shared_runtime_case_briefs"."case_brief" ->> 'throughSeq' = "shared_runtime_case_briefs"."through_seq"::text
        else false
      end) is true),
	CONSTRAINT "shared_runtime_case_briefs_source_refs_check" CHECK ((case
        when jsonb_typeof("shared_runtime_case_briefs"."source_refs") = 'array' then
          jsonb_array_length("shared_runtime_case_briefs"."source_refs") > 0
        else false
      end) is true)
);
--> statement-breakpoint
ALTER TABLE "shared_runtime_case_briefs" ADD CONSTRAINT "shared_runtime_case_briefs_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_runtime_case_briefs" ADD CONSTRAINT "shared_runtime_case_briefs_head_scope_fk" FOREIGN KEY ("fixture_namespace","room_id") REFERENCES "public"."shared_runtime_room_heads"("fixture_namespace","room_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
