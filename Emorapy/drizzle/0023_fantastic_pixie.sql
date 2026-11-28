CREATE TYPE "public"."perspective_exchange_entry_type" AS ENUM('perspective', 'restatement', 'correction_request', 'review_resolution');--> statement-breakpoint
CREATE TYPE "public"."perspective_exchange_phase" AS ENUM('first', 'second');--> statement-breakpoint
CREATE TYPE "public"."perspective_exchange_review_outcome" AS ENUM('accurate_enough', 'correction_requested', 'disputed', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."protocol_module_decision_value" AS ENUM('accept', 'decline');--> statement-breakpoint
CREATE TYPE "public"."protocol_module_resolution_kind" AS ENUM('offered', 'reoffered', 'bilateral_activation', 'step_advanced', 'correction_requested', 'declined', 'left', 'completed');--> statement-breakpoint
CREATE TYPE "public"."protocol_module_status" AS ENUM('offered', 'active', 'declined', 'left', 'completed');--> statement-breakpoint
CREATE TYPE "public"."protocol_module_step" AS ENUM('awaiting_decisions', 'first_perspective', 'first_restatement', 'first_review', 'first_restatement_correction', 'second_perspective', 'second_restatement', 'second_review', 'second_restatement_correction', 'complete');--> statement-breakpoint
CREATE TYPE "public"."protocol_module_type" AS ENUM('perspective_exchange');--> statement-breakpoint
CREATE TABLE "perspective_exchange_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"module_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"step" "protocol_module_step" NOT NULL,
	"exact_text" text NOT NULL,
	"version" bigint NOT NULL,
	"submitted_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "perspective_exchange_drafts_shape" CHECK ("perspective_exchange_drafts"."proposal_version" > 0
        and "perspective_exchange_drafts"."version" > 0
        and "perspective_exchange_drafts"."step" not in ('awaiting_decisions', 'complete')
        and char_length("perspective_exchange_drafts"."exact_text") between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "perspective_exchange_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"module_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"state_version" bigint NOT NULL,
	"author_user_id" uuid NOT NULL,
	"subject_user_id" uuid NOT NULL,
	"phase" "perspective_exchange_phase" NOT NULL,
	"entry_type" "perspective_exchange_entry_type" NOT NULL,
	"exact_text" text,
	"review_outcome" "perspective_exchange_review_outcome",
	"supersedes_entry_id" uuid,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "perspective_exchange_entries_versions_positive" CHECK ("perspective_exchange_entries"."proposal_version" > 0 and "perspective_exchange_entries"."state_version" > 0),
	CONSTRAINT "perspective_exchange_entries_people_distinct" CHECK ("perspective_exchange_entries"."author_user_id" <> "perspective_exchange_entries"."subject_user_id"),
	CONSTRAINT "perspective_exchange_entries_shape" CHECK (("perspective_exchange_entries"."entry_type" in ('perspective', 'restatement')
          and "perspective_exchange_entries"."exact_text" is not null
          and char_length("perspective_exchange_entries"."exact_text") between 1 and 2000
          and "perspective_exchange_entries"."review_outcome" is null)
        or ("perspective_exchange_entries"."entry_type" = 'correction_request'
          and "perspective_exchange_entries"."exact_text" is not null
          and char_length("perspective_exchange_entries"."exact_text") between 1 and 2000
          and "perspective_exchange_entries"."review_outcome" = 'correction_requested')
        or ("perspective_exchange_entries"."entry_type" = 'review_resolution'
          and "perspective_exchange_entries"."exact_text" is null
          and "perspective_exchange_entries"."review_outcome" in ('accurate_enough', 'disputed', 'unknown')))
);
--> statement-breakpoint
CREATE TABLE "protocol_module_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"module_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"participant_user_id" uuid NOT NULL,
	"decision" "protocol_module_decision_value" NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "protocol_module_decisions_version_positive" CHECK ("protocol_module_decisions"."proposal_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "protocol_module_versions" (
	"module_id" uuid NOT NULL,
	"state_version" bigint NOT NULL,
	"case_id" uuid NOT NULL,
	"proposal_version" bigint NOT NULL,
	"rules_version" bigint NOT NULL,
	"status" "protocol_module_status" NOT NULL,
	"current_step" "protocol_module_step",
	"proposer_user_id" uuid NOT NULL,
	"first_speaker_user_id" uuid NOT NULL,
	"current_turn_user_id" uuid,
	"resolution_kind" "protocol_module_resolution_kind" NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "protocol_module_versions_module_id_state_version_pk" PRIMARY KEY("module_id","state_version"),
	CONSTRAINT "protocol_module_versions_positive" CHECK ("protocol_module_versions"."rules_version" > 0 and "protocol_module_versions"."proposal_version" > 0 and "protocol_module_versions"."state_version" > 0),
	CONSTRAINT "protocol_module_versions_state_shape" CHECK (("protocol_module_versions"."status" = 'offered' and "protocol_module_versions"."current_step" = 'awaiting_decisions' and "protocol_module_versions"."current_turn_user_id" is null and "protocol_module_versions"."resolution_kind" in ('offered', 'reoffered'))
        or ("protocol_module_versions"."status" = 'active' and "protocol_module_versions"."current_step" in (
          'first_perspective', 'first_restatement', 'first_review',
          'first_restatement_correction', 'second_perspective',
          'second_restatement', 'second_review', 'second_restatement_correction'
        ) and "protocol_module_versions"."current_turn_user_id" is not null and "protocol_module_versions"."resolution_kind" in (
          'bilateral_activation', 'step_advanced', 'correction_requested'
        ))
        or ("protocol_module_versions"."status" = 'declined' and "protocol_module_versions"."current_step" is null and "protocol_module_versions"."current_turn_user_id" is null and "protocol_module_versions"."resolution_kind" = 'declined')
        or ("protocol_module_versions"."status" = 'left' and "protocol_module_versions"."current_step" is null and "protocol_module_versions"."current_turn_user_id" is null and "protocol_module_versions"."resolution_kind" = 'left')
        or ("protocol_module_versions"."status" = 'completed' and "protocol_module_versions"."current_step" = 'complete' and "protocol_module_versions"."current_turn_user_id" is null and "protocol_module_versions"."resolution_kind" = 'completed'))
);
--> statement-breakpoint
CREATE TABLE "protocol_modules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"case_id" uuid NOT NULL,
	"module_type" "protocol_module_type" NOT NULL,
	"rules_version" bigint NOT NULL,
	"proposal_version" bigint NOT NULL,
	"state_version" bigint NOT NULL,
	"status" "protocol_module_status" NOT NULL,
	"current_step" "protocol_module_step",
	"proposer_user_id" uuid NOT NULL,
	"first_speaker_user_id" uuid NOT NULL,
	"current_turn_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fixture_namespace" text NOT NULL,
	CONSTRAINT "protocol_modules_versions_positive" CHECK ("protocol_modules"."rules_version" > 0 and "protocol_modules"."proposal_version" > 0 and "protocol_modules"."state_version" > 0),
	CONSTRAINT "protocol_modules_state_shape" CHECK (("protocol_modules"."status" = 'offered' and "protocol_modules"."current_step" = 'awaiting_decisions' and "protocol_modules"."current_turn_user_id" is null)
        or ("protocol_modules"."status" = 'active' and "protocol_modules"."current_step" in (
          'first_perspective', 'first_restatement', 'first_review',
          'first_restatement_correction', 'second_perspective',
          'second_restatement', 'second_review', 'second_restatement_correction'
        ) and "protocol_modules"."current_turn_user_id" is not null)
        or ("protocol_modules"."status" in ('declined', 'left') and "protocol_modules"."current_step" is null and "protocol_modules"."current_turn_user_id" is null)
        or ("protocol_modules"."status" = 'completed' and "protocol_modules"."current_step" = 'complete' and "protocol_modules"."current_turn_user_id" is null))
);
--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_type_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" DROP CONSTRAINT "room_domain_events_subject_check";--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD COLUMN "protocol_module_id" uuid;--> statement-breakpoint
ALTER TABLE "perspective_exchange_drafts" ADD CONSTRAINT "perspective_exchange_drafts_module_id_protocol_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."protocol_modules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perspective_exchange_drafts" ADD CONSTRAINT "perspective_exchange_drafts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perspective_exchange_drafts" ADD CONSTRAINT "perspective_exchange_drafts_submitted_entry_id_perspective_exchange_entries_id_fk" FOREIGN KEY ("submitted_entry_id") REFERENCES "public"."perspective_exchange_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perspective_exchange_entries" ADD CONSTRAINT "perspective_exchange_entries_module_id_protocol_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."protocol_modules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perspective_exchange_entries" ADD CONSTRAINT "perspective_exchange_entries_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perspective_exchange_entries" ADD CONSTRAINT "perspective_exchange_entries_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perspective_exchange_entries" ADD CONSTRAINT "perspective_exchange_entries_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perspective_exchange_entries" ADD CONSTRAINT "perspective_exchange_entries_module_state_fk" FOREIGN KEY ("module_id","state_version") REFERENCES "public"."protocol_module_versions"("module_id","state_version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perspective_exchange_entries" ADD CONSTRAINT "perspective_exchange_entries_supersedes_fk" FOREIGN KEY ("supersedes_entry_id") REFERENCES "public"."perspective_exchange_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_decisions" ADD CONSTRAINT "protocol_module_decisions_module_id_protocol_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."protocol_modules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_decisions" ADD CONSTRAINT "protocol_module_decisions_participant_user_id_users_id_fk" FOREIGN KEY ("participant_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_decisions" ADD CONSTRAINT "protocol_module_decisions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_versions" ADD CONSTRAINT "protocol_module_versions_module_id_protocol_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."protocol_modules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_versions" ADD CONSTRAINT "protocol_module_versions_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_versions" ADD CONSTRAINT "protocol_module_versions_proposer_user_id_users_id_fk" FOREIGN KEY ("proposer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_versions" ADD CONSTRAINT "protocol_module_versions_first_speaker_user_id_users_id_fk" FOREIGN KEY ("first_speaker_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_versions" ADD CONSTRAINT "protocol_module_versions_current_turn_user_id_users_id_fk" FOREIGN KEY ("current_turn_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_versions" ADD CONSTRAINT "protocol_module_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_module_versions" ADD CONSTRAINT "protocol_module_versions_operation_id_operation_receipts_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."operation_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_modules" ADD CONSTRAINT "protocol_modules_case_id_repair_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."repair_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_modules" ADD CONSTRAINT "protocol_modules_proposer_user_id_users_id_fk" FOREIGN KEY ("proposer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_modules" ADD CONSTRAINT "protocol_modules_first_speaker_user_id_users_id_fk" FOREIGN KEY ("first_speaker_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protocol_modules" ADD CONSTRAINT "protocol_modules_current_turn_user_id_users_id_fk" FOREIGN KEY ("current_turn_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "perspective_exchange_drafts_owner_step_unique" ON "perspective_exchange_drafts" USING btree ("fixture_namespace","module_id","proposal_version","owner_user_id","step");--> statement-breakpoint
CREATE INDEX "perspective_exchange_drafts_owner_idx" ON "perspective_exchange_drafts" USING btree ("fixture_namespace","owner_user_id","module_id","proposal_version");--> statement-breakpoint
CREATE UNIQUE INDEX "perspective_exchange_entries_state_unique" ON "perspective_exchange_entries" USING btree ("fixture_namespace","module_id","state_version");--> statement-breakpoint
CREATE UNIQUE INDEX "perspective_exchange_entries_operation_unique" ON "perspective_exchange_entries" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE INDEX "perspective_exchange_entries_module_idx" ON "perspective_exchange_entries" USING btree ("fixture_namespace","module_id","proposal_version","state_version");--> statement-breakpoint
CREATE UNIQUE INDEX "protocol_module_decisions_participant_unique" ON "protocol_module_decisions" USING btree ("fixture_namespace","module_id","proposal_version","participant_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "protocol_module_decisions_operation_unique" ON "protocol_module_decisions" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "protocol_module_versions_operation_unique" ON "protocol_module_versions" USING btree ("fixture_namespace","operation_id");--> statement-breakpoint
CREATE INDEX "protocol_module_versions_case_idx" ON "protocol_module_versions" USING btree ("fixture_namespace","case_id","proposal_version","state_version");--> statement-breakpoint
CREATE UNIQUE INDEX "protocol_modules_case_type_unique" ON "protocol_modules" USING btree ("fixture_namespace","case_id","module_type");--> statement-breakpoint
CREATE INDEX "protocol_modules_case_status_idx" ON "protocol_modules" USING btree ("fixture_namespace","case_id","status");--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_protocol_module_id_protocol_modules_id_fk" FOREIGN KEY ("protocol_module_id") REFERENCES "public"."protocol_modules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_type_check" CHECK ("room_domain_events"."event_type" in ('room_message.saved', 'room_charter.changed', 'room_shared_frame.changed', 'room_shared_source.invalidated', 'room_module.changed'));--> statement-breakpoint
ALTER TABLE "room_domain_events" ADD CONSTRAINT "room_domain_events_subject_check" CHECK ((
        "room_domain_events"."event_type" = 'room_message.saved'
        and "room_domain_events"."message_id" is not null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_charter.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is not null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_frame.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is not null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_shared_source.invalidated'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is not null
        and "room_domain_events"."protocol_module_id" is null
      ) or (
        "room_domain_events"."event_type" = 'room_module.changed'
        and "room_domain_events"."message_id" is null
        and "room_domain_events"."charter_version_id" is null
        and "room_domain_events"."shared_frame_id" is null
        and "room_domain_events"."invalidation_operation_id" is null
        and "room_domain_events"."protocol_module_id" is not null
      ));