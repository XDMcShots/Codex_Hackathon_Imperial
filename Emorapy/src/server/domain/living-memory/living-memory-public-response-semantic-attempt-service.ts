import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryPublicResponseRuns,
  livingMemoryPublicResponseSemanticPlans,
  livingMemoryPublicResponseStageAttempts,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  requireLivingMemoryEnabled,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import type { createLivingMemoryPublicResponsePreparationService } from "./living-memory-public-response-preparation-service";
import {
  assertLivingMemoryPublicResponseResolutionTimeout as assertResolutionTimeout,
  authorizeLivingMemoryPublicResponseAttemptUsing,
  completeLivingMemoryPublicResponseAttemptUsing,
  dispatchLivingMemoryPublicResponseAttemptUsing,
  livingMemoryPublicResponseCompletedTransition as completedTransition,
  livingMemoryPublicResponseTerminalTransition as terminalTransition,
  loadLivingMemoryPublicResponseAttemptRunId as loadAttemptRunId,
  loadLivingMemoryPublicResponseStageAttemptUsing,
  terminalizeInvalidatedLivingMemoryPublicResponseAttemptUsing as terminalizeInvalidatedAttemptUsing,
  terminalizeLivingMemoryPublicResponseAttemptUsing as terminalizeAttemptUsing,
  terminalizeLivingMemoryPublicResponseRunUsing,
  type LivingMemoryPublicResponseStageTransition,
} from "./living-memory-public-response-stage-attempt-lifecycle";
import {
  livingMemorySharedSemanticPlanContractVersion,
  livingMemorySharedSemanticPlannerTaskId,
  parseLivingMemorySharedSemanticPlanOutput,
  type LivingMemorySharedSemanticPlanRequest,
} from "./living-memory-shared-semantic-plan-contract";

type PreparationAuthority = Pick<
  ReturnType<typeof createLivingMemoryPublicResponsePreparationService>,
  "resolveCurrentUsing"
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

export type LivingMemorySemanticAttemptTransition =
  LivingMemoryPublicResponseStageTransition<LivingMemorySharedSemanticPlanRequest>;

function loadAttemptUsing(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  attemptId: string,
) {
  return loadLivingMemoryPublicResponseStageAttemptUsing(
    transaction,
    fixtureNamespace,
    attemptId,
    "semantic_plan",
  );
}

function terminalizeRunUsing(
  transaction: Parameters<
    typeof terminalizeLivingMemoryPublicResponseRunUsing
  >[0],
  run: Parameters<typeof terminalizeLivingMemoryPublicResponseRunUsing>[1],
  input: Omit<
    Parameters<typeof terminalizeLivingMemoryPublicResponseRunUsing>[2],
    "expectedState"
  >,
) {
  return terminalizeLivingMemoryPublicResponseRunUsing(transaction, run, {
    ...input,
    expectedState: "prepared",
  });
}

export function createLivingMemoryPublicResponseSemanticAttemptService(
  options: Options,
) {
  assertResolutionTimeout(options.resolutionTimeoutMs);
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function reserve(runId: string) {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction(async (transaction) => {
      const resolution = await options.preparationAuthority.resolveCurrentUsing(
        transaction,
        runId,
      );
      const [existing] = await transaction
        .select()
        .from(livingMemoryPublicResponseStageAttempts)
        .where(
          and(
            eq(livingMemoryPublicResponseStageAttempts.runId, runId),
            eq(
              livingMemoryPublicResponseStageAttempts.stageRole,
              "semantic_plan",
            ),
          ),
        )
        .limit(1)
        .for("update");
      if (existing) {
        return resolution.kind === "invalidated"
          ? terminalizeInvalidatedAttemptUsing(
              transaction,
              existing,
              resolution.staleReason,
              now(),
            )
          : existing;
      }
      if (resolution.kind !== "current") {
        throw new ApplicationError("invalid_transition");
      }
      if (resolution.run.state !== "prepared") {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      const [created] = await transaction
        .insert(livingMemoryPublicResponseStageAttempts)
        .values({
          id: createId(),
          runId,
          stageRole: "semantic_plan",
          taskId: livingMemorySharedSemanticPlannerTaskId,
          contractVersion: livingMemorySharedSemanticPlanContractVersion,
          requestDigest: resolution.compilation.semanticRequestDigest,
          state: "reserved",
          createdAt: changedAt,
          updatedAt: changedAt,
          fixtureNamespace: options.fixtureNamespace,
        })
        .returning();
      if (!created) throw new ApplicationError("internal_failure");
      return created;
    });
  }

  async function authorize(
    attemptId: string,
  ): Promise<LivingMemorySemanticAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await options.preparationAuthority.resolveCurrentUsing(
        transaction,
        runId,
      );
      const attempt = await loadAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      if (resolution.kind === "invalidated") {
        await terminalizeInvalidatedAttemptUsing(
          transaction,
          attempt,
          resolution.staleReason,
          now(),
        );
        return terminalTransition(attempt.id, "invalidated");
      }
      if (resolution.kind === "terminal") {
        return terminalTransition(
          attempt.id,
          resolution.run.state === "delivery_unknown"
            ? "delivery_unknown"
            : "terminal_failed",
        );
      }
      if (attempt.state === "completed") return completedTransition(attempt);
      if (attempt.state === "dispatched") {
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
        return terminalTransition(
          attempt.id,
          attempt.state === "delivery_unknown"
            ? "delivery_unknown"
            : "terminal_failed",
        );
      }
      if (
        resolution.run.state !== "prepared" ||
        attempt.requestDigest !==
          resolution.compilation.semanticRequestDigest ||
        hashLivingMemoryContent(
          resolution.compilation.semanticPreparation.request,
        ) !== attempt.requestDigest
      ) {
        throw new ApplicationError("stale_version");
      }
      await authorizeLivingMemoryPublicResponseAttemptUsing(
        transaction,
        attempt,
        now(),
      );
      return Object.freeze({
        kind: "authorized",
        attemptId: attempt.id,
        request: resolution.compilation.semanticPreparation.request,
      });
    });
  }

  async function markDispatched(
    attemptId: string,
  ): Promise<LivingMemorySemanticAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await options.preparationAuthority.resolveCurrentUsing(
        transaction,
        runId,
      );
      const attempt = await loadAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      if (resolution.kind === "invalidated") {
        await terminalizeInvalidatedAttemptUsing(
          transaction,
          attempt,
          resolution.staleReason,
          now(),
        );
        return terminalTransition(attempt.id, "invalidated");
      }
      if (resolution.kind === "terminal") {
        return terminalTransition(
          attempt.id,
          resolution.run.state === "delivery_unknown"
            ? "delivery_unknown"
            : "terminal_failed",
        );
      }
      if (attempt.state === "completed") return completedTransition(attempt);
      if (attempt.state === "dispatched") {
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
        return terminalTransition(
          attempt.id,
          attempt.state === "delivery_unknown"
            ? "delivery_unknown"
            : "terminal_failed",
        );
      }
      if (
        resolution.run.state !== "prepared" ||
        attempt.state !== "dispatch_authorized" ||
        attempt.requestDigest !== resolution.compilation.semanticRequestDigest
      ) {
        throw new ApplicationError("stale_version");
      }
      const dispatched = await dispatchLivingMemoryPublicResponseAttemptUsing(
        transaction,
        attempt,
        {
          dispatchedAt: now(),
          resolutionTimeoutMs: options.resolutionTimeoutMs,
        },
      );
      return Object.freeze({
        kind: "dispatch",
        attemptId: attempt.id,
        request: resolution.compilation.semanticPreparation.request,
        resolutionDeadlineAt: dispatched.resolutionDeadlineAt,
      });
    });
  }

  async function complete(
    attemptId: string,
    rawOutput: unknown,
  ): Promise<LivingMemorySemanticAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await options.preparationAuthority.resolveCurrentUsing(
        transaction,
        runId,
      );
      const attempt = await loadAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      if (resolution.kind === "invalidated") {
        await terminalizeInvalidatedAttemptUsing(
          transaction,
          attempt,
          resolution.staleReason,
          now(),
        );
        return terminalTransition(attempt.id, "invalidated");
      }
      if (attempt.state === "completed") return completedTransition(attempt);
      if (resolution.kind === "terminal") {
        return terminalTransition(
          attempt.id,
          resolution.run.state === "delivery_unknown"
            ? "delivery_unknown"
            : "terminal_failed",
        );
      }
      if (
        attempt.state !== "dispatched" ||
        !attempt.resolutionDeadlineAt ||
        attempt.requestDigest !== resolution.compilation.semanticRequestDigest
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      if (changedAt.getTime() >= attempt.resolutionDeadlineAt.getTime()) {
        await terminalizeAttemptUsing(transaction, attempt, {
          state: "delivery_unknown",
          reason: "delivery_unknown",
          changedAt,
        });
        await terminalizeRunUsing(transaction, resolution.run, {
          state: "delivery_unknown",
          reason: "delivery_unknown",
          changedAt,
        });
        return terminalTransition(attempt.id, "delivery_unknown");
      }
      const parsed = parseLivingMemorySharedSemanticPlanOutput(
        resolution.compilation.semanticPreparation.request,
        rawOutput,
      );
      if (parsed.kind !== "valid") {
        await terminalizeAttemptUsing(transaction, attempt, {
          state: "failed_after_dispatch",
          reason: "invalid_output",
          changedAt,
        });
        await terminalizeRunUsing(transaction, resolution.run, {
          state: "terminal_failed",
          reason: "invalid_output",
          changedAt,
        });
        return terminalTransition(attempt.id, "terminal_failed");
      }
      const outputHash = hashLivingMemoryContent(parsed.plan);
      await transaction.insert(livingMemoryPublicResponseSemanticPlans).values({
        attemptId: attempt.id,
        runId,
        contractVersion: livingMemorySharedSemanticPlanContractVersion,
        output: parsed.plan,
        outputHash,
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      });
      await completeLivingMemoryPublicResponseAttemptUsing(
        transaction,
        attempt,
        outputHash,
        changedAt,
      );
      const [advanced] = await transaction
        .update(livingMemoryPublicResponseRuns)
        .set({
          state: "semantic_plan_complete",
          semanticPlanHash: outputHash,
          semanticPlanCompletedAt: changedAt,
          updatedAt: changedAt,
        })
        .where(
          and(
            eq(livingMemoryPublicResponseRuns.id, runId),
            eq(livingMemoryPublicResponseRuns.state, "prepared"),
          ),
        )
        .returning({ id: livingMemoryPublicResponseRuns.id });
      if (!advanced) throw new ApplicationError("stale_version");
      return Object.freeze({
        kind: "completed",
        attemptId: attempt.id,
        outputHash,
      });
    });
  }

  async function failAfterDispatch(
    attemptId: string,
    reason: "executor_unavailable" | "deadline_exceeded",
  ): Promise<LivingMemorySemanticAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await options.preparationAuthority.resolveCurrentUsing(
        transaction,
        runId,
      );
      const attempt = await loadAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      if (resolution.kind === "invalidated") {
        await terminalizeInvalidatedAttemptUsing(
          transaction,
          attempt,
          resolution.staleReason,
          now(),
        );
        return terminalTransition(attempt.id, "invalidated");
      }
      if (attempt.state === "completed") return completedTransition(attempt);
      if (resolution.kind === "terminal") {
        return terminalTransition(
          attempt.id,
          resolution.run.state === "delivery_unknown"
            ? "delivery_unknown"
            : "terminal_failed",
        );
      }
      if (attempt.state !== "dispatched" || !attempt.resolutionDeadlineAt) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      const expired =
        changedAt.getTime() >= attempt.resolutionDeadlineAt.getTime();
      await terminalizeAttemptUsing(transaction, attempt, {
        state: expired ? "delivery_unknown" : "failed_after_dispatch",
        reason: expired ? "delivery_unknown" : reason,
        changedAt,
      });
      await terminalizeRunUsing(transaction, resolution.run, {
        state: expired ? "delivery_unknown" : "terminal_failed",
        reason: expired ? "delivery_unknown" : reason,
        changedAt,
      });
      return terminalTransition(
        attempt.id,
        expired ? "delivery_unknown" : "terminal_failed",
      );
    });
  }

  async function recoverExpired(
    attemptId: string,
  ): Promise<LivingMemorySemanticAttemptTransition> {
    requireLivingMemoryEnabled(options.enabled);
    const runId = await loadAttemptRunId(
      options.database,
      options.fixtureNamespace,
      attemptId,
    );
    return options.database.transaction(async (transaction) => {
      const resolution = await options.preparationAuthority.resolveCurrentUsing(
        transaction,
        runId,
      );
      const attempt = await loadAttemptUsing(
        transaction,
        options.fixtureNamespace,
        attemptId,
      );
      if (resolution.kind === "invalidated") {
        await terminalizeInvalidatedAttemptUsing(
          transaction,
          attempt,
          resolution.staleReason,
          now(),
        );
        return terminalTransition(attempt.id, "invalidated");
      }
      if (attempt.state === "completed") return completedTransition(attempt);
      if (resolution.kind === "terminal") {
        return terminalTransition(
          attempt.id,
          resolution.run.state === "delivery_unknown"
            ? "delivery_unknown"
            : "terminal_failed",
        );
      }
      if (attempt.state !== "dispatched" || !attempt.resolutionDeadlineAt) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      if (changedAt.getTime() < attempt.resolutionDeadlineAt.getTime()) {
        return Object.freeze({
          kind: "in_progress",
          attemptId: attempt.id,
          resolutionDeadlineAt: attempt.resolutionDeadlineAt,
        });
      }
      await terminalizeAttemptUsing(transaction, attempt, {
        state: "delivery_unknown",
        reason: "delivery_unknown",
        changedAt,
      });
      await terminalizeRunUsing(transaction, resolution.run, {
        state: "delivery_unknown",
        reason: "delivery_unknown",
        changedAt,
      });
      return terminalTransition(attempt.id, "delivery_unknown");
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
