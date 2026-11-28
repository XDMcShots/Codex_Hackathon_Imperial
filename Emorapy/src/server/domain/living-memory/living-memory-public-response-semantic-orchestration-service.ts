import { ApplicationError } from "@/shared/contracts/application-error";

import { requireLivingMemoryEnabled } from "./living-memory-command-support";
import type { createLivingMemoryPublicResponseSemanticAttemptService } from "./living-memory-public-response-semantic-attempt-service";
import type { LivingMemorySharedSemanticPlanner } from "./living-memory-shared-semantic-plan-contract";

type AttemptService = ReturnType<
  typeof createLivingMemoryPublicResponseSemanticAttemptService
>;

type Options = Readonly<{
  enabled: boolean;
  attempts: AttemptService;
  planner: LivingMemorySharedSemanticPlanner;
}>;

export type LivingMemorySemanticOrchestrationResult =
  | Readonly<{ kind: "semantic_plan_complete"; runId: string }>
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

export function createLivingMemoryPublicResponseSemanticOrchestrationService(
  options: Options,
) {
  async function orchestrate(
    runId: string,
  ): Promise<LivingMemorySemanticOrchestrationResult> {
    requireLivingMemoryEnabled(options.enabled);
    const reserved = await options.attempts.reserve(runId);
    if (reserved.state === "completed") {
      return Object.freeze({ kind: "semantic_plan_complete", runId });
    }

    const authorized = await options.attempts.authorize(reserved.id);
    if (authorized.kind === "completed") {
      return Object.freeze({ kind: "semantic_plan_complete", runId });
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

    const dispatched = await options.attempts.markDispatched(reserved.id);
    if (dispatched.kind === "completed") {
      return Object.freeze({ kind: "semantic_plan_complete", runId });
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
      rawOutput = await options.planner.plan(dispatched.request);
    } catch {
      const failed = await options.attempts.failAfterDispatch(
        dispatched.attemptId,
        "executor_unavailable",
      );
      if (failed.kind === "completed") {
        return Object.freeze({ kind: "semantic_plan_complete", runId });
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
      return Object.freeze({ kind: "semantic_plan_complete", runId });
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
