import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { SharedRolloutRoomReference } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import type { FrozenConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import type { RuntimeBudgetEnvironment } from "@/server/config/runtime-budget-environment";
import type { DatabaseConnection } from "@/server/data/database";
import { sharedRuntimeOperations } from "@/server/data/schema/shared-runtime";
import { createRoomService } from "@/server/domain/room/room-service";
import { setSharedAiSourceTimeControlUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { createSharedConversationRuntime } from "@/server/domain/room/shared-conversation-runtime";
import { createSharedInterventionService } from "@/server/domain/room/shared-intervention-service";
import { readSharedScopedRolloutScopeUsing } from "@/server/domain/room/shared-scoped-rollout-scope";
import { createSharedRuntimePublicationPort } from "@/server/domain/room/shared-runtime-publication-port";
import { createSharedRuntimeWorkDriver } from "@/server/domain/room/shared-runtime-work-driver";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createSharedDirectMentionProvider } from "@/server/runtime/shared-direct-mention-provider";
import type {
  ConversationRuntimePublicationPort,
  ConversationRuntimePublicationReadInput,
  ConversationRuntimePublicationReadResult,
} from "@/server/runtime/conversation-runtime-publication-port";
import type { SharedConversationRuntime } from "@/server/domain/room/shared-conversation-runtime";
import type { SharedRuntimePublicationReceipt } from "@/server/domain/room/shared-runtime-publication-contract";
import type { SharedRuntimeWorkDriver } from "@/server/domain/room/shared-runtime-work-driver";
import type { RoomReadModel } from "@/shared/contracts/room";

import type { Ecr001Wp15BudgetGate } from "./ecr001-wp15-budget";
import type { Ecr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import {
  createEcr001Wp15LegacyFetch,
  type Ecr001Wp15LegacyCountBoundary,
  type Ecr001Wp15LegacyCountRequest,
  type Ecr001Wp15LegacyFetch,
  type Ecr001Wp15LegacyFetchRequest,
} from "./ecr001-wp15-legacy-fetch";
import {
  createEcr001Wp15NativeFetch,
  Ecr001Wp15NativeCountStop,
  type Ecr001Wp15NativeFetchRequest,
  type Ecr001Wp15NativeFetch,
  type Ecr001Wp15VerifiedNativeCount,
} from "./ecr001-wp15-native-fetch";
import {
  readEcr001Wp15NativeAdmission,
  type Ecr001Wp15NativeAdmission,
} from "./ecr001-wp15-native-admission";

type SharedPairReplyProfile = FrozenConversationRuntimeProviderProfile;
type SharedPairSlotId =
  "shared_ecr_1" | "shared_ecr_2" | "shared_long_history_1";
type SharedLongHistorySubsequentSlotId =
  "shared_long_history_2" | "shared_long_history_3" | "shared_long_history_4";
type SharedLegacySlotId = "shared_legacy_1" | "shared_legacy_2";
type SharedPairPriorReply = Readonly<{ sourceId: string; text: string }>;

export type Ecr001Wp15SharedNativeCountScope = Readonly<{
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  actorId: string;
  sourceMessageId: string;
  operationId: string;
  operationKey: string;
}>;

export type Ecr001Wp15SharedVerifiedNativeCount =
  Ecr001Wp15VerifiedNativeCount<Ecr001Wp15SharedNativeCountScope>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function legacyWireIncludesPriorReply(
  request: Ecr001Wp15LegacyFetchRequest,
  priorReply: SharedPairPriorReply,
): boolean {
  if (request.url !== "https://api.openai.com/v1/responses") return false;
  let body: unknown;
  try {
    body = JSON.parse(request.serializedRequest) as unknown;
  } catch {
    return false;
  }
  if (!isRecord(body) || typeof body.input !== "string") return false;
  let modelInput: unknown;
  try {
    modelInput = JSON.parse(body.input) as unknown;
  } catch {
    return false;
  }
  return (
    isRecord(modelInput) &&
    Array.isArray(modelInput.sources) &&
    modelInput.sources.some(
      (source) =>
        isRecord(source) &&
        source.sourceId === priorReply.sourceId &&
        source.authority === "shared_ai_message_context" &&
        source.text === priorReply.text,
    )
  );
}

function nativeWireIncludesPriorReply(
  request: Ecr001Wp15NativeFetchRequest,
  priorReply: SharedPairPriorReply,
): boolean {
  if (request.url !== "https://api.openai.com/v1/responses") return false;
  let body: unknown;
  try {
    body = JSON.parse(request.serializedRequest) as unknown;
  } catch {
    return false;
  }
  if (!isRecord(body) || !Array.isArray(body.input)) return false;
  return body.input.some((item) => {
    if (
      !isRecord(item) ||
      item.type !== "message" ||
      item.role !== "assistant" ||
      typeof item.content !== "string"
    ) {
      return false;
    }
    let envelope: unknown;
    try {
      envelope = JSON.parse(item.content) as unknown;
    } catch {
      return false;
    }
    return (
      isRecord(envelope) &&
      envelope.kind === "assistant_message" &&
      envelope.sourceId === priorReply.sourceId &&
      envelope.text === priorReply.text
    );
  });
}

export type Ecr001Wp15SharedPairRoomFixture = Readonly<{
  fixtureNamespace: string;
  caseId: string;
  cursorSecret: string;
  maya: Readonly<{ id: string }>;
  daniel: Readonly<{ id: string }>;
  room: Pick<ReturnType<typeof createRoomService>, "getRoom" | "sendMessage">;
}>;

type SharedPairRoomSendResult = Awaited<
  ReturnType<Ecr001Wp15SharedPairRoomFixture["room"]["sendMessage"]>
>;

export type Ecr001Wp15SharedPairLegacyLane = Readonly<{
  provider: ReturnType<typeof createSharedDirectMentionProvider>;
  service: ReturnType<typeof createSharedInterventionService>;
  fixture: Ecr001Wp15SharedPairRoomFixture;
  reference: SharedRolloutRoomReference;
  executeTurn: (
    input: Readonly<{
      actorId: string;
      triggerText: string;
      slotId: SharedLegacySlotId;
      budget: Ecr001Wp15BudgetGate;
      receipt: Ecr001Wp15BatchReceipt;
      countBoundary: Ecr001Wp15LegacyCountBoundary;
      upstreamGuard: Ecr001Wp15SharedPairLegacyUpstreamGuard;
      providerCallCount: () => number;
      priorReply?: SharedPairPriorReply;
    }>,
  ) => Promise<
    Readonly<{
      turn: Ecr001Wp15SharedPairLegacyTurn;
      readback: NonNullable<Ecr001Wp15SharedPairLegacyReadback>;
      request: SharedPairRoomSendResult;
      replayNoIo: boolean;
      outputSourceId: string;
      priorReplyObserved: boolean | null;
    }>
  >;
}>;

export type Ecr001Wp15SharedPairNativeLane = Readonly<{
  fixture: Ecr001Wp15SharedPairRoomFixture;
  runtime: SharedConversationRuntime;
  roomService: ReturnType<typeof createRoomService>;
  driver: SharedRuntimeWorkDriver;
  publicationPort: ConversationRuntimePublicationPort<SharedRuntimePublicationReceipt>;
  executeTurn: (
    input: Readonly<{
      actorId: string;
      triggerText: string;
      slotId: SharedPairSlotId;
      budget: Ecr001Wp15BudgetGate;
      receipt: Ecr001Wp15BatchReceipt;
      onVerifiedAdmission?: (admission: Ecr001Wp15NativeAdmission) => void;
      onVerifiedCount?: (count: Ecr001Wp15SharedVerifiedNativeCount) => void;
      priorReply?: SharedPairPriorReply;
    }>,
  ) => Promise<
    | Readonly<{
        status: "published";
        actorId: string;
        triggerId: string;
        operationId: string;
        outputMessageId: string;
        replyText: string;
        priorReplyObserved: boolean | null;
        replayNoIo: boolean;
        requestsUsed: number;
        page: Awaited<ReturnType<SharedRuntimeWorkDriver["runPage"]>>;
      }>
    | Readonly<{
        status: "not_published";
        reason: string;
        actorId?: string;
        triggerId?: string;
        operationId?: string;
        page?: Awaited<ReturnType<SharedRuntimeWorkDriver["runPage"]>>;
      }>
  >;
}>;

export type Ecr001Wp15SharedPairLegacyOutboundRequest =
  Ecr001Wp15LegacyCountRequest | Ecr001Wp15LegacyFetchRequest;

export type Ecr001Wp15SharedPairLegacyUpstreamGuard = (
  request: Ecr001Wp15SharedPairLegacyOutboundRequest,
  transport: () => Promise<Response>,
) => Promise<Response>;

export function createEcr001Wp15SharedPairLegacyFetch(
  input: Readonly<{
    slotId: SharedLegacySlotId;
    budget: Ecr001Wp15BudgetGate;
    receipt: Ecr001Wp15BatchReceipt;
    countBoundary: Ecr001Wp15LegacyCountBoundary;
    upstreamGuard: Ecr001Wp15SharedPairLegacyUpstreamGuard;
  }>,
): Ecr001Wp15LegacyFetch {
  const guardedFetch = createEcr001Wp15LegacyFetch({
    slotId: input.slotId,
    budget: input.budget,
    receipt: input.receipt,
    countBoundary: input.countBoundary,
  });

  return (request, transport) =>
    guardedFetch(request, () => input.upstreamGuard(request, transport));
}

type SharedPairLegacyService = Pick<
  ReturnType<typeof createSharedInterventionService>,
  "request"
>;
type SharedPairLegacyCommand = Parameters<
  SharedPairLegacyService["request"]
>[2];
type SharedPairLegacyServiceResult = Awaited<
  ReturnType<SharedPairLegacyService["request"]>
>;

export type Ecr001Wp15SharedPairLegacyTurn = Readonly<{
  actorId: string;
  caseId: string;
  command: SharedPairLegacyCommand;
  triggerText: string;
  result: SharedPairLegacyServiceResult;
  operationId: string;
  outputMessageId: string;
  replyText: string;
}>;

export async function executeEcr001Wp15SharedPairLegacyTurn(
  input: Readonly<{
    service: SharedPairLegacyService;
    actorId: string;
    caseId: string;
    command: SharedPairLegacyCommand;
    triggerText: string;
  }>,
): Promise<Ecr001Wp15SharedPairLegacyTurn> {
  const result = await input.service.request(
    input.actorId,
    input.caseId,
    input.command,
  );
  const message = result.result.message;
  if (
    result.receipt.commandType !== "shared_intervention.request" ||
    result.receipt.targetId !== input.caseId ||
    result.receipt.idempotencyStatus !== "created" ||
    result.receipt.operationId.trim().length === 0 ||
    message.authorType !== "shared_facilitator" ||
    message.authorUserId !== null ||
    message.text.trim().length === 0
  ) {
    throw new Error("ecr001_shared_legacy_turn_identity_unverified");
  }

  return Object.freeze({
    actorId: input.actorId,
    caseId: input.caseId,
    command: input.command,
    triggerText: input.triggerText,
    result,
    operationId: result.receipt.operationId,
    outputMessageId: message.id,
    replyText: message.text,
  });
}

export type Ecr001Wp15SharedPairLegacyReadback = Readonly<{
  rooms: readonly [RoomReadModel, RoomReadModel];
  replyText: string;
}> | null;

export async function readEcr001Wp15SharedPairLegacyReadback(
  input: Readonly<{
    roomId: string;
    caseId: string;
    participantIds: readonly [string, string];
    turn: Ecr001Wp15SharedPairLegacyTurn;
    readRoom: (actorId: string, caseId: string) => Promise<RoomReadModel>;
  }>,
): Promise<Ecr001Wp15SharedPairLegacyReadback> {
  const { turn } = input;
  if (
    input.participantIds[0] === input.participantIds[1] ||
    !input.participantIds.includes(turn.actorId) ||
    turn.caseId !== input.caseId ||
    turn.result.receipt.operationId !== turn.operationId ||
    turn.result.receipt.commandType !== "shared_intervention.request" ||
    turn.result.receipt.targetId !== input.caseId ||
    turn.result.result.message.id !== turn.outputMessageId ||
    turn.result.result.message.text !== turn.replyText
  ) {
    return null;
  }

  const rooms = await Promise.all([
    input.readRoom(input.participantIds[0], input.caseId),
    input.readRoom(input.participantIds[1], input.caseId),
  ] as const);
  if (
    rooms.some(
      (room) => room.roomId !== input.roomId || room.caseId !== input.caseId,
    )
  ) {
    return null;
  }

  for (const room of rooms) {
    const trigger = room.messages.find(
      ({ id }) => id === turn.command.directMentionMessageId,
    );
    if (
      trigger?.authorType !== "human" ||
      trigger.authorUserId !== turn.actorId ||
      trigger.text !== turn.triggerText ||
      trigger.facilitatorRequestStatus !== "published"
    ) {
      return null;
    }

    const reply = room.messages.find(({ id }) => id === turn.outputMessageId);
    if (
      reply?.authorType !== "shared_facilitator" ||
      reply.authorUserId !== null ||
      reply.text !== turn.replyText ||
      reply.text.trim().length === 0
    ) {
      return null;
    }
  }

  return {
    rooms,
    replyText: turn.replyText,
  };
}

type SharedPairBudgetEnvironment = Exclude<
  RuntimeBudgetEnvironment,
  { profileId: "disabled" }
>;

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export async function createEcr001Wp15SharedPairLegacyLane(
  input: Readonly<{
    connection: DatabaseConnection;
    fixture: Ecr001Wp15SharedPairRoomFixture;
    configuration: OpenAIEnvironment;
    budgetEnvironment: SharedPairBudgetEnvironment;
    upstreamFetch: typeof globalThis.fetch;
    now?: () => Date;
  }>,
): Promise<Ecr001Wp15SharedPairLegacyLane> {
  const now = input.now ?? (() => new Date());
  const { fixture } = input;
  const qualificationDigest = sha256(
    `${fixture.fixtureNamespace}:short-batch-legacy-qualified`,
  );
  const environment: Record<string, string | undefined> = {
    CTX_SHARED_AI_ROLLOUT_MODE: "public",
    CTX_SHARED_AI_PUBLIC_QUALIFICATION_DIGEST: qualificationDigest,
  };
  let activeLegacyFetch: Ecr001Wp15LegacyFetch | null = null;
  const capturedLegacyRequests: Ecr001Wp15LegacyFetchRequest[] = [];
  const providerFetch: typeof globalThis.fetch = async (requestInput, init) => {
    const request =
      requestInput instanceof Request && init === undefined
        ? requestInput
        : new Request(requestInput, init);
    const selectedFetch = activeLegacyFetch;
    if (!selectedFetch) {
      throw new Error("ecr001_shared_legacy_lane_guard_missing");
    }
    const captured: Ecr001Wp15LegacyFetchRequest = Object.freeze({
      url: request.url,
      method: request.method.toUpperCase(),
      serializedRequest: await request.clone().text(),
      clientRequestId: request.headers.get("x-client-request-id"),
      abortSignal: request.signal,
    });
    capturedLegacyRequests.push(captured);
    return selectedFetch(captured, () => input.upstreamFetch(request));
  };
  const providerOptions = {
    database: input.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
    configuration: input.configuration,
    environment,
    budgetEnvironment: input.budgetEnvironment,
    now,
    fetch: providerFetch,
    readRolloutScopeUsing: (
      database: Parameters<typeof readSharedScopedRolloutScopeUsing>[0],
      reference: SharedRolloutRoomReference,
    ) =>
      readSharedScopedRolloutScopeUsing(
        database,
        fixture.fixtureNamespace,
        reference,
      ),
  };
  const profileCandidate = createSharedDirectMentionProvider(providerOptions);
  environment.CTX_SHARED_AI_PUBLIC_PROFILE_DIGEST =
    profileCandidate.profile.digest;
  const provider = createSharedDirectMentionProvider(providerOptions);
  const providerOperationService = createProviderOperationService({
    database: input.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
    now,
  });
  const availability = await providerOperationService.registerAvailabilityGate({
    gateId: randomUUID(),
    credentialProfileKey: provider.profile.profile.credentialProfileKey,
    projectKeyDigest: provider.profile.profile.projectKeyDigest,
    endpointClass: "responses",
    state: "available",
    revision: 1,
    notBefore: null,
    reasonCode: "synthetic_short_batch_available",
    decisionDigest: sha256(
      `${fixture.fixtureNamespace}:short-batch-legacy-availability`,
    ),
  });
  if (!availability.gateId) {
    throw new Error("ecr001_shared_legacy_availability_missing");
  }
  const qualification = await providerOperationService.registerSemanticBreaker({
    breakerId: randomUUID(),
    providerExecutionProfile: provider.profile.profile,
    revision: 1,
    reasonCode: "synthetic_short_batch_qualified",
    decisionDigest: qualificationDigest,
  });
  if (!qualification.breakerId) {
    throw new Error("ecr001_shared_legacy_qualification_missing");
  }
  const service = createSharedInterventionService({
    database: input.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
    now,
    sourceTimeRuntime: {
      mode: "enforced",
      expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      selectorRevision: sharedAiSourceTimeSelectorRevision,
      modelProvider: "openai",
    },
    directMentionProvider: provider,
  });
  const room = await fixture.room.getRoom(fixture.maya.id, fixture.caseId);
  const reference = Object.freeze({
    roomId: room.roomId,
    caseId: fixture.caseId,
  });

  return Object.freeze({
    provider,
    service,
    fixture,
    reference,
    async executeTurn(turnInput) {
      if (
        turnInput.actorId !== fixture.maya.id &&
        turnInput.actorId !== fixture.daniel.id
      ) {
        throw new Error("ecr001_shared_legacy_actor_out_of_scope");
      }
      const before = await fixture.room.getRoom(
        turnInput.actorId,
        fixture.caseId,
      );
      const requestStart = capturedLegacyRequests.length;
      const triggerId = randomUUID();
      const request = await fixture.room.sendMessage(
        turnInput.actorId,
        fixture.caseId,
        {
          text: turnInput.triggerText,
          clientMessageId: triggerId,
          expectedRoomVersion: before.roomVersion,
          facilitatorRequested: true,
          idempotencyKey: `ecr001-short-batch-legacy-send-${triggerId}`,
        },
      );
      const command = Object.freeze({
        directMentionMessageId: triggerId,
        expectedRoomVersion: request.room.roomVersion,
        expectedCharterVersion: request.room.charter.version,
        idempotencyKey: `ecr001-short-batch-legacy-run-${triggerId}`,
      });
      const previous = activeLegacyFetch;
      activeLegacyFetch = createEcr001Wp15SharedPairLegacyFetch({
        slotId: turnInput.slotId,
        budget: turnInput.budget,
        receipt: turnInput.receipt,
        countBoundary: turnInput.countBoundary,
        upstreamGuard: turnInput.upstreamGuard,
      });
      let turn: Ecr001Wp15SharedPairLegacyTurn;
      try {
        turn = await executeEcr001Wp15SharedPairLegacyTurn({
          service,
          actorId: turnInput.actorId,
          caseId: fixture.caseId,
          command,
          triggerText: turnInput.triggerText,
        });
      } finally {
        activeLegacyFetch = previous;
      }
      const readback = await readEcr001Wp15SharedPairLegacyReadback({
        roomId: reference.roomId,
        caseId: fixture.caseId,
        participantIds: [fixture.maya.id, fixture.daniel.id],
        turn,
        readRoom: (actorId, caseId) => fixture.room.getRoom(actorId, caseId),
      });
      if (readback === null) {
        throw new Error("ecr001_shared_legacy_readback_unverified");
      }
      const callsBeforeReplay = turnInput.providerCallCount();
      const replay = await service.request(
        turnInput.actorId,
        fixture.caseId,
        turn.command,
      );
      const replayNoIo =
        replay.receipt.idempotencyStatus === "replayed" &&
        replay.receipt.operationId === turn.operationId &&
        turnInput.providerCallCount() === callsBeforeReplay;
      const priorReplyObserved = turnInput.priorReply
        ? capturedLegacyRequests
            .slice(requestStart)
            .some((captured) =>
              legacyWireIncludesPriorReply(captured, turnInput.priorReply!),
            )
        : null;
      return Object.freeze({
        turn,
        readback,
        request,
        replayNoIo,
        outputSourceId: `message:${turn.outputMessageId}:v1`,
        priorReplyObserved,
      });
    },
  });
}

export async function createEcr001Wp15SharedPairNativeLane(
  input: Readonly<{
    connection: DatabaseConnection;
    fixture: Ecr001Wp15SharedPairRoomFixture;
    databaseUrl: string;
    runtimeEnvironment: Readonly<Record<string, string | undefined>>;
    deploymentPolicy: unknown;
    upstreamFetch: typeof globalThis.fetch;
    now?: () => Date;
  }>,
): Promise<Ecr001Wp15SharedPairNativeLane> {
  if (
    input.runtimeEnvironment.APP_ENV !== "test" ||
    input.runtimeEnvironment.DATABASE_URL !== input.databaseUrl ||
    input.runtimeEnvironment.DEMO_FIXTURE_NAMESPACE !==
      input.fixture.fixtureNamespace
  ) {
    throw new Error("ecr001_shared_native_runtime_environment_scope_mismatch");
  }
  const now = input.now ?? (() => new Date());
  const { fixture } = input;
  let activeNativeFetch: Ecr001Wp15NativeFetch | null = null;
  let upstreamRequestCount = 0;
  const capturedNativeRequests: Ecr001Wp15NativeFetchRequest[] = [];
  const fetch: typeof globalThis.fetch = async (requestInput, init) => {
    const request =
      requestInput instanceof Request && init === undefined
        ? requestInput
        : new Request(requestInput, init);
    upstreamRequestCount += 1;
    const selectedFetch = activeNativeFetch;
    if (!selectedFetch) {
      throw new Error("ecr001_shared_native_lane_guard_missing");
    }
    const captured: Ecr001Wp15NativeFetchRequest = Object.freeze({
      url: request.url,
      method: request.method.toUpperCase(),
      serializedRequest: await request.clone().text(),
      clientRequestId: request.headers.get("x-client-request-id"),
    });
    capturedNativeRequests.push(captured);
    return selectedFetch(captured, () => input.upstreamFetch(request));
  };
  const runtime = createSharedConversationRuntime({
    database: input.connection.database,
    environment: input.runtimeEnvironment,
    deploymentPolicy: input.deploymentPolicy,
    fetch,
  });
  const attemptService = createConversationRuntimeAttemptService({
    database: input.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
  });
  const providerOperationService = createProviderOperationService({
    database: input.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
    now,
  });
  const replyProfile = runtime.descriptor.providerProfiles.reply;
  const summaryProfile = runtime.descriptor.providerProfiles.summary;
  const availability = await providerOperationService.registerAvailabilityGate({
    gateId: randomUUID(),
    credentialProfileKey: replyProfile.profile.credentialProfileKey,
    projectKeyDigest: replyProfile.profile.projectKeyDigest,
    endpointClass: "responses",
    state: "available",
    revision: 1,
    notBefore: null,
    reasonCode: "synthetic_short_batch_native_available",
    decisionDigest: sha256(
      `${fixture.fixtureNamespace}:short-batch-native-availability`,
    ),
  });
  if (!availability.gateId) {
    throw new Error("ecr001_shared_native_availability_missing");
  }
  for (const [index, profile] of [
    runtime.descriptor.providerProfiles.reply,
    runtime.descriptor.providerProfiles.summary,
  ].entries()) {
    const semantic = await attemptService.registerProfileGate({
      profile,
      decision: {
        reasonCode:
          index === 0
            ? "synthetic_short_batch_native_reply"
            : "synthetic_short_batch_native_summary",
        decisionDigest: sha256(
          `${fixture.fixtureNamespace}:short-batch-native-profile:${profile.digest}`,
        ),
      },
    });
    if (semantic.status !== "registered") {
      throw new Error("ecr001_shared_native_profile_gate_missing");
    }
  }
  await setSharedAiSourceTimeControlUsing(
    input.connection.database,
    fixture.fixtureNamespace,
    { executionState: "enforced", now: now() },
  );
  const roomService = createRoomService({
    database: input.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
    cursorSecret: fixture.cursorSecret,
    now,
    sourceTimeEnvironment: {
      mode: "enforced",
      expectedCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      selectorRevision: sharedAiSourceTimeSelectorRevision,
    },
    sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
    sharedRuntimeAdmission: runtime.admission,
  });
  const room = await roomService.getRoom(fixture.maya.id, fixture.caseId);
  const publicationPort = createSharedRuntimePublicationPort({
    database: input.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
    supportedPublicationRuntimeRevisions: [runtime.admission.runtimeRevision],
  });
  const driver = createSharedRuntimeWorkDriver({
    database: input.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
    runtimeRevision: runtime.admission.runtimeRevision,
    policyRevision: runtime.admission.policyRevision,
    executor: runtime.executor,
    roomScopes: [{ roomId: room.roomId, caseId: fixture.caseId }],
  });

  return Object.freeze({
    fixture,
    runtime,
    roomService,
    driver,
    publicationPort,
    async executeTurn(turnInput) {
      if (
        turnInput.actorId !== fixture.maya.id &&
        turnInput.actorId !== fixture.daniel.id
      ) {
        throw new Error("ecr001_shared_native_actor_out_of_scope");
      }
      const requestStart = capturedNativeRequests.length;
      const before = await roomService.getRoom(
        turnInput.actorId,
        fixture.caseId,
      );
      const triggerId = randomUUID();
      const request = await roomService.sendMessage(
        turnInput.actorId,
        fixture.caseId,
        {
          text: turnInput.triggerText,
          clientMessageId: triggerId,
          expectedRoomVersion: before.roomVersion,
          facilitatorRequested: true,
          requestKind: "direct_conversation",
          idempotencyKey: `ecr001-short-batch-native-${turnInput.slotId}-${triggerId}`,
        },
      );
      const intents = await input.connection.database
        .select({
          operationId: sharedRuntimeOperations.operationId,
          roomId: sharedRuntimeOperations.roomId,
          caseId: sharedRuntimeOperations.caseId,
          actorId: sharedRuntimeOperations.actorUserId,
          sourceMessageId: sharedRuntimeOperations.sourceMessageId,
          operationKey: sharedRuntimeOperations.operationKey,
        })
        .from(sharedRuntimeOperations)
        .where(
          and(
            eq(
              sharedRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(sharedRuntimeOperations.caseId, fixture.caseId),
            eq(sharedRuntimeOperations.roomId, room.roomId),
            eq(sharedRuntimeOperations.actorUserId, turnInput.actorId),
            eq(sharedRuntimeOperations.sourceMessageId, triggerId),
          ),
        )
        .limit(2);
      if (intents.length !== 1) {
        return Object.freeze({
          status: "not_published" as const,
          reason: "unknown:intent_identity_unverified",
        });
      }
      const [stored] = intents;
      if (
        !stored ||
        stored.roomId !== room.roomId ||
        stored.caseId !== fixture.caseId ||
        stored.actorId !== turnInput.actorId ||
        stored.sourceMessageId !== triggerId
      ) {
        return Object.freeze({
          status: "not_published" as const,
          reason: "unknown:intent_identity_mismatch",
        });
      }
      const intentScope = {
        roomId: stored.roomId,
        caseId: stored.caseId,
        actor_user_id: stored.actorId,
        source_message_id: stored.sourceMessageId,
        operation_id: stored.operationId,
        operation_key: stored.operationKey,
      };
      const selectedGuard = createEcr001Wp15SharedPairNativeFetch({
        connection: input.connection,
        fixtureNamespace: fixture.fixtureNamespace,
        roomId: intentScope.roomId,
        caseId: intentScope.caseId,
        actorId: intentScope.actor_user_id,
        sourceMessageId: intentScope.source_message_id,
        operationId: intentScope.operation_id,
        operationKey: intentScope.operation_key,
        slotId: turnInput.slotId,
        ...(turnInput.slotId === "shared_long_history_1"
          ? {
              subsequentSlotIds: [
                "shared_long_history_2",
                "shared_long_history_3",
                "shared_long_history_4",
              ] as const,
            }
          : {}),
        profile: replyProfile,
        ...(turnInput.slotId === "shared_long_history_1"
          ? { summaryProfile }
          : {}),
        budget: turnInput.budget,
        receipt: turnInput.receipt,
        onVerifiedAdmission: turnInput.onVerifiedAdmission ?? (() => undefined),
        ...(turnInput.onVerifiedCount === undefined
          ? {}
          : { onVerifiedCount: turnInput.onVerifiedCount }),
      });
      const beforeRunRequestCount = upstreamRequestCount;
      const previous = activeNativeFetch;
      activeNativeFetch = selectedGuard;
      let page: Awaited<ReturnType<SharedRuntimeWorkDriver["runPage"]>>;
      try {
        page = await driver.runPage();
      } catch (error) {
        if (error instanceof Ecr001Wp15NativeCountStop) {
          return Object.freeze({
            status: "not_published" as const,
            reason: error.reason,
            actorId: turnInput.actorId,
            triggerId,
            operationId: intentScope.operation_id,
          });
        }
        throw error;
      } finally {
        activeNativeFetch = previous;
      }
      if (
        page.status !== "ok" ||
        page.roomStatuses.length !== 1 ||
        page.roomStatuses[0] !== "published"
      ) {
        if (page.roomStatuses.includes("not_completed")) {
          const currentRoom = await roomService.getRoom(
            turnInput.actorId,
            fixture.caseId,
          );
          const currentTrigger = currentRoom.messages.find(
            ({ id }) => id === triggerId,
          );
          if (
            currentTrigger?.authorType === "human" &&
            currentTrigger.facilitatorRequestStatus === "delivery_unknown"
          ) {
            return Object.freeze({
              status: "not_published" as const,
              reason: "unknown:delivery_unknown",
              actorId: turnInput.actorId,
              triggerId,
              operationId: intentScope.operation_id,
              page,
            });
          }
          if (
            currentTrigger?.authorType === "human" &&
            currentTrigger.facilitatorRequestStatus === "withheld"
          ) {
            return Object.freeze({
              status: "not_published" as const,
              reason: "withheld:known_terminal",
              actorId: turnInput.actorId,
              triggerId,
              operationId: intentScope.operation_id,
              page,
            });
          }
        }
        return Object.freeze({
          status: "not_published" as const,
          reason: `driver:${page.status}:${page.roomStatuses.join(",")}`,
          actorId: turnInput.actorId,
          triggerId,
          operationId: intentScope.operation_id,
          page,
        });
      }
      const publication = await readEcr001Wp15SharedPairPublication({
        publicationPort,
        fixtureNamespace: fixture.fixtureNamespace,
        roomId: room.roomId,
        caseId: fixture.caseId,
        actorId: turnInput.actorId,
        participantIds: [fixture.maya.id, fixture.daniel.id],
        operationId: intentScope.operation_id,
        triggerSourceId: triggerId,
        readRoom: (actorId, caseId) => roomService.getRoom(actorId, caseId),
      });
      if (publication.status !== "published") {
        return Object.freeze({
          status: "not_published" as const,
          reason: `unknown:publication_${publication.status}:${publication.reason}`,
          actorId: turnInput.actorId,
          triggerId,
          operationId: intentScope.operation_id,
          page,
        });
      }
      const callsBeforeReplay = upstreamRequestCount;
      const replay = await roomService.sendMessage(
        turnInput.actorId,
        fixture.caseId,
        {
          text: turnInput.triggerText,
          clientMessageId: triggerId,
          expectedRoomVersion: before.roomVersion,
          facilitatorRequested: true,
          requestKind: "direct_conversation",
          idempotencyKey: `ecr001-short-batch-native-${turnInput.slotId}-${triggerId}`,
        },
      );
      const replayIntents = await input.connection.database
        .select({ operationId: sharedRuntimeOperations.operationId })
        .from(sharedRuntimeOperations)
        .where(
          and(
            eq(
              sharedRuntimeOperations.fixtureNamespace,
              fixture.fixtureNamespace,
            ),
            eq(sharedRuntimeOperations.caseId, fixture.caseId),
            eq(sharedRuntimeOperations.roomId, room.roomId),
            eq(sharedRuntimeOperations.actorUserId, turnInput.actorId),
            eq(sharedRuntimeOperations.sourceMessageId, triggerId),
          ),
        )
        .limit(2);
      const replayNoIo =
        replay.receipt.idempotencyStatus === "replayed" &&
        replay.receipt.operationId === request.receipt.operationId &&
        replayIntents.length === 1 &&
        replayIntents[0]?.operationId === intentScope.operation_id &&
        upstreamRequestCount === callsBeforeReplay;
      const priorReplyObserved = turnInput.priorReply
        ? capturedNativeRequests
            .slice(requestStart)
            .some((captured) =>
              nativeWireIncludesPriorReply(captured, turnInput.priorReply!),
            )
        : null;
      return Object.freeze({
        status: "published" as const,
        actorId: turnInput.actorId,
        triggerId,
        operationId: intentScope.operation_id,
        outputMessageId: publication.outputMessageId,
        replyText: publication.replyText,
        priorReplyObserved,
        replayNoIo,
        requestsUsed: upstreamRequestCount - beforeRunRequestCount,
        page,
      });
    },
  });
}

export function createEcr001Wp15SharedPairNativeFetch(
  input: Readonly<{
    connection: DatabaseConnection;
    fixtureNamespace: string;
    roomId: string;
    caseId: string;
    actorId: string;
    sourceMessageId: string;
    operationId: string;
    operationKey: string;
    slotId: SharedPairSlotId;
    subsequentSlotIds?: readonly SharedLongHistorySubsequentSlotId[];
    profile: SharedPairReplyProfile;
    summaryProfile?: SharedPairReplyProfile;
    budget: Ecr001Wp15BudgetGate;
    receipt: Ecr001Wp15BatchReceipt;
    onVerifiedAdmission: (admission: Ecr001Wp15NativeAdmission) => void;
    onVerifiedCount?: (count: Ecr001Wp15SharedVerifiedNativeCount) => void;
  }>,
): Ecr001Wp15NativeFetch {
  const longHistory = input.slotId === "shared_long_history_1";
  if (
    longHistory !== (input.subsequentSlotIds !== undefined) ||
    (longHistory &&
      input.subsequentSlotIds?.join(",") !==
        "shared_long_history_2,shared_long_history_3,shared_long_history_4") ||
    (longHistory && !input.summaryProfile)
  ) {
    throw new Error("ecr001_shared_native_slot_sequence_invalid");
  }
  const scope = Object.freeze({
    fixtureNamespace: input.fixtureNamespace,
    roomId: input.roomId,
    caseId: input.caseId,
    actorId: input.actorId,
    sourceMessageId: input.sourceMessageId,
    operationId: input.operationId,
    operationKey: input.operationKey,
  });

  return createEcr001Wp15NativeFetch({
    slotId: input.slotId,
    ...(input.subsequentSlotIds === undefined
      ? {}
      : { subsequentSlotIds: input.subsequentSlotIds }),
    scope,
    budget: input.budget,
    receipt: input.receipt,
    ...(input.onVerifiedCount === undefined
      ? {}
      : { onVerifiedCount: input.onVerifiedCount }),
    resolveCountOperation: async (currentScope) => {
      const operations = await input.connection.database
        .select({ operationId: sharedRuntimeOperations.operationId })
        .from(sharedRuntimeOperations)
        .where(
          and(
            eq(
              sharedRuntimeOperations.fixtureNamespace,
              currentScope.fixtureNamespace,
            ),
            eq(sharedRuntimeOperations.roomId, currentScope.roomId),
            eq(sharedRuntimeOperations.caseId, currentScope.caseId),
            eq(sharedRuntimeOperations.actorUserId, currentScope.actorId),
            eq(
              sharedRuntimeOperations.sourceMessageId,
              currentScope.sourceMessageId,
            ),
            eq(sharedRuntimeOperations.operationId, currentScope.operationId),
            eq(sharedRuntimeOperations.operationKey, currentScope.operationKey),
          ),
        )
        .limit(2);
      if (operations.length !== 1) return null;
      const operation = operations[0];
      if (!operation) return null;
      return { operationId: operation.operationId };
    },
    readVerifiedGenerationAdmission: async (request) => {
      const clientRequestId = request.request.clientRequestId;
      if (!clientRequestId || request.operationId !== scope.operationId) {
        return null;
      }
      const expected =
        request.slotId === "shared_long_history_1"
          ? {
              profile: input.summaryProfile,
              purpose: "compaction" as const,
              ordinal: 1,
            }
          : request.slotId === "shared_long_history_2"
            ? {
                profile: input.profile,
                purpose: "reply" as const,
                ordinal: 2,
              }
            : request.slotId === "shared_long_history_3"
              ? {
                  profile: input.profile,
                  purpose: "tool_continuation" as const,
                  ordinal: 3,
                }
              : request.slotId === "shared_long_history_4"
                ? {
                    profile: input.profile,
                    purpose: "tool_continuation" as const,
                    ordinal: 4,
                  }
                : request.slotId === input.slotId
                  ? {
                      profile: input.profile,
                      purpose: "reply" as const,
                      ordinal: 1,
                    }
                  : null;
      if (!expected?.profile) return null;
      const admission = await readEcr001Wp15NativeAdmission({
        database: input.connection.database,
        fixtureNamespace: request.scope.fixtureNamespace,
        operationId: request.operationId,
        clientRequestId,
        countId: request.countId,
        slotId: request.slotId,
        profile: expected.profile,
        purpose: expected.purpose,
        ordinal: expected.ordinal,
        requestDigest: request.projection.requestDigest,
        projectionDigest: request.projection.projectionDigest,
        model: request.projection.model,
        outputTokenLimit: request.projection.outputTokenLimit,
      });
      if (!admission) return null;
      input.onVerifiedAdmission(admission);
      return {
        operationId: admission.operationId,
        evidence: admission.evidence,
      };
    },
  });
}

export type Ecr001Wp15SharedPairPublicationReadback =
  | Readonly<{
      status: "published";
      receipt: SharedRuntimePublicationReceipt;
      outputMessageId: string;
      replyText: string;
    }>
  | Readonly<{
      status: "unverified";
      reason:
        | "publication_not_found"
        | "publication_unavailable"
        | "publication_identity_mismatch"
        | "room_projection_missing";
    }>;

export async function readEcr001Wp15SharedPairPublication(
  input: Readonly<{
    publicationPort: Readonly<{
      read: (
        readInput: ConversationRuntimePublicationReadInput,
      ) => Promise<
        ConversationRuntimePublicationReadResult<SharedRuntimePublicationReceipt>
      >;
    }>;
    fixtureNamespace: string;
    roomId: string;
    caseId: string;
    actorId: string;
    participantIds: readonly [string, string];
    operationId: string;
    triggerSourceId: string;
    readRoom: (actorId: string, caseId: string) => Promise<RoomReadModel>;
  }>,
): Promise<Ecr001Wp15SharedPairPublicationReadback> {
  const result = await input.publicationPort.read({
    principalId: input.actorId,
    threadId: input.roomId,
    operationId: input.operationId,
  });
  if (result.status !== "found") {
    return Object.freeze({
      status: "unverified" as const,
      reason:
        result.status === "not_found"
          ? ("publication_not_found" as const)
          : ("publication_unavailable" as const),
    });
  }

  const { receipt } = result;
  if (
    receipt.fixtureNamespace !== input.fixtureNamespace ||
    receipt.operationId !== input.operationId ||
    receipt.threadId !== input.roomId ||
    receipt.roomId !== input.roomId ||
    receipt.caseId !== input.caseId ||
    receipt.actorId !== input.actorId ||
    receipt.trigger.sourceId !== input.triggerSourceId ||
    result.outputMessageId !== receipt.outputMessageId ||
    new Set(input.participantIds).size !== 2 ||
    [...receipt.participantUserIds].sort().join("\0") !==
      [...input.participantIds].sort().join("\0")
  ) {
    return Object.freeze({
      status: "unverified" as const,
      reason: "publication_identity_mismatch" as const,
    });
  }

  const rooms = await Promise.all(
    input.participantIds.map((participantId) =>
      input.readRoom(participantId, input.caseId),
    ),
  );
  const visibleMessages = rooms.map((room) => {
    const trigger = room.messages.find(
      ({ id }) => id === input.triggerSourceId,
    );
    const output = room.messages.find(
      ({ id }) => id === result.outputMessageId,
    );
    if (
      trigger?.authorType !== "human" ||
      trigger.authorUserId !== receipt.actorId ||
      trigger?.facilitatorRequestStatus !== "published" ||
      !output ||
      output.authorType !== "shared_facilitator" ||
      output.authorUserId !== null ||
      output.text.trim().length === 0
    ) {
      return null;
    }
    return output;
  });
  const firstVisible = visibleMessages[0];
  if (
    !firstVisible ||
    createHash("sha256").update(firstVisible.text, "utf8").digest("hex") !==
      receipt.outputContentHash ||
    visibleMessages.some(
      (message) => message === null || message.text !== firstVisible.text,
    )
  ) {
    return Object.freeze({
      status: "unverified" as const,
      reason: "room_projection_missing" as const,
    });
  }

  return Object.freeze({
    status: "published" as const,
    receipt,
    outputMessageId: result.outputMessageId,
    replyText: firstVisible.text,
  });
}
