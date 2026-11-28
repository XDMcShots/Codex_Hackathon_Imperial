import type { EmorapyDatabase } from "@/server/data/database";
import { ApplicationError } from "@/shared/contracts/application-error";

import { requireLivingMemoryEnabled } from "./living-memory-command-support";
import {
  parseLivingMemoryOwnerPrivateSidecarOutput,
  type LivingMemoryOwnerPrivateSidecarAdvisor,
} from "./living-memory-owner-private-sidecar-contract";
import { createLivingMemoryOwnerPrivateSidecarAttemptService } from "./living-memory-owner-private-sidecar-attempt-service";
import type { LivingMemoryOwnerPrivateSidecarAttemptView } from "./living-memory-owner-private-sidecar-attempt-service";
import type { createLivingMemoryOwnerPrivateSidecarService } from "./living-memory-owner-private-sidecar-service";

type SidecarService = ReturnType<
  typeof createLivingMemoryOwnerPrivateSidecarService
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  sidecars: SidecarService;
  advisor: LivingMemoryOwnerPrivateSidecarAdvisor;
  resolutionTimeoutMs: number;
  now?: () => Date;
  createId?: () => string;
}>;

export type LivingMemoryOwnerPrivateSidecarOrchestrationResult =
  | Readonly<{
      kind: "completed";
      attemptId: string;
      candidateId: string;
      idempotencyStatus: "created" | "replayed";
    }>
  | Readonly<{
      kind: "in_progress";
      attemptId: string;
      resolutionDeadlineAt: string;
    }>
  | Readonly<{
      kind: "terminal";
      attemptId: string;
      state:
        "failed_before_dispatch" | "failed_after_dispatch" | "delivery_unknown";
      reason:
        | "authority_stale"
        | "dependency_stale"
        | "executor_unavailable"
        | "invalid_output"
        | "deadline_exceeded"
        | "delivery_unknown";
    }>;

function terminal(
  attempt: LivingMemoryOwnerPrivateSidecarAttemptView,
): LivingMemoryOwnerPrivateSidecarOrchestrationResult {
  if (
    (attempt.state !== "failed_before_dispatch" &&
      attempt.state !== "failed_after_dispatch" &&
      attempt.state !== "delivery_unknown") ||
    !attempt.terminalReason
  ) {
    throw new ApplicationError("internal_failure");
  }
  return Object.freeze({
    kind: "terminal",
    attemptId: attempt.id,
    state: attempt.state,
    reason: attempt.terminalReason,
  });
}

function staleReason(
  error: unknown,
): "authority_stale" | "dependency_stale" | null {
  if (!(error instanceof ApplicationError)) return null;
  if (error.code === "consent_required") return "authority_stale";
  if (error.code === "not_found" || error.code === "stale_version") {
    return "dependency_stale";
  }
  return null;
}

export function createLivingMemoryOwnerPrivateSidecarOrchestrationService(
  options: Options,
) {
  const attempts = createLivingMemoryOwnerPrivateSidecarAttemptService({
    database: options.database,
    fixtureNamespace: options.fixtureNamespace,
    enabled: options.enabled,
    sidecars: options.sidecars,
    resolutionTimeoutMs: options.resolutionTimeoutMs,
    ...(options.now ? { now: options.now } : {}),
    ...(options.createId ? { createId: options.createId } : {}),
  });

  async function orchestrate(
    ownerUserId: string,
    publicRunId: string,
  ): Promise<LivingMemoryOwnerPrivateSidecarOrchestrationResult> {
    requireLivingMemoryEnabled(options.enabled);
    const reserved = await attempts.reserve(ownerUserId, publicRunId);
    if (reserved.state === "completed") {
      if (!reserved.candidateId) throw new ApplicationError("internal_failure");
      return Object.freeze({
        kind: "completed",
        attemptId: reserved.id,
        candidateId: reserved.candidateId,
        idempotencyStatus: "replayed",
      });
    }
    if (
      reserved.state === "failed_before_dispatch" ||
      reserved.state === "failed_after_dispatch" ||
      reserved.state === "delivery_unknown"
    ) {
      return terminal(reserved);
    }

    const dispatch = await attempts.authorizeAndDispatch(reserved.id);
    if (dispatch.kind === "completed") {
      if (!dispatch.attempt.candidateId) {
        throw new ApplicationError("internal_failure");
      }
      return Object.freeze({
        kind: "completed",
        attemptId: dispatch.attempt.id,
        candidateId: dispatch.attempt.candidateId,
        idempotencyStatus: "replayed",
      });
    }
    if (dispatch.kind === "terminal") return terminal(dispatch.attempt);
    if (dispatch.kind === "in_progress") {
      if (!dispatch.attempt.resolutionDeadlineAt) {
        throw new ApplicationError("internal_failure");
      }
      return Object.freeze({
        kind: "in_progress",
        attemptId: dispatch.attempt.id,
        resolutionDeadlineAt: dispatch.attempt.resolutionDeadlineAt,
      });
    }

    let rawOutput: unknown;
    try {
      rawOutput = await options.advisor.advise(dispatch.request);
    } catch {
      const failed = await attempts.failAfterDispatch(dispatch.attempt.id, {
        state: "delivery_unknown",
        reason: "executor_unavailable",
      });
      return terminal(failed);
    }
    const parsed = parseLivingMemoryOwnerPrivateSidecarOutput(rawOutput);
    if (parsed.kind === "invalid") {
      const failed = await attempts.failAfterDispatch(dispatch.attempt.id, {
        state: "failed_after_dispatch",
        reason: "invalid_output",
      });
      return terminal(failed);
    }

    let accepted: Awaited<ReturnType<SidecarService["accept"]>>;
    try {
      accepted = await options.sidecars.accept(ownerUserId, {
        publicRunId,
        expectedRequestDigest: dispatch.attempt.requestDigest,
        expectedSharedAuthorityDigest: dispatch.attempt.sharedAuthorityDigest,
        output: parsed.output,
      });
    } catch (error) {
      const reason = staleReason(error);
      if (!reason) throw error;
      const failed = await attempts.failAfterDispatch(dispatch.attempt.id, {
        state: "failed_after_dispatch",
        reason,
      });
      return terminal(failed);
    }

    const completed = await attempts.complete(
      dispatch.attempt.id,
      accepted.sidecar.id,
    );
    if (!completed.candidateId) throw new ApplicationError("internal_failure");
    return Object.freeze({
      kind: "completed",
      attemptId: completed.id,
      candidateId: completed.candidateId,
      idempotencyStatus: accepted.idempotencyStatus,
    });
  }

  async function recoverExpired(ownerUserId: string, publicRunId: string) {
    requireLivingMemoryEnabled(options.enabled);
    const current = await attempts.readForPublicRun(ownerUserId, publicRunId);
    if (current.state !== "dispatched") return current;
    return (await attempts.authorizeAndDispatch(current.id)).attempt;
  }

  return Object.freeze({
    orchestrate,
    recoverExpired,
    readAttemptForPublicRun: attempts.readForPublicRun,
  });
}
