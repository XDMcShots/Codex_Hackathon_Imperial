import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./identity";
import { livingMemoryOwnerPrivateSidecarCandidates } from "./living-memory-owner-private-sidecar";
import { livingMemoryPublicResponseRuns } from "./living-memory-public-response";

export const livingMemoryOwnerPrivateSidecarAttemptState = pgEnum(
  "living_memory_owner_private_sidecar_attempt_state",
  [
    "reserved",
    "dispatched",
    "completed",
    "failed_before_dispatch",
    "failed_after_dispatch",
    "delivery_unknown",
  ],
);

export const livingMemoryOwnerPrivateSidecarAttemptTerminalReason = pgEnum(
  "living_memory_owner_private_sidecar_attempt_terminal_reason",
  [
    "authority_stale",
    "dependency_stale",
    "executor_unavailable",
    "invalid_output",
    "deadline_exceeded",
    "delivery_unknown",
  ],
);

export const livingMemoryOwnerPrivateSidecarAttempts = pgTable(
  "living_memory_owner_private_sidecar_attempts",
  {
    id: uuid("id").primaryKey(),
    publicRunId: uuid("public_run_id")
      .notNull()
      .references(() => livingMemoryPublicResponseRuns.id, {
        onDelete: "restrict",
      }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    requestDigest: text("request_digest").notNull(),
    sourceSetDigest: text("source_set_digest").notNull(),
    sharedAuthorityDigest: text("shared_authority_digest").notNull(),
    state: livingMemoryOwnerPrivateSidecarAttemptState("state").notNull(),
    clientRequestIdDigest: text("client_request_id_digest"),
    outputHash: text("output_hash"),
    candidateId: uuid("candidate_id").references(
      () => livingMemoryOwnerPrivateSidecarCandidates.id,
      { onDelete: "restrict" },
    ),
    terminalReason:
      livingMemoryOwnerPrivateSidecarAttemptTerminalReason("terminal_reason"),
    resolutionDeadlineAt: timestamp("resolution_deadline_at", {
      withTimezone: true,
    }),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    fixtureNamespace: text("fixture_namespace").notNull(),
  },
  (table) => [
    uniqueIndex("living_memory_sidecar_attempts_run_owner_unique").on(
      table.fixtureNamespace,
      table.publicRunId,
      table.ownerUserId,
    ),
    index("living_memory_sidecar_attempts_state_deadline_idx").on(
      table.fixtureNamespace,
      table.state,
      table.resolutionDeadlineAt,
    ),
    check(
      "living_memory_sidecar_attempts_shape",
      sql`${table.requestDigest} ~ '^[a-f0-9]{64}$'
        and ${table.sourceSetDigest} ~ '^[a-f0-9]{64}$'
        and ${table.sharedAuthorityDigest} ~ '^[a-f0-9]{64}$'
        and (${table.clientRequestIdDigest} is null or ${table.clientRequestIdDigest} ~ '^[a-f0-9]{64}$')
        and (${table.outputHash} is null or ${table.outputHash} ~ '^[a-f0-9]{64}$')
        and (
          (${table.state} = 'reserved'
            and ${table.clientRequestIdDigest} is null
            and ${table.outputHash} is null
            and ${table.candidateId} is null
            and ${table.terminalReason} is null
            and ${table.resolutionDeadlineAt} is null
            and ${table.dispatchedAt} is null
            and ${table.completedAt} is null)
          or (${table.state} = 'dispatched'
            and ${table.clientRequestIdDigest} is not null
            and ${table.outputHash} is null
            and ${table.candidateId} is null
            and ${table.terminalReason} is null
            and ${table.resolutionDeadlineAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.dispatchedAt} is not null
            and ${table.completedAt} is null)
          or (${table.state} = 'completed'
            and ${table.clientRequestIdDigest} is not null
            and ${table.outputHash} is not null
            and ${table.candidateId} is not null
            and ${table.terminalReason} is null
            and ${table.resolutionDeadlineAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.dispatchedAt} is not null
            and ${table.completedAt} is not null)
          or (${table.state} = 'failed_before_dispatch'
            and ${table.clientRequestIdDigest} is null
            and ${table.outputHash} is null
            and ${table.candidateId} is null
            and ${table.terminalReason} in ('authority_stale', 'dependency_stale')
            and ${table.resolutionDeadlineAt} is null
            and ${table.dispatchedAt} is null
            and ${table.completedAt} is not null)
          or (${table.state} = 'failed_after_dispatch'
            and ${table.clientRequestIdDigest} is not null
            and ${table.candidateId} is null
            and ${table.terminalReason} in ('authority_stale', 'dependency_stale', 'invalid_output')
            and ${table.resolutionDeadlineAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.dispatchedAt} is not null
            and ${table.completedAt} is not null)
          or (${table.state} = 'delivery_unknown'
            and ${table.clientRequestIdDigest} is not null
            and ${table.outputHash} is null
            and ${table.candidateId} is null
            and ${table.terminalReason} in ('executor_unavailable', 'deadline_exceeded', 'delivery_unknown')
            and ${table.resolutionDeadlineAt} is not null
            and ${table.resolutionDeadlineAt} > ${table.dispatchedAt}
            and ${table.dispatchedAt} is not null
            and ${table.completedAt} is not null)
        )`,
    ),
  ],
);
