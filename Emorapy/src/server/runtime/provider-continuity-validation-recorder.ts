import { and, eq, or, sql } from "drizzle-orm";

import { canonicalJson } from "@/server/ai/contracts/model-input-vnext-primitives";
import {
  evaluateProviderContinuityEvidence,
  freezeProviderContinuityCompatibilityProfile,
  providerContinuityEvidenceDigest,
  providerContinuityEvidenceVersion,
  type ProviderContinuityCompatibilityProfile,
  type ProviderContinuityEvidence,
} from "@/server/ai/provider-control/provider-continuity-compatibility-profile";
import {
  contentFreeCanonicalDigest,
  evaluateProviderCommonSemanticEvidenceForContinuity,
  freezeProviderExecutionProfile,
  providerSemanticEvidenceSchema,
  type ProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerContinuityValidationReceipts,
  providerExposureAttempts,
  providerSemanticBreakers,
  providerSemanticValidationReceipts,
} from "@/server/data/schema/provider-operation";

type RecorderOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  now: () => Date;
  fail: (code: string) => never;
}>;

export type RecordProviderContinuityValidationInput = Readonly<{
  attemptId: string;
  providerExecutionProfile: ProviderExecutionProfile;
  continuityProfile: ProviderContinuityCompatibilityProfile;
  continuityEvidence: ProviderContinuityEvidence;
}>;

function contentSafeObservedMetric(value: number): number {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function createProviderContinuityValidationRecorder(
  options: RecorderOptions,
) {
  return async function recordProviderContinuityValidation(
    rawInput: RecordProviderContinuityValidationInput,
  ) {
    const evidence = providerSemanticEvidenceSchema.safeParse(
      rawInput.continuityEvidence.semanticEvidence,
    );
    if (!evidence.success) options.fail("continuity_evidence_invalid");
    let execution: ReturnType<typeof freezeProviderExecutionProfile>;
    let continuity: ReturnType<
      typeof freezeProviderContinuityCompatibilityProfile
    >;
    try {
      execution = freezeProviderExecutionProfile(
        rawInput.providerExecutionProfile,
      );
      continuity = freezeProviderContinuityCompatibilityProfile({
        providerExecutionProfile: execution.profile,
        operationalProfileDigest:
          rawInput.continuityProfile.operationalProfileDigest,
      });
    } catch {
      options.fail("continuity_profile_invalid");
    }

    return options.database.transaction(async (transaction) => {
      await transaction.execute(sql`
        select attempt_id
        from provider_exposure_attempts
        where fixture_namespace = ${options.fixtureNamespace}
          and attempt_id = ${rawInput.attemptId}
        for update
      `);
      const [attempt] = await transaction
        .select()
        .from(providerExposureAttempts)
        .where(
          and(
            eq(
              providerExposureAttempts.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(providerExposureAttempts.attemptId, rawInput.attemptId),
          ),
        )
        .limit(1);
      if (!attempt) options.fail("attempt_not_found");
      if (attempt.providerOutcome !== "completed") {
        options.fail("provider_completion_required");
      }
      if (attempt.validationOutcome !== "pending") {
        options.fail("validation_outcome_terminal");
      }
      if (
        attempt.semanticBreakerId === null ||
        attempt.semanticBreakerRevision === null ||
        attempt.providerExecutionProfileDigest === null ||
        attempt.continuityBreakerId === null ||
        attempt.continuityBreakerRevision === null ||
        attempt.continuityProfileDigest === null
      ) {
        options.fail("continuity_binding_missing");
      }
      if (
        attempt.providerExecutionProfileDigest !== execution.digest ||
        attempt.continuityProfileDigest !== continuity.digest ||
        rawInput.continuityEvidence.providerExecutionProfileDigest !==
          execution.digest ||
        rawInput.continuityEvidence.continuityProfileDigest !==
          continuity.digest
      ) {
        options.fail("continuity_profile_digest_mismatch");
      }

      await transaction.execute(sql`
        select breaker_id
        from provider_semantic_breakers
        where fixture_namespace = ${options.fixtureNamespace}
          and breaker_id in (
            ${attempt.semanticBreakerId},
            ${attempt.continuityBreakerId}
          )
        order by breaker_id
        for update
      `);
      const breakerRows = await transaction
        .select()
        .from(providerSemanticBreakers)
        .where(
          and(
            eq(
              providerSemanticBreakers.fixtureNamespace,
              options.fixtureNamespace,
            ),
            or(
              eq(providerSemanticBreakers.breakerId, attempt.semanticBreakerId),
              eq(
                providerSemanticBreakers.breakerId,
                attempt.continuityBreakerId,
              ),
            ),
          ),
        );
      const baseBreaker = breakerRows.find(
        (row) => row.breakerId === attempt.semanticBreakerId,
      );
      const continuityBreaker = breakerRows.find(
        (row) => row.breakerId === attempt.continuityBreakerId,
      );
      if (!baseBreaker || !continuityBreaker) {
        options.fail("continuity_breaker_missing");
      }

      const baseCurrent =
        baseBreaker.breakerClass === "base_transport" &&
        baseBreaker.continuityProfileDigest === null &&
        baseBreaker.state === "closed" &&
        baseBreaker.revision === attempt.semanticBreakerRevision &&
        baseBreaker.providerExecutionProfileDigest === execution.digest;
      const continuityCurrent =
        continuityBreaker.breakerClass === "continuity_profile" &&
        continuityBreaker.state === "closed" &&
        continuityBreaker.revision === attempt.continuityBreakerRevision &&
        continuityBreaker.providerExecutionProfileDigest === execution.digest &&
        continuityBreaker.continuityProfileDigest === continuity.digest;

      let baseResult =
        attempt.actualInputTokens !== evidence.data.inputTokens ||
        attempt.actualOutputTokens !== evidence.data.outputTokens
          ? {
              decision: "rejected" as const,
              outcomeCode: "semantic_usage_receipt_mismatch",
            }
          : evaluateProviderCommonSemanticEvidenceForContinuity(
              execution.profile,
              evidence.data,
            );
      let continuityResult = evaluateProviderContinuityEvidence(
        execution.profile,
        rawInput.continuityProfile,
        rawInput.continuityEvidence,
      );
      if (!baseCurrent) {
        baseResult = {
          decision: "rejected",
          outcomeCode: "semantic_breaker_open_after_dispatch",
        };
        continuityResult = {
          decision: "rejected",
          outcomeCode: baseResult.outcomeCode,
          faultDomain: "base_transport",
        };
      } else if (baseResult.decision === "rejected") {
        continuityResult = {
          decision: "rejected",
          outcomeCode: baseResult.outcomeCode,
          faultDomain: "base_transport",
        };
      } else if (!continuityCurrent) {
        continuityResult = {
          decision: "rejected",
          outcomeCode: "continuity_breaker_open_after_dispatch",
          faultDomain: "continuity_profile",
        };
      } else if (
        continuityResult.decision === "rejected" &&
        continuityResult.faultDomain === "base_transport"
      ) {
        baseResult = {
          decision: "rejected",
          outcomeCode: continuityResult.outcomeCode,
        };
      }

      const semanticEvidenceDigest = contentFreeCanonicalDigest(
        "emorapy.provider_semantic_evidence.v1",
        evidence.data,
      );
      const continuityEvidenceDigest = providerContinuityEvidenceDigest(
        rawInput.continuityEvidence,
      );
      let resultingBaseRevision = baseBreaker.revision;
      let resultingContinuityRevision = continuityBreaker.revision;
      if (baseCurrent && baseResult.decision === "rejected") {
        const [opened] = await transaction
          .update(providerSemanticBreakers)
          .set({
            state: "open",
            revision: baseBreaker.revision + 1,
            reasonCode: baseResult.outcomeCode,
            decisionDigest: contentFreeCanonicalDigest(
              "emorapy.semantic_breaker_open.v1",
              {
                breakerId: baseBreaker.breakerId,
                observedRevision: baseBreaker.revision,
                outcomeCode: baseResult.outcomeCode,
                providerExecutionProfileDigest: execution.digest,
                semanticEvidenceDigest,
              },
            ),
            updatedAt: options.now(),
          })
          .where(
            and(
              eq(
                providerSemanticBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(providerSemanticBreakers.breakerId, baseBreaker.breakerId),
              eq(providerSemanticBreakers.state, "closed"),
              eq(providerSemanticBreakers.revision, baseBreaker.revision),
            ),
          )
          .returning({ revision: providerSemanticBreakers.revision });
        if (!opened) options.fail("semantic_breaker_revision_stale");
        resultingBaseRevision = opened.revision;
      } else if (
        continuityCurrent &&
        continuityResult.decision === "rejected" &&
        continuityResult.faultDomain === "continuity_profile"
      ) {
        const [opened] = await transaction
          .update(providerSemanticBreakers)
          .set({
            state: "open",
            revision: continuityBreaker.revision + 1,
            reasonCode: continuityResult.outcomeCode,
            decisionDigest: contentFreeCanonicalDigest(
              "emorapy.continuity_breaker_open.v1",
              {
                breakerId: continuityBreaker.breakerId,
                observedRevision: continuityBreaker.revision,
                outcomeCode: continuityResult.outcomeCode,
                providerExecutionProfileDigest: execution.digest,
                continuityProfileDigest: continuity.digest,
                continuityEvidenceDigest,
              },
            ),
            updatedAt: options.now(),
          })
          .where(
            and(
              eq(
                providerSemanticBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerSemanticBreakers.breakerId,
                continuityBreaker.breakerId,
              ),
              eq(providerSemanticBreakers.state, "closed"),
              eq(providerSemanticBreakers.revision, continuityBreaker.revision),
            ),
          )
          .returning({ revision: providerSemanticBreakers.revision });
        if (!opened) options.fail("continuity_breaker_revision_stale");
        resultingContinuityRevision = opened.revision;
      }

      await transaction.insert(providerSemanticValidationReceipts).values({
        attemptId: attempt.attemptId,
        breakerId: baseBreaker.breakerId,
        observedBreakerRevision: attempt.semanticBreakerRevision,
        resultingBreakerRevision: resultingBaseRevision,
        providerExecutionProfileDigest: execution.digest,
        semanticEvidenceDigest,
        decision: baseResult.decision,
        outcomeCode: baseResult.outcomeCode,
        evidenceVersion: evidence.data.version,
        returnedModel: evidence.data.returnedModel,
        effectiveServiceTier: evidence.data.effectiveServiceTier,
        storeEvidence: evidence.data.store,
        conversationEvidence: evidence.data.conversation,
        previousResponseEvidence: evidence.data.previousResponseId,
        backgroundEvidence: evidence.data.background,
        truncationEvidence: evidence.data.truncation,
        reasoningContextEvidence: evidence.data.reasoningContext,
        reasoningModeEvidence: evidence.data.reasoningMode,
        reasoningEffortEvidence: evidence.data.reasoningEffort,
        reasoningSummaryEvidence: evidence.data.reasoningSummary,
        textVerbosityEvidence: evidence.data.textVerbosity,
        returnedToolsCount: evidence.data.returnedToolsCount,
        inputTokens: evidence.data.inputTokens,
        outputTokens: evidence.data.outputTokens,
        totalTokens: evidence.data.totalTokens,
        cachedInputTokens: evidence.data.cachedInputTokens,
        cacheWriteTokens: evidence.data.cacheWriteTokens,
        reasoningTokens: evidence.data.reasoningTokens,
        fixtureNamespace: options.fixtureNamespace,
      });

      const replayItems = Array.isArray(
        rawInput.continuityEvidence.rawReplayEnvelope?.items,
      )
        ? rawInput.continuityEvidence.rawReplayEnvelope.items
        : [];
      const canonicalByteLength = Buffer.byteLength(
        canonicalJson(replayItems),
        "utf8",
      );
      await transaction.insert(providerContinuityValidationReceipts).values({
        attemptId: attempt.attemptId,
        breakerId: continuityBreaker.breakerId,
        observedBreakerRevision: attempt.continuityBreakerRevision,
        resultingBreakerRevision: resultingContinuityRevision,
        providerExecutionProfileDigest: execution.digest,
        continuityProfileDigest: continuity.digest,
        evidenceDigest: continuityEvidenceDigest,
        semanticEvidenceDigest,
        outputDigest: contentFreeCanonicalDigest(
          "emorapy.provider_continuity_output.v1",
          replayItems,
        ),
        lifecycleDecisionDigest:
          rawInput.continuityEvidence.lifecycleEvidence
            .invalidationDecisionDigest,
        evidenceVersion: providerContinuityEvidenceVersion,
        decision: continuityResult.decision,
        outcomeCode: continuityResult.outcomeCode,
        itemCount: replayItems.length,
        canonicalByteLength,
        conservativeEstimatedTokens: canonicalByteLength,
        dependencyDepth: contentSafeObservedMetric(
          rawInput.continuityEvidence.dependencyDepth,
        ),
        coverageEntries: contentSafeObservedMetric(
          rawInput.continuityEvidence.coverageEntries,
        ),
        fixtureNamespace: options.fixtureNamespace,
      });

      const [updated] = await transaction
        .update(providerExposureAttempts)
        .set({
          validationOutcome: continuityResult.decision,
          validationOutcomeCode: continuityResult.outcomeCode,
          validatedAt: options.now(),
        })
        .where(
          and(
            eq(providerExposureAttempts.attemptId, attempt.attemptId),
            eq(providerExposureAttempts.validationOutcome, "pending"),
          ),
        )
        .returning();
      if (!updated) options.fail("validation_outcome_terminal");
      return updated;
    });
  };
}
