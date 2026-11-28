CREATE TABLE "shared_living_memory_cadence_intent_sources" (
	"intent_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"message_id" uuid NOT NULL,
	"message_version" bigint NOT NULL,
	"message_sequence" bigint NOT NULL,
	"source_user_id" uuid NOT NULL,
	"source_author_future_use_version" bigint NOT NULL,
	"content_hash" text NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_living_memory_cadence_intent_sources_intent_id_ordinal_pk" PRIMARY KEY("intent_id","ordinal"),
	CONSTRAINT "shared_living_memory_cadence_intent_sources_shape" CHECK ("shared_living_memory_cadence_intent_sources"."ordinal" between 0 and 7
        and "shared_living_memory_cadence_intent_sources"."message_version" > 0
        and "shared_living_memory_cadence_intent_sources"."message_sequence" > 0
        and "shared_living_memory_cadence_intent_sources"."source_author_future_use_version" > 0
        and "shared_living_memory_cadence_intent_sources"."content_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "shared_living_memory_cadence_intents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"relationship_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"trigger_event_id" uuid NOT NULL,
	"trigger_event_sequence" bigint NOT NULL,
	"checkpoint_message_id" uuid NOT NULL,
	"checkpoint_message_version" bigint NOT NULL,
	"checkpoint_message_sequence" bigint NOT NULL,
	"relationship_version" bigint NOT NULL,
	"participant_set_digest" text NOT NULL,
	"memory_authority_set_digest" text NOT NULL,
	"policy_version" text NOT NULL,
	"input_manifest_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_living_memory_cadence_intents_shape" CHECK ("shared_living_memory_cadence_intents"."trigger_event_sequence" > 0
        and "shared_living_memory_cadence_intents"."checkpoint_message_version" > 0
        and "shared_living_memory_cadence_intents"."checkpoint_message_sequence" > 0
        and "shared_living_memory_cadence_intents"."relationship_version" > 0
        and "shared_living_memory_cadence_intents"."policy_version" = 'room_event_watermark_cadence_v1'
        and "shared_living_memory_cadence_intents"."participant_set_digest" ~ '^[a-f0-9]{64}$'
        and "shared_living_memory_cadence_intents"."memory_authority_set_digest" ~ '^[a-f0-9]{64}$'
        and "shared_living_memory_cadence_intents"."input_manifest_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "shared_living_memory_cadence_states" (
	"room_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"relationship_id" uuid NOT NULL,
	"last_evaluated_event_sequence" bigint DEFAULT 0 NOT NULL,
	"last_evaluated_event_id" uuid,
	"last_decision_reason" text,
	"version" bigint DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "shared_living_memory_cadence_states_fixture_namespace_room_id_pk" PRIMARY KEY("fixture_namespace","room_id"),
	CONSTRAINT "shared_living_memory_cadence_states_shape" CHECK ("shared_living_memory_cadence_states"."last_evaluated_event_sequence" >= 0
        and "shared_living_memory_cadence_states"."version" > 0
        and (
          ("shared_living_memory_cadence_states"."last_evaluated_event_sequence" = 0
            and "shared_living_memory_cadence_states"."last_evaluated_event_id" is null
            and "shared_living_memory_cadence_states"."last_decision_reason" is null)
          or ("shared_living_memory_cadence_states"."last_evaluated_event_sequence" > 0
            and "shared_living_memory_cadence_states"."last_evaluated_event_id" is not null
            and "shared_living_memory_cadence_states"."last_decision_reason" in (
              'event_not_message',
              'trigger_not_eligible',
              'relationship_inactive',
              'memory_authority_missing',
              'pending_intent',
              'open_proposal',
              'cooldown_active',
              'daily_limit_reached',
              'insufficient_balanced_context',
              'planned'
            ))
        ))
);
--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_intent_sources" ADD CONSTRAINT "shared_living_memory_cadence_intent_sources_intent_id_shared_living_memory_cadence_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."shared_living_memory_cadence_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_intent_sources" ADD CONSTRAINT "shared_living_memory_cadence_intent_sources_message_fk" FOREIGN KEY ("message_id","message_version") REFERENCES "public"."room_messages"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_intents" ADD CONSTRAINT "shared_living_memory_cadence_intents_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_intents" ADD CONSTRAINT "shared_living_memory_cadence_intents_trigger_event_id_room_domain_events_id_fk" FOREIGN KEY ("trigger_event_id") REFERENCES "public"."room_domain_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_intents" ADD CONSTRAINT "shared_living_memory_cadence_intents_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_intents" ADD CONSTRAINT "shared_living_memory_cadence_intents_checkpoint_fk" FOREIGN KEY ("fixture_namespace","case_id","room_id","checkpoint_message_id","checkpoint_message_version","checkpoint_message_sequence") REFERENCES "public"."room_messages"("fixture_namespace","case_id","room_id","id","version","message_sequence") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_states" ADD CONSTRAINT "shared_living_memory_cadence_states_relationship_id_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."relationships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_states" ADD CONSTRAINT "shared_living_memory_cadence_states_last_evaluated_event_id_room_domain_events_id_fk" FOREIGN KEY ("last_evaluated_event_id") REFERENCES "public"."room_domain_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_living_memory_cadence_states" ADD CONSTRAINT "shared_living_memory_cadence_states_room_scope_fk" FOREIGN KEY ("fixture_namespace","case_id","relationship_id","room_id") REFERENCES "public"."relationship_rooms"("fixture_namespace","case_id","relationship_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_living_memory_cadence_intent_sources_message_unique" ON "shared_living_memory_cadence_intent_sources" USING btree ("intent_id","message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_living_memory_cadence_intents_event_unique" ON "shared_living_memory_cadence_intents" USING btree ("fixture_namespace","trigger_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_living_memory_cadence_intents_checkpoint_unique" ON "shared_living_memory_cadence_intents" USING btree ("fixture_namespace","relationship_id","checkpoint_message_id","checkpoint_message_version");--> statement-breakpoint
CREATE INDEX "shared_living_memory_cadence_intents_relationship_created_idx" ON "shared_living_memory_cadence_intents" USING btree ("fixture_namespace","relationship_id","created_at");