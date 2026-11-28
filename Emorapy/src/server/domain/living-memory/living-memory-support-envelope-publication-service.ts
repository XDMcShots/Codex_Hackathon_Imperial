import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryEnvelopeGenerationEnvelopes,
  livingMemoryEnvelopeGenerationLanes,
  livingMemoryEnvelopeGenerationSets,
  livingMemoryEnvelopePublicationPointers,
  livingMemoryEnvelopePublicationVersions,
  livingMemoryProjections,
  livingMemoryProjectionVersions,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  livingMemoryRoomSupportPolicyVersion,
  type LivingMemoryRoomSupportPolicy,
  type LivingMemorySupportEnvelope,
} from "@/shared/contracts/living-memory-shared-personalization";

import {
  livingMemoryRequestFingerprint,
  requireLivingMemoryEnabled,
  validateLivingMemoryIdempotencyKey,
  type LivingMemoryDatabase,
  type LivingMemoryTransaction,
} from "./living-memory-command-support";
import {
  readLivingMemorySharedPersonalizationAuthorityUsing,
  type createLivingMemorySharedPersonalizationAuthorityService,
} from "./living-memory-shared-personalization-authority-service";
import {
  livingMemoryRoomSupportPolicySchema,
  livingMemorySupportEnvelopeSchema,
  mergeLivingMemorySupportEnvelopes,
} from "./living-memory-support-envelope-policy";
import { invalidateLivingMemoryEnvelopePublicationPointerUsing } from "./living-memory-support-envelope-publication-invalidation";
import { hashLivingMemoryContent } from "./living-memory-policy";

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

type PublishView = Readonly<{
  kind: "published";
  relationshipId: string;
  publicationVersion: number;
  policy: LivingMemoryRoomSupportPolicy;
  idempotencyStatus: "created" | "replayed";
}>;

export type LivingMemoryEnvelopePublicationResolveResult =
  | Readonly<{
      kind: "available";
      relationshipId: string;
      publicationVersion: number;
      policy: LivingMemoryRoomSupportPolicy;
      decisionIdentity: string;
    }>
  | Readonly<{ kind: "unavailable" }>;

function unavailable(): LivingMemoryEnvelopePublicationResolveResult {
  return Object.freeze({ kind: "unavailable" });
}

async function lockRelationship(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  relationshipId: string,
) {
  const result = await transaction.execute(sql`
    select id from relationships
    where fixture_namespace = ${fixtureNamespace}
      and id = ${relationshipId}
    for update
  `);
  if (result.rowCount !== 1) throw new ApplicationError("not_found");
}

async function loadSetScopeUsing(
  database: LivingMemoryDatabase,
  fixtureNamespace: string,
  generationSetId: string,
) {
  const [row] = await database
    .select({
      relationshipId: livingMemoryEnvelopeGenerationSets.relationshipId,
    })
    .from(livingMemoryEnvelopeGenerationSets)
    .where(
      and(
        eq(
          livingMemoryEnvelopeGenerationSets.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(livingMemoryEnvelopeGenerationSets.id, generationSetId),
      ),
    )
    .limit(1);
  if (!row) throw new ApplicationError("not_found");
  return row;
}

async function verifyExactProjectionsForSetUsing(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  generationSetId: string,
  lock = true,
) {
  const lanes = await transaction
    .select({
      projectionId: livingMemoryEnvelopeGenerationLanes.projectionId,
      projectionVersion: livingMemoryEnvelopeGenerationLanes.projectionVersion,
      projectionContentHash:
        livingMemoryEnvelopeGenerationLanes.projectionContentHash,
    })
    .from(livingMemoryEnvelopeGenerationLanes)
    .where(
      and(
        eq(
          livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(
          livingMemoryEnvelopeGenerationLanes.generationSetId,
          generationSetId,
        ),
      ),
    )
    .orderBy(asc(livingMemoryEnvelopeGenerationLanes.projectionId));
  if (
    lanes.length !== 3 ||
    new Set(lanes.map((lane) => lane.projectionId)).size !== 3
  ) {
    throw new ApplicationError("invalid_transition");
  }
  const projectionIds = lanes.map((lane) => lane.projectionId);
  const query = transaction
    .select({
      id: livingMemoryProjections.id,
      currentVersion: livingMemoryProjections.currentVersion,
      currentState: livingMemoryProjections.currentState,
      contentHash: livingMemoryProjectionVersions.contentHash,
    })
    .from(livingMemoryProjections)
    .innerJoin(
      livingMemoryProjectionVersions,
      and(
        eq(
          livingMemoryProjectionVersions.projectionId,
          livingMemoryProjections.id,
        ),
        eq(
          livingMemoryProjectionVersions.version,
          livingMemoryProjections.currentVersion,
        ),
      ),
    )
    .where(inArray(livingMemoryProjections.id, projectionIds))
    .orderBy(asc(livingMemoryProjections.id));
  const projections = await (lock ? query.for("update") : query);
  const currentById = new Map(projections.map((row) => [row.id, row]));
  if (
    projections.length !== 3 ||
    lanes.some((lane) => {
      const current = currentById.get(lane.projectionId);
      return (
        !current ||
        current.currentState !== "current" ||
        current.currentVersion !== lane.projectionVersion ||
        current.contentHash !== lane.projectionContentHash
      );
    })
  ) {
    throw new ApplicationError("stale_version");
  }
}

async function loadCompletePolicyUsing(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  generationSetId: string,
) {
  const rows = await transaction
    .select({
      ordinal: livingMemoryEnvelopeGenerationLanes.ordinal,
      laneState: livingMemoryEnvelopeGenerationLanes.state,
      envelope: livingMemoryEnvelopeGenerationEnvelopes,
    })
    .from(livingMemoryEnvelopeGenerationLanes)
    .innerJoin(
      livingMemoryEnvelopeGenerationEnvelopes,
      and(
        eq(
          livingMemoryEnvelopeGenerationEnvelopes.fixtureNamespace,
          livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
        ),
        eq(
          livingMemoryEnvelopeGenerationEnvelopes.generationSetId,
          livingMemoryEnvelopeGenerationLanes.generationSetId,
        ),
        eq(
          livingMemoryEnvelopeGenerationEnvelopes.laneId,
          livingMemoryEnvelopeGenerationLanes.id,
        ),
      ),
    )
    .where(
      and(
        eq(
          livingMemoryEnvelopeGenerationLanes.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(
          livingMemoryEnvelopeGenerationLanes.generationSetId,
          generationSetId,
        ),
      ),
    )
    .orderBy(asc(livingMemoryEnvelopeGenerationLanes.ordinal));
  if (
    rows.length !== 3 ||
    rows.some(
      (row, ordinal) =>
        row.ordinal !== ordinal ||
        (row.laneState !== "neutral_complete" &&
          row.laneState !== "generated_complete"),
    )
  ) {
    throw new ApplicationError("invalid_transition");
  }
  const envelopes = rows.map((row) => {
    const envelope = livingMemorySupportEnvelopeSchema.parse({
      policyVersion: row.envelope.policyVersion,
      role: row.envelope.role,
      pacing: row.envelope.pacing,
      acknowledgementOrder: row.envelope.acknowledgementOrder,
      questionLoad: row.envelope.questionLoad,
      resolutionPressure: row.envelope.resolutionPressure,
      wordingDirectness: row.envelope.wordingDirectness,
    });
    if (hashLivingMemoryContent(envelope) !== row.envelope.contentHash) {
      throw new ApplicationError("internal_failure");
    }
    return envelope;
  }) as [
    LivingMemorySupportEnvelope,
    LivingMemorySupportEnvelope,
    LivingMemorySupportEnvelope,
  ];
  return mergeLivingMemorySupportEnvelopes(
    [envelopes[0], envelopes[1]],
    envelopes[2],
  );
}

function policyFromPublication(
  row: typeof livingMemoryEnvelopePublicationVersions.$inferSelect,
) {
  if (row.kind !== "published")
    throw new ApplicationError("invalid_transition");
  const policy = livingMemoryRoomSupportPolicySchema.parse({
    policyVersion: row.policyVersion,
    role: row.role,
    pacing: row.pacing,
    acknowledgementOrder: row.acknowledgementOrder,
    questionLoad: row.questionLoad,
    resolutionPressure: row.resolutionPressure,
    wordingDirectness: row.wordingDirectness,
  });
  if (hashLivingMemoryContent(policy) !== row.policyHash) {
    throw new ApplicationError("internal_failure");
  }
  return policy;
}

function publishView(
  row: typeof livingMemoryEnvelopePublicationVersions.$inferSelect,
  idempotencyStatus: PublishView["idempotencyStatus"],
): PublishView {
  return Object.freeze({
    kind: "published",
    relationshipId: row.relationshipId,
    publicationVersion: row.version,
    policy: policyFromPublication(row),
    idempotencyStatus,
  });
}

type PublicationInspectionOptions = Pick<
  Options,
  "fixtureNamespace" | "authority"
> &
  Readonly<{ now: () => Date }> &
  (
    | Readonly<{ mode: "observe" }>
    | Readonly<{ mode: "enforce"; createId: () => string }>
  );

async function inspectCurrentUsing(
  transaction: LivingMemoryTransaction,
  relationshipId: string,
  options: PublicationInspectionOptions,
): Promise<LivingMemoryEnvelopePublicationResolveResult> {
  const { now } = options;
  const enforce = options.mode === "enforce";
  if (enforce) {
    await lockRelationship(
      transaction,
      options.fixtureNamespace,
      relationshipId,
    );
  }
  const [candidate] = await transaction
    .select({
      pointer: livingMemoryEnvelopePublicationPointers,
      publication: livingMemoryEnvelopePublicationVersions,
      set: livingMemoryEnvelopeGenerationSets,
    })
    .from(livingMemoryEnvelopePublicationPointers)
    .innerJoin(
      livingMemoryEnvelopePublicationVersions,
      eq(
        livingMemoryEnvelopePublicationVersions.id,
        livingMemoryEnvelopePublicationPointers.publicationVersionId,
      ),
    )
    .innerJoin(
      livingMemoryEnvelopeGenerationSets,
      eq(
        livingMemoryEnvelopeGenerationSets.id,
        livingMemoryEnvelopePublicationPointers.generationSetId,
      ),
    )
    .where(
      and(
        eq(
          livingMemoryEnvelopePublicationPointers.fixtureNamespace,
          options.fixtureNamespace,
        ),
        eq(
          livingMemoryEnvelopePublicationPointers.relationshipId,
          relationshipId,
        ),
      ),
    )
    .limit(1);
  if (
    !candidate ||
    candidate.pointer.state !== "current" ||
    candidate.publication.kind !== "published" ||
    candidate.set.state !== "published"
  ) {
    return unavailable();
  }

  try {
    await verifyExactProjectionsForSetUsing(
      transaction,
      options.fixtureNamespace,
      candidate.set.id,
      enforce,
    );
  } catch (error) {
    if (
      error instanceof ApplicationError &&
      (error.code === "stale_version" || error.code === "invalid_transition")
    ) {
      if (enforce) {
        await invalidateLivingMemoryEnvelopePublicationPointerUsing(
          transaction,
          {
            fixtureNamespace: options.fixtureNamespace,
            relationshipId,
            expectedPublicationVersionId: candidate.publication.id,
            reason: "current_drift",
            changedAt: now(),
            createId: options.createId,
          },
        );
      }
      return unavailable();
    }
    throw error;
  }

  if (enforce) {
    const [lockedPointer] = await transaction
      .select()
      .from(livingMemoryEnvelopePublicationPointers)
      .where(
        and(
          eq(
            livingMemoryEnvelopePublicationPointers.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(
            livingMemoryEnvelopePublicationPointers.relationshipId,
            relationshipId,
          ),
          eq(
            livingMemoryEnvelopePublicationPointers.publicationVersionId,
            candidate.publication.id,
          ),
          eq(livingMemoryEnvelopePublicationPointers.state, "current"),
        ),
      )
      .limit(1)
      .for("update");
    if (!lockedPointer) return unavailable();
  }

  const changedAt = now();
  const authority = await options.authority.resolveUsing(
    transaction,
    relationshipId,
  );
  const expired =
    candidate.set.validThrough !== null &&
    candidate.set.validThrough.getTime() <= changedAt.getTime();
  const authorityUnavailable =
    authority.kind !== "available" ||
    authority.compilation.authorityDigest !== candidate.set.authorityDigest ||
    authority.compilation.relationshipVersion !==
      candidate.set.relationshipVersion;
  if (expired || authorityUnavailable) {
    if (enforce) {
      const relationshipUnavailable =
        authority.kind === "unavailable" &&
        (authority.reason === "relationship_unavailable" ||
          authority.reason === "participant_set_invalid");
      await invalidateLivingMemoryEnvelopePublicationPointerUsing(transaction, {
        fixtureNamespace: options.fixtureNamespace,
        relationshipId,
        expectedPublicationVersionId: candidate.publication.id,
        reason: expired
          ? "validity_expired"
          : relationshipUnavailable
            ? "relationship_unavailable"
            : "authority_stale",
        changedAt,
        createId: options.createId,
      });
    }
    return unavailable();
  }

  const policy = policyFromPublication(candidate.publication);
  return Object.freeze({
    kind: "available" as const,
    relationshipId,
    publicationVersion: candidate.publication.version,
    policy,
    decisionIdentity: hashLivingMemoryContent({
      relationshipId,
      publicationVersionId: candidate.publication.id,
      publicationVersion: candidate.publication.version,
      generationSetId: candidate.set.id,
      authorityDigest: candidate.set.authorityDigest,
      policyHash: candidate.publication.policyHash,
    }),
  });
}

/** Observe stored support in the caller's authority transaction without changing it. */
export async function observeLivingMemorySupportEnvelopeUsing(
  transaction: LivingMemoryTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    relationshipId: string;
    currentTime: Date;
  }>,
): Promise<LivingMemoryEnvelopePublicationResolveResult> {
  const { fixtureNamespace, relationshipId, currentTime } = input;
  return inspectCurrentUsing(transaction, relationshipId, {
    fixtureNamespace,
    authority: {
      resolveUsing: (database, id) =>
        readLivingMemorySharedPersonalizationAuthorityUsing(
          database,
          fixtureNamespace,
          id,
        ),
    },
    now: () => currentTime,
    mode: "observe",
  });
}

export function createLivingMemorySupportEnvelopePublicationService(
  options: Options,
) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;

  async function publish(
    input: Readonly<{
      generationSetId: string;
      idempotencyKey: string;
    }>,
  ): Promise<PublishView> {
    requireLivingMemoryEnabled(options.enabled);
    validateLivingMemoryIdempotencyKey(input.idempotencyKey);
    const scope = await loadSetScopeUsing(
      options.database,
      options.fixtureNamespace,
      input.generationSetId,
    );
    const requestFingerprint = livingMemoryRequestFingerprint({
      relationshipId: scope.relationshipId,
      generationSetId: input.generationSetId,
      policyVersion: livingMemoryRoomSupportPolicyVersion,
    });

    return options.database.transaction(async (transaction) => {
      await lockRelationship(
        transaction,
        options.fixtureNamespace,
        scope.relationshipId,
      );
      await verifyExactProjectionsForSetUsing(
        transaction,
        options.fixtureNamespace,
        input.generationSetId,
      );
      const [pointer] = await transaction
        .select()
        .from(livingMemoryEnvelopePublicationPointers)
        .where(
          and(
            eq(
              livingMemoryEnvelopePublicationPointers.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              livingMemoryEnvelopePublicationPointers.relationshipId,
              scope.relationshipId,
            ),
          ),
        )
        .limit(1)
        .for("update");
      const [set] = await transaction
        .select()
        .from(livingMemoryEnvelopeGenerationSets)
        .where(
          and(
            eq(
              livingMemoryEnvelopeGenerationSets.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(livingMemoryEnvelopeGenerationSets.id, input.generationSetId),
            eq(
              livingMemoryEnvelopeGenerationSets.relationshipId,
              scope.relationshipId,
            ),
          ),
        )
        .limit(1)
        .for("update");
      if (!set) throw new ApplicationError("not_found");

      const authority = await options.authority.resolveUsing(
        transaction,
        scope.relationshipId,
      );
      if (
        authority.kind !== "available" ||
        authority.compilation.authorityDigest !== set.authorityDigest ||
        authority.compilation.relationshipVersion !== set.relationshipVersion
      ) {
        throw new ApplicationError("consent_required");
      }
      const changedAt = now();
      if (
        set.validThrough !== null &&
        set.validThrough.getTime() <= changedAt.getTime()
      ) {
        throw new ApplicationError("stale_version");
      }

      const [keyReplay] = await transaction
        .select()
        .from(livingMemoryEnvelopePublicationVersions)
        .where(
          and(
            eq(
              livingMemoryEnvelopePublicationVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              livingMemoryEnvelopePublicationVersions.relationshipId,
              scope.relationshipId,
            ),
            eq(
              livingMemoryEnvelopePublicationVersions.idempotencyKey,
              input.idempotencyKey,
            ),
            eq(livingMemoryEnvelopePublicationVersions.kind, "published"),
          ),
        )
        .limit(1);
      if (keyReplay) {
        if (keyReplay.requestFingerprint !== requestFingerprint) {
          throw new ApplicationError("duplicate_mismatch");
        }
        if (
          pointer?.state !== "current" ||
          pointer.publicationVersionId !== keyReplay.id
        ) {
          throw new ApplicationError("invalid_transition");
        }
        return publishView(keyReplay, "replayed");
      }

      const [setPublication] = await transaction
        .select()
        .from(livingMemoryEnvelopePublicationVersions)
        .where(
          and(
            eq(
              livingMemoryEnvelopePublicationVersions.fixtureNamespace,
              options.fixtureNamespace,
            ),
            eq(
              livingMemoryEnvelopePublicationVersions.generationSetId,
              input.generationSetId,
            ),
            eq(livingMemoryEnvelopePublicationVersions.kind, "published"),
          ),
        )
        .limit(1);
      if (setPublication) {
        if (
          pointer?.state !== "current" ||
          pointer.publicationVersionId !== setPublication.id
        ) {
          throw new ApplicationError("invalid_transition");
        }
        return publishView(setPublication, "replayed");
      }
      if (set.state !== "complete_unpublished") {
        throw new ApplicationError("invalid_transition");
      }

      const policy = await loadCompletePolicyUsing(
        transaction,
        options.fixtureNamespace,
        input.generationSetId,
      );
      const publicationVersionId = createId();
      const publicationVersion = (pointer?.publicationVersion ?? 0) + 1;
      const publicationValues = {
        id: publicationVersionId,
        relationshipId: scope.relationshipId,
        version: publicationVersion,
        previousVersionId: pointer?.publicationVersionId ?? null,
        generationSetId: input.generationSetId,
        kind: "published" as const,
        invalidationReason: null,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
        ...policy,
        policyHash: hashLivingMemoryContent(policy),
        createdAt: changedAt,
        fixtureNamespace: options.fixtureNamespace,
      };
      await transaction
        .insert(livingMemoryEnvelopePublicationVersions)
        .values(publicationValues);
      if (!pointer) {
        await transaction
          .insert(livingMemoryEnvelopePublicationPointers)
          .values({
            relationshipId: scope.relationshipId,
            publicationVersionId,
            publicationVersion,
            generationSetId: input.generationSetId,
            state: "current",
            updatedAt: changedAt,
            fixtureNamespace: options.fixtureNamespace,
          });
      } else {
        const updated = await transaction
          .update(livingMemoryEnvelopePublicationPointers)
          .set({
            publicationVersionId,
            publicationVersion,
            generationSetId: input.generationSetId,
            state: "current",
            updatedAt: changedAt,
          })
          .where(
            and(
              eq(
                livingMemoryEnvelopePublicationPointers.relationshipId,
                scope.relationshipId,
              ),
              eq(
                livingMemoryEnvelopePublicationPointers.publicationVersionId,
                pointer.publicationVersionId,
              ),
            ),
          )
          .returning({
            relationshipId:
              livingMemoryEnvelopePublicationPointers.relationshipId,
          });
        if (updated.length !== 1) throw new ApplicationError("stale_version");
      }
      const updatedSet = await transaction
        .update(livingMemoryEnvelopeGenerationSets)
        .set({ state: "published", updatedAt: changedAt })
        .where(
          and(
            eq(livingMemoryEnvelopeGenerationSets.id, input.generationSetId),
            eq(
              livingMemoryEnvelopeGenerationSets.state,
              "complete_unpublished",
            ),
          ),
        )
        .returning({ id: livingMemoryEnvelopeGenerationSets.id });
      if (updatedSet.length !== 1) throw new ApplicationError("stale_version");
      const [publication] = await transaction
        .select()
        .from(livingMemoryEnvelopePublicationVersions)
        .where(
          eq(livingMemoryEnvelopePublicationVersions.id, publicationVersionId),
        )
        .limit(1);
      if (!publication) throw new ApplicationError("internal_failure");
      return publishView(publication, "created");
    });
  }

  async function observeUsing(
    transaction: LivingMemoryTransaction,
    relationshipId: string,
  ): Promise<LivingMemoryEnvelopePublicationResolveResult> {
    // For callers already holding a stable, read-only database snapshot.
    requireLivingMemoryEnabled(options.enabled);
    return inspectCurrentUsing(transaction, relationshipId, {
      fixtureNamespace: options.fixtureNamespace,
      authority: options.authority,
      now,
      mode: "observe",
    });
  }

  async function resolveUsing(
    transaction: LivingMemoryTransaction,
    relationshipId: string,
  ): Promise<LivingMemoryEnvelopePublicationResolveResult> {
    requireLivingMemoryEnabled(options.enabled);
    return inspectCurrentUsing(transaction, relationshipId, {
      fixtureNamespace: options.fixtureNamespace,
      authority: options.authority,
      now,
      createId,
      mode: "enforce",
    });
  }

  async function resolve(
    relationshipId: string,
  ): Promise<LivingMemoryEnvelopePublicationResolveResult> {
    requireLivingMemoryEnabled(options.enabled);
    return options.database.transaction((transaction) =>
      resolveUsing(transaction, relationshipId),
    );
  }

  return { publish, resolve, resolveUsing, observeUsing };
}
