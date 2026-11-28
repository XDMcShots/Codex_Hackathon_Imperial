import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryEnvelopeGenerationDependencies,
  livingMemoryEnvelopeGenerationEnvelopes,
  livingMemoryEnvelopeGenerationAttempts,
  livingMemoryEnvelopeGenerationLanes,
  livingMemoryEnvelopeGenerationSets,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import { livingMemorySupportEnvelopePolicyVersion } from "@/shared/contracts/living-memory-shared-personalization";

import {
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryDatabase,
} from "./living-memory-command-support";
import {
  livingMemorySupportEnvelopeAdvisorContractVersion,
  prepareLivingMemorySupportEnvelopeAdvisor,
} from "./living-memory-support-envelope-advisor-contract";
import type { createLivingMemorySharedPersonalizationAuthorityService } from "./living-memory-shared-personalization-authority-service";
import {
  assertLivingMemoryEnvelopeGenerationCurrentUsing,
  assertLivingMemoryEnvelopeProjectionIdentitiesCurrentUsing,
  lockLivingMemoryEnvelopeRelationshipUsing,
  validateLivingMemorySupportEnvelopeCompilation,
} from "./living-memory-support-envelope-generation-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import {
  livingMemorySupportEnvelopeSourcePolicyVersion,
  type LivingMemorySupportEnvelopeSourceCompilation,
  type SupportEnvelopeSourceBundle,
} from "./living-memory-support-envelope-source-policy";

type AuthorityResolver = Pick<
  ReturnType<typeof createLivingMemorySharedPersonalizationAuthorityService>,
  "resolveUsing"
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  authority: AuthorityResolver;
  now?: () => Date;
  createId?: () => string;
}>;

type ReserveInput = Readonly<{
  compilation: LivingMemorySupportEnvelopeSourceCompilation;
  idempotencyKey: string;
}>;

type PreparationView = Readonly<{
  generationSetId: string;
  state:
    | "preparing"
    | "complete_unpublished"
    | "published"
    | "terminal_failed"
    | "delivery_unknown";
  idempotencyStatus: "created" | "replayed";
  createdAt: string;
}>;

const preDispatchFailureReasons = [
  "advisor_unavailable",
  "authority_stale",
  "dependency_stale",
  "deadline_exceeded",
] as const;

type PreDispatchFailureReason = (typeof preDispatchFailureReasons)[number];

type AttemptView = Readonly<{
  attemptId: string;
  generationSetId: string;
  state:
    | "reserved"
    | "dispatch_authorized"
    | "dispatched"
    | "completed"
    | "failed_after_dispatch"
    | "failed_before_dispatch"
    | "delivery_unknown";
  idempotencyStatus: "created" | "replayed";
}>;

function earliestValidity(bundles: readonly SupportEnvelopeSourceBundle[]) {
  const boundaries = bundles.flatMap((bundle) =>
    bundle.validThrough === null ? [] : [bundle.validThrough],
  );
  if (boundaries.length === 0) return null;
  return new Date(
    [...boundaries].sort((left, right) => left.localeCompare(right))[0]!,
  );
}

function preparationView(
  row: typeof livingMemoryEnvelopeGenerationSets.$inferSelect,
  idempotencyStatus: PreparationView["idempotencyStatus"],
): PreparationView {
  return Object.freeze({
    generationSetId: row.id,
    state: row.state,
    idempotencyStatus,
    createdAt: row.createdAt.toISOString(),
  });
}

async function replayByKeyUsing(
  database: LivingMemoryDatabase,
  fixtureNamespace: string,
  relationshipId: string,
  idempotencyKey: string,
  requestFingerprint: string,
) {
  const [row] = await database
    .select()
    .from(livingMemoryEnvelopeGenerationSets)
    .where(
      and(
        eq(
          livingMemoryEnvelopeGenerationSets.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(livingMemoryEnvelopeGenerationSets.relationshipId, relationshipId),
        eq(livingMemoryEnvelopeGenerationSets.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (!row) return null;
  if (row.requestFingerprint !== requestFingerprint) {
    throw new ApplicationError("duplicate_mismatch");
  }
  return preparationView(row, "replayed");
}

export function createLivingMemorySupportEnvelopePreparationService(
  options: Options,
) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function reserve(input: ReserveInput): Promise<PreparationView> {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(input.idempotencyKey);
    const bundles = validateLivingMemorySupportEnvelopeCompilation(
      input.compilation,
    );
    const requestFingerprint = livingMemoryRequestFingerprint({
      relationshipId: input.compilation.relationshipId,
      generationSetDigest: input.compilation.generationSetDigest,
      authorityDigest: input.compilation.authority.authorityDigest,
      sourcePolicyVersion: livingMemorySupportEnvelopeSourcePolicyVersion,
      advisorContractVersion: livingMemorySupportEnvelopeAdvisorContractVersion,
      envelopePolicyVersion: livingMemorySupportEnvelopePolicyVersion,
    });

    return options.database.transaction(async (transaction) => {
      await lockLivingMemoryEnvelopeRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        input.compilation.relationshipId,
      );
      const resolved = await options.authority.resolveUsing(
        transaction,
        input.compilation.relationshipId,
      );
      if (
        resolved.kind !== "available" ||
        resolved.compilation.authorityDigest !==
          input.compilation.authority.authorityDigest
      ) {
        throw new ApplicationError("consent_required");
      }
      await assertLivingMemoryEnvelopeProjectionIdentitiesCurrentUsing(
        transaction,
        bundles,
      );

      const transactionReplay = await replayByKeyUsing(
        transaction,
        options.fixtureNamespace,
        input.compilation.relationshipId,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (transactionReplay) return transactionReplay;

      const [sameGeneration] = await transaction
        .select()
        .from(livingMemoryEnvelopeGenerationSets)
        .where(
          and(
            eq(
              livingMemoryEnvelopeGenerationSets.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              livingMemoryEnvelopeGenerationSets.relationshipId,
              input.compilation.relationshipId,
            ),
            eq(
              livingMemoryEnvelopeGenerationSets.generationSetDigest,
              input.compilation.generationSetDigest,
            ),
          ),
        )
        .limit(1);
      if (sameGeneration) return preparationView(sameGeneration, "replayed");

      const changedAt = now();
      const validThrough = earliestValidity(bundles);
      if (validThrough && validThrough.getTime() <= changedAt.getTime()) {
        throw new ApplicationError("stale_version");
      }
      const allNeutral = bundles.every((bundle) => bundle.neutral);
      const generationSetId = createId();
      await transaction.insert(livingMemoryEnvelopeGenerationSets).values({
        id: generationSetId,
        relationshipId: input.compilation.relationshipId,
        relationshipVersion: input.compilation.authority.relationshipVersion,
        authorityDigest: input.compilation.authority.authorityDigest,
        sourcePolicyVersion: livingMemorySupportEnvelopeSourcePolicyVersion,
        advisorContractVersion:
          livingMemorySupportEnvelopeAdvisorContractVersion,
        envelopePolicyVersion: livingMemorySupportEnvelopePolicyVersion,
        generationSetDigest: input.compilation.generationSetDigest,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        state: allNeutral ? "complete_unpublished" : "preparing",
        terminalReason: null,
        validThrough,
        createdAt: changedAt,
        updatedAt: changedAt,
        completedAt: allNeutral ? changedAt : null,
        fixtureNamespace: options.fixtureNamespace,
      });

      const lanes = bundles.map((bundle, ordinal) => ({
        id: createId(),
        generationSetId,
        ordinal,
        role: bundle.role,
        ownerUserId: bundle.ownerUserId,
        projectionId: bundle.projectionId,
        projectionVersion: bundle.projectionVersion,
        projectionContentHash: bundle.projectionContentHash,
        inputDigest: bundle.inputDigest,
        eligibleEntryCount: bundle.eligibleEntryCount,
        selectedEntryCount: bundle.selectedEntryCount,
        omittedByBudgetCount: bundle.omittedByBudgetCount,
        selectedCharacters: bundle.selectedCharacters,
        validThrough:
          bundle.validThrough === null ? null : new Date(bundle.validThrough),
        state: bundle.neutral
          ? ("neutral_complete" as const)
          : ("pending" as const),
        terminalReason: null,
        createdAt: changedAt,
        updatedAt: changedAt,
        completedAt: bundle.neutral ? changedAt : null,
        fixtureNamespace: options.fixtureNamespace,
      }));
      await transaction
        .insert(livingMemoryEnvelopeGenerationLanes)
        .values(lanes);

      const dependencyRows = bundles.flatMap((bundle, laneIndex) =>
        bundle.entries.map((entry, ordinal) => ({
          laneId: lanes[laneIndex]!.id,
          ordinal,
          sourceId: entry.sourceId,
          sourceVersion: entry.sourceVersion,
          sourceContentHash: entry.sourceContentHash,
          fixtureNamespace: options.fixtureNamespace,
        })),
      );
      if (dependencyRows.length > 0) {
        await transaction
          .insert(livingMemoryEnvelopeGenerationDependencies)
          .values(dependencyRows);
      }

      const neutralEnvelopeRows = bundles.flatMap((bundle, laneIndex) => {
        const preparation = prepareLivingMemorySupportEnvelopeAdvisor(bundle);
        if (preparation.kind !== "neutral") return [];
        const envelope = preparation.envelope;
        return [
          {
            id: createId(),
            generationSetId,
            laneId: lanes[laneIndex]!.id,
            ...envelope,
            contentHash: hashLivingMemoryContent(envelope),
            createdAt: changedAt,
            fixtureNamespace: options.fixtureNamespace,
          },
        ];
      });
      if (neutralEnvelopeRows.length > 0) {
        await transaction
          .insert(livingMemoryEnvelopeGenerationEnvelopes)
          .values(neutralEnvelopeRows);
      }

      const [created] = await transaction
        .select()
        .from(livingMemoryEnvelopeGenerationSets)
        .where(eq(livingMemoryEnvelopeGenerationSets.id, generationSetId))
        .limit(1);
      if (!created) throw new ApplicationError("internal_failure");
      return preparationView(created, "created");
    });
  }

  async function loadAttemptScope(attemptId: string) {
    const [scope] = await options.database
      .select({
        relationshipId: livingMemoryEnvelopeGenerationSets.relationshipId,
      })
      .from(livingMemoryEnvelopeGenerationAttempts)
      .innerJoin(
        livingMemoryEnvelopeGenerationSets,
        eq(
          livingMemoryEnvelopeGenerationSets.id,
          livingMemoryEnvelopeGenerationAttempts.generationSetId,
        ),
      )
      .where(
        and(
          eq(livingMemoryEnvelopeGenerationAttempts.id, attemptId),
          eq(
            livingMemoryEnvelopeGenerationSets.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .limit(1);
    if (!scope) throw new ApplicationError("not_found");
    return scope;
  }

  async function reserveAttempt(
    input: Readonly<{
      generationSetId: string;
      laneOrdinal: 0 | 1 | 2;
      requestDigest: string;
    }>,
  ): Promise<AttemptView> {
    requireLivingMemoryEnabled(options.enabled);
    if (!/^[a-f0-9]{64}$/.test(input.requestDigest)) {
      throw new ApplicationError("invalid_request");
    }
    const [scope] = await options.database
      .select({
        relationshipId: livingMemoryEnvelopeGenerationSets.relationshipId,
      })
      .from(livingMemoryEnvelopeGenerationSets)
      .where(
        and(
          eq(
            livingMemoryEnvelopeGenerationSets.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(livingMemoryEnvelopeGenerationSets.id, input.generationSetId),
        ),
      )
      .limit(1);
    if (!scope) throw new ApplicationError("not_found");

    return options.database.transaction(async (transaction) => {
      await lockLivingMemoryEnvelopeRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      const [lane] = await transaction
        .select({
          id: livingMemoryEnvelopeGenerationLanes.id,
          role: livingMemoryEnvelopeGenerationLanes.role,
          laneState: livingMemoryEnvelopeGenerationLanes.state,
          setState: livingMemoryEnvelopeGenerationSets.state,
          authorityDigest: livingMemoryEnvelopeGenerationSets.authorityDigest,
          relationshipId: livingMemoryEnvelopeGenerationSets.relationshipId,
          validThrough: livingMemoryEnvelopeGenerationSets.validThrough,
        })
        .from(livingMemoryEnvelopeGenerationLanes)
        .innerJoin(
          livingMemoryEnvelopeGenerationSets,
          eq(
            livingMemoryEnvelopeGenerationSets.id,
            livingMemoryEnvelopeGenerationLanes.generationSetId,
          ),
        )
        .where(
          and(
            eq(
              livingMemoryEnvelopeGenerationSets.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              livingMemoryEnvelopeGenerationLanes.generationSetId,
              input.generationSetId,
            ),
            eq(livingMemoryEnvelopeGenerationLanes.ordinal, input.laneOrdinal),
          ),
        )
        .limit(1)
        .for("update");
      if (!lane) throw new ApplicationError("not_found");

      await assertLivingMemoryEnvelopeGenerationCurrentUsing(
        transaction,
        options,
        {
          generationSetId: input.generationSetId,
          relationshipId: lane.relationshipId,
          authorityDigest: lane.authorityDigest,
          validThrough: lane.validThrough,
          currentTime: now(),
        },
      );

      const [existing] = await transaction
        .select()
        .from(livingMemoryEnvelopeGenerationAttempts)
        .where(eq(livingMemoryEnvelopeGenerationAttempts.laneId, lane.id))
        .limit(1);
      if (existing) {
        if (existing.requestDigest !== input.requestDigest) {
          throw new ApplicationError("duplicate_mismatch");
        }
        return Object.freeze({
          attemptId: existing.id,
          generationSetId: existing.generationSetId,
          state: existing.state,
          idempotencyStatus: "replayed",
        });
      }
      if (lane.setState !== "preparing" || lane.laneState !== "pending") {
        throw new ApplicationError("invalid_transition");
      }
      const attemptId = createId();
      const changedAt = now();
      await transaction.insert(livingMemoryEnvelopeGenerationAttempts).values({
        id: attemptId,
        generationSetId: input.generationSetId,
        laneId: lane.id,
        ordinal: 1,
        taskId:
          lane.role === "participant_support_input"
            ? "participant_support_envelope_advisor"
            : "relationship_support_envelope_advisor",
        advisorContractVersion:
          livingMemorySupportEnvelopeAdvisorContractVersion,
        requestDigest: input.requestDigest,
        state: "reserved",
        clientRequestIdDigest: null,
        outputHash: null,
        terminalReason: null,
        createdAt: changedAt,
        updatedAt: changedAt,
        dispatchedAt: null,
        resolutionDeadlineAt: null,
        completedAt: null,
        fixtureNamespace: options.fixtureNamespace,
      });
      return Object.freeze({
        attemptId,
        generationSetId: input.generationSetId,
        state: "reserved" as const,
        idempotencyStatus: "created" as const,
      });
    });
  }

  async function failAttemptBeforeDispatch(
    attemptId: string,
    reason: PreDispatchFailureReason,
  ): Promise<AttemptView> {
    requireLivingMemoryEnabled(options.enabled);
    if (!preDispatchFailureReasons.includes(reason)) {
      throw new ApplicationError("invalid_request");
    }
    const scope = await loadAttemptScope(attemptId);
    return options.database.transaction(async (transaction) => {
      await lockLivingMemoryEnvelopeRelationshipUsing(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      const [attempt] = await transaction
        .select({
          attempt: livingMemoryEnvelopeGenerationAttempts,
          laneState: livingMemoryEnvelopeGenerationLanes.state,
          setState: livingMemoryEnvelopeGenerationSets.state,
        })
        .from(livingMemoryEnvelopeGenerationAttempts)
        .innerJoin(
          livingMemoryEnvelopeGenerationLanes,
          eq(
            livingMemoryEnvelopeGenerationLanes.id,
            livingMemoryEnvelopeGenerationAttempts.laneId,
          ),
        )
        .innerJoin(
          livingMemoryEnvelopeGenerationSets,
          eq(
            livingMemoryEnvelopeGenerationSets.id,
            livingMemoryEnvelopeGenerationAttempts.generationSetId,
          ),
        )
        .where(
          and(
            eq(
              livingMemoryEnvelopeGenerationSets.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(livingMemoryEnvelopeGenerationAttempts.id, attemptId),
          ),
        )
        .limit(1)
        .for("update");
      if (!attempt) throw new ApplicationError("not_found");
      if (attempt.attempt.state === "failed_before_dispatch") {
        if (attempt.attempt.terminalReason !== reason) {
          throw new ApplicationError("duplicate_mismatch");
        }
        return Object.freeze({
          attemptId,
          generationSetId: attempt.attempt.generationSetId,
          state: "failed_before_dispatch" as const,
          idempotencyStatus: "replayed" as const,
        });
      }
      if (
        !["reserved", "dispatch_authorized"].includes(attempt.attempt.state) ||
        attempt.laneState !== "pending" ||
        attempt.setState !== "preparing"
      ) {
        throw new ApplicationError("invalid_transition");
      }
      const changedAt = now();
      await transaction
        .update(livingMemoryEnvelopeGenerationAttempts)
        .set({
          state: "failed_before_dispatch",
          terminalReason: reason,
          updatedAt: changedAt,
          completedAt: changedAt,
        })
        .where(eq(livingMemoryEnvelopeGenerationAttempts.id, attemptId));
      await transaction
        .update(livingMemoryEnvelopeGenerationLanes)
        .set({
          state: "terminal_failed",
          terminalReason: reason,
          updatedAt: changedAt,
          completedAt: changedAt,
        })
        .where(
          eq(livingMemoryEnvelopeGenerationLanes.id, attempt.attempt.laneId),
        );
      await transaction
        .update(livingMemoryEnvelopeGenerationSets)
        .set({
          state: "terminal_failed",
          terminalReason: reason,
          updatedAt: changedAt,
          completedAt: changedAt,
        })
        .where(
          eq(
            livingMemoryEnvelopeGenerationSets.id,
            attempt.attempt.generationSetId,
          ),
        );
      return Object.freeze({
        attemptId,
        generationSetId: attempt.attempt.generationSetId,
        state: "failed_before_dispatch" as const,
        idempotencyStatus: "created" as const,
      });
    });
  }

  return { failAttemptBeforeDispatch, reserve, reserveAttempt };
}
