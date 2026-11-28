CREATE TABLE "provider_operation_authorization_fences" (
	"graph_id" uuid PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"revision" bigint NOT NULL,
	"decision_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "provider_operation_authorization_fences_state_check" CHECK ("provider_operation_authorization_fences"."state" in ('authorized', 'denied', 'revoked')),
	CONSTRAINT "provider_operation_authorization_fences_revision_check" CHECK ("provider_operation_authorization_fences"."revision" > 0 and "provider_operation_authorization_fences"."revision" <= 9007199254740991),
	CONSTRAINT "provider_operation_authorization_fences_digest_check" CHECK ("provider_operation_authorization_fences"."decision_digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "provider_operation_authorization_fences" ADD CONSTRAINT "provider_operation_authorization_fences_graph_id_provider_operation_graphs_graph_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."provider_operation_graphs"("graph_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_operation_authorization_fences_scope_unique" ON "provider_operation_authorization_fences" USING btree ("fixture_namespace","graph_id");
--> statement-breakpoint
INSERT INTO "provider_operation_authorization_fences" (
	"graph_id",
	"state",
	"revision",
	"decision_digest",
	"created_at",
	"updated_at",
	"fixture_namespace"
)
SELECT
	"graph_id",
	"authorization_state",
	"authorization_revision",
	"authorization_decision_digest",
	"created_at",
	current_timestamp,
	"fixture_namespace"
FROM "provider_operation_graphs";
--> statement-breakpoint
CREATE FUNCTION "provider_operation_authorization_fence_transition_v1"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider_operation_authorization_fence_delete_forbidden';
  END IF;
  IF NEW."graph_id" IS DISTINCT FROM OLD."graph_id"
    OR NEW."fixture_namespace" IS DISTINCT FROM OLD."fixture_namespace"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'provider_operation_authorization_fence_identity_immutable';
  END IF;
  IF OLD."state" <> 'authorized'
    OR NEW."state" NOT IN ('denied', 'revoked')
    OR NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'provider_operation_authorization_fence_transition_invalid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "provider_operation_authorization_fences_transition"
BEFORE UPDATE OR DELETE ON "provider_operation_authorization_fences"
FOR EACH ROW EXECUTE FUNCTION "provider_operation_authorization_fence_transition_v1"();
