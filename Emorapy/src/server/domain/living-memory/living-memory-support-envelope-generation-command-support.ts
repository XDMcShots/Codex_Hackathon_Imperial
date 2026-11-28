import { and, eq, inArray, sql } from "drizzle-orm";

import {
  livingMemoryEnvelopeGenerationLanes,
  livingMemoryProjections,
  livingMemoryProjectionVersions,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";
import { livingMemorySupportEnvelopePolicyVersion } from "@/shared/contracts/living-memory-shared-personalization";

import type { createLivingMemorySharedPersonalizationAuthorityService } from "./living-memory-shared-personalization-authority-service";
import type { LivingMemoryTransaction } from "./living-memory-command-support";
import {
  livingMemorySupportEnvelopeAdvisorContractVersion,
  prepareLivingMemorySupportEnvelopeAdvisor,
} from "./living-memory-support-envelope-advisor-contract";
import {
  hashLivingMemorySupportEnvelopeSource,
  livingMemorySupportEnvelopeSourcePolicyVersion,
  type LivingMemorySupportEnvelopeSourceCompilation,
  type SupportEnvelopeSourceBundle,
} from "./living-memory-support-envelope-source-policy";

export type LivingMemoryEnvelopeAuthorityResolver = Pick<
  ReturnType<typeof createLivingMemorySharedPersonalizationAuthorityService>,
  "resolveUsing"
>;

export function orderedLivingMemorySupportEnvelopeBundles(
  compilation: LivingMemorySupportEnvelopeSourceCompilation,
) {
  return [
    ...compilation.participantBundles,
    compilation.relationshipBundle,
  ] as const;
}

export function validateLivingMemorySupportEnvelopeCompilation(
  compilation: LivingMemorySupportEnvelopeSourceCompilation,
) {
  if (
    compilation.policyVersion !==
      livingMemorySupportEnvelopeSourcePolicyVersion ||
    compilation.authority.relationshipId !== compilation.relationshipId ||
    compilation.participantBundles[0].ownerUserId === null ||
    compilation.participantBundles[1].ownerUserId === null ||
    compilation.participantBundles[0].ownerUserId >=
      compilation.participantBundles[1].ownerUserId ||
    compilation.participantBundles[0].role !== "participant_support_input" ||
    compilation.participantBundles[1].role !== "participant_support_input" ||
    compilation.relationshipBundle.role !== "relationship_support_input" ||
    compilation.relationshipBundle.ownerUserId !== null ||
    compilation.participantBundles[0].ownerUserId !==
      compilation.authority.participants[0].ownerUserId ||
    compilation.participantBundles[1].ownerUserId !==
      compilation.authority.participants[1].ownerUserId
  ) {
    throw new ApplicationError("invalid_request");
  }

  const bundles = orderedLivingMemorySupportEnvelopeBundles(compilation);
  try {
    for (const bundle of bundles) {
      prepareLivingMemorySupportEnvelopeAdvisor(bundle);
    }
  } catch {
    throw new ApplicationError("invalid_request");
  }

  const expectedGenerationDigest = hashLivingMemorySupportEnvelopeSource({
    policyVersion: livingMemorySupportEnvelopeSourcePolicyVersion,
    relationshipId: compilation.relationshipId,
    authorityDigest: compilation.authority.authorityDigest,
    participantInputDigests: compilation.participantBundles.map(
      (bundle) => bundle.inputDigest,
    ),
    relationshipInputDigest: compilation.relationshipBundle.inputDigest,
  });
  if (expectedGenerationDigest !== compilation.generationSetDigest) {
    throw new ApplicationError("invalid_request");
  }
  return bundles;
}

export async function lockLivingMemoryEnvelopeRelationshipUsing(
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

export async function assertLivingMemoryEnvelopeProjectionIdentitiesCurrentUsing(
  transaction: LivingMemoryTransaction,
  bundles: readonly SupportEnvelopeSourceBundle[],
) {
  const projectionIds = [...bundles]
    .map((bundle) => bundle.projectionId)
    .sort((left, right) => left.localeCompare(right));
  if (new Set(projectionIds).size !== 3) {
    throw new ApplicationError("invalid_request");
  }
  const locked = await transaction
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
    .orderBy(livingMemoryProjections.id)
    .for("update");
  if (locked.length !== 3) throw new ApplicationError("stale_version");
  const currentById = new Map(locked.map((row) => [row.id, row]));
  if (
    bundles.some((bundle) => {
      const projection = currentById.get(bundle.projectionId);
      return (
        !projection ||
        projection.currentState !== "current" ||
        projection.currentVersion !== bundle.projectionVersion ||
        projection.contentHash !== bundle.projectionContentHash
      );
    })
  ) {
    throw new ApplicationError("stale_version");
  }
}

export async function assertLivingMemoryEnvelopeGenerationCurrentUsing(
  transaction: LivingMemoryTransaction,
  options: Readonly<{
    authority: LivingMemoryEnvelopeAuthorityResolver;
    fixtureNamespace: string;
  }>,
  input: Readonly<{
    generationSetId: string;
    relationshipId: string;
    authorityDigest: string;
    validThrough: Date | null;
    currentTime: Date;
  }>,
) {
  const resolved = await options.authority.resolveUsing(
    transaction,
    input.relationshipId,
  );
  if (
    resolved.kind !== "available" ||
    resolved.compilation.authorityDigest !== input.authorityDigest
  ) {
    throw new ApplicationError("consent_required");
  }
  if (
    input.validThrough !== null &&
    input.validThrough.getTime() <= input.currentTime.getTime()
  ) {
    throw new ApplicationError("stale_version");
  }
  const projectionsCurrent =
    await lockLivingMemoryEnvelopeGenerationProjectionsUsing(
      transaction,
      options.fixtureNamespace,
      input.generationSetId,
    );
  if (!projectionsCurrent) {
    throw new ApplicationError("stale_version");
  }
}

export async function lockLivingMemoryEnvelopeGenerationProjectionsUsing(
  transaction: LivingMemoryTransaction,
  fixtureNamespace: string,
  generationSetId: string,
) {
  const rows = await transaction
    .select({
      laneProjectionId: livingMemoryEnvelopeGenerationLanes.projectionId,
      laneProjectionVersion:
        livingMemoryEnvelopeGenerationLanes.projectionVersion,
      laneProjectionContentHash:
        livingMemoryEnvelopeGenerationLanes.projectionContentHash,
      currentVersion: livingMemoryProjections.currentVersion,
      currentState: livingMemoryProjections.currentState,
      currentContentHash: livingMemoryProjectionVersions.contentHash,
    })
    .from(livingMemoryEnvelopeGenerationLanes)
    .innerJoin(
      livingMemoryProjections,
      eq(
        livingMemoryProjections.id,
        livingMemoryEnvelopeGenerationLanes.projectionId,
      ),
    )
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
    .orderBy(livingMemoryProjections.id)
    .for("update");
  return !(
    rows.length !== 3 ||
    new Set(rows.map((row) => row.laneProjectionId)).size !== 3 ||
    rows.some(
      (row) =>
        row.currentState !== "current" ||
        row.currentVersion !== row.laneProjectionVersion ||
        row.currentContentHash !== row.laneProjectionContentHash,
    )
  );
}

export const livingMemorySupportEnvelopeGenerationContractVersions =
  Object.freeze({
    source: livingMemorySupportEnvelopeSourcePolicyVersion,
    advisor: livingMemorySupportEnvelopeAdvisorContractVersion,
    envelope: livingMemorySupportEnvelopePolicyVersion,
  });
