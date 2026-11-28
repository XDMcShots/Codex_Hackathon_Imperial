import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseStageAttempts,
} from "@/server/data/schema/living-memory-public-response";
import { aiInterventions } from "@/server/data/schema/shared-ai";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  livingMemoryRequestFingerprint,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";

export type LivingMemoryPublicResponseLiveRunState =
  "prepared" | "semantic_plan_complete";

export type LivingMemoryPublicResponseTerminalRunState =
  "terminal_failed" | "delivery_unknown" | "invalidated";

export type LivingMemoryPublicResponseTerminalReason =
  | "executor_unavailable"
  | "invalid_output"
  | "authority_stale"
  | "dependency_stale"
  | "deadline_exceeded"
  | "delivery_unknown";

export type LivingMemoryPublicResponseStageTransition<Request> =
  | Readonly<{
      kind: "authorized";
      attemptId: string;
      request: Request;
    }>
  | Readonly<{
      kind: "dispatch";
      attemptId: string;
      request: Request;
      resolutionDeadlineAt: Date;
    }>
  | Readonly<{
      kind: "in_progress";
      attemptId: string;
      resolutionDeadlineAt: Date;
    }>
  | Readonly<{ kind: "completed"; attemptId: string; outputHash: string }>
  | Readonly<{
      kind: "terminal";
      attemptId: string;
      runState: LivingMemoryPublicResponseTerminalRunState;
    }>;

type Attempt = typeof livingMemoryPublicResponseStageAttempts.$inferSelect;
type StageRole = Attempt["stageRole"];

export function assertLivingMemoryPublicResponseResolutionTimeout(
  value: number,
) {
  if (!Number.isInteger(value) || value < 100 || value > 300_000) {
    throw new Error(
      "Living-memory public-response resolution timeout must be 100-300000ms.",
    );
  }
}

export function livingMemoryPublicResponseClientRequestIdDigest(input: {
  attemptId: string;
  requestDigest: string;
  stageRole: StageRole;
}) {
  return livingMemoryRequestFingerprint({
    ...input,
    purpose: "living_memory_public_response_fake_dispatch",
  });
}

export async function loadLivingMemoryPublicResponseAttemptRunId(
  database: EmorapyDatabase,
  fixtureNamespace: string,
  attemptId: string,
) {
  const [row] = await database
    .select({ runId: livingMemoryPublicResponseStageAttempts.runId })
    .from(livingMemoryPublicResponseStageAttempts)
    .where(
      and(
        eq(
          livingMemoryPublicResponseStageAttempts.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(livingMemoryPublicResponseStageAttempts.id, attemptId),
      ),
    )
    .limit(1);
  if (!row) throw new ApplicationError("not_found");
  return row.runId;
}

export async function loadLivingMemoryPublicResponseStageAttemptUsing(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  attemptId: string,
  stageRole: StageRole,
) {
  const [attempt] = await transaction
    .select()
    .from(livingMemoryPublicResponseStageAttempts)
    .where(
      and(
        eq(
          livingMemoryPublicResponseStageAttempts.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(livingMemoryPublicResponseStageAttempts.id, attemptId),
        eq(livingMemoryPublicResponseStageAttempts.stageRole, stageRole),
      ),
    )
    .limit(1)
    .for("update");
  if (!attempt) throw new ApplicationError("not_found");
  return attempt;
}

export function livingMemoryPublicResponseCompletedTransition<Request>(
  attempt: Attempt,
): LivingMemoryPublicResponseStageTransition<Request> {
  if (!attempt.outputHash) throw new ApplicationError("internal_failure");
  return Object.freeze({
    kind: "completed",
    attemptId: attempt.id,
    outputHash: attempt.outputHash,
  });
}

export function livingMemoryPublicResponseTerminalTransition<Request>(
  attemptId: string,
  runState: LivingMemoryPublicResponseTerminalRunState,
): LivingMemoryPublicResponseStageTransition<Request> {
  return Object.freeze({ kind: "terminal", attemptId, runState });
}

export async function closeLivingMemoryPublicResponseParentUsing(
  transaction: LivingMemoryTransaction,
  interventionId: string,
  failureKind:
    | "living_memory_stage_failed"
    | "living_memory_delivery_unknown"
    | "living_memory_dependency_stale",
  changedAt: Date,
) {
  const updated = await transaction
    .update(aiInterventions)
    .set({ status: "withheld", failureKind, completedAt: changedAt })
    .where(
      and(
        eq(aiInterventions.id, interventionId),
        eq(aiInterventions.executionKind, "living_memory_two_stage"),
        eq(aiInterventions.status, "pending"),
      ),
    )
    .returning({ id: aiInterventions.id });
  if (updated.length === 1) return;
  const [existing] = await transaction
    .select({
      status: aiInterventions.status,
      failureKind: aiInterventions.failureKind,
    })
    .from(aiInterventions)
    .where(eq(aiInterventions.id, interventionId))
    .limit(1)
    .for("update");
  if (existing?.status !== "withheld" || existing.failureKind !== failureKind) {
    throw new ApplicationError("stale_version");
  }
}

export async function terminalizeLivingMemoryPublicResponseRunUsing(
  transaction: LivingMemoryTransaction,
  run: typeof livingMemoryPublicResponseRuns.$inferSelect,
  input: Readonly<{
    expectedState: LivingMemoryPublicResponseLiveRunState;
    state: "terminal_failed" | "delivery_unknown";
    reason: Extract<
      LivingMemoryPublicResponseTerminalReason,
      | "executor_unavailable"
      | "invalid_output"
      | "deadline_exceeded"
      | "delivery_unknown"
    >;
    changedAt: Date;
  }>,
) {
  const [updated] = await transaction
    .update(livingMemoryPublicResponseRuns)
    .set({
      state: input.state,
      terminalReason: input.reason,
      terminalAt: input.changedAt,
      updatedAt: input.changedAt,
    })
    .where(
      and(
        eq(livingMemoryPublicResponseRuns.id, run.id),
        eq(livingMemoryPublicResponseRuns.state, input.expectedState),
      ),
    )
    .returning();
  if (!updated) throw new ApplicationError("stale_version");
  await closeLivingMemoryPublicResponseParentUsing(
    transaction,
    run.interventionId,
    input.state === "delivery_unknown"
      ? "living_memory_delivery_unknown"
      : "living_memory_stage_failed",
    input.changedAt,
  );
}

export async function invalidateLivingMemoryPublicResponseRunUsing(
  transaction: LivingMemoryTransaction,
  run: typeof livingMemoryPublicResponseRuns.$inferSelect,
  input: Readonly<{
    expectedState: LivingMemoryPublicResponseLiveRunState;
    changedAt: Date;
  }>,
) {
  const [invalidated] = await transaction
    .update(livingMemoryPublicResponseRuns)
    .set({
      state: "invalidated",
      terminalReason: "dependency_or_authority_stale",
      invalidatedAt: input.changedAt,
      updatedAt: input.changedAt,
    })
    .where(
      and(
        eq(livingMemoryPublicResponseRuns.id, run.id),
        eq(livingMemoryPublicResponseRuns.state, input.expectedState),
      ),
    )
    .returning();
  if (!invalidated) throw new ApplicationError("stale_version");
  await closeLivingMemoryPublicResponseParentUsing(
    transaction,
    run.interventionId,
    "living_memory_dependency_stale",
    input.changedAt,
  );
  return invalidated;
}

export async function terminalizeLivingMemoryPublicResponseAttemptUsing(
  transaction: LivingMemoryTransaction,
  attempt: Attempt,
  input: Readonly<{
    state:
      "failed_before_dispatch" | "failed_after_dispatch" | "delivery_unknown";
    reason: LivingMemoryPublicResponseTerminalReason;
    changedAt: Date;
  }>,
) {
  const [updated] = await transaction
    .update(livingMemoryPublicResponseStageAttempts)
    .set({
      state: input.state,
      terminalReason: input.reason,
      completedAt: input.changedAt,
      updatedAt: input.changedAt,
    })
    .where(eq(livingMemoryPublicResponseStageAttempts.id, attempt.id))
    .returning();
  if (!updated) throw new ApplicationError("stale_version");
  return updated;
}

export async function terminalizeInvalidatedLivingMemoryPublicResponseAttemptUsing(
  transaction: LivingMemoryTransaction,
  attempt: Attempt,
  staleReason: "authority_stale" | "dependency_stale",
  changedAt: Date,
) {
  const terminalState =
    attempt.state === "reserved" || attempt.state === "dispatch_authorized"
      ? "failed_before_dispatch"
      : attempt.state === "dispatched"
        ? "failed_after_dispatch"
        : undefined;
  if (!terminalState) return attempt;
  return terminalizeLivingMemoryPublicResponseAttemptUsing(
    transaction,
    attempt,
    { state: terminalState, reason: staleReason, changedAt },
  );
}

export async function resolveLivingMemoryPublicResponseAttemptGateUsing<
  Request,
>(
  transaction: LivingMemoryTransaction,
  attempt: Attempt,
  input: Readonly<{
    authority:
      | Readonly<{ kind: "current" }>
      | Readonly<{
          kind: "invalidated";
          staleReason: "authority_stale" | "dependency_stale";
        }>
      | Readonly<{
          kind: "terminal";
          runState: "terminal_failed" | "delivery_unknown";
        }>;
    changedAt: Date;
    includeInProgress: boolean;
  }>,
): Promise<LivingMemoryPublicResponseStageTransition<Request> | undefined> {
  if (input.authority.kind === "invalidated") {
    await terminalizeInvalidatedLivingMemoryPublicResponseAttemptUsing(
      transaction,
      attempt,
      input.authority.staleReason,
      input.changedAt,
    );
    return livingMemoryPublicResponseTerminalTransition(
      attempt.id,
      "invalidated",
    );
  }
  if (attempt.state === "completed") {
    return livingMemoryPublicResponseCompletedTransition(attempt);
  }
  if (input.authority.kind === "terminal") {
    return livingMemoryPublicResponseTerminalTransition(
      attempt.id,
      input.authority.runState,
    );
  }
  if (input.includeInProgress && attempt.state === "dispatched") {
    if (!attempt.resolutionDeadlineAt) {
      throw new ApplicationError("internal_failure");
    }
    return Object.freeze({
      kind: "in_progress",
      attemptId: attempt.id,
      resolutionDeadlineAt: attempt.resolutionDeadlineAt,
    });
  }
  if (
    attempt.state === "failed_before_dispatch" ||
    attempt.state === "failed_after_dispatch" ||
    attempt.state === "delivery_unknown"
  ) {
    return livingMemoryPublicResponseTerminalTransition(
      attempt.id,
      attempt.state === "delivery_unknown"
        ? "delivery_unknown"
        : "terminal_failed",
    );
  }
  return undefined;
}

export async function authorizeLivingMemoryPublicResponseAttemptUsing(
  transaction: LivingMemoryTransaction,
  attempt: Attempt,
  changedAt: Date,
) {
  if (attempt.state === "dispatch_authorized") return attempt;
  if (attempt.state !== "reserved") {
    throw new ApplicationError("invalid_transition");
  }
  const [updated] = await transaction
    .update(livingMemoryPublicResponseStageAttempts)
    .set({ state: "dispatch_authorized", updatedAt: changedAt })
    .where(
      and(
        eq(livingMemoryPublicResponseStageAttempts.id, attempt.id),
        eq(livingMemoryPublicResponseStageAttempts.state, "reserved"),
      ),
    )
    .returning();
  if (!updated) throw new ApplicationError("stale_version");
  return updated;
}

export async function dispatchLivingMemoryPublicResponseAttemptUsing(
  transaction: LivingMemoryTransaction,
  attempt: Attempt,
  input: Readonly<{
    resolutionTimeoutMs: number;
    dispatchedAt: Date;
  }>,
) {
  if (attempt.state !== "dispatch_authorized") {
    throw new ApplicationError("invalid_transition");
  }
  const resolutionDeadlineAt = new Date(
    input.dispatchedAt.getTime() + input.resolutionTimeoutMs,
  );
  const [updated] = await transaction
    .update(livingMemoryPublicResponseStageAttempts)
    .set({
      state: "dispatched",
      clientRequestIdDigest: livingMemoryPublicResponseClientRequestIdDigest({
        attemptId: attempt.id,
        requestDigest: attempt.requestDigest,
        stageRole: attempt.stageRole,
      }),
      dispatchedAt: input.dispatchedAt,
      resolutionDeadlineAt,
      updatedAt: input.dispatchedAt,
    })
    .where(
      and(
        eq(livingMemoryPublicResponseStageAttempts.id, attempt.id),
        eq(
          livingMemoryPublicResponseStageAttempts.state,
          "dispatch_authorized",
        ),
      ),
    )
    .returning();
  if (!updated) throw new ApplicationError("stale_version");
  return { attempt: updated, resolutionDeadlineAt };
}

export async function completeLivingMemoryPublicResponseAttemptUsing(
  transaction: LivingMemoryTransaction,
  attempt: Attempt,
  outputHash: string,
  changedAt: Date,
) {
  const [updated] = await transaction
    .update(livingMemoryPublicResponseStageAttempts)
    .set({
      state: "completed",
      outputHash,
      completedAt: changedAt,
      updatedAt: changedAt,
    })
    .where(
      and(
        eq(livingMemoryPublicResponseStageAttempts.id, attempt.id),
        eq(livingMemoryPublicResponseStageAttempts.state, "dispatched"),
      ),
    )
    .returning();
  if (!updated) throw new ApplicationError("stale_version");
  return updated;
}
