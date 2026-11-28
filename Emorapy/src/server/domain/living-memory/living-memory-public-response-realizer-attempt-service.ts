import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseStageAttempts,
} from "@/server/data/schema/living-memory-public-response";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  requireLivingMemoryEnabled,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  livingMemoryPublicRealizerContractVersion,
  livingMemoryPublicRealizerTaskId,
  type LivingMemoryPublicRealizerRequest,
} from "./living-memory-public-realizer-contract";
import { acceptLivingMemoryPublicResponseCandidateUsing } from "./living-memory-public-response-candidate-acceptance";
import type { createLivingMemoryPublicResponseRealizerPreparationService } from "./living-memory-public-response-realizer-preparation-service";
import {
  assertLivingMemoryPublicResponseResolutionTimeout,
  authorizeLivingMemoryPublicResponseAttemptUsing,
  dispatchLivingMemoryPublicResponseAttemptUsing,
  invalidateLivingMemoryPublicResponseRunUsing,
  livingMemoryPublicResponseTerminalTransition,
  loadLivingMemoryPublicResponseAttemptRunId,
  loadLivingMemoryPublicResponseStageAttemptUsing,
  resolveLivingMemoryPublicResponseAttemptGateUsing,
  terminalizeInvalidatedLivingMemoryPublicResponseAttemptUsing,
  terminalizeLivingMemoryPublicResponseAttemptUsing,
  terminalizeLivingMemoryPublicResponseRunUsing,
  type LivingMemoryPublicResponseStageTransition,
} from "./living-memory-public-response-stage-attempt-lifecycle";

type PreparationAuthority = Pick<
  ReturnType<typeof createLivingMemoryPublicResponseRealizerPreparationService>,
  "resolveUsing"
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  preparationAuthority: PreparationAuthority;
  resolutionTimeoutMs: number;
  now?: () => Date;
  createId?: () => string;
}>;

type Attempt = typeof livingMemoryPublicResponseStageAttempts.$inferSelect;
type Run = typeof livingMemoryPublicResponseRuns.$inferSelect;

type CurrentResolution = Readonly<{
  kind: "current";
  run: Run;
  requestDigest: string;
  preparation: Extract<
    Awaited<ReturnType<PreparationAuthority["resolveUsing"]>>,
    { kind: "ready" }
  >["preparation"];
}>;

type StageResolution =
  | CurrentResolution
  | Readonly<{ kind: "invalidated"; run: Run }>
  | Readonly<{
      kind: "terminal";
      run: Run;
      runState: "terminal_failed" | "delivery_unknown" | "published";
    }>;

export type LivingMemoryPublicRealizerAttemptTransition =
  LivingMemoryPublicResponseStageTransition<LivingMemoryPublicRealizerRequest>;

export type LivingMemoryPublicRealizerAttemptReservation =
  | Readonly<{ kind: "attempt"; attempt: Attempt }>
  | Readonly<{
      kind: "terminal";
      runId: string;
      runState: "terminal_failed" | "delivery_unknown" | "invalidated";
    }>;

function terminalRunState(state: StageResolution & { kind: "terminal" }) {
  return state.runState === "delivery_unknown"
    ? ("delivery_unknown" as const)
    : ("terminal_failed" as const);
}

function attemptAuthority(resolution: StageResolution) {
  if (resolution.kind === "invalidated") {
    return {
      kind: "invalidated" as const,
      staleReason: "dependency_stale" as const,
    };
  }
  if (resolution.kind === "terminal") {
    return {
      kind: "terminal" as const,
      runState: terminalRunState(resolution),
    };
  }
  return { kind: "current" as const };
}

export function createLivingMemoryPublicResponseRealizerAttemptService(
  options: Options,
) {
  assertLivingMemoryPublicResponseResolutionTimeout(
    options.resolutionTimeoutMs,
  );
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function loadRunUsing(
    transaction: LivingMemoryTransaction,
    runId: string,
  ) {
    const [run] = await transaction
      .select()
      .from(livingMemoryPublicResponseRuns)
      .where(
        and(
          eq(
            livingMemoryPublicResponseRuns.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryPublicResponseRuns.id, runId),
        ),
      )
      .limit(1)
      .for("update");
    if (!run) throw new ApplicationError("not_found");
    return run;
  }

  function loadAttemptUsing(
    transaction: LivingMemoryTransaction,
    attemptId: string,
  ) {
    return loadLivingMemoryPublicResponseStageAttemptUsing(
      transaction,
      options.fixtureNamespace,
      attemptId,
      "public_realization",
    );
  }

  async function resolveStageUsing(
    transaction: LivingMemoryTransaction,
    runId: string,
  ): Promise<StageResolution> {
    const resolution = await options.preparationAuthority.resolveUsing(
      transaction,
      runId,
    );
    const run = await loadRunUsing(transaction, runId);
    if (resolution.kind === "ready") {
      return Object.freeze({
        kind: "current",
        run,
        requestDigest: resolution.requestDigest,
        preparation: resolution.preparation,
      });
    }
    if (resolution.kind === "invalidated") {
      return Object.freeze({ kind: "invalidated", run });
    }
    if (resolution.kind === "terminal") {
      return Object.freeze({
        kind: "terminal",
        run,
        runState: resolution.runState,
      });
    }
    if (run.state !== "semantic_plan_complete") {
      throw new ApplicationError("stale_version");
    }
    const invalidated = await invalidateLivingMemoryPublicResponseRunUsing(
      transaction,
      run,
      { expectedState: "semantic_plan_complete", changedAt: now() },
    );
    return Object.freeze({ kind: "invalidated", run: invalidated });
  }

  async function reserve(
    runId: string,
  ): Promise<LivingMemoryPublicRealizerAttemptReservation> {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction(async (transaction) => {
      const resolution = await resolveStageUsing(transaction, runId);
      const [existing] = await transaction
        .select()
        .from(livingMemoryPublicResponseStageAttempts)
        .where(
          and(
            eq(livingMemoryPublicResponseStageAttempts.runId, runId),
            eq(
              livingMemoryPublicResponseStageAttempts.stageRole,
              "public_realization",
            ),
          ),
        )
        .limit(1)
        .for("update");
      if (resolution.kind === "invalidated") {
        if (existing) {
          const terminal =
            await terminalizeInvalidatedLivingMemoryPublicResponseAttemptUsing(
              transaction,
              existing,
              "dependency_stale",
              now(),
            );
          return Object.freeze({ kind: "attempt", attempt: terminal });
        }
        return Object.freeze({
          kind: "terminal",
          runId,
          runState: "invalidated",
        });
      }
      if (resolution.kind === "terminal") {
        if (existing)
          return Object.freeze({ kind: "attempt", attempt: existing });
        return Object.freeze({
          kind: "terminal",
          runId,
          runState: terminalRunState(resolution),
        });
      }
      if (existing)
        return Object.freeze({ kind: "attempt", attempt: existing });
      if (
        resolution.run.state !== "semantic_plan_complete" ||
        hashLivingMemoryContent(resolution.preparation.request) !==
          resolution.requestDigest
      ) {
        throw new ApplicationError("stale_version");
      }
      const changedAt = now();
      const [created] = await transaction
        .insert(livingMemoryPublicResponseStageAttempts)
        .values({
          id: createId(),
          runId,
          stageRole: "public_realization",
          taskId: livingMemoryPublicRealizerTaskId,
          contractVersion: livingMemoryPublicRealizerContractVersion,
          requestDigest: resolution.requestDigest,
          state: "reserved",
          createdAt: changedAt,
          updatedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        })
        .returning();
      if (!created) throw new ApplicationError("internal_failure");
      return Object.freeze({ kind: "attempt", attempt: created });
    });
  }

  async function authorize(
    attemptId: string,
  ): Promise<LivingMemoryPublicRealizerAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadLivingMemoryPublicResponseAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await resolveStageUsing(transaction, runId);
      const attempt = await loadAttemptUsing(transaction, attemptId);
      const changedAt = now();
      const gate =
        await resolveLivingMemoryPublicResponseAttemptGateUsing<LivingMemoryPublicRealizerRequest>(
          transaction,
          attempt,
          {
            authority: attemptAuthority(resolution),
            changedAt,
            includeInProgress: true,
          },
        );
      if (gate) return gate;
      if (resolution.kind !== "current") {
        throw new ApplicationError("internal_failure");
      }
      if (
        resolution.run.state !== "semantic_plan_complete" ||
        attempt.requestDigest !== resolution.requestDigest ||
        hashLivingMemoryContent(resolution.preparation.request) !==
          attempt.requestDigest
      ) {
        throw new ApplicationError("stale_version");
      }
      await authorizeLivingMemoryPublicResponseAttemptUsing(
        transaction,
        attempt,
        changedAt,
      );
      return Object.freeze({
        kind: "authorized",
        attemptId: attempt.id,
        request: resolution.preparation.request,
      });
    });
  }

  async function markDispatched(
    attemptId: string,
  ): Promise<LivingMemoryPublicRealizerAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadLivingMemoryPublicResponseAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await resolveStageUsing(transaction, runId);
      const attempt = await loadAttemptUsing(transaction, attemptId);
      const changedAt = now();
      const gate =
        await resolveLivingMemoryPublicResponseAttemptGateUsing<LivingMemoryPublicRealizerRequest>(
          transaction,
          attempt,
          {
            authority: attemptAuthority(resolution),
            changedAt,
            includeInProgress: true,
          },
        );
      if (gate) return gate;
      if (resolution.kind !== "current") {
        throw new ApplicationError("internal_failure");
      }
      if (
        resolution.run.state !== "semantic_plan_complete" ||
        attempt.state !== "dispatch_authorized" ||
        attempt.requestDigest !== resolution.requestDigest
      ) {
        throw new ApplicationError("stale_version");
      }
      const dispatched = await dispatchLivingMemoryPublicResponseAttemptUsing(
        transaction,
        attempt,
        {
          dispatchedAt: changedAt,
          resolutionTimeoutMs: options.resolutionTimeoutMs,
        },
      );
      return Object.freeze({
        kind: "dispatch",
        attemptId: attempt.id,
        request: resolution.preparation.request,
        resolutionDeadlineAt: dispatched.resolutionDeadlineAt,
      });
    });
  }

  async function complete(
    attemptId: string,
    rawOutput: unknown,
  ): Promise<LivingMemoryPublicRealizerAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadLivingMemoryPublicResponseAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await resolveStageUsing(transaction, runId);
      const attempt = await loadAttemptUsing(transaction, attemptId);
      const changedAt = now();
      const gate =
        await resolveLivingMemoryPublicResponseAttemptGateUsing<LivingMemoryPublicRealizerRequest>(
          transaction,
          attempt,
          {
            authority: attemptAuthority(resolution),
            changedAt,
            includeInProgress: false,
          },
        );
      if (gate) return gate;
      if (resolution.kind !== "current") {
        throw new ApplicationError("internal_failure");
      }
      if (attempt.state !== "dispatched" || !attempt.resolutionDeadlineAt) {
        throw new ApplicationError("invalid_transition");
      }
      if (changedAt.getTime() >= attempt.resolutionDeadlineAt.getTime()) {
        await terminalizeLivingMemoryPublicResponseAttemptUsing(
          transaction,
          attempt,
          {
            state: "delivery_unknown",
            reason: "delivery_unknown",
            changedAt,
          },
        );
        await terminalizeLivingMemoryPublicResponseRunUsing(
          transaction,
          resolution.run,
          {
            expectedState: "semantic_plan_complete",
            state: "delivery_unknown",
            reason: "delivery_unknown",
            changedAt,
          },
        );
        return livingMemoryPublicResponseTerminalTransition(
          attempt.id,
          "delivery_unknown",
        );
      }
      const accepted = await acceptLivingMemoryPublicResponseCandidateUsing(
        transaction,
        {
          fixtureNamespace: options.fixtureNamespace,
          run: resolution.run,
          attempt,
          requestDigest: resolution.requestDigest,
          preparation: resolution.preparation,
          rawOutput,
          changedAt,
        },
      );
      if (accepted.kind !== "accepted") {
        await terminalizeLivingMemoryPublicResponseAttemptUsing(
          transaction,
          attempt,
          {
            state: "failed_after_dispatch",
            reason: "invalid_output",
            changedAt,
          },
        );
        await terminalizeLivingMemoryPublicResponseRunUsing(
          transaction,
          resolution.run,
          {
            expectedState: "semantic_plan_complete",
            state: "terminal_failed",
            reason: "invalid_output",
            changedAt,
          },
        );
        return livingMemoryPublicResponseTerminalTransition(
          attempt.id,
          "terminal_failed",
        );
      }
      return Object.freeze({
        kind: "completed",
        attemptId: attempt.id,
        outputHash: accepted.outputHash,
      });
    });
  }

  async function failAfterDispatch(
    attemptId: string,
    reason: "executor_unavailable" | "deadline_exceeded",
  ): Promise<LivingMemoryPublicRealizerAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadLivingMemoryPublicResponseAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await resolveStageUsing(transaction, runId);
      const attempt = await loadAttemptUsing(transaction, attemptId);
      const changedAt = now();
      const gate =
        await resolveLivingMemoryPublicResponseAttemptGateUsing<LivingMemoryPublicRealizerRequest>(
          transaction,
          attempt,
          {
            authority: attemptAuthority(resolution),
            changedAt,
            includeInProgress: false,
          },
        );
      if (gate) return gate;
      if (resolution.kind !== "current") {
        throw new ApplicationError("internal_failure");
      }
      if (attempt.state !== "dispatched" || !attempt.resolutionDeadlineAt) {
        throw new ApplicationError("invalid_transition");
      }
      const expired =
        changedAt.getTime() >= attempt.resolutionDeadlineAt.getTime();
      await terminalizeLivingMemoryPublicResponseAttemptUsing(
        transaction,
        attempt,
        {
          state: expired ? "delivery_unknown" : "failed_after_dispatch",
          reason: expired ? "delivery_unknown" : reason,
          changedAt,
        },
      );
      await terminalizeLivingMemoryPublicResponseRunUsing(
        transaction,
        resolution.run,
        {
          expectedState: "semantic_plan_complete",
          state: expired ? "delivery_unknown" : "terminal_failed",
          reason: expired ? "delivery_unknown" : reason,
          changedAt,
        },
      );
      return livingMemoryPublicResponseTerminalTransition(
        attempt.id,
        expired ? "delivery_unknown" : "terminal_failed",
      );
    });
  }

  async function recoverExpired(
    attemptId: string,
  ): Promise<LivingMemoryPublicRealizerAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadLivingMemoryPublicResponseAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await resolveStageUsing(transaction, runId);
      const attempt = await loadAttemptUsing(transaction, attemptId);
      const changedAt = now();
      const gate =
        await resolveLivingMemoryPublicResponseAttemptGateUsing<LivingMemoryPublicRealizerRequest>(
          transaction,
          attempt,
          {
            authority: attemptAuthority(resolution),
            changedAt,
            includeInProgress: false,
          },
        );
      if (gate) return gate;
      if (resolution.kind !== "current") {
        throw new ApplicationError("internal_failure");
      }
      if (attempt.state !== "dispatched" || !attempt.resolutionDeadlineAt) {
        throw new ApplicationError("invalid_transition");
      }
      if (changedAt.getTime() < attempt.resolutionDeadlineAt.getTime()) {
        return Object.freeze({
          kind: "in_progress",
          attemptId: attempt.id,
          resolutionDeadlineAt: attempt.resolutionDeadlineAt,
        });
      }
      await terminalizeLivingMemoryPublicResponseAttemptUsing(
        transaction,
        attempt,
        {
          state: "delivery_unknown",
          reason: "delivery_unknown",
          changedAt,
        },
      );
      await terminalizeLivingMemoryPublicResponseRunUsing(
        transaction,
        resolution.run,
        {
          expectedState: "semantic_plan_complete",
          state: "delivery_unknown",
          reason: "delivery_unknown",
          changedAt,
        },
      );
      return livingMemoryPublicResponseTerminalTransition(
        attempt.id,
        "delivery_unknown",
      );
    });
  }

  return {
    reserve,
    authorize,
    markDispatched,
    complete,
    failAfterDispatch,
    recoverExpired,
  };
}
