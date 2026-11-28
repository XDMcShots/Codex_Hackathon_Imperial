import type { EmorapyDatabase } from "@/server/data/database";
import { ApplicationError } from "@/shared/contracts/application-error";

import {
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
} from "./living-memory-command-support";
import {
  parseLivingMemorySupportEnvelopeAdvisorOutput,
  prepareLivingMemorySupportEnvelopeAdvisor,
  type LivingMemorySupportEnvelopeAdvisor,
} from "./living-memory-support-envelope-advisor-contract";
import { createLivingMemorySupportEnvelopeAttemptService } from "./living-memory-support-envelope-attempt-service";
import {
  validateLivingMemorySupportEnvelopeCompilation,
  type LivingMemoryEnvelopeAuthorityResolver,
} from "./living-memory-support-envelope-generation-command-support";
import type { createLivingMemorySupportEnvelopePreparationService } from "./living-memory-support-envelope-preparation-service";
import type { createLivingMemorySupportEnvelopePublicationService } from "./living-memory-support-envelope-publication-service";
import type { LivingMemorySupportEnvelopeSourceResult } from "./living-memory-support-envelope-source-policy";
import { hashLivingMemoryContent } from "./living-memory-policy";

type PreparationService = Pick<
  ReturnType<typeof createLivingMemorySupportEnvelopePreparationService>,
  "reserve" | "reserveAttempt"
>;

type PublicationService = Pick<
  ReturnType<typeof createLivingMemorySupportEnvelopePublicationService>,
  "publish"
>;

type KnownFailureReason =
  | "advisor_unavailable"
  | "invalid_output"
  | "authority_stale"
  | "dependency_stale"
  | "deadline_exceeded";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  authority: LivingMemoryEnvelopeAuthorityResolver;
  preparation: PreparationService;
  publication: PublicationService;
  advisor: LivingMemorySupportEnvelopeAdvisor;
  compileSources: (
    relationshipId: string,
    currentTime: Date,
  ) => Promise<LivingMemorySupportEnvelopeSourceResult>;
  resolutionTimeoutMs: number;
  now?: () => Date;
  createId?: () => string;
}>;

type OrchestrationResult =
  | Readonly<{
      kind: "published";
      generationSetId: string;
      publicationVersion: number;
    }>
  | Readonly<{
      kind: "in_progress";
      generationSetId: string;
      attemptId: string;
      resolutionDeadlineAt: string;
    }>
  | Readonly<{
      kind: "terminal";
      generationSetId: string;
      state: "terminal_failed" | "delivery_unknown";
    }>;

function terminal(
  generationSetId: string,
  state: "terminal_failed" | "delivery_unknown",
): OrchestrationResult {
  return Object.freeze({ kind: "terminal", generationSetId, state });
}

function terminalSetState(attemptState: string) {
  return attemptState === "delivery_unknown"
    ? ("delivery_unknown" as const)
    : ("terminal_failed" as const);
}

function unavailableCode(
  result: Extract<
    LivingMemorySupportEnvelopeSourceResult,
    { kind: "unavailable" }
  >,
) {
  return result.reason === "shared_personalization_unavailable"
    ? ("consent_required" as const)
    : ("stale_version" as const);
}

function failureReason(error: unknown): KnownFailureReason {
  if (error instanceof ApplicationError) {
    if (error.code === "consent_required") return "authority_stale";
    if (error.code === "stale_version") return "dependency_stale";
  }
  return "advisor_unavailable";
}

function publicationIdempotencyKey(generationSetId: string) {
  return `envpub_${livingMemoryRequestFingerprint({ generationSetId }).slice(0, 40)}`;
}

export function createLivingMemorySupportEnvelopeOrchestrationService(
  options: Options,
) {
  const now = options.now ?? (() => new Date());
  const attempts = createLivingMemorySupportEnvelopeAttemptService({
    database: options.database,
    fixtureNamespace: options.fixtureNamespace,
    enabled: options.enabled,
    authority: options.authority,
    resolutionTimeoutMs: options.resolutionTimeoutMs,
    now,
    ...(options.createId ? { createId: options.createId } : {}),
  });

  async function orchestrate(
    input: Readonly<{
      relationshipId: string;
      idempotencyKey: string;
    }>,
  ): Promise<OrchestrationResult> {
    requireLivingMemoryEnabled(options.enabled);
    const compiled = await options.compileSources(input.relationshipId, now());
    if (compiled.kind === "unavailable") {
      throw new ApplicationError(unavailableCode(compiled));
    }
    const bundles = validateLivingMemorySupportEnvelopeCompilation(
      compiled.compilation,
    );
    const prepared = await options.preparation.reserve({
      compilation: compiled.compilation,
      idempotencyKey: input.idempotencyKey,
    });
    if (
      prepared.state === "terminal_failed" ||
      prepared.state === "delivery_unknown"
    ) {
      return terminal(prepared.generationSetId, prepared.state);
    }

    for (const [laneOrdinal, bundle] of bundles.entries()) {
      const advisorPreparation =
        prepareLivingMemorySupportEnvelopeAdvisor(bundle);
      if (advisorPreparation.kind === "neutral") continue;
      const request = advisorPreparation.request;
      const requestDigest = hashLivingMemoryContent(request);
      const reserved = await options.preparation.reserveAttempt({
        generationSetId: prepared.generationSetId,
        laneOrdinal: laneOrdinal as 0 | 1 | 2,
        requestDigest,
      });
      if (
        reserved.state === "failed_before_dispatch" ||
        reserved.state === "failed_after_dispatch" ||
        reserved.state === "delivery_unknown"
      ) {
        return terminal(
          prepared.generationSetId,
          terminalSetState(reserved.state),
        );
      }
      if (reserved.state === "completed") continue;

      const authorization = await attempts.authorizeAttempt(
        reserved.attemptId,
        compiled.compilation,
        request,
        requestDigest,
      );
      if (
        authorization === "failed_before_dispatch" ||
        authorization === "failed_after_dispatch" ||
        authorization === "delivery_unknown"
      ) {
        return terminal(
          prepared.generationSetId,
          terminalSetState(authorization),
        );
      }
      if (authorization === "completed") continue;

      const dispatch = await attempts.markDispatched(
        reserved.attemptId,
        compiled.compilation,
        request,
        requestDigest,
      );
      if (dispatch.kind === "in_progress") {
        return Object.freeze({
          kind: "in_progress",
          generationSetId: prepared.generationSetId,
          attemptId: reserved.attemptId,
          resolutionDeadlineAt: dispatch.resolutionDeadlineAt.toISOString(),
        });
      }
      if (dispatch.kind === "terminal") {
        return terminal(prepared.generationSetId, dispatch.state);
      }
      if (dispatch.kind === "completed") continue;

      let rawOutput: unknown;
      try {
        rawOutput = await options.advisor.advise(request);
      } catch (error) {
        const failed = await attempts.failAfterDispatch(
          reserved.attemptId,
          failureReason(error),
        );
        return terminal(
          prepared.generationSetId,
          failed.kind === "terminal" ? failed.state : "terminal_failed",
        );
      }
      const parsed = parseLivingMemorySupportEnvelopeAdvisorOutput(rawOutput);
      if (parsed.kind === "invalid") {
        const failed = await attempts.failAfterDispatch(
          reserved.attemptId,
          "invalid_output",
        );
        return terminal(
          prepared.generationSetId,
          failed.kind === "terminal" ? failed.state : "terminal_failed",
        );
      }
      try {
        const completion = await attempts.completeAttempt(
          reserved.attemptId,
          parsed.envelope,
        );
        if (completion.kind === "terminal") {
          return terminal(prepared.generationSetId, completion.state);
        }
      } catch (error) {
        const failed = await attempts.failAfterDispatch(
          reserved.attemptId,
          failureReason(error),
        );
        return terminal(
          prepared.generationSetId,
          failed.kind === "terminal" ? failed.state : "terminal_failed",
        );
      }
    }

    const publication = await options.publication.publish({
      generationSetId: prepared.generationSetId,
      idempotencyKey: publicationIdempotencyKey(prepared.generationSetId),
    });
    return Object.freeze({
      kind: "published",
      generationSetId: prepared.generationSetId,
      publicationVersion: publication.publicationVersion,
    });
  }

  return {
    orchestrate,
    recoverExpiredAttempt: attempts.recoverExpiredAttempt,
  };
}
