CREATE TABLE "runtime_event_stream_leases" (
	"lease_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_version" text NOT NULL,
	"environment_name" text NOT NULL,
	"actor_scope_hash" text NOT NULL,
	"room_scope_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runtime_event_stream_leases_actor_hash_check" CHECK (char_length("runtime_event_stream_leases"."actor_scope_hash") = 64),
	CONSTRAINT "runtime_event_stream_leases_room_hash_check" CHECK (char_length("runtime_event_stream_leases"."room_scope_hash") = 64),
	CONSTRAINT "runtime_event_stream_leases_expiry_check" CHECK ("runtime_event_stream_leases"."expires_at" > "runtime_event_stream_leases"."created_at")
);
--> statement-breakpoint
CREATE INDEX "runtime_event_stream_leases_actor_expiry_idx" ON "runtime_event_stream_leases" USING btree ("profile_version","environment_name","actor_scope_hash","expires_at");--> statement-breakpoint
CREATE INDEX "runtime_event_stream_leases_room_expiry_idx" ON "runtime_event_stream_leases" USING btree ("profile_version","environment_name","room_scope_hash","expires_at");--> statement-breakpoint
CREATE INDEX "runtime_event_stream_leases_expiry_idx" ON "runtime_event_stream_leases" USING btree ("profile_version","environment_name","expires_at");