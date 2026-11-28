import { and, eq, inArray } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { livingMemoryRelationshipResolutions } from "@/server/data/schema";
import {
  sharedPersonalizationEligibleParticipantMemoryClasses,
  type SharedPersonalizationAuthorityCompilation,
} from "@/shared/contracts/living-memory-shared-personalization";

import type { createLivingMemorySharedPersonalizationAuthorityService } from "./living-memory-shared-personalization-authority-service";
import {
  buildLivingMemorySupportEnvelopeSourceBundle,
  hashLivingMemorySupportEnvelopeSource,
  livingMemorySupportEnvelopeSourcePolicyVersion,
  type LivingMemorySupportEnvelopeSourceCompilation,
  type LivingMemorySupportEnvelopeSourceResult,
  type LivingMemorySupportEnvelopeSourceUnavailableReason,
  type SupportEnvelopeSourceBundle,
  type SupportEnvelopeSourceEntry,
} from "./living-memory-support-envelope-source-policy";
import {
  loadCurrentSupportEnvelopeSourceItemsUsing,
  loadSupportEnvelopeProjectionUsing,
  reauthorizeSupportEnvelopeSourcesUsing,
  type CurrentSupportEnvelopeSourceItem,
  type SupportEnvelopeProjectionTarget,
} from "./living-memory-support-envelope-source-reader";

type AuthorityResolver = Pick<
  ReturnType<typeof createLivingMemorySharedPersonalizationAuthorityService>,
  "resolve"
>;

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  authority: AuthorityResolver;
}>;

function unavailable(
  reason: LivingMemorySupportEnvelopeSourceUnavailableReason,
): LivingMemorySupportEnvelopeSourceResult {
  return { kind: "unavailable", reason };
}

function orderParticipants(
  participants: SharedPersonalizationAuthorityCompilation["participants"],
): SharedPersonalizationAuthorityCompilation["participants"] {
  const [first, second] = participants;
  return first.ownerUserId.localeCompare(second.ownerUserId) <= 0
    ? [first, second]
    : [second, first];
}

function currentAt(value: Date | null, currentTime: Date) {
  return value === null || value.getTime() > currentTime.getTime();
}

function sourceEntry(
  current: CurrentSupportEnvelopeSourceItem,
): SupportEnvelopeSourceEntry {
  return {
    sourceId: current.item.id,
    sourceVersion: current.version.version,
    sourceContentHash: current.version.contentHash,
    memoryClass: current.version.memoryClass,
    sensitivity: current.version.sensitivity,
    statement: current.version.statement,
    supportImplication: current.version.supportImplication,
    reviewAt: current.version.reviewAt?.toISOString() ?? null,
    expiresAt: current.version.expiresAt?.toISOString() ?? null,
  };
}

function participantEligible(
  current: CurrentSupportEnvelopeSourceItem,
  ownerUserId: string,
  currentTime: Date,
) {
  return (
    current.item.ownerUserId === ownerUserId &&
    current.item.relationshipId === null &&
    current.version.scope === "owner_private" &&
    current.version.ownerUserId === ownerUserId &&
    current.version.subjectUserId === ownerUserId &&
    current.version.relationshipId === null &&
    current.version.assertionAuthority === "owner_self_statement" &&
    sharedPersonalizationEligibleParticipantMemoryClasses.includes(
      current.version
        .memoryClass as (typeof sharedPersonalizationEligibleParticipantMemoryClasses)[number],
    ) &&
    (current.version.sensitivity === "low" ||
      current.version.sensitivity === "moderate") &&
    current.version.purposes.includes("shared_support_adaptation") &&
    current.version.consumers.includes("participant_support_advisor") &&
    current.version.providerExposure === "eligible" &&
    currentAt(current.version.reviewAt, currentTime) &&
    currentAt(current.version.expiresAt, currentTime)
  );
}

function relationshipEligible(
  current: CurrentSupportEnvelopeSourceItem,
  currentTime: Date,
) {
  return (
    current.item.ownerUserId === null &&
    current.item.relationshipId !== null &&
    current.version.scope === "relationship" &&
    current.version.ownerUserId === null &&
    current.version.subjectUserId === null &&
    current.version.relationshipId === current.item.relationshipId &&
    current.version.memoryClass === "relationship_support_pattern" &&
    current.version.sensitivity !== "restricted" &&
    current.version.purposes.includes("relationship_model_maintenance") &&
    current.version.purposes.includes("shared_support_adaptation") &&
    current.version.consumers.includes("relationship_model_compiler") &&
    current.version.consumers.includes(
      "shared_relationship_support_compiler",
    ) &&
    current.version.consumers.includes("relationship_support_advisor") &&
    current.version.providerExposure === "eligible" &&
    current.version.reviewAt !== null &&
    currentAt(current.version.reviewAt, currentTime) &&
    currentAt(current.version.expiresAt, currentTime)
  );
}

async function compileParticipantBundleUsing(
  options: Options,
  authority: SharedPersonalizationAuthorityCompilation,
  ownerUserId: string,
  currentTime: Date,
): Promise<
  | SupportEnvelopeSourceBundle
  | LivingMemorySupportEnvelopeSourceUnavailableReason
> {
  const target: SupportEnvelopeProjectionTarget = {
    kind: "personal_model",
    ownerUserId,
    relationshipId: null,
  };
  const projection = await loadSupportEnvelopeProjectionUsing(options, target);
  if (typeof projection === "string") return projection;
  const currentItems = await loadCurrentSupportEnvelopeSourceItemsUsing(
    options,
    projection,
  );
  if (currentItems === "dependency_stale") return currentItems;
  const eligible = [...currentItems.values()].filter((current) =>
    participantEligible(current, ownerUserId, currentTime),
  );
  if (
    !(await reauthorizeSupportEnvelopeSourcesUsing(
      options,
      target,
      eligible,
      currentTime,
    ))
  ) {
    return "dependency_stale";
  }
  const bundle = buildLivingMemorySupportEnvelopeSourceBundle(
    "participant_support_input",
    ownerUserId,
    projection,
    eligible.map(sourceEntry),
  );
  return Object.freeze({
    ...bundle,
    inputDigest: hashLivingMemorySupportEnvelopeSource({
      authorityDigest: authority.authorityDigest,
      relationshipId: authority.relationshipId,
      bundleDigest: bundle.inputDigest,
    }),
  });
}

async function compileRelationshipBundleUsing(
  options: Options,
  authority: SharedPersonalizationAuthorityCompilation,
  currentTime: Date,
): Promise<
  | SupportEnvelopeSourceBundle
  | LivingMemorySupportEnvelopeSourceUnavailableReason
> {
  const target: SupportEnvelopeProjectionTarget = {
    kind: "relationship_model",
    ownerUserId: null,
    relationshipId: authority.relationshipId,
  };
  const projection = await loadSupportEnvelopeProjectionUsing(options, target);
  if (typeof projection === "string") return projection;
  const currentItems = await loadCurrentSupportEnvelopeSourceItemsUsing(
    options,
    projection,
  );
  if (currentItems === "dependency_stale") return currentItems;
  const candidates = [...currentItems.values()].filter((current) =>
    relationshipEligible(current, currentTime),
  );
  if (candidates.length > 0) {
    const resolutions = await options.database
      .select()
      .from(livingMemoryRelationshipResolutions)
      .where(
        and(
          eq(
            livingMemoryRelationshipResolutions.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(
            livingMemoryRelationshipResolutions.relationshipId,
            authority.relationshipId,
          ),
          inArray(
            livingMemoryRelationshipResolutions.itemId,
            candidates.map((candidate) => candidate.item.id),
          ),
        ),
      );
    const acceptedVersions = new Set(
      resolutions
        .filter((resolution) => resolution.outcome === "accepted")
        .map(
          (resolution) => `${resolution.itemId}:${resolution.resultingVersion}`,
        ),
    );
    if (
      candidates.some(
        (candidate) =>
          !acceptedVersions.has(
            `${candidate.item.id}:${candidate.item.currentVersion}`,
          ),
      )
    ) {
      return "dependency_stale";
    }
  }
  if (
    !(await reauthorizeSupportEnvelopeSourcesUsing(
      options,
      target,
      candidates,
      currentTime,
    ))
  ) {
    return "dependency_stale";
  }
  const bundle = buildLivingMemorySupportEnvelopeSourceBundle(
    "relationship_support_input",
    null,
    projection,
    candidates.map(sourceEntry),
  );
  return Object.freeze({
    ...bundle,
    inputDigest: hashLivingMemorySupportEnvelopeSource({
      authorityDigest: authority.authorityDigest,
      relationshipId: authority.relationshipId,
      bundleDigest: bundle.inputDigest,
    }),
  });
}

export async function compileLivingMemorySupportEnvelopeSourceSet(
  options: Options,
  relationshipId: string,
  currentTime: Date,
): Promise<LivingMemorySupportEnvelopeSourceResult> {
  const resolved = await options.authority.resolve(relationshipId);
  if (
    resolved.kind !== "available" ||
    resolved.compilation.relationshipId !== relationshipId
  ) {
    return unavailable("shared_personalization_unavailable");
  }
  const authority = resolved.compilation;
  const orderedParticipants = orderParticipants(authority.participants);
  const canonicalAuthority = Object.freeze({
    ...authority,
    participants: Object.freeze(
      orderedParticipants.map((participant) => Object.freeze(participant)),
    ) as SharedPersonalizationAuthorityCompilation["participants"],
  });
  const participantResults = await Promise.all(
    orderedParticipants.map((participant) =>
      compileParticipantBundleUsing(
        options,
        canonicalAuthority,
        participant.ownerUserId,
        currentTime,
      ),
    ),
  );
  const participantFailure = participantResults.find(
    (result): result is LivingMemorySupportEnvelopeSourceUnavailableReason =>
      typeof result === "string",
  );
  if (participantFailure) return unavailable(participantFailure);
  const relationshipBundle = await compileRelationshipBundleUsing(
    options,
    canonicalAuthority,
    currentTime,
  );
  if (typeof relationshipBundle === "string") {
    return unavailable(relationshipBundle);
  }
  const participantBundles = participantResults as [
    SupportEnvelopeSourceBundle,
    SupportEnvelopeSourceBundle,
  ];
  const revalidatedAuthority = await options.authority.resolve(relationshipId);
  if (
    revalidatedAuthority.kind !== "available" ||
    revalidatedAuthority.compilation.relationshipId !== relationshipId ||
    revalidatedAuthority.compilation.authorityDigest !==
      authority.authorityDigest
  ) {
    return unavailable("shared_personalization_unavailable");
  }
  const revalidatedProjections = await Promise.all([
    ...orderedParticipants.map((participant) =>
      loadSupportEnvelopeProjectionUsing(options, {
        kind: "personal_model",
        ownerUserId: participant.ownerUserId,
        relationshipId: null,
      }),
    ),
    loadSupportEnvelopeProjectionUsing(options, {
      kind: "relationship_model",
      ownerUserId: null,
      relationshipId,
    }),
  ]);
  const compiledProjectionIdentities = [
    ...participantBundles.map((bundle) => ({
      id: bundle.projectionId,
      version: bundle.projectionVersion,
      contentHash: bundle.projectionContentHash,
    })),
    {
      id: relationshipBundle.projectionId,
      version: relationshipBundle.projectionVersion,
      contentHash: relationshipBundle.projectionContentHash,
    },
  ];
  if (
    revalidatedProjections.some(
      (projection, index) =>
        typeof projection === "string" ||
        projection.id !== compiledProjectionIdentities[index]?.id ||
        projection.version !== compiledProjectionIdentities[index]?.version ||
        projection.contentHash !==
          compiledProjectionIdentities[index]?.contentHash,
    )
  ) {
    return unavailable("dependency_stale");
  }
  const generationSetDigest = hashLivingMemorySupportEnvelopeSource({
    policyVersion: livingMemorySupportEnvelopeSourcePolicyVersion,
    relationshipId,
    authorityDigest: canonicalAuthority.authorityDigest,
    participantInputDigests: participantBundles.map(
      (bundle) => bundle.inputDigest,
    ),
    relationshipInputDigest: relationshipBundle.inputDigest,
  });
  return {
    kind: "compiled",
    compilation: Object.freeze({
      policyVersion: livingMemorySupportEnvelopeSourcePolicyVersion,
      relationshipId,
      authority: canonicalAuthority,
      participantBundles: Object.freeze(
        participantBundles.map((bundle) => Object.freeze(bundle)),
      ) as LivingMemorySupportEnvelopeSourceCompilation["participantBundles"],
      relationshipBundle,
      generationSetDigest,
    }),
  };
}
