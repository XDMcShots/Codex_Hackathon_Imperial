CREATE TYPE "public"."shared_living_memory_cadence_intent_status" AS ENUM('pending', 'claimed', 'stale');--> statement-breakpoint
CREATE TABLE "shared_living_memory_cadence_intent_states" (
	"intent_id" uuid PRIMARY KEY NOT NULL,
	"status" "shared_living_memory_cadence_intent_status" DEFAULT 'pending' NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"claim_token_hash" text,
	"last_claimed_at" timestamp with time zone,
	"lease_expires_at" timestamp with time zone,
	"terminal_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_living_memory_cadence_intent_states_shape" CHECK ("shared_living_memory_cadence_intent_states"."version" > 0 and (
        ("shared_living_memory_cadence_intent_states"."status" = 'pending'
          and "shared_living_memory_cadence_intent_states"."claim_token_hash" is null
          and "shared_living_memory_cadence_intent_states"."lease_expires_at" is null
          and "shared_living_memory_cadence_intent_states"."terminal_reason" is null)
        or ("shared_living_memory_cadence_intent_states"."status" = 'claimed'
          and "shared_living_memory_cadence_intent_states"."claim_token_hash" ~ '^[a-f0-9]{64}$'
          and "shared_living_memory_cadence_intent_states"."last_claimed_at" is not null
          and "shared_living_memory_cadence_intent_states"."lease_expires_at" > "shared_living_memory_cadence_intent_states"."last_claimed_at"
          and "shared_living_memory_cadence_intent_states"."terminal_reason" is null)
        or ("shared_living_memory_cadence_intent_states"."status" = 'stale'
          and "shared_living_memory_cadence_intent_states"."claim_token_hash" is null
          and "shared_living_memory_cadence_intent_states"."lease_expires_at" is null
          and "shared_living_memory_cadence_intent_states"."terminal_reason" in (
            'authority_not_current',
            'proposal_already_open'
          ))
      ))
);
--> statement-breakpoint
INSERT INTO "shared_living_memory_cadence_intent_states" (
	"intent_id",
	"status",
	"version",
	"updated_at",
	"fixture_namespace"
)
SELECT
	"id",
	'pending',
	1,
	"created_at",
	"fixture_namespace"
FROM "shared_living_memory_cadence_intents";
--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_intent_states" ADD CONSTRAINT "shared_living_memory_cadence_intent_states_intent_id_shared_living_memory_cadence_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."shared_living_memory_cadence_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_living_memory_cadence_intent_states_scope_unique" ON "shared_living_memory_cadence_intent_states" USING btree ("fixture_namespace","intent_id");--> statement-breakpoint
CREATE INDEX "shared_living_memory_cadence_intent_states_claimable_idx" ON "shared_living_memory_cadence_intent_states" USING btree ("fixture_namespace","status","lease_expires_at");
