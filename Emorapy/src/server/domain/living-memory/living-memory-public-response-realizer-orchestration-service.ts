import { ApplicationError } from "@/shared/contracts/application-error";

import { requireLivingMemoryEnabled } from "./living-memory-command-support";
import type { LivingMemoryPublicRealizer } from "./living-memory-public-realizer-contract";
import type { createLivingMemoryPublicResponseRealizerAttemptService } from "./living-memory-public-response-realizer-attempt-service";

type AttemptService = ReturnType<
  typeof createLivingMemoryPublicResponseRealizerAttemptService
>;

type Options = Readonly<{
  enabled: boolean;
  attempts: AttemptService;
  realizer: LivingMemoryPublicRealizer;
}>;

export type LivingMemoryPublicRealizerOrchestrationResult =
  | Readonly<{ kind: "candidate_complete_unpublished"; runId: string }>
  | Readonly<{
      kind: "in_progress";
      runId: string;
      attemptId: string;
      resolutionDeadlineAt: string;
    }>
  | Readonly<{
      kind: "terminal";
      runId: string;
      state: "terminal_failed" | "delivery_unknown" | "invalidated";
    }>;

export function createLivingMemoryPublicResponseRealizerOrchestrationService(
  options: Options,
) {
  async function orchestrate(
    runId: string,
  ): Promise<LivingMemoryPublicRealizerOrchestrationResult> {
    requireLivingMemoryEnabled(options.enabled);
    const reserved = await options.attempts.reserve(runId);
    if (reserved.kind === "terminal") {
      return Object.freeze({
        kind: "terminal",
        runId,
        state: reserved.runState,
      });
    }
    if (reserved.attempt.state === "completed") {
      return Object.freeze({ kind: "candidate_complete_unpublished", runId });
    }

    const authorized = await options.attempts.authorize(reserved.attempt.id);
    if (authorized.kind === "completed") {
      return Object.freeze({ kind: "candidate_complete_unpublished", runId });
    }
    if (authorized.kind === "terminal") {
      return Object.freeze({
        kind: "terminal",
        runId,
        state: authorized.runState,
      });
    }
    if (authorized.kind === "in_progress") {
      return Object.freeze({
        kind: "in_progress",
        runId,
        attemptId: authorized.attemptId,
        resolutionDeadlineAt: authorized.resolutionDeadlineAt.toISOString(),
      });
    }
    if (authorized.kind !== "authorized") {
      throw new ApplicationError("internal_failure");
    }

    const dispatched = await options.attempts.markDispatched(
      reserved.attempt.id,
    );
    if (dispatched.kind === "completed") {
      return Object.freeze({ kind: "candidate_complete_unpublished", runId });
    }
    if (dispatched.kind === "terminal") {
      return Object.freeze({
        kind: "terminal",
        runId,
        state: dispatched.runState,
      });
    }
    if (dispatched.kind === "in_progress") {
      return Object.freeze({
        kind: "in_progress",
        runId,
        attemptId: dispatched.attemptId,
        resolutionDeadlineAt: dispatched.resolutionDeadlineAt.toISOString(),
      });
    }
    if (dispatched.kind !== "dispatch") {
      throw new ApplicationError("internal_failure");
    }

    let rawOutput: unknown;
    try {
      rawOutput = await options.realizer.realize(dispatched.request);
    } catch {
      const failed = await options.attempts.failAfterDispatch(
        dispatched.attemptId,
        "executor_unavailable",
      );
      if (failed.kind === "completed") {
        return Object.freeze({
          kind: "candidate_complete_unpublished",
          runId,
        });
      }
      if (failed.kind === "terminal") {
        return Object.freeze({
          kind: "terminal",
          runId,
          state: failed.runState,
        });
      }
      throw new ApplicationError("internal_failure");
    }

    const completed = await options.attempts.complete(
      dispatched.attemptId,
      rawOutput,
    );
    if (completed.kind === "completed") {
      return Object.freeze({ kind: "candidate_complete_unpublished", runId });
    }
    if (completed.kind === "terminal") {
      return Object.freeze({
        kind: "terminal",
        runId,
        state: completed.runState,
      });
    }
    throw new ApplicationError("internal_failure");
  }

  return {
    orchestrate,
    recoverExpired: options.attempts.recoverExpired,
  };
}
