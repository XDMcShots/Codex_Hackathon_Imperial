CREATE TYPE "public"."living_memory_owner_private_sidecar_attempt_state" AS ENUM('reserved', 'dispatched', 'completed', 'failed_before_dispatch', 'failed_after_dispatch', 'delivery_unknown');--> statement-breakpoint
CREATE TYPE "public"."living_memory_owner_private_sidecar_attempt_terminal_reason" AS ENUM('authority_stale', 'dependency_stale', 'executor_unavailable', 'invalid_output', 'deadline_exceeded', 'delivery_unknown');--> statement-breakpoint
CREATE TABLE "living_memory_owner_private_sidecar_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_run_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"request_digest" text NOT NULL,
	"source_set_digest" text NOT NULL,
	"shared_authority_digest" text NOT NULL,
	"state" "living_memory_owner_private_sidecar_attempt_state" NOT NULL,
	"client_request_id_digest" text,
	"output_hash" text,
	"candidate_id" uuid,
	"terminal_reason" "living_memory_owner_private_sidecar_attempt_terminal_reason",
	"resolution_deadline_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "living_memory_sidecar_attempts_shape" CHECK ("living_memory_owner_private_sidecar_attempts"."request_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_owner_private_sidecar_attempts"."source_set_digest" ~ '^[a-f0-9]{64}$'
        and "living_memory_owner_private_sidecar_attempts"."shared_authority_digest" ~ '^[a-f0-9]{64}$'
        and ("living_memory_owner_private_sidecar_attempts"."client_request_id_digest" is null or "living_memory_owner_private_sidecar_attempts"."client_request_id_digest" ~ '^[a-f0-9]{64}$')
        and ("living_memory_owner_private_sidecar_attempts"."output_hash" is null or "living_memory_owner_private_sidecar_attempts"."output_hash" ~ '^[a-f0-9]{64}$')
        and (
          ("living_memory_owner_private_sidecar_attempts"."state" = 'reserved'
            and "living_memory_owner_private_sidecar_attempts"."client_request_id_digest" is null
            and "living_memory_owner_private_sidecar_attempts"."output_hash" is null
            and "living_memory_owner_private_sidecar_attempts"."candidate_id" is null
            and "living_memory_owner_private_sidecar_attempts"."terminal_reason" is null
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" is null
            and "living_memory_owner_private_sidecar_attempts"."dispatched_at" is null
            and "living_memory_owner_private_sidecar_attempts"."completed_at" is null)
          or ("living_memory_owner_private_sidecar_attempts"."state" = 'dispatched'
            and "living_memory_owner_private_sidecar_attempts"."client_request_id_digest" is not null
            and "living_memory_owner_private_sidecar_attempts"."output_hash" is null
            and "living_memory_owner_private_sidecar_attempts"."candidate_id" is null
            and "living_memory_owner_private_sidecar_attempts"."terminal_reason" is null
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" is not null
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" > "living_memory_owner_private_sidecar_attempts"."dispatched_at"
            and "living_memory_owner_private_sidecar_attempts"."dispatched_at" is not null
            and "living_memory_owner_private_sidecar_attempts"."completed_at" is null)
          or ("living_memory_owner_private_sidecar_attempts"."state" = 'completed'
            and "living_memory_owner_private_sidecar_attempts"."client_request_id_digest" is not null
            and "living_memory_owner_private_sidecar_attempts"."output_hash" is not null
            and "living_memory_owner_private_sidecar_attempts"."candidate_id" is not null
            and "living_memory_owner_private_sidecar_attempts"."terminal_reason" is null
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" is not null
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" > "living_memory_owner_private_sidecar_attempts"."dispatched_at"
            and "living_memory_owner_private_sidecar_attempts"."dispatched_at" is not null
            and "living_memory_owner_private_sidecar_attempts"."completed_at" is not null)
          or ("living_memory_owner_private_sidecar_attempts"."state" = 'failed_before_dispatch'
            and "living_memory_owner_private_sidecar_attempts"."client_request_id_digest" is null
            and "living_memory_owner_private_sidecar_attempts"."output_hash" is null
            and "living_memory_owner_private_sidecar_attempts"."candidate_id" is null
            and "living_memory_owner_private_sidecar_attempts"."terminal_reason" in ('authority_stale', 'dependency_stale')
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" is null
            and "living_memory_owner_private_sidecar_attempts"."dispatched_at" is null
            and "living_memory_owner_private_sidecar_attempts"."completed_at" is not null)
          or ("living_memory_owner_private_sidecar_attempts"."state" = 'failed_after_dispatch'
            and "living_memory_owner_private_sidecar_attempts"."client_request_id_digest" is not null
            and "living_memory_owner_private_sidecar_attempts"."candidate_id" is null
            and "living_memory_owner_private_sidecar_attempts"."terminal_reason" in ('authority_stale', 'dependency_stale', 'invalid_output')
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" is not null
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" > "living_memory_owner_private_sidecar_attempts"."dispatched_at"
            and "living_memory_owner_private_sidecar_attempts"."dispatched_at" is not null
            and "living_memory_owner_private_sidecar_attempts"."completed_at" is not null)
          or ("living_memory_owner_private_sidecar_attempts"."state" = 'delivery_unknown'
            and "living_memory_owner_private_sidecar_attempts"."client_request_id_digest" is not null
            and "living_memory_owner_private_sidecar_attempts"."output_hash" is null
            and "living_memory_owner_private_sidecar_attempts"."candidate_id" is null
            and "living_memory_owner_private_sidecar_attempts"."terminal_reason" in ('executor_unavailable', 'deadline_exceeded', 'delivery_unknown')
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" is not null
            and "living_memory_owner_private_sidecar_attempts"."resolution_deadline_at" > "living_memory_owner_private_sidecar_attempts"."dispatched_at"
            and "living_memory_owner_private_sidecar_attempts"."dispatched_at" is not null
            and "living_memory_owner_private_sidecar_attempts"."completed_at" is not null)
        ))
);
--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_attempts" ADD CONSTRAINT "living_memory_owner_private_sidecar_attempts_public_run_id_living_memory_public_response_runs_id_fk" FOREIGN KEY ("public_run_id") REFERENCES "public"."living_memory_public_response_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_attempts" ADD CONSTRAINT "living_memory_owner_private_sidecar_attempts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_memory_owner_private_sidecar_attempts" ADD CONSTRAINT "living_memory_owner_private_sidecar_attempts_candidate_id_living_memory_owner_private_sidecar_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."living_memory_owner_private_sidecar_candidates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "living_memory_sidecar_attempts_run_owner_unique" ON "living_memory_owner_private_sidecar_attempts" USING btree ("fixture_namespace","public_run_id","owner_user_id");--> statement-breakpoint
CREATE INDEX "living_memory_sidecar_attempts_state_deadline_idx" ON "living_memory_owner_private_sidecar_attempts" USING btree ("fixture_namespace","state","resolution_deadline_at");