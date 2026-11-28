import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  livingMemoryPublicResponseRuns,
  relationshipParticipants,
} from "@/server/data/schema";
import { ApplicationError } from "@/shared/contracts/application-error";

import { requireLivingMemoryEnabled } from "./living-memory-command-support";
import { hashLivingMemoryContent } from "./living-memory-policy";
import type { LivingMemoryOwnerPrivateSidecarOrchestrationResult } from "./living-memory-owner-private-sidecar-orchestration-service";
import type { createLivingMemoryOwnerPrivateSidecarOrchestrationService } from "./living-memory-owner-private-sidecar-orchestration-service";
import type { createLivingMemoryPublicResponseRealizerOrchestrationService } from "./living-memory-public-response-realizer-orchestration-service";
import type { createLivingMemoryPublicResponseSemanticOrchestrationService } from "./living-memory-public-response-semantic-orchestration-service";

type SemanticService = Pick<
  ReturnType<
    typeof createLivingMemoryPublicResponseSemanticOrchestrationService
  >,
  "orchestrate"
>;

type RealizerService = Pick<
  ReturnType<
    typeof createLivingMemoryPublicResponseRealizerOrchestrationService
  >,
  "orchestrate"
>;

type PublicationService = Readonly<{
  publish(publicRunId: string): Promise<
    Readonly<{
      displayMessageId: string;
      roomVersion: number;
    }>
  >;
}>;

type SidecarService = Pick<
  ReturnType<typeof createLivingMemoryOwnerPrivateSidecarOrchestrationService>,
  "orchestrate"
>;

type Options = Readonly<{
  enabled: boolean;
  semantic: SemanticService;
  realizer: RealizerService;
  publication: PublicationService;
  sidecars: SidecarService;
  participants: Readonly<{
    resolve(publicRunId: string): Promise<readonly string[]>;
  }>;
}>;

type PublicManifest =
  | Readonly<{
      state: "published";
      displayMessageId: string;
      roomVersion: number;
    }>
  | Readonly<{
      state:
        | "semantic_in_progress"
        | "realizer_in_progress"
        | "terminal_failed"
        | "delivery_unknown"
        | "invalidated";
      displayMessageId: null;
      roomVersion: null;
    }>;

type SidecarManifest = Readonly<{
  ownerUserId: string;
  requested: boolean;
  state:
    | "unrequested"
    | "blocked_by_public"
    | "completed"
    | "in_progress"
    | "failed_before_dispatch"
    | "failed_after_dispatch"
    | "delivery_unknown";
  attemptId: string | null;
  candidateId: string | null;
  terminalReason: string | null;
}>;

export type LivingMemoryCompleteFakeManifest = Readonly<{
  contractVersion: "living_memory_complete_fake_manifest.v1";
  publicRunId: string;
  public: PublicManifest;
  sidecars: readonly SidecarManifest[];
  manifestDigest: string;
}>;

function normalizeParticipants(
  resolvedParticipantOwnerUserIds: readonly string[],
  requestedSidecarOwnerUserIds: readonly string[],
) {
  const participants = [...new Set(resolvedParticipantOwnerUserIds)].sort();
  const requested = [...new Set(requestedSidecarOwnerUserIds)].sort();
  if (
    participants.length !== 2 ||
    requested.length !== requestedSidecarOwnerUserIds.length ||
    requested.some((ownerUserId) => !participants.includes(ownerUserId))
  ) {
    throw new ApplicationError("invalid_request");
  }
  return { participants, requested: new Set(requested) };
}

function sidecarManifest(
  ownerUserId: string,
  result: LivingMemoryOwnerPrivateSidecarOrchestrationResult,
): SidecarManifest {
  if (result.kind === "completed") {
    return Object.freeze({
      ownerUserId,
      requested: true,
      state: "completed",
      attemptId: result.attemptId,
      candidateId: result.candidateId,
      terminalReason: null,
    });
  }
  if (result.kind === "in_progress") {
    return Object.freeze({
      ownerUserId,
      requested: true,
      state: "in_progress",
      attemptId: result.attemptId,
      candidateId: null,
      terminalReason: null,
    });
  }
  return Object.freeze({
    ownerUserId,
    requested: true,
    state: result.state,
    attemptId: result.attemptId,
    candidateId: null,
    terminalReason: result.reason,
  });
}

function manifest(
  publicRunId: string,
  publicState: PublicManifest,
  sidecars: readonly SidecarManifest[],
): LivingMemoryCompleteFakeManifest {
  const body = {
    contractVersion: "living_memory_complete_fake_manifest.v1" as const,
    publicRunId,
    public: publicState,
    sidecars,
  };
  return Object.freeze({
    ...body,
    manifestDigest: hashLivingMemoryContent(body),
  });
}

function blockedSidecars(
  participants: readonly string[],
  requested: ReadonlySet<string>,
) {
  return Object.freeze(
    participants.map((ownerUserId) =>
      Object.freeze({
        ownerUserId,
        requested: requested.has(ownerUserId),
        state: requested.has(ownerUserId)
          ? ("blocked_by_public" as const)
          : ("unrequested" as const),
        attemptId: null,
        candidateId: null,
        terminalReason: null,
      }),
    ),
  );
}

export function createLivingMemoryCompleteFakeOrchestrationService(
  options: Options,
) {
  async function orchestrate(
    input: Readonly<{
      publicRunId: string;
      requestedSidecarOwnerUserIds: readonly string[];
    }>,
  ): Promise<LivingMemoryCompleteFakeManifest> {
    requireLivingMemoryEnabled(options.enabled);
    const participantOwnerUserIds = await options.participants.resolve(
      input.publicRunId,
    );
    const owners = normalizeParticipants(
      participantOwnerUserIds,
      input.requestedSidecarOwnerUserIds,
    );

    const semantic = await options.semantic.orchestrate(input.publicRunId);
    if (semantic.kind !== "semantic_plan_complete") {
      const state =
        semantic.kind === "in_progress"
          ? ("semantic_in_progress" as const)
          : semantic.state;
      return manifest(
        input.publicRunId,
        Object.freeze({ state, displayMessageId: null, roomVersion: null }),
        blockedSidecars(owners.participants, owners.requested),
      );
    }

    const realized = await options.realizer.orchestrate(input.publicRunId);
    if (realized.kind !== "candidate_complete_unpublished") {
      const state =
        realized.kind === "in_progress"
          ? ("realizer_in_progress" as const)
          : realized.state;
      return manifest(
        input.publicRunId,
        Object.freeze({ state, displayMessageId: null, roomVersion: null }),
        blockedSidecars(owners.participants, owners.requested),
      );
    }

    const published = await options.publication.publish(input.publicRunId);
    const results = await Promise.all(
      owners.participants.map(async (ownerUserId) => {
        if (!owners.requested.has(ownerUserId)) {
          return Object.freeze({
            ownerUserId,
            requested: false,
            state: "unrequested" as const,
            attemptId: null,
            candidateId: null,
            terminalReason: null,
          });
        }
        const result = await options.sidecars.orchestrate(
          ownerUserId,
          input.publicRunId,
        );
        return sidecarManifest(ownerUserId, result);
      }),
    );
    return manifest(
      input.publicRunId,
      Object.freeze({
        state: "published",
        displayMessageId: published.displayMessageId,
        roomVersion: published.roomVersion,
      }),
      Object.freeze(results),
    );
  }

  return Object.freeze({ orchestrate });
}

export function createLivingMemoryCompleteFakeParticipantResolver(options: {
  database: EmorapyDatabase;
  fixtureNamespace: string;
}) {
  async function resolve(publicRunId: string) {
    const rows = await options.database
      .select({ ownerUserId: relationshipParticipants.userId })
      .from(livingMemoryPublicResponseRuns)
      .innerJoin(
        relationshipParticipants,
        and(
          eq(
            relationshipParticipants.relationshipId,
            livingMemoryPublicResponseRuns.relationshipId,
          ),
          eq(
            relationshipParticipants.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      )
      .where(
        and(
          eq(livingMemoryPublicResponseRuns.id, publicRunId),
          eq(
            livingMemoryPublicResponseRuns.fixtureNamespace,
            options.fixtureNamespace,
          ),
        ),
      );
    const participants = [
      ...new Set(rows.map((row) => row.ownerUserId)),
    ].sort();
    if (participants.length !== 2 || participants.length !== rows.length) {
      throw new ApplicationError("not_found");
    }
    return Object.freeze(participants);
  }

  return Object.freeze({ resolve });
}
