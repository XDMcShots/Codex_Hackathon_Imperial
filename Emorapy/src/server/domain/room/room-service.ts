import { createHash, randomUUID } from "node:crypto";

import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";

import {
  modelTaskRegistry,
  resolveModelTaskConfiguration,
} from "@/server/ai/contracts/task-registry";
import {
  getSharedAiSourceTimeEnvironment,
  type SharedAiSourceTimeEnvironment,
} from "@/server/config/shared-ai-source-time-environment";
import {
  disabledSharedExactLongHistoryEnvironment,
  type SharedExactLongHistoryEnvironment,
} from "@/server/config/shared-exact-long-history-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import { readAgreementUsing } from "@/server/domain/room/agreement-read-model";
import {
  agreementDraftRequestFingerprint,
  readAgreementDraftAdmissionUsing,
} from "@/server/domain/room/agreement-draft-admission";
import { readActivityUsing } from "@/server/domain/room/activity-read-model";
import { readCurrentActivityAgreementSourceUsing } from "@/server/domain/room/activity-source-policy";
import {
  aiInterventions,
  caseParticipantReadiness,
  caseParticipants,
  decisionCoreManifestItems,
  decisionCoreManifests,
  operationReceipts,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  repairCases,
  roomCharterDecisions,
  roomCharterVersions,
  roomDomainEvents,
  roomMessageExactContextDependencies,
  roomMessages,
  users,
} from "@/server/data/schema";
import { readReadinessUsing } from "@/server/domain/case/case-readiness-service";
import type { SharedRelationshipContextShadowRuntimeMode } from "@/server/domain/living-memory/living-memory-shared-context-shadow-runtime";
import { isPostgresUniqueViolation } from "@/server/domain/relationship/relationship-contracts";
import { lockRelationshipAuthorityForCaseUsing } from "@/server/domain/relationship/relationship-authority-lock";
import { loadRoomAuthoritySnapshotUsing } from "@/server/domain/room/room-authority-snapshot";
import { encodeRoomEventCursor } from "@/server/domain/room/room-event-cursor";
import {
  projectDirectMentionRequestStatus,
  projectSharedRuntimeRequestReadModel,
} from "@/server/domain/room/shared-runtime-request-read-model";
import {
  compileDirectMentionConversationCore,
  compileAgreementDecisionCore,
  compileGuideInterventionDecisionCore,
} from "@/server/domain/room/decision-core-compiler";
import { hasDirectEmorapyMention } from "@/server/domain/room/direct-mention-policy";
import { buildSelectedMessageGuideCandidate } from "@/server/domain/room/guide-trigger-policy";
import {
  canonicalizeCharterProposal,
  charterPolicyVersion,
  charterTriggerCatalog,
  compareCharterPermissions,
} from "@/server/domain/room/room-charter-policy";
import { compileRoomTrustLedger } from "@/server/domain/room/room-trust-ledger";
import {
  hasCompatibleRoomParticipation,
  resolveRoomCapabilities,
  type CapabilityDecision,
} from "@/server/domain/room/room-capability-resolver";
import {
  decodeRoomMessageCursor,
  encodeRoomMessageCursor,
} from "@/server/domain/room/room-message-cursor";
import {
  readCurrentSharedFrameUsing,
  readExactInterventionFrameCandidates,
} from "@/server/domain/room/shared-frame-read-model";
import {
  deriveRoomMessageSourceTime,
  isSharedAiSourceTimeSelectionEnabledUsing,
  readEligibleRoomMessageUsing,
  recordSharedAiSourceTimeReceiptUsing,
  selectEligibleConversationMessagesUsing,
  sharedAiSourceTimeSourceSetDigest,
} from "@/server/domain/room/shared-ai-source-time-authority";
import { readDisplayedInterventionUsing } from "@/server/domain/room/shared-intervention-read-model";
import {
  prepareSharedExactLongHistoryRuntimeUsing,
  type SharedExactLongHistoryPreparationSelector,
} from "@/server/domain/room/shared-exact-long-history-runtime";
import { readPerspectiveExchangeUsing } from "@/server/domain/room/perspective-exchange-read-model";
import { readExactContextLinksUsing } from "@/server/domain/room/shared-long-history-dependency-read-model";
import {
  ensureSharedRuntimeHistoryHeadUsing,
  sharedRuntimeHistoryPolicyRevision,
} from "@/server/domain/room/shared-runtime-history-policy-store";
import { createSharedRuntimeAdmissionUsing } from "@/server/domain/room/shared-runtime-admission-store";
import {
  readSharedRuntimeRoomLaneUsing,
  type SharedRuntimeRoomAdmissionContext,
} from "@/server/domain/room/shared-runtime-room-admission";
import { readRepairPlanSurfaceUsing } from "@/server/domain/room/repair-plan-read-model";
import {
  hasBilateralCurrentSharedClaimsUsing,
  readLatestSharedSourceChangeUsing,
} from "@/server/domain/room/shared-source-read-model";
import {
  roomActivationRequestSchema,
  roomCharterDecisionRequestSchema,
  roomCharterProposalRequestSchema,
  roomMessageRequestSchema,
} from "@/server/domain/room/room-request-schemas";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  RoomAiOperationAvailabilityReadModel,
  RoomCharterReadModel,
  RoomAiRequestStatusReadModel,
  DirectMentionRequestStatus,
  RoomMessageReadModel,
  RoomParticipantReadModel,
  RoomReadModel,
  RoomSupportArea,
} from "@/shared/contracts/room";
import {
  createSharedModelExecutionReadinessResolver,
  type SharedModelExecutionReadiness,
  type SharedModelExecutionReadinessResolver,
} from "@/server/runtime/shared-model-execution-readiness";
import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";

type RoomTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
export type RoomDatabase = EmorapyDatabase | RoomTransaction;

const invocationInterventions = alias(
  aiInterventions,
  "room_invocation_interventions",
);

function guideRequestStatus(status: string | null): DirectMentionRequestStatus {
  switch (status) {
    case "pending":
      return "pending";
    case "withheld":
      return "withheld";
    case "displayed":
      return "published";
    default:
      return "unavailable";
  }
}

type Options = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  cursorSecret: string;
  now?: () => Date;
  createId?: () => string;
  sourceTimeEnvironment?: SharedAiSourceTimeEnvironment;
  sharedExactLongHistoryEnvironment?: SharedExactLongHistoryEnvironment;
  sharedExactLongHistoryModelProvider?: ModelProcessingProvider;
  sharedLongHistoryExactSelector?: SharedExactLongHistoryPreparationSelector;
  sharedLongHistoryCharterReader?: (
    database: RoomDatabase,
    input: Readonly<{
      fixtureNamespace: string;
      actorUserId: string;
      caseId: string;
      now: Date;
    }>,
  ) => Promise<Readonly<{
    authorityState: string;
    status: string;
  }> | null>;
  sharedModelExecutionReadiness?: SharedModelExecutionReadinessResolver;
  sharedRelationshipContextShadowMode?: SharedRelationshipContextShadowRuntimeMode;
  sharedRuntimeHistoryPolicy?: typeof sharedRuntimeHistoryPolicyRevision;
  sharedRuntimeAdmission?: SharedRuntimeAdmissionConfiguration;
  sharedRuntimeRoomAdmissionContext?: SharedRuntimeRoomAdmissionContext;
}>;

const sharedRuntimeAdmissionConfigurationSchema = z
  .object({
    runtimeRevision: z.string().trim().min(1),
    policyRevision: z.string().trim().min(1),
  })
  .strict();

type SharedRuntimeAdmissionConfiguration = z.infer<
  typeof sharedRuntimeAdmissionConfigurationSchema
>;

const executionUnavailable = {
  state: "not_available",
  reason: "execution_path_unavailable",
} as const satisfies RoomAiOperationAvailabilityReadModel;

function projectAiOperationAvailability(
  authority: CapabilityDecision,
  readiness: SharedModelExecutionReadiness,
  contextEligible = true,
): RoomAiOperationAvailabilityReadModel {
  if (!authority.allowed) {
    return { state: "not_authorized", reason: "room_rules" };
  }
  if (!contextEligible) {
    return { state: "not_authorized", reason: "context_required" };
  }
  return readiness.ready
    ? { state: "available", reason: null }
    : executionUnavailable;
}

function sharedModelExecutionReadinessResolverFor(options: Options) {
  return (
    options.sharedModelExecutionReadiness ??
    createSharedModelExecutionReadinessResolver({
      provider: options.sharedExactLongHistoryModelProvider ?? "fake",
      sourceTimeEnvironment:
        options.sourceTimeEnvironment ?? getSharedAiSourceTimeEnvironment(),
      fixtureNamespace: options.fixtureNamespace,
      database: options.database,
    })
  );
}

const activationInputSchema = roomActivationRequestSchema.extend({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
});
const messageInputSchema = roomMessageRequestSchema.extend({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
});
const charterProposalInputSchema = roomCharterProposalRequestSchema.extend({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
});
const charterDecisionInputSchema = roomCharterDecisionRequestSchema.extend({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
});

type Receipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

const activationCommand = "room.activate";
const messageCommand = "room_message.send";
const charterProposalCommand = "room_charter.propose";
const charterDecisionCommand = "room_charter.decide";
const pageSize = 50;
const listenBoundary =
  "Just the two of you: Emorapy does not reply in this Room. Both of you must agree before that changes.";
const mentionBoundary =
  "Emorapy on request: Emorapy replies only when one of you writes @Emorapy. A shared summary is optional and needs its own request.";
const guideBoundary =
  "Emorapy can help guide: Emorapy replies when one of you writes @Emorapy, and either of you can ask it to clarify one selected message. Ordinary messages are never checked.";
const continuousGuideBoundary =
  "A reply starts with an @Emorapy request or a selected-message clarification.";

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function messageRequestFingerprint(
  caseId: string,
  input: z.output<typeof messageInputSchema>,
) {
  return fingerprint({
    caseId,
    ...input,
    requestKind: input.requestKind ?? undefined,
    idempotencyKey: undefined,
  });
}

type RoomIdentifier =
  | Readonly<{ kind: "case"; id: string }>
  | Readonly<{ kind: "room"; id: string }>;

function roomCapabilityError(decision: CapabilityDecision): ApplicationError {
  if (decision.allowed) return new ApplicationError("internal_failure");
  switch (decision.reason) {
    case "access_ended":
      return new ApplicationError("relationship_unlinked");
    case "safety_hold":
      return new ApplicationError("safety_hold");
    case "relationship_paused":
    case "room_paused":
      return new ApplicationError("relationship_paused");
    case "case_closed":
      return new ApplicationError("case_closed");
    case "awaiting_participant":
      return new ApplicationError("not_found");
    case "human_only":
    case "mode_not_authorized":
    case "charter_pending":
      return new ApplicationError("charter_required");
  }
}

function visibleRoomStatus(status: string): RoomReadModel["status"] {
  if (
    status === "room_active" ||
    status === "paused" ||
    status === "withdrawn" ||
    status === "closed"
  ) {
    return status;
  }
  throw new ApplicationError("internal_failure");
}

function visibleReadOnlyReason(
  decision: CapabilityDecision,
): RoomReadModel["readOnlyReason"] {
  if (decision.allowed) return null;
  if (
    decision.reason === "relationship_paused" ||
    decision.reason === "room_paused" ||
    decision.reason === "case_closed"
  ) {
    return decision.reason;
  }
  throw new ApplicationError("internal_failure");
}

async function loadRoomContextUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  identifier: RoomIdentifier,
) {
  const [room] = await database
    .select({
      roomId: relationshipRooms.id,
      eventSequence: relationshipRooms.eventSequence,
      caseId: repairCases.id,
      neutralTopic: repairCases.neutralTopic,
      roomVersion: repairCases.version,
      status: repairCases.status,
      privateTitle: repairCases.privateTitle,
      incidentPromptPrivate: repairCases.incidentPromptPrivate,
      desiredOutcomePrivate: repairCases.desiredOutcomePrivate,
      relationshipId: repairCases.relationshipId,
    })
    .from(repairCases)
    .innerJoin(
      relationshipRooms,
      and(
        eq(relationshipRooms.caseId, repairCases.id),
        eq(relationshipRooms.relationshipId, repairCases.relationshipId),
        eq(relationshipRooms.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      caseParticipants,
      and(
        eq(caseParticipants.caseId, repairCases.id),
        eq(caseParticipants.userId, actorUserId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, repairCases.relationshipId),
        eq(relationships.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, repairCases.relationshipId),
        eq(relationshipParticipants.userId, actorUserId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        identifier.kind === "case"
          ? eq(repairCases.id, identifier.id)
          : eq(relationshipRooms.id, identifier.id),
        eq(repairCases.fixtureNamespace, fixtureNamespace),
      ),
    )
    .limit(1);
  if (!room) throw new ApplicationError("not_found");

  const authority = await loadRoomAuthoritySnapshotUsing(
    database,
    fixtureNamespace,
    actorUserId,
    room.roomId,
  );
  if (!authority) throw new ApplicationError("not_found");
  const capabilities = resolveRoomCapabilities(authority);
  const participants = await database
    .select({
      id: users.id,
      displayName: users.displayName,
      avatarKey: users.avatarKey,
      caseParticipantStatus: caseParticipants.status,
      relationshipAccessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(caseParticipants)
    .innerJoin(
      users,
      and(
        eq(users.id, caseParticipants.userId),
        eq(users.fixtureNamespace, fixtureNamespace),
      ),
    )
    .innerJoin(
      relationshipParticipants,
      and(
        eq(relationshipParticipants.relationshipId, room.relationshipId),
        eq(relationshipParticipants.userId, caseParticipants.userId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(caseParticipants.caseId, room.caseId),
        eq(caseParticipants.fixtureNamespace, fixtureNamespace),
      ),
    );
  const progressiveRoom =
    room.privateTitle === null &&
    room.incidentPromptPrivate === null &&
    room.desiredOutcomePrivate === null;

  return { ...room, participants, progressiveRoom, capabilities };
}

export async function authorizeRoomUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
) {
  return authorizeActiveRoomIdentifierUsing(
    database,
    fixtureNamespace,
    actorUserId,
    { kind: "case", id: caseId },
  );
}

export async function authorizeRoomByIdUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  roomId: string,
) {
  return authorizeActiveRoomIdentifierUsing(
    database,
    fixtureNamespace,
    actorUserId,
    { kind: "room", id: roomId },
  );
}

export async function authorizeRoomCapabilityReductionUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
) {
  return authorizeRoomCapabilityReductionIdentifierUsing(
    database,
    fixtureNamespace,
    actorUserId,
    { kind: "case", id: caseId },
  );
}

export async function authorizeRoomCapabilityReductionByIdUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  roomId: string,
) {
  return authorizeRoomCapabilityReductionIdentifierUsing(
    database,
    fixtureNamespace,
    actorUserId,
    { kind: "room", id: roomId },
  );
}

async function authorizeRoomCapabilityReductionIdentifierUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  identifier: RoomIdentifier,
) {
  const room = await loadRoomContextUsing(
    database,
    fixtureNamespace,
    actorUserId,
    identifier,
  );
  if (!room.capabilities.reduceCapability.allowed) {
    throw roomCapabilityError(room.capabilities.reduceCapability);
  }
  const actorParticipant = room.participants.find(
    (participant) => participant.id === actorUserId,
  );
  if (
    !actorParticipant ||
    actorParticipant.relationshipAccessEndedAt !== null
  ) {
    throw new ApplicationError("relationship_unlinked");
  }
  return room;
}

async function authorizeActiveRoomIdentifierUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  identifier: RoomIdentifier,
) {
  const room = await loadRoomContextUsing(
    database,
    fixtureNamespace,
    actorUserId,
    identifier,
  );
  if (!room.capabilities.writeHumanMessage.allowed) {
    throw roomCapabilityError(room.capabilities.writeHumanMessage);
  }
  if (
    room.participants.length !== 2 ||
    room.participants.some(
      (participant) =>
        !hasCompatibleRoomParticipation(
          room.progressiveRoom,
          participant.caseParticipantStatus,
        ) || participant.relationshipAccessEndedAt !== null,
    )
  ) {
    throw new ApplicationError("relationship_unlinked");
  }
  return room;
}

async function authorizeRoomHistoryUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  identifier: RoomIdentifier,
) {
  const room = await loadRoomContextUsing(
    database,
    fixtureNamespace,
    actorUserId,
    identifier,
  );
  if (room.capabilities.history.visibility === "restricted") {
    throw new ApplicationError("safety_hold");
  }
  if (room.capabilities.history.visibility === "none") {
    throw roomCapabilityError({
      allowed: false,
      reason: room.capabilities.history.reason ?? "awaiting_participant",
    });
  }
  return room;
}

export async function authorizeRoomHistoryForCaseUsing(
  database: RoomDatabase,
  fixtureNamespace: string,
  actorUserId: string,
  caseId: string,
) {
  return authorizeRoomHistoryUsing(database, fixtureNamespace, actorUserId, {
    kind: "case",
    id: caseId,
  });
}

async function readRoomIdentifierUsing(
  database: RoomDatabase,
  options: Options,
  actorUserId: string,
  identifier: RoomIdentifier,
  cursor?: string,
): Promise<RoomReadModel> {
  const room = await authorizeRoomHistoryUsing(
    database,
    options.fixtureNamespace,
    actorUserId,
    identifier,
  );
  const sourceTimeEnvironment =
    options.sourceTimeEnvironment ?? getSharedAiSourceTimeEnvironment();
  const sharedRuntimeRoomAdmissionContext =
    options.sharedRuntimeRoomAdmissionContext ?? null;
  const sharedRuntimeRoomLane = sharedRuntimeRoomAdmissionContext
    ? await readSharedRuntimeRoomLaneUsing(database, {
        context: sharedRuntimeRoomAdmissionContext,
        fixtureNamespace: options.fixtureNamespace,
        room: {
          roomId: room.roomId,
          caseId: room.caseId,
          relationshipId: room.relationshipId,
        },
        sourceTimeEnvironment,
        evaluateNativeAdmission: room.capabilities.invokeMention.allowed,
      })
    : null;
  const sharedHistoryEnabled =
    sharedRuntimeRoomLane?.sharedHistoryEnabled === true;
  const caseId = room.caseId;
  const charterRows = await database
    .select({
      id: roomCharterVersions.id,
      version: roomCharterVersions.version,
      policyVersion: roomCharterVersions.policyVersion,
      mode: roomCharterVersions.mode,
      triggerSet: roomCharterVersions.triggerSet,
      status: roomCharterVersions.status,
      resolutionKind: roomCharterVersions.resolutionKind,
      proposerUserId: roomCharterVersions.proposerUserId,
      proposerDisplayName: users.displayName,
      createdAt: roomCharterVersions.createdAt,
    })
    .from(roomCharterVersions)
    .innerJoin(
      users,
      and(
        eq(users.id, roomCharterVersions.proposerUserId),
        eq(users.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .where(
      and(
        eq(roomCharterVersions.caseId, caseId),
        eq(roomCharterVersions.fixtureNamespace, options.fixtureNamespace),
        or(
          eq(roomCharterVersions.status, "effective"),
          eq(roomCharterVersions.status, "pending"),
        ),
      ),
    );
  const effectiveCharter = charterRows.find(
    (charter) => charter.status === "effective",
  );
  const pendingCharter = charterRows.find(
    (charter) => charter.status === "pending",
  );
  if (!effectiveCharter || charterRows.length > (pendingCharter ? 2 : 1)) {
    throw new ApplicationError("internal_failure");
  }
  const relevantVersionIds = new Set(charterRows.map((charter) => charter.id));
  const decisionRows = (
    await database
      .select({
        charterVersionId: roomCharterDecisions.charterVersionId,
        participantUserId: roomCharterDecisions.participantUserId,
        participantDisplayName: users.displayName,
        decision: roomCharterDecisions.decision,
        createdAt: roomCharterDecisions.createdAt,
      })
      .from(roomCharterDecisions)
      .innerJoin(
        users,
        and(
          eq(users.id, roomCharterDecisions.participantUserId),
          eq(users.fixtureNamespace, options.fixtureNamespace),
        ),
      )
      .where(
        and(
          eq(roomCharterDecisions.caseId, caseId),
          eq(roomCharterDecisions.fixtureNamespace, options.fixtureNamespace),
        ),
      )
  ).filter((decision) => relevantVersionIds.has(decision.charterVersionId));

  function toCharterReadModel(
    charter: (typeof charterRows)[number],
  ): RoomCharterReadModel {
    if (charter.policyVersion !== charterPolicyVersion) {
      throw new ApplicationError("internal_failure");
    }
    let canonical;
    try {
      canonical = canonicalizeCharterProposal({
        mode: charter.mode,
        triggerIds: charter.triggerSet,
      });
    } catch (error) {
      throw new ApplicationError("internal_failure", { cause: error });
    }
    if (
      charter.status === "pending" &&
      charter.resolutionKind !== "pending_bilateral"
    ) {
      throw new ApplicationError("internal_failure");
    }
    if (
      charter.status === "effective" &&
      !["default", "bilateral_approval", "unilateral_reduction"].includes(
        charter.resolutionKind,
      )
    ) {
      throw new ApplicationError("internal_failure");
    }
    return {
      version: charter.version,
      policyVersion: charterPolicyVersion,
      mode: canonical.mode,
      triggers: canonical.triggerIds.map((id) => ({
        id,
        description: charterTriggerCatalog[id],
      })),
      status: charter.status as "effective" | "pending",
      resolutionKind:
        charter.resolutionKind as RoomCharterReadModel["resolutionKind"],
      proposerUserId: charter.proposerUserId,
      proposerDisplayName: charter.proposerDisplayName,
      decisions: decisionRows
        .filter((decision) => decision.charterVersionId === charter.id)
        .map((decision) => ({
          participantUserId: decision.participantUserId,
          participantDisplayName: decision.participantDisplayName,
          decision: decision.decision,
          decidedAt: decision.createdAt.toISOString(),
        }))
        .sort((left, right) =>
          left.participantUserId.localeCompare(right.participantUserId),
        ),
      ordinaryAiOutputEnabled: false,
      outputAvailability:
        canonical.mode === "listen"
          ? "unavailable_until_shared_ai"
          : "shared_frame_only",
      boundary:
        canonical.mode === "listen"
          ? listenBoundary
          : canonical.mode === "mention"
            ? mentionBoundary
            : guideBoundary,
      createdAt: charter.createdAt.toISOString(),
    };
  }
  const baseCharterReadModel = toCharterReadModel(effectiveCharter);
  const pendingCharterReadModel = pendingCharter
    ? toCharterReadModel(pendingCharter)
    : null;
  const cursorPosition = cursor
    ? decodeRoomMessageCursor(
        options.cursorSecret,
        actorUserId,
        room.roomId,
        cursor,
      )
    : null;
  const readTime = options.now?.() ?? new Date();
  const unavailableSupport: RoomSupportArea[] = [];
  async function readOptionalSupport<T>(
    area: RoomSupportArea,
    read: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        error.code !== "internal_failure"
      ) {
        throw error;
      }
      if (!unavailableSupport.includes(area)) unavailableSupport.push(area);
      return null;
    }
  }
  const sharedFrame = await readOptionalSupport("shared_frame", () =>
    readCurrentSharedFrameUsing(
      database,
      options.fixtureNamespace,
      caseId,
      readTime,
    ),
  );
  const latestSourceChange = await readOptionalSupport(
    "shared_source_history",
    () =>
      readLatestSharedSourceChangeUsing(
        database,
        options.fixtureNamespace,
        caseId,
      ),
  );
  const perspectiveExchange = await readOptionalSupport(
    "perspective_exchange",
    () =>
      readPerspectiveExchangeUsing(
        database,
        options.fixtureNamespace,
        actorUserId,
        caseId,
      ),
  );
  const agreement = await readOptionalSupport("agreement", () =>
    readAgreementUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
      readTime,
    ),
  );
  const activity = await readOptionalSupport("activity", () =>
    readActivityUsing(database, options.fixtureNamespace, actorUserId, caseId),
  );
  const activityAgreementSource =
    activity || unavailableSupport.includes("activity")
      ? null
      : await readOptionalSupport("activity", () =>
          readCurrentActivityAgreementSourceUsing(
            database,
            options.fixtureNamespace,
            caseId,
          ),
        );
  const charterReadModel: RoomCharterReadModel = {
    ...baseCharterReadModel,
    ...(sharedFrame && baseCharterReadModel.mode !== "listen"
      ? {
          outputAvailability:
            baseCharterReadModel.mode === "guide" &&
            baseCharterReadModel.triggers.some(
              (trigger) => trigger.id === "clarify_fact_perspective_boundary",
            )
              ? ("shared_frame_direct_mention_and_guide" as const)
              : ("shared_frame_and_direct_mention" as const),
        }
      : {}),
    ...(sharedHistoryEnabled && baseCharterReadModel.mode === "guide"
      ? { boundary: continuousGuideBoundary }
      : {}),
  };
  const resolveSharedModelExecutionReadiness =
    sharedModelExecutionReadinessResolverFor(options);
  const unavailableReadiness = {
    ready: false,
    reason: "database_authority_unavailable",
  } as const;
  const directMentionReadiness = !room.capabilities.invokeMention.allowed
    ? unavailableReadiness
    : sharedRuntimeRoomLane?.blockNewLegacyDirectMention
      ? sharedRuntimeRoomLane.canAdmitNativeDirectMention
        ? { ready: true as const }
        : unavailableReadiness
      : await resolveSharedModelExecutionReadiness("AI-SHR-CONVERSE-001", {
          roomId: room.roomId,
          caseId: room.caseId,
        });
  const guideInterventionReadiness = room.capabilities.requestGuideClarification
    .allowed
    ? await resolveSharedModelExecutionReadiness("AI-SHR-INTERVENE-001")
    : unavailableReadiness;
  const directConversationAvailability = projectAiOperationAvailability(
    room.capabilities.invokeMention,
    directMentionReadiness,
  );
  let agreementDraftAvailability: NonNullable<
    RoomReadModel["aiOperations"]["agreementDraft"]
  > = {
    state: "not_available",
    recoveryDisposition: "none",
  };
  const guideRoomContextEligible = Boolean(
    !pendingCharterReadModel &&
    sharedFrame &&
    charterReadModel.mode === "guide" &&
    charterReadModel.triggers.some(
      (trigger) => trigger.id === "clarify_fact_perspective_boundary",
    ),
  );
  const rows = await database
    .select({
      id: roomMessages.id,
      authorType: roomMessages.authorType,
      authorUserId: roomMessages.authorUserId,
      authorDisplayName: users.displayName,
      authorAvatarKey: users.avatarKey,
      messageType: roomMessages.messageType,
      text: roomMessages.displayContent,
      status: roomMessages.status,
      version: roomMessages.version,
      roomVersion: roomMessages.roomVersion,
      messageSequence: roomMessages.messageSequence,
      createdAt: roomMessages.createdAt,
      interventionId: aiInterventions.id,
      invocationTaskId: invocationInterventions.taskId,
      invocationExecutionKind: invocationInterventions.executionKind,
      invocationStatus: invocationInterventions.status,
      invocationFailureKind: invocationInterventions.failureKind,
      invocationStartedAt: invocationInterventions.startedAt,
      invocationClaimRuntime: invocationInterventions.directMentionClaimRuntime,
      invocationActorUserId: invocationInterventions.actorUserId,
      facilitatorRequested: roomMessages.facilitatorRequested,
    })
    .from(roomMessages)
    .leftJoin(
      users,
      and(
        eq(users.id, roomMessages.authorUserId),
        eq(users.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .leftJoin(
      aiInterventions,
      and(
        eq(aiInterventions.displayMessageId, roomMessages.id),
        eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .leftJoin(
      invocationInterventions,
      and(
        eq(invocationInterventions.directMentionMessageId, roomMessages.id),
        eq(invocationInterventions.fixtureNamespace, options.fixtureNamespace),
        eq(invocationInterventions.caseId, room.caseId),
      ),
    )
    .where(
      and(
        eq(roomMessages.roomId, room.roomId),
        eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
        isNull(roomMessages.invalidatedAt),
        cursorPosition
          ? lt(roomMessages.messageSequence, cursorPosition.messageSequence)
          : undefined,
      ),
    )
    .orderBy(desc(roomMessages.messageSequence), desc(roomMessages.id))
    .limit(pageSize + 1);
  const visibleRows = rows.slice(0, pageSize).reverse();
  if (visibleRows.some((message) => message.messageSequence === null)) {
    throw new ApplicationError("internal_failure");
  }
  const exactContextLinks = await readExactContextLinksUsing(
    database,
    options.fixtureNamespace,
    room.roomId,
    visibleRows
      .filter((message) => message.authorType === "human")
      .map((message) => ({ id: message.id, version: message.version })),
  );
  const messages: RoomMessageReadModel[] = [];
  for (const message of visibleRows) {
    if (message.authorType === "human") {
      if (
        !message.authorUserId ||
        !message.authorDisplayName ||
        !message.authorAvatarKey ||
        message.messageType !== "human" ||
        message.interventionId !== null
      ) {
        throw new ApplicationError("internal_failure");
      }
      const sharedRuntimeRequestReadModel =
        message.facilitatorRequested &&
        message.invocationExecutionKind === "conversation_runtime"
          ? projectSharedRuntimeRequestReadModel({
              status: message.invocationStatus,
              failureKind: message.invocationFailureKind,
            })
          : null;
      const requestReadModel = sharedRuntimeRequestReadModel ?? {
        ...(message.facilitatorRequested &&
        message.invocationTaskId === "AI-SHR-CONVERSE-001"
          ? {
              facilitatorRequestStatus: projectDirectMentionRequestStatus({
                status: message.invocationStatus,
                failureKind: message.invocationFailureKind,
                pendingStatus: message.invocationStartedAt
                  ? "pending"
                  : "not_started",
              }),
            }
          : {}),
        ...(message.facilitatorRequested &&
        message.invocationTaskId === "AI-SHR-INTERVENE-001"
          ? {
              facilitatorRequestStatus: guideRequestStatus(
                message.invocationStatus,
              ),
            }
          : {}),
        ...(message.facilitatorRequested &&
        message.invocationTaskId !== "AI-SHR-INTERVENE-001"
          ? {
              facilitatorRequestRecoverable:
                message.invocationStatus === null ||
                message.invocationStatus === "pending",
            }
          : {}),
        ...(message.facilitatorRequested &&
        room.capabilities.writeHumanMessage.allowed &&
        message.authorUserId === actorUserId &&
        message.invocationActorUserId === actorUserId &&
        message.invocationTaskId === "AI-SHR-CONVERSE-001" &&
        message.invocationStatus === "pending" &&
        message.invocationStartedAt !== null &&
        message.invocationClaimRuntime === "local_fake_p1_v1"
          ? { facilitatorRequestCheckAvailable: true as const }
          : {}),
        ...(message.facilitatorRequested &&
        message.invocationTaskId === "AI-SHR-INTERVENE-001" &&
        (message.invocationStatus === "withheld" ||
          message.invocationStatus === "displayed" ||
          message.invocationStatus === "invalidated")
          ? { facilitatorRequestRecoverable: false }
          : {}),
      };
      messages.push({
        id: message.id,
        authorType: "human",
        authorUserId: message.authorUserId,
        authorDisplayName: message.authorDisplayName,
        authorAvatarKey: message.authorAvatarKey,
        isCurrentUser: message.authorUserId === actorUserId,
        messageType: "human",
        facilitatorRequested: message.facilitatorRequested,
        facilitatorRequestKind: message.facilitatorRequested
          ? message.invocationTaskId === "AI-SHR-INTERVENE-001"
            ? "selected_message_clarification"
            : "direct_conversation"
          : null,
        ...requestReadModel,
        text: message.text,
        status: message.status,
        version: message.version,
        createdAt: message.createdAt.toISOString(),
        exactContextLinks:
          exactContextLinks.get(`${message.id}:${message.version}`) ?? [],
        selectedMessageClarification: projectAiOperationAvailability(
          room.capabilities.requestGuideClarification,
          guideInterventionReadiness,
          guideRoomContextEligible &&
            !message.facilitatorRequested &&
            !hasDirectEmorapyMention(message.text),
        ),
      });
      continue;
    }
    if (
      message.authorType !== "shared_facilitator" ||
      message.authorUserId !== null ||
      message.messageType !== "facilitator_intervention" ||
      !message.interventionId
    ) {
      throw new ApplicationError("internal_failure");
    }
    try {
      messages.push({
        id: message.id,
        authorType: "shared_facilitator",
        authorUserId: null,
        authorDisplayName: "Shared Facilitator",
        authorAvatarKey: "emorapy",
        isCurrentUser: false,
        messageType: "facilitator_intervention",
        text: message.text,
        status: message.status,
        version: message.version,
        createdAt: message.createdAt.toISOString(),
        intervention: await readDisplayedInterventionUsing(
          database,
          options.fixtureNamespace,
          caseId,
          message.id,
          message.text,
          sharedFrame,
        ),
      });
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        error.code !== "internal_failure"
      ) {
        throw error;
      }
      if (!unavailableSupport.includes("facilitator_history")) {
        unavailableSupport.push("facilitator_history");
      }
    }
  }
  const participants: RoomParticipantReadModel[] = room.participants.map(
    (participant) => ({
      id: participant.id,
      displayName: participant.displayName,
      avatarKey: participant.avatarKey,
      isCurrentUser: participant.id === actorUserId,
    }),
  );
  const oldest = visibleRows[0];
  const [latestEvent] = await database
    .select({
      id: roomDomainEvents.id,
      eventSequence: roomDomainEvents.eventSequence,
    })
    .from(roomDomainEvents)
    .where(
      and(
        eq(roomDomainEvents.roomId, room.roomId),
        eq(roomDomainEvents.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .orderBy(desc(roomDomainEvents.eventSequence), desc(roomDomainEvents.id))
    .limit(1);
  const interactive = room.capabilities.writeHumanMessage.allowed;
  const availableActions: Array<RoomReadModel["availableActions"][number]> = [];
  if (interactive) {
    availableActions.push("send_message", "propose_charter");
    if (
      pendingCharterReadModel &&
      pendingCharterReadModel.proposerUserId !== actorUserId &&
      !pendingCharterReadModel.decisions.some(
        (decision) => decision.participantUserId === actorUserId,
      )
    ) {
      availableActions.push("decide_charter");
    }
    if (
      !unavailableSupport.includes("shared_frame") &&
      !unavailableSupport.includes("shared_source_history") &&
      !pendingCharterReadModel &&
      !sharedFrame &&
      (charterReadModel.mode === "mention" || charterReadModel.mode === "guide")
    ) {
      if (!latestSourceChange) {
        availableActions.push("generate_shared_frame");
      } else if (
        await hasBilateralCurrentSharedClaimsUsing(
          database,
          options.fixtureNamespace,
          caseId,
          room.participants.map((participant) => participant.id),
        )
      ) {
        availableActions.push("regenerate_shared_frame");
      }
    }
    if (room.capabilities.invokeMention.allowed) {
      availableActions.push("request_direct_mention");
    }
    if (
      !pendingCharterReadModel &&
      sharedFrame &&
      charterReadModel.mode === "guide" &&
      charterReadModel.triggers.some(
        (trigger) => trigger.id === "clarify_fact_perspective_boundary",
      )
    ) {
      availableActions.push("request_guide_clarification");
    }
    if (
      !unavailableSupport.includes("perspective_exchange") &&
      (!perspectiveExchange ||
        ["declined", "left", "completed"].includes(perspectiveExchange.status))
    ) {
      availableActions.push("propose_perspective_exchange");
    }
    const agreementBoundaryOpen =
      !unavailableSupport.includes("shared_frame") &&
      !unavailableSupport.includes("perspective_exchange") &&
      !unavailableSupport.includes("agreement") &&
      !pendingCharterReadModel &&
      sharedFrame &&
      charterReadModel.mode !== "listen" &&
      (!perspectiveExchange ||
        ["declined", "left", "completed"].includes(
          perspectiveExchange.status,
        )) &&
      !agreement?.pending;
    if (agreementBoundaryOpen) {
      availableActions.push("propose_agreement", "skip_agreement");
      const agreementReadiness = await resolveSharedModelExecutionReadiness(
        "AI-SHR-AGREEMENT-001",
      );
      if (agreementReadiness.ready) {
        const compiled = compileAgreementDecisionCore({
          operationId: "agreement-availability",
          caseId,
          roomVersion: room.roomVersion,
          charterVersion: charterReadModel.version,
          charterMode: charterReadModel.mode,
          currentFrameId: sharedFrame.id,
          currentFrameVersion: sharedFrame.version,
          currentFrameManifestHash: sharedFrame.manifestHash,
          sources: sharedFrame.sources,
        });
        const admission = await readAgreementDraftAdmissionUsing(database, {
          fixtureNamespace: options.fixtureNamespace,
          actorUserId,
          caseId,
          requestFingerprint: agreementDraftRequestFingerprint(caseId, {
            expectedRoomVersion: room.roomVersion,
            expectedCharterVersion: charterReadModel.version,
            expectedLatestAgreementVersion: agreement?.latestVersion ?? 0,
            expectedPendingAgreementVersion: null,
            expectedActiveAgreementVersion: agreement?.active?.version ?? null,
          }),
          manifestHash: compiled.manifestHash,
        });
        agreementDraftAvailability = {
          state:
            admission === "validated" ? "saved" : (admission ?? "available"),
          recoveryDisposition: "none",
        };
        if (!admission) availableActions.push("generate_agreement_draft");
      }
    }
    if (
      !unavailableSupport.includes("activity") &&
      !activity &&
      activityAgreementSource
    ) {
      availableActions.push("start_activity");
    }
  }
  const olderCursor =
    rows.length > pageSize && oldest && oldest.messageSequence !== null
      ? encodeRoomMessageCursor(options.cursorSecret, {
          actorUserId,
          roomId: room.roomId,
          messageSequence: oldest.messageSequence,
          boundaryMessageId: oldest.id,
        })
      : null;
  const readOnlyReason = visibleReadOnlyReason(
    room.capabilities.writeHumanMessage,
  );
  return {
    roomId: room.roomId,
    caseId,
    relationshipId: room.relationshipId,
    neutralTopic: room.neutralTopic,
    roomVersion: room.roomVersion,
    status: visibleRoomStatus(room.status),
    interaction: interactive ? "active" : "read_only",
    readOnlyReason,
    participants,
    aiOperations: {
      directConversation: directConversationAvailability,
      agreementDraft: agreementDraftAvailability,
    },
    charter: charterReadModel,
    pendingCharter: pendingCharterReadModel,
    sharedFrame,
    latestSourceChange,
    perspectiveExchange:
      perspectiveExchange && !interactive
        ? { ...perspectiveExchange, availableActions: [] }
        : perspectiveExchange,
    agreement:
      agreement && !interactive
        ? { ...agreement, availableActions: [] }
        : agreement,
    activity:
      activity && !interactive
        ? { ...activity, availableActions: [] }
        : activity,
    unavailableSupport,
    trustLedger: compileRoomTrustLedger({
      charter: charterReadModel,
      sharedFrame,
      continuousRoomHistory: sharedHistoryEnabled,
      sharedFrameUnavailable: unavailableSupport.includes("shared_frame"),
    }),
    messages,
    olderCursor,
    nextCursor: olderCursor,
    eventCursor: encodeRoomEventCursor(options.cursorSecret, {
      actorUserId,
      roomId: room.roomId,
      streamKind: "room_events",
      eventSequence: latestEvent?.eventSequence ?? 0,
      boundaryEventId: latestEvent?.id ?? null,
      issuedAt: (options.now ?? (() => new Date()))().toISOString(),
    }),
    availableActions,
  };
}

function readRoomUsing(
  database: RoomDatabase,
  options: Options,
  actorUserId: string,
  caseId: string,
  cursor?: string,
) {
  return readRoomIdentifierUsing(
    database,
    options,
    actorUserId,
    { kind: "case", id: caseId },
    cursor,
  );
}

function readRoomByIdUsing(
  database: RoomDatabase,
  options: Options,
  actorUserId: string,
  roomId: string,
  cursor?: string,
) {
  return readRoomIdentifierUsing(
    database,
    options,
    actorUserId,
    { kind: "room", id: roomId },
    cursor,
  );
}

async function readSharedRuntimeRequestStatusesUsing(
  database: RoomDatabase,
  options: Options,
  actorUserId: string,
  roomId: string,
  messageIds: readonly string[],
): Promise<RoomAiRequestStatusReadModel> {
  const room = await authorizeRoomHistoryUsing(
    database,
    options.fixtureNamespace,
    actorUserId,
    { kind: "room", id: roomId },
  );
  const rows = await database
    .select({
      messageId: roomMessages.id,
      messageVersion: roomMessages.version,
      invocationStatus: invocationInterventions.status,
      invocationFailureKind: invocationInterventions.failureKind,
    })
    .from(roomMessages)
    .innerJoin(
      invocationInterventions,
      and(
        eq(invocationInterventions.directMentionMessageId, roomMessages.id),
        eq(invocationInterventions.fixtureNamespace, options.fixtureNamespace),
        eq(invocationInterventions.caseId, room.caseId),
        eq(invocationInterventions.actorUserId, roomMessages.authorUserId),
        eq(invocationInterventions.executionKind, "conversation_runtime"),
        eq(invocationInterventions.triggerType, "direct_mention"),
      ),
    )
    .where(
      and(
        eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
        eq(roomMessages.roomId, room.roomId),
        eq(roomMessages.caseId, room.caseId),
        eq(roomMessages.authorType, "human"),
        eq(roomMessages.messageType, "human"),
        eq(roomMessages.status, "saved"),
        eq(roomMessages.facilitatorRequested, true),
        isNull(roomMessages.invalidatedAt),
        inArray(roomMessages.id, [...messageIds]),
      ),
    );

  return {
    roomId: room.roomId,
    caseId: room.caseId,
    roomVersion: room.roomVersion,
    statuses: rows.map((row) => ({
      messageId: row.messageId,
      messageVersion: row.messageVersion,
      status: projectDirectMentionRequestStatus({
        status: row.invocationStatus,
        failureKind: row.invocationFailureKind,
        pendingStatus: "pending",
      }),
    })),
  };
}

async function readCurrentCharterStateUsing(
  database: RoomDatabase,
  options: Options,
  caseId: string,
) {
  const rows = await database
    .select({
      id: roomCharterVersions.id,
      version: roomCharterVersions.version,
      mode: roomCharterVersions.mode,
      triggerSet: roomCharterVersions.triggerSet,
      status: roomCharterVersions.status,
      proposerUserId: roomCharterVersions.proposerUserId,
    })
    .from(roomCharterVersions)
    .where(
      and(
        eq(roomCharterVersions.caseId, caseId),
        eq(roomCharterVersions.fixtureNamespace, options.fixtureNamespace),
      ),
    )
    .orderBy(desc(roomCharterVersions.version));
  const effective = rows.find((row) => row.status === "effective");
  const pending = rows.find((row) => row.status === "pending") ?? null;
  if (!effective) throw new ApplicationError("internal_failure");
  return {
    effective,
    pending,
    nextVersion: (rows[0]?.version ?? 0) + 1,
  };
}

function charterProposalFromRow(
  row: Readonly<{ mode: string; triggerSet: readonly string[] }>,
) {
  try {
    return canonicalizeCharterProposal({
      mode: row.mode,
      triggerIds: row.triggerSet,
    });
  } catch (error) {
    throw new ApplicationError("internal_failure", { cause: error });
  }
}

export function createRoomService(options: Options) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const sharedRuntimeHistoryPolicy = options.sharedRuntimeHistoryPolicy;
  if (
    sharedRuntimeHistoryPolicy !== undefined &&
    sharedRuntimeHistoryPolicy !== sharedRuntimeHistoryPolicyRevision
  ) {
    throw new ApplicationError("invalid_request");
  }
  let sharedRuntimeAdmission: SharedRuntimeAdmissionConfiguration | undefined;
  if (options.sharedRuntimeAdmission !== undefined) {
    const parsedAdmission = sharedRuntimeAdmissionConfigurationSchema.safeParse(
      options.sharedRuntimeAdmission,
    );
    if (
      !parsedAdmission.success ||
      sharedRuntimeHistoryPolicy !== sharedRuntimeHistoryPolicyRevision
    ) {
      throw new ApplicationError("invalid_request");
    }
    sharedRuntimeAdmission = Object.freeze(parsedAdmission.data);
  }
  const sourceTimeEnvironment =
    options.sourceTimeEnvironment ?? getSharedAiSourceTimeEnvironment();
  const sharedRuntimeRoomAdmissionContext =
    options.sharedRuntimeRoomAdmissionContext ?? null;
  const sharedExactLongHistoryEnvironment =
    options.sharedExactLongHistoryEnvironment ??
    disabledSharedExactLongHistoryEnvironment;
  const sharedExactLongHistoryModelProvider =
    options.sharedExactLongHistoryModelProvider ?? "fake";
  const sharedRelationshipContextShadowMode =
    options.sharedRelationshipContextShadowMode ?? "disabled";
  const sharedLongHistoryExactSelector =
    options.sharedLongHistoryExactSelector ?? null;
  const sharedLongHistoryCharterReader =
    options.sharedLongHistoryCharterReader ?? null;

  function readRoomSnapshot(
    actorUserId: string,
    caseId: string,
    cursor?: string,
  ) {
    return options.database.transaction(
      (transaction) =>
        readRoomUsing(transaction, options, actorUserId, caseId, cursor),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  function readRoomSnapshotById(
    actorUserId: string,
    roomId: string,
    cursor?: string,
  ) {
    return options.database.transaction(
      (transaction) =>
        readRoomByIdUsing(transaction, options, actorUserId, roomId, cursor),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  function readSharedRuntimeRequestStatusesByRoomId(
    actorUserId: string,
    roomId: string,
    messageIds: readonly string[],
  ) {
    return options.database.transaction(
      (transaction) =>
        readSharedRuntimeRequestStatusesUsing(
          transaction,
          options,
          actorUserId,
          roomId,
          messageIds,
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  function readRepairPlanSnapshot(actorUserId: string, caseId: string) {
    return options.database.transaction(
      async (transaction) => {
        const room = await authorizeRoomHistoryUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          { kind: "case", id: caseId },
        );
        const interactive = room.capabilities.writeHumanMessage.allowed;
        return readRepairPlanSurfaceUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          {
            caseId: room.caseId,
            roomId: room.roomId,
            relationshipId: room.relationshipId,
            neutralTopic: room.neutralTopic,
            roomVersion: room.roomVersion,
            interaction: interactive ? "active" : "read_only",
            readOnlyReason: visibleReadOnlyReason(
              room.capabilities.writeHumanMessage,
            ),
            participants: room.participants.map((participant) => ({
              id: participant.id,
              displayName: participant.displayName,
              avatarKey: participant.avatarKey,
              isCurrentUser: participant.id === actorUserId,
            })),
          },
        );
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async function replayReceipt(
    database: RoomDatabase,
    actorUserId: string,
    commandType: string,
    idempotencyKey: string,
    requestFingerprint: string,
    targetId: string,
    caseId: string,
  ): Promise<Receipt | null> {
    const [receipt] = await database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, options.fixtureNamespace),
          eq(operationReceipts.actorUserId, actorUserId),
          eq(operationReceipts.commandType, commandType),
          eq(operationReceipts.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (!receipt) return null;
    await authorizeRoomUsing(
      database,
      options.fixtureNamespace,
      actorUserId,
      caseId,
    );
    if (
      receipt.targetId !== targetId ||
      receipt.requestFingerprint !== requestFingerprint
    ) {
      throw new ApplicationError("duplicate_mismatch");
    }
    return {
      operationId: receipt.id,
      commandType: receipt.commandType,
      targetId: receipt.targetId,
      resultingVersion: receipt.resultingVersion,
      idempotencyStatus: "replayed",
      committedAt: receipt.committedAt.toISOString(),
    };
  }

  async function activate(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof activationInputSchema>,
  ) {
    const parsed = activationInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const requestFingerprint = fingerprint({
      caseId,
      ...input,
      idempotencyKey: undefined,
    });
    const initialReplay = await replayReceipt(
      options.database,
      actorUserId,
      activationCommand,
      input.idempotencyKey,
      requestFingerprint,
      caseId,
      caseId,
    );
    if (initialReplay) {
      return {
        room: await readRoomSnapshot(actorUserId, caseId),
        receipt: initialReplay,
      };
    }
    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const transactionReplay = await replayReceipt(
          transaction,
          actorUserId,
          activationCommand,
          input.idempotencyKey,
          requestFingerprint,
          caseId,
          caseId,
        );
        if (transactionReplay) {
          return {
            room: await readRoomUsing(
              transaction,
              options,
              actorUserId,
              caseId,
            ),
            receipt: transactionReplay,
          };
        }
        const [currentCase] = await transaction
          .select({ status: repairCases.status, version: repairCases.version })
          .from(repairCases)
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .limit(1);
        if (!currentCase) throw new ApplicationError("not_found");
        const alreadyActivated = currentCase.status === "room_active";
        if (currentCase.status !== "room_ready" && !alreadyActivated) {
          throw new ApplicationError("invalid_transition");
        }
        const readiness = await transaction
          .select({
            ownerUserId: caseParticipantReadiness.ownerUserId,
            currentVersion: caseParticipantReadiness.currentVersion,
          })
          .from(caseParticipantReadiness)
          .where(
            and(
              eq(caseParticipantReadiness.caseId, caseId),
              eq(
                caseParticipantReadiness.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        const self = readiness.find(
          (entry) => entry.ownerUserId === actorUserId,
        );
        const hasPartner = readiness.some(
          (entry) => entry.ownerUserId !== actorUserId,
        );
        if (
          readiness.length !== 2 ||
          !hasPartner ||
          self?.currentVersion !== input.expectedSelfReadinessVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: self?.currentVersion ?? 0,
            currentState: "readiness",
          });
        }
        if (!alreadyActivated) {
          const exact = await readReadinessUsing(
            transaction,
            options.fixtureNamespace,
            actorUserId,
            caseId,
          );
          if (
            exact.caseState !== "room_ready" ||
            exact.self.state !== "ready" ||
            exact.partnerState !== "ready"
          ) {
            throw new ApplicationError("invalid_transition");
          }
          const currentTime = now();
          await transaction.insert(roomCharterVersions).values({
            id: createId(),
            caseId,
            version: 1,
            mode: "listen",
            triggerSet: [],
            status: "effective",
            proposerUserId: actorUserId,
            createdAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          });
          await transaction
            .update(repairCases)
            .set({
              status: "room_active",
              version: sql`${repairCases.version} + 1`,
              updatedAt: currentTime,
            })
            .where(
              and(
                eq(repairCases.id, caseId),
                eq(repairCases.status, "room_ready"),
                eq(repairCases.version, currentCase.version),
                eq(repairCases.fixtureNamespace, options.fixtureNamespace),
              ),
            );
          await transaction
            .update(caseParticipants)
            .set({ nextActionCode: "continue_in_room" })
            .where(
              and(
                eq(caseParticipants.caseId, caseId),
                eq(caseParticipants.fixtureNamespace, options.fixtureNamespace),
              ),
            );
        }
        const committedAt = now();
        const operationId = createId();
        const resultingVersion = alreadyActivated
          ? currentCase.version
          : currentCase.version + 1;
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: activationCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: caseId,
          resultingVersion,
          committedAt,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          room: await readRoomUsing(transaction, options, actorUserId, caseId),
          receipt: {
            operationId,
            commandType: activationCommand,
            targetId: caseId,
            resultingVersion,
            idempotencyStatus: alreadyActivated
              ? ("replayed" as const)
              : ("created" as const),
            committedAt: committedAt.toISOString(),
          },
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const replayed = await replayReceipt(
          options.database,
          actorUserId,
          activationCommand,
          input.idempotencyKey,
          requestFingerprint,
          caseId,
          caseId,
        );
        if (replayed) {
          return {
            room: await readRoomSnapshot(actorUserId, caseId),
            receipt: replayed,
          };
        }
        throw new ApplicationError("conflict", { cause: error });
      }
      throw error;
    }
  }

  async function sendMessage(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof messageInputSchema>,
  ) {
    const parsed = messageInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    const messageId = input.clientMessageId;
    const requestFingerprint = messageRequestFingerprint(caseId, input);
    const initialReplay = await replayReceipt(
      options.database,
      actorUserId,
      messageCommand,
      input.idempotencyKey,
      requestFingerprint,
      messageId,
      caseId,
    );
    if (initialReplay) {
      return {
        room: await readRoomSnapshot(actorUserId, caseId),
        receipt: initialReplay,
      };
    }
    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const replayed = await replayReceipt(
          transaction,
          actorUserId,
          messageCommand,
          input.idempotencyKey,
          requestFingerprint,
          messageId,
          caseId,
        );
        if (replayed) {
          return {
            room: await readRoomUsing(
              transaction,
              options,
              actorUserId,
              caseId,
            ),
            receipt: replayed,
          };
        }
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        if (
          input.expectedRoomVersion !== undefined &&
          room.roomVersion !== input.expectedRoomVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: room.roomVersion,
            currentState: "room_active",
          });
        }
        const requestKind = input.facilitatorRequested
          ? (input.requestKind ?? "direct_conversation")
          : null;
        const sharedRuntimeRoomLane = sharedRuntimeRoomAdmissionContext
          ? await readSharedRuntimeRoomLaneUsing(transaction, {
              context: sharedRuntimeRoomAdmissionContext,
              fixtureNamespace: options.fixtureNamespace,
              room: {
                roomId: room.roomId,
                caseId: room.caseId,
                relationshipId: room.relationshipId,
              },
              sourceTimeEnvironment,
              evaluateNativeAdmission:
                input.facilitatorRequested &&
                requestKind === "direct_conversation",
            })
          : null;
        const charterState = await readCurrentCharterStateUsing(
          transaction,
          options,
          caseId,
        );
        const effectiveCharter = charterState.effective;
        if (input.facilitatorRequested) {
          const capability =
            requestKind === "selected_message_clarification"
              ? room.capabilities.requestGuideClarification
              : room.capabilities.invokeMention;
          if (!capability.allowed) {
            throw roomCapabilityError(capability);
          }
          if (!hasDirectEmorapyMention(input.text)) {
            throw new ApplicationError("invalid_transition");
          }
          if (
            requestKind === "selected_message_clarification" &&
            (charterState.pending ||
              effectiveCharter.mode !== "guide" ||
              !effectiveCharter.triggerSet.includes(
                "clarify_fact_perspective_boundary",
              ) ||
              !input.replyTo)
          ) {
            throw new ApplicationError("charter_required");
          }
          if (
            requestKind === "direct_conversation" &&
            sharedRelationshipContextShadowMode === "candidate_fake" &&
            sharedExactLongHistoryModelProvider !== "fake"
          ) {
            throw new ApplicationError("model_unavailable", {
              currentState: "relationship_candidate_fake_only",
            });
          }
          if (
            requestKind === "direct_conversation" &&
            sharedRuntimeRoomLane !== null &&
            sharedRuntimeRoomLane.blockNewLegacyDirectMention
          ) {
            if (!sharedRuntimeRoomLane.canAdmitNativeDirectMention) {
              throw new ApplicationError("model_unavailable", {
                currentState: "shared_ai_not_available",
              });
            }
          } else {
            const readiness = await sharedModelExecutionReadinessResolverFor(
              options,
            )(
              requestKind === "selected_message_clarification"
                ? "AI-SHR-INTERVENE-001"
                : "AI-SHR-CONVERSE-001",
              { roomId: room.roomId, caseId: room.caseId },
            );
            if (!readiness.ready) {
              throw new ApplicationError("model_unavailable", {
                currentState: "shared_ai_not_available",
              });
            }
          }
          if (
            requestKind === "selected_message_clarification" &&
            !(await isSharedAiSourceTimeSelectionEnabledUsing(transaction, {
              fixtureNamespace: options.fixtureNamespace,
              runtime: sourceTimeEnvironment,
            }))
          ) {
            throw new ApplicationError("model_unavailable", {
              currentState: "shared_ai_not_available",
            });
          }
        }
        const currentTime = now();
        const nextRoomVersion = room.roomVersion + 1;
        const sourceTime = deriveRoomMessageSourceTime(effectiveCharter);
        let replyDependency: Readonly<{
          id: string;
          version: number;
          sequence: number;
        }> | null = null;
        let selectedGuideSource: Awaited<
          ReturnType<typeof readEligibleRoomMessageUsing>
        > | null = null;
        let selectedGuideCandidate: ReturnType<
          typeof buildSelectedMessageGuideCandidate
        > = null;
        if (input.replyTo) {
          const [target] = await transaction
            .select({
              id: roomMessages.id,
              version: roomMessages.version,
              sequence: roomMessages.messageSequence,
              authorType: roomMessages.authorType,
              invalidatedAt: roomMessages.invalidatedAt,
            })
            .from(roomMessages)
            .where(
              and(
                eq(roomMessages.fixtureNamespace, options.fixtureNamespace),
                eq(roomMessages.caseId, caseId),
                eq(roomMessages.roomId, room.roomId),
                eq(roomMessages.id, input.replyTo.messageId),
                eq(roomMessages.version, input.replyTo.messageVersion),
              ),
            )
            .limit(1);
          if (
            !target ||
            target.authorType !== "human" ||
            target.invalidatedAt !== null ||
            target.sequence === null
          ) {
            throw new ApplicationError("stale_version");
          }
          replyDependency = {
            id: target.id,
            version: target.version,
            sequence: target.sequence,
          };
          if (requestKind === "selected_message_clarification") {
            selectedGuideSource = await readEligibleRoomMessageUsing(
              transaction,
              {
                fixtureNamespace: options.fixtureNamespace,
                caseId,
                roomId: room.roomId,
                messageId: target.id,
                purpose: "facilitator_intervention",
                participantUserIds: room.participants.map(
                  (participant) => participant.id,
                ),
                now: currentTime,
              },
            );
            if (
              !selectedGuideSource ||
              selectedGuideSource.authorType !== "human" ||
              !selectedGuideSource.authorUserId ||
              selectedGuideSource.facilitatorRequested ||
              selectedGuideSource.messageVersion !== target.version
            ) {
              throw new ApplicationError("stale_version");
            }
            selectedGuideCandidate = buildSelectedMessageGuideCandidate({
              participantUserIds: room.participants.map(
                (participant) => participant.id,
              ),
              message: {
                id: selectedGuideSource.messageId,
                version: selectedGuideSource.messageVersion,
                authorUserId: selectedGuideSource.authorUserId,
                text: selectedGuideSource.exactText,
                roomVersion: selectedGuideSource.roomVersion,
              },
              boundaryRoomVersion: nextRoomVersion,
            });
            if (!selectedGuideCandidate) {
              throw new ApplicationError("invalid_transition");
            }
            const [existingGuide] = await transaction
              .select({ id: aiInterventions.id })
              .from(aiInterventions)
              .where(
                and(
                  eq(
                    aiInterventions.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(aiInterventions.caseId, caseId),
                  eq(
                    aiInterventions.triggerCandidateKey,
                    selectedGuideCandidate.candidateKey,
                  ),
                ),
              )
              .limit(1);
            if (existingGuide) {
              throw new ApplicationError("invalid_transition", {
                currentState: "guide_source_already_requested",
              });
            }
          }
        }
        const sharedHistoryEnabled =
          sharedRuntimeHistoryPolicy === sharedRuntimeHistoryPolicyRevision ||
          sharedRuntimeRoomLane?.sharedHistoryEnabled === true;
        if (
          sharedHistoryEnabled &&
          sourceTime.creationSharedAiUseClass === "ordinary_allowed"
        ) {
          await ensureSharedRuntimeHistoryHeadUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            roomId: room.roomId,
            caseId,
            relationshipId: room.relationshipId,
            createdAt: currentTime,
          });
        }
        const [insertedMessage] = await transaction
          .insert(roomMessages)
          .values({
            id: messageId,
            caseId,
            authorUserId: actorUserId,
            messageType: "human",
            displayContent: input.text,
            clientMessageId: input.clientMessageId,
            facilitatorRequested: input.facilitatorRequested,
            roomVersion: nextRoomVersion,
            status: "saved",
            createdAt: currentTime,
            version: 1,
            ...sourceTime,
            sourceTimeMigratedAt: currentTime,
            fixtureNamespace: options.fixtureNamespace,
          })
          .returning({ messageSequence: roomMessages.messageSequence });
        if (!insertedMessage?.messageSequence) {
          throw new ApplicationError("internal_failure");
        }
        const insertedMessageSequence = insertedMessage.messageSequence;
        if (
          replyDependency &&
          replyDependency.sequence >= insertedMessageSequence
        ) {
          throw new ApplicationError("invalid_transition");
        }
        if (replyDependency) {
          await transaction.insert(roomMessageExactContextDependencies).values({
            fixtureNamespace: options.fixtureNamespace,
            caseId,
            roomId: room.roomId,
            dependentMessageId: messageId,
            dependentMessageVersion: 1,
            dependentMessageSequence: insertedMessageSequence,
            dependencyMessageId: replyDependency.id,
            dependencyMessageVersion: replyDependency.version,
            dependencyMessageSequence: replyDependency.sequence,
            dependencyKind: "reply",
            createdAt: currentTime,
          });
        }
        const [advancedCase] = await transaction
          .update(repairCases)
          .set({ version: nextRoomVersion, updatedAt: currentTime })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.version, room.roomVersion),
              eq(repairCases.status, "room_active"),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          )
          .returning({ id: repairCases.id });
        if (!advancedCase) throw new ApplicationError("retryable_failure");
        const nativeAdmission =
          sharedRuntimeAdmission ??
          sharedRuntimeRoomLane?.nativeAdmission ??
          undefined;
        const prepareNativeSharedIntent =
          nativeAdmission !== undefined &&
          sharedHistoryEnabled &&
          input.facilitatorRequested &&
          requestKind === "direct_conversation";
        const prepareSharedIntent =
          !prepareNativeSharedIntent &&
          input.facilitatorRequested &&
          (await isSharedAiSourceTimeSelectionEnabledUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            runtime: sourceTimeEnvironment,
          }));
        if (
          nativeAdmission !== undefined &&
          sharedHistoryEnabled &&
          input.facilitatorRequested &&
          requestKind === "direct_conversation"
        ) {
          if (charterState.pending || effectiveCharter.mode === "listen") {
            throw new ApplicationError("charter_required");
          }
          await createSharedRuntimeAdmissionUsing(transaction, {
            fixtureNamespace: options.fixtureNamespace,
            roomId: room.roomId,
            caseId,
            relationshipId: room.relationshipId,
            actorUserId,
            participantUserIds: room.participants.map(
              (participant) => participant.id,
            ),
            sourceMessageId: messageId,
            operationId: createId(),
            nextRoomVersion,
            charterVersionId: effectiveCharter.id,
            charterVersion: effectiveCharter.version,
            runtimeRevision: nativeAdmission.runtimeRevision,
            policyRevision: nativeAdmission.policyRevision,
            createdAt: currentTime,
          });
        } else if (prepareSharedIntent) {
          if (charterState.pending || effectiveCharter.mode === "listen") {
            throw new ApplicationError("charter_required");
          }
          const interventionId = createId();
          const manifestId = createId();
          if (requestKind === "selected_message_clarification") {
            if (
              !selectedGuideSource ||
              !replyDependency ||
              !selectedGuideCandidate
            ) {
              throw new ApplicationError("invalid_transition");
            }
            const frame = await readCurrentSharedFrameUsing(
              transaction,
              options.fixtureNamespace,
              caseId,
            );
            if (!frame) throw new ApplicationError("invalid_transition");
            const candidate = selectedGuideCandidate;
            const frameCandidates = await readExactInterventionFrameCandidates(
              transaction,
              options.fixtureNamespace,
              caseId,
              frame,
            );
            const compiled = compileGuideInterventionDecisionCore({
              operationId: interventionId,
              caseId,
              roomVersion: nextRoomVersion,
              charterVersion: effectiveCharter.version,
              charterMode: "guide",
              participantUserIds: room.participants.map(
                (participant) => participant.id,
              ),
              currentFrameId: frame.id,
              currentFrameManifestHash: frame.manifestHash,
              candidates: frameCandidates,
              guideCandidate: candidate,
            });
            const configuration = modelTaskRegistry["AI-SHR-INTERVENE-001"];
            const sourceTimeSourceSetDigest = sharedAiSourceTimeSourceSetDigest(
              [selectedGuideSource],
            );
            await transaction.insert(decisionCoreManifests).values({
              id: manifestId,
              caseId,
              operationId: interventionId,
              taskId: "AI-SHR-INTERVENE-001",
              roomVersion: nextRoomVersion,
              charterVersionId: effectiveCharter.id,
              charterVersion: effectiveCharter.version,
              charterMode: "guide",
              manifestHash: compiled.manifestHash,
              initiatorType: "participant",
              createdByUserId: actorUserId,
              createdAt: currentTime,
              fixtureNamespace: options.fixtureNamespace,
            });
            await transaction.insert(decisionCoreManifestItems).values(
              compiled.items.map((item) => ({
                manifestId,
                ordinal: item.ordinal,
                subjectType: item.subjectType,
                sourceId: item.sourceId,
                sourceVersion: item.sourceVersion,
                sourceUserId: item.sourceUserId,
                claimId:
                  item.subjectType === "shared_claim" ? item.claimId : null,
                claimVersion:
                  item.subjectType === "shared_claim"
                    ? item.claimVersion
                    : null,
                roomMessageId:
                  item.subjectType === "room_message"
                    ? item.roomMessageId
                    : null,
                authority: item.authority,
                contentHash: item.contentHash,
              })),
            );
            await transaction.insert(aiInterventions).values({
              id: interventionId,
              caseId,
              initiatorType: "participant",
              actorUserId,
              directMentionMessageId: messageId,
              idempotencyKey: `guide_${messageId}`,
              requestFingerprint: fingerprint({
                caseId,
                directMentionMessageId: messageId,
                selectedMessageId: selectedGuideSource.messageId,
                candidateKey: candidate.candidateKey,
                expectedRoomVersion: nextRoomVersion,
                expectedCharterVersion: effectiveCharter.version,
              }),
              triggerType: candidate.triggerId,
              triggerCandidateKey: candidate.candidateKey,
              boundaryMessageId: candidate.boundaryMessageId,
              boundaryRoomVersion: candidate.boundaryRoomVersion,
              boundaryEligibleAt: null,
              charterVersionId: effectiveCharter.id,
              charterVersion: effectiveCharter.version,
              manifestId,
              taskId: "AI-SHR-INTERVENE-001",
              taskVersion: configuration.taskVersion,
              promptVersion: configuration.promptVersion,
              schemaVersion: configuration.schemaVersion,
              sourceTimeCompatibilityRevision:
                sourceTimeEnvironment.expectedCompatibilityRevision,
              sourceTimeSelectorRevision:
                sourceTimeEnvironment.selectorRevision,
              sourceTimeSourceSetDigest,
              status: "pending",
              createdAt: currentTime,
              fixtureNamespace: options.fixtureNamespace,
            });
            await recordSharedAiSourceTimeReceiptUsing(transaction, {
              fixtureNamespace: options.fixtureNamespace,
              operationId: interventionId,
              caseId,
              taskId: "AI-SHR-INTERVENE-001",
              purpose: "facilitator_intervention",
              phase: "selection",
              runtimeMode: sourceTimeEnvironment.mode,
              compatibilityRevision:
                sourceTimeEnvironment.expectedCompatibilityRevision,
              selectedSourceCount: 1,
              omittedSourceCount: 0,
              sourceSetDigest: sourceTimeSourceSetDigest,
              outcome: "allowed",
              reasonCode: "eligible_exact_sources",
              providerHandoffAllowed: false,
              createdAt: currentTime,
            });
          } else {
            const configuration = resolveModelTaskConfiguration(
              "AI-SHR-CONVERSE-001",
              sharedRelationshipContextShadowMode === "candidate_fake"
                ? "p2"
                : "p1",
            );
            if (!configuration) throw new ApplicationError("internal_failure");
            if (
              sharedExactLongHistoryEnvironment.enabled &&
              !sharedLongHistoryCharterReader
            ) {
              throw new ApplicationError("model_unavailable", {
                currentState:
                  "shared_exact_long_history_runtime_not_configured",
              });
            }
            const longHistoryCharter = sharedExactLongHistoryEnvironment.enabled
              ? await sharedLongHistoryCharterReader!(transaction, {
                  fixtureNamespace: options.fixtureNamespace,
                  actorUserId,
                  caseId,
                  now: currentTime,
                })
              : null;
            const useSharedExactLongHistory = Boolean(
              longHistoryCharter?.authorityState === "effective" &&
              longHistoryCharter.status === "effective" &&
              sharedExactLongHistoryModelProvider === "fake",
            );
            if (useSharedExactLongHistory && !sharedLongHistoryExactSelector) {
              throw new ApplicationError("model_unavailable", {
                currentState:
                  "shared_exact_long_history_runtime_not_configured",
              });
            }
            const preparation = useSharedExactLongHistory
              ? await prepareSharedExactLongHistoryRuntimeUsing(transaction, {
                  fixtureNamespace: options.fixtureNamespace,
                  actorUserId,
                  caseId,
                  roomId: room.roomId,
                  operationId: interventionId,
                  currentMessageId: messageId,
                  charterMode:
                    effectiveCharter.mode === "guide" ? "guide" : "mention",
                  currentTime,
                  selector: sharedLongHistoryExactSelector!,
                })
              : await (async () => {
                  const selection =
                    await selectEligibleConversationMessagesUsing(transaction, {
                      fixtureNamespace: options.fixtureNamespace,
                      caseId,
                      roomId: room.roomId,
                      purpose: "shared_conversation",
                      participantUserIds: room.participants.map(
                        (participant) => participant.id,
                      ),
                      throughMessageSequence: insertedMessageSequence,
                      mandatoryMessageId: messageId,
                      now: currentTime,
                    });
                  const compiled = compileDirectMentionConversationCore({
                    operationId: interventionId,
                    caseId,
                    roomVersion: nextRoomVersion,
                    charterVersion: effectiveCharter.version,
                    charterMode: effectiveCharter.mode,
                    participantUserIds: room.participants.map(
                      (participant) => participant.id,
                    ),
                    directMentionMessageId: messageId,
                    messages: selection.messages,
                  });
                  const selectedMessagesById = new Map(
                    selection.messages.map((message) => [
                      message.messageId,
                      message,
                    ]),
                  );
                  return {
                    compiled,
                    sourceTimeSourceSetDigest:
                      sharedAiSourceTimeSourceSetDigest(
                        compiled.items.map((item) =>
                          selectedMessagesById.get(item.roomMessageId)!,
                        ),
                      ),
                    omittedSourceCount: selection.omittedSourceCount,
                  };
                })();
            const { compiled, sourceTimeSourceSetDigest, omittedSourceCount } =
              preparation;
            const interventionFingerprint = createHash("sha256")
              .update(
                JSON.stringify({
                  caseId,
                  directMentionMessageId: messageId,
                  expectedRoomVersion: nextRoomVersion,
                  expectedCharterVersion: effectiveCharter.version,
                }),
                "utf8",
              )
              .digest("hex");
            await transaction.insert(decisionCoreManifests).values({
              id: manifestId,
              caseId,
              operationId: interventionId,
              taskId: "AI-SHR-CONVERSE-001",
              roomVersion: nextRoomVersion,
              charterVersionId: effectiveCharter.id,
              charterVersion: effectiveCharter.version,
              charterMode: effectiveCharter.mode,
              manifestHash: compiled.manifestHash,
              createdByUserId: actorUserId,
              createdAt: currentTime,
              fixtureNamespace: options.fixtureNamespace,
            });
            await transaction.insert(decisionCoreManifestItems).values(
              compiled.items.map((item) => ({
                manifestId,
                ordinal: item.ordinal,
                subjectType: item.subjectType,
                sourceId: item.sourceId,
                sourceVersion: item.sourceVersion,
                sourceUserId: item.sourceUserId,
                claimId: null,
                claimVersion: null,
                roomMessageId: item.roomMessageId,
                authority: item.authority,
                contentHash: item.contentHash,
              })),
            );
            await transaction.insert(aiInterventions).values({
              id: interventionId,
              caseId,
              actorUserId,
              directMentionMessageId: messageId,
              idempotencyKey: `intent_${messageId}`,
              requestFingerprint: interventionFingerprint,
              triggerType: "direct_mention",
              charterVersionId: effectiveCharter.id,
              charterVersion: effectiveCharter.version,
              manifestId,
              taskId: "AI-SHR-CONVERSE-001",
              taskVersion: configuration.taskVersion,
              promptVersion: configuration.promptVersion,
              schemaVersion: configuration.schemaVersion,
              sourceTimeCompatibilityRevision:
                sourceTimeEnvironment.expectedCompatibilityRevision,
              sourceTimeSelectorRevision:
                sourceTimeEnvironment.selectorRevision,
              sourceTimeSourceSetDigest,
              status: "pending",
              createdAt: currentTime,
              fixtureNamespace: options.fixtureNamespace,
            });
            await recordSharedAiSourceTimeReceiptUsing(transaction, {
              fixtureNamespace: options.fixtureNamespace,
              operationId: interventionId,
              caseId,
              taskId: "AI-SHR-CONVERSE-001",
              purpose: "shared_conversation",
              phase: "selection",
              runtimeMode: sourceTimeEnvironment.mode,
              compatibilityRevision:
                sourceTimeEnvironment.expectedCompatibilityRevision,
              selectedSourceCount: compiled.items.length,
              omittedSourceCount,
              sourceSetDigest: sourceTimeSourceSetDigest,
              outcome: "allowed",
              reasonCode: useSharedExactLongHistory
                ? "shared_exact_long_history_selected"
                : "eligible_exact_sources",
              providerHandoffAllowed: false,
              createdAt: currentTime,
            });
          }
        }
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: messageCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: messageId,
          resultingVersion: nextRoomVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(roomDomainEvents).values({
          id: createId(),
          caseId,
          messageId,
          eventType: "room_message.saved",
          roomVersion: nextRoomVersion,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          room: await readRoomUsing(transaction, options, actorUserId, caseId),
          receipt: {
            operationId,
            commandType: messageCommand,
            targetId: messageId,
            resultingVersion: nextRoomVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const replayed = await replayReceipt(
          options.database,
          actorUserId,
          messageCommand,
          input.idempotencyKey,
          requestFingerprint,
          messageId,
          caseId,
        );
        if (replayed) {
          return {
            room: await readRoomSnapshot(actorUserId, caseId),
            receipt: replayed,
          };
        }
        throw new ApplicationError("duplicate_mismatch", { cause: error });
      }
      throw error;
    }
  }

  async function proposeCharter(
    actorUserId: string,
    caseId: string,
    rawInput: z.input<typeof charterProposalInputSchema>,
  ) {
    const parsed = charterProposalInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    let proposed;
    try {
      proposed = canonicalizeCharterProposal({
        mode: parsed.data.mode,
        triggerIds: parsed.data.triggerIds,
      });
    } catch (error) {
      throw new ApplicationError("invalid_request", { cause: error });
    }
    const input = { ...parsed.data, triggerIds: proposed.triggerIds };
    const requestFingerprint = fingerprint({
      caseId,
      ...input,
      idempotencyKey: undefined,
    });
    const initialReplay = await replayReceipt(
      options.database,
      actorUserId,
      charterProposalCommand,
      input.idempotencyKey,
      requestFingerprint,
      caseId,
      caseId,
    );
    if (initialReplay) {
      return {
        room: await readRoomSnapshot(actorUserId, caseId),
        receipt: initialReplay,
      };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const replayed = await replayReceipt(
          transaction,
          actorUserId,
          charterProposalCommand,
          input.idempotencyKey,
          requestFingerprint,
          caseId,
          caseId,
        );
        if (replayed) {
          return {
            room: await readRoomUsing(
              transaction,
              options,
              actorUserId,
              caseId,
            ),
            receipt: replayed,
          };
        }
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const charterState = await readCurrentCharterStateUsing(
          transaction,
          options,
          caseId,
        );
        if (
          room.roomVersion !== input.expectedRoomVersion ||
          charterState.effective.version !==
            input.expectedEffectiveCharterVersion ||
          (charterState.pending?.version ?? null) !==
            input.expectedPendingCharterVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: room.roomVersion,
            currentState: "room_active",
          });
        }
        const comparison = compareCharterPermissions(
          charterProposalFromRow(charterState.effective),
          proposed,
        );
        if (comparison === "equivalent") {
          throw new ApplicationError("invalid_transition");
        }

        const currentTime = now();
        const charterVersionId = createId();
        const isReduction = comparison === "reduction";
        if (charterState.pending) {
          await transaction
            .update(roomCharterVersions)
            .set({ status: "superseded", resolutionKind: "replaced" })
            .where(
              and(
                eq(roomCharterVersions.id, charterState.pending.id),
                eq(
                  roomCharterVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
        }
        if (isReduction) {
          await transaction
            .update(roomCharterVersions)
            .set({ status: "superseded" })
            .where(
              and(
                eq(roomCharterVersions.id, charterState.effective.id),
                eq(
                  roomCharterVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
        }
        await transaction.insert(roomCharterVersions).values({
          id: charterVersionId,
          caseId,
          version: charterState.nextVersion,
          policyVersion: charterPolicyVersion,
          mode: proposed.mode,
          triggerSet: proposed.triggerIds,
          status: isReduction ? "effective" : "pending",
          resolutionKind: isReduction
            ? "unilateral_reduction"
            : "pending_bilateral",
          proposerUserId: actorUserId,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(roomCharterDecisions).values({
          id: createId(),
          caseId,
          charterVersionId,
          charterVersion: charterState.nextVersion,
          participantUserId: actorUserId,
          decision: "approve",
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        const nextRoomVersion = room.roomVersion + 1;
        await transaction
          .update(repairCases)
          .set({ version: nextRoomVersion, updatedAt: currentTime })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.version, input.expectedRoomVersion),
              eq(repairCases.status, "room_active"),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: charterProposalCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: caseId,
          resultingVersion: nextRoomVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (isReduction) {
          await transaction
            .update(aiInterventions)
            .set({
              status: "withheld",
              failureKind: "authority_changed",
              completedAt: currentTime,
            })
            .where(
              and(
                eq(aiInterventions.caseId, caseId),
                eq(aiInterventions.status, "pending"),
                eq(aiInterventions.fixtureNamespace, options.fixtureNamespace),
              ),
            );
        }
        await transaction.insert(roomDomainEvents).values({
          id: createId(),
          caseId,
          charterVersionId,
          eventType: "room_charter.changed",
          roomVersion: nextRoomVersion,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          room: await readRoomUsing(transaction, options, actorUserId, caseId),
          receipt: {
            operationId,
            commandType: charterProposalCommand,
            targetId: caseId,
            resultingVersion: nextRoomVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const replayed = await replayReceipt(
          options.database,
          actorUserId,
          charterProposalCommand,
          input.idempotencyKey,
          requestFingerprint,
          caseId,
          caseId,
        );
        if (replayed) {
          return {
            room: await readRoomSnapshot(actorUserId, caseId),
            receipt: replayed,
          };
        }
        throw new ApplicationError("conflict", { cause: error });
      }
      throw error;
    }
  }

  async function decideCharter(
    actorUserId: string,
    caseId: string,
    charterVersion: number,
    rawInput: z.input<typeof charterDecisionInputSchema>,
  ) {
    const parsed = charterDecisionInputSchema.safeParse(rawInput);
    if (
      !parsed.success ||
      charterVersion !== parsed.data.expectedPendingCharterVersion
    ) {
      throw new ApplicationError("invalid_request");
    }
    const input = parsed.data;
    const requestFingerprint = fingerprint({
      caseId,
      charterVersion,
      ...input,
      idempotencyKey: undefined,
    });
    const initialReplay = await replayReceipt(
      options.database,
      actorUserId,
      charterDecisionCommand,
      input.idempotencyKey,
      requestFingerprint,
      caseId,
      caseId,
    );
    if (initialReplay) {
      return {
        room: await readRoomSnapshot(actorUserId, caseId),
        receipt: initialReplay,
      };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        await lockRelationshipAuthorityForCaseUsing(
          transaction,
          options.fixtureNamespace,
          caseId,
        );
        await transaction.execute(sql`
          select id from repair_cases
          where id = ${caseId}
            and fixture_namespace = ${options.fixtureNamespace}
          for update
        `);
        const replayed = await replayReceipt(
          transaction,
          actorUserId,
          charterDecisionCommand,
          input.idempotencyKey,
          requestFingerprint,
          caseId,
          caseId,
        );
        if (replayed) {
          return {
            room: await readRoomUsing(
              transaction,
              options,
              actorUserId,
              caseId,
            ),
            receipt: replayed,
          };
        }
        const room = await authorizeRoomUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          caseId,
        );
        const charterState = await readCurrentCharterStateUsing(
          transaction,
          options,
          caseId,
        );
        if (
          room.roomVersion !== input.expectedRoomVersion ||
          charterState.effective.version !==
            input.expectedEffectiveCharterVersion ||
          charterState.pending?.version !== charterVersion
        ) {
          throw new ApplicationError("stale_version", {
            currentVersion: room.roomVersion,
            currentState: "room_active",
          });
        }
        if (charterState.pending.proposerUserId === actorUserId) {
          throw new ApplicationError("invalid_transition");
        }
        const existingDecisions = await transaction
          .select({
            participantUserId: roomCharterDecisions.participantUserId,
            decision: roomCharterDecisions.decision,
          })
          .from(roomCharterDecisions)
          .where(
            and(
              eq(
                roomCharterDecisions.charterVersionId,
                charterState.pending.id,
              ),
              eq(
                roomCharterDecisions.fixtureNamespace,
                options.fixtureNamespace,
              ),
            ),
          );
        if (
          existingDecisions.length !== 1 ||
          existingDecisions[0]?.participantUserId !==
            charterState.pending.proposerUserId ||
          existingDecisions[0].decision !== "approve"
        ) {
          throw new ApplicationError("internal_failure");
        }

        const currentTime = now();
        await transaction.insert(roomCharterDecisions).values({
          id: createId(),
          caseId,
          charterVersionId: charterState.pending.id,
          charterVersion,
          participantUserId: actorUserId,
          decision: input.decision,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        if (input.decision === "approve") {
          await transaction
            .update(roomCharterVersions)
            .set({ status: "superseded" })
            .where(
              and(
                eq(roomCharterVersions.id, charterState.effective.id),
                eq(
                  roomCharterVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
          await transaction
            .update(roomCharterVersions)
            .set({
              status: "effective",
              resolutionKind: "bilateral_approval",
            })
            .where(
              and(
                eq(roomCharterVersions.id, charterState.pending.id),
                eq(
                  roomCharterVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
        } else {
          await transaction
            .update(roomCharterVersions)
            .set({ status: "superseded", resolutionKind: "rejected" })
            .where(
              and(
                eq(roomCharterVersions.id, charterState.pending.id),
                eq(
                  roomCharterVersions.fixtureNamespace,
                  options.fixtureNamespace,
                ),
              ),
            );
        }
        const nextRoomVersion = room.roomVersion + 1;
        await transaction
          .update(repairCases)
          .set({ version: nextRoomVersion, updatedAt: currentTime })
          .where(
            and(
              eq(repairCases.id, caseId),
              eq(repairCases.version, input.expectedRoomVersion),
              eq(repairCases.status, "room_active"),
              eq(repairCases.fixtureNamespace, options.fixtureNamespace),
            ),
          );
        const operationId = createId();
        await transaction.insert(operationReceipts).values({
          id: operationId,
          actorUserId,
          commandType: charterDecisionCommand,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint,
          targetId: caseId,
          resultingVersion: nextRoomVersion,
          committedAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        await transaction.insert(roomDomainEvents).values({
          id: createId(),
          caseId,
          charterVersionId: charterState.pending.id,
          eventType: "room_charter.changed",
          roomVersion: nextRoomVersion,
          createdAt: currentTime,
          fixtureNamespace: options.fixtureNamespace,
        });
        return {
          room: await readRoomUsing(transaction, options, actorUserId, caseId),
          receipt: {
            operationId,
            commandType: charterDecisionCommand,
            targetId: caseId,
            resultingVersion: nextRoomVersion,
            idempotencyStatus: "created" as const,
            committedAt: currentTime.toISOString(),
          },
        };
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const replayed = await replayReceipt(
          options.database,
          actorUserId,
          charterDecisionCommand,
          input.idempotencyKey,
          requestFingerprint,
          caseId,
          caseId,
        );
        if (replayed) {
          return {
            room: await readRoomSnapshot(actorUserId, caseId),
            receipt: replayed,
          };
        }
        throw new ApplicationError("conflict", { cause: error });
      }
      throw error;
    }
  }

  async function readMessageReceiptByRoomId(
    actorUserId: string,
    roomId: string,
    rawInput: z.input<typeof messageInputSchema>,
  ) {
    const parsed = messageInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ApplicationError("invalid_request");
    const input = parsed.data;
    return options.database.transaction(
      async (transaction) => {
        const room = await authorizeRoomByIdUsing(
          transaction,
          options.fixtureNamespace,
          actorUserId,
          roomId,
        );
        const receipt = await replayReceipt(
          transaction,
          actorUserId,
          messageCommand,
          input.idempotencyKey,
          messageRequestFingerprint(room.caseId, input),
          input.clientMessageId,
          room.caseId,
        );
        if (!receipt) return { state: "not_observed" as const };
        return {
          state: "matched" as const,
          receipt: {
            operationId: receipt.operationId,
            commandType: receipt.commandType,
            targetId: receipt.targetId,
            resultingVersion: receipt.resultingVersion,
            committedAt: receipt.committedAt,
          },
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async function resolveCaseIdForRoom(actorUserId: string, roomId: string) {
    const authority = await loadRoomAuthoritySnapshotUsing(
      options.database,
      options.fixtureNamespace,
      actorUserId,
      roomId,
    );
    if (!authority) throw new ApplicationError("not_found");
    return authority.caseId;
  }

  return {
    getRoom: (actorUserId: string, caseId: string, cursor?: string) =>
      readRoomSnapshot(actorUserId, caseId, cursor),
    getRoomById: (actorUserId: string, roomId: string, cursor?: string) =>
      readRoomSnapshotById(actorUserId, roomId, cursor),
    readSharedRuntimeRequestStatusesByRoomId,
    getRepairPlan: readRepairPlanSnapshot,
    readMessageReceiptByRoomId,
    resolveCaseIdForRoom,
    activate,
    decideCharter,
    decideCharterByRoomId: async (
      actorUserId: string,
      roomId: string,
      charterVersion: number,
      input: z.input<typeof charterDecisionInputSchema>,
    ) =>
      decideCharter(
        actorUserId,
        await resolveCaseIdForRoom(actorUserId, roomId),
        charterVersion,
        input,
      ),
    proposeCharter,
    proposeCharterByRoomId: async (
      actorUserId: string,
      roomId: string,
      input: z.input<typeof charterProposalInputSchema>,
    ) =>
      proposeCharter(
        actorUserId,
        await resolveCaseIdForRoom(actorUserId, roomId),
        input,
      ),
    sendMessage,
    sendMessageByRoomId: async (
      actorUserId: string,
      roomId: string,
      input: z.input<typeof messageInputSchema>,
    ) =>
      sendMessage(
        actorUserId,
        await resolveCaseIdForRoom(actorUserId, roomId),
        input,
      ),
  };
}
