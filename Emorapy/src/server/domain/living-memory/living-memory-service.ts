import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { relationshipParticipants } from "@/server/data/schema";
import {
  livingMemoryKernelRevision,
  type LivingMemoryActorReadModel,
} from "@/shared/contracts/living-memory";

import { createLivingMemoryAuthorityService } from "./living-memory-authority-service";
import { createLivingMemoryDirectCommandService } from "./living-memory-direct-command-service";
import { createLivingMemoryItemService } from "./living-memory-item-service";
import { createLivingMemoryOwnerReviewService } from "./living-memory-owner-review-service";
import {
  loadLegacyPersonalMemoryEntriesUsing,
  loadLegacyRelationshipMemoryEntriesUsing,
} from "./living-memory-legacy-adapter";
import { createLivingMemoryProjectionService } from "./living-memory-projection-service";
import { createLivingMemoryRelationshipDecisionService } from "./living-memory-relationship-decision-service";
import { createLivingMemorySharedCadenceClaimService } from "./living-memory-shared-cadence-claim-service";
import { createLivingMemorySharedCadenceService } from "./living-memory-shared-cadence-service";
import { createLivingMemorySharedLearningService } from "./living-memory-shared-learning-service";

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  enabled: boolean;
  now?: () => Date;
  createId?: () => string;
}>;

export function createLivingMemoryService(options: Options) {
  const authority = createLivingMemoryAuthorityService(options);
  const items = createLivingMemoryItemService(options);
  const direct = createLivingMemoryDirectCommandService({ ...options, items });
  const ownerReview = createLivingMemoryOwnerReviewService({
    ...options,
    items,
  });
  const relationshipDecisions = createLivingMemoryRelationshipDecisionService({
    ...options,
    items,
  });
  const sharedLearning = createLivingMemorySharedLearningService({
    ...options,
    items,
  });
  const sharedCadence = createLivingMemorySharedCadenceService(options);
  const sharedCadenceClaims =
    createLivingMemorySharedCadenceClaimService(options);
  const projections = createLivingMemoryProjectionService(options);
  const now = options.now ?? (() => new Date());

  async function readActor(
    actorUserId: string,
  ): Promise<LivingMemoryActorReadModel> {
    if (!options.enabled) {
      return {
        kernelRevision: livingMemoryKernelRevision,
        authority: null,
        items: [],
        personalProjection: null,
        relationshipProjections: [],
        legacyEntries: [],
        featureState: "disabled",
      };
    }
    const [actorAuthority, actorItems, actorProjections, personalLegacy] =
      await Promise.all([
        authority.read(actorUserId),
        items.list(actorUserId),
        projections.listForActor(actorUserId),
        loadLegacyPersonalMemoryEntriesUsing(
          options.database,
          options.fixtureNamespace,
          actorUserId,
        ),
      ]);
    const memberships = await options.database
      .select({ relationshipId: relationshipParticipants.relationshipId })
      .from(relationshipParticipants)
      .where(
        and(
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
          eq(relationshipParticipants.userId, actorUserId),
        ),
      );
    const relationshipLegacy = (
      await Promise.all(
        memberships.map((membership) =>
          loadLegacyRelationshipMemoryEntriesUsing(
            options.database,
            options.fixtureNamespace,
            membership.relationshipId,
            now(),
          ),
        ),
      )
    ).flat();
    return {
      kernelRevision: livingMemoryKernelRevision,
      authority: actorAuthority,
      items: actorItems,
      personalProjection:
        actorProjections.find(
          (projection) => projection.snapshot.kind === "personal_model",
        ) ?? null,
      relationshipProjections: actorProjections.filter(
        (projection) => projection.snapshot.kind === "relationship_model",
      ),
      legacyEntries: [...personalLegacy, ...relationshipLegacy],
      featureState: "enabled",
    };
  }

  return {
    authority,
    direct,
    items,
    ownerReview,
    relationshipDecisions,
    sharedCadence,
    sharedCadenceClaims,
    sharedLearning,
    projections,
    readActor,
  };
}
