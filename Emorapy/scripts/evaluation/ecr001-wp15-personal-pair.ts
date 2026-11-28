import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { privateConversationOperationAuthorityContract } from "@/server/ai/contracts/private-conversation-operation-authority";
import type { DatabaseConnection } from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateMessages,
  privateModelRuns,
} from "@/server/data/schema/private";
import { privateRuntimeOperations } from "@/server/data/schema/private-runtime";
import { createPrivateConversationRuntime } from "@/server/domain/private/private-conversation-runtime";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { isAmbiguousPrivateConversationFailure } from "@/shared/contracts/private-conversation";

import type { Ecr001Wp15BudgetGate } from "./ecr001-wp15-budget";
import type { Ecr001Wp15BatchReceipt } from "./ecr001-wp15-batch-receipt";
import {
  createEcr001Wp15LegacyFetch,
  type Ecr001Wp15LegacyCountBoundary,
  type Ecr001Wp15LegacyFetch,
  type Ecr001Wp15LegacyFetchRequest,
} from "./ecr001-wp15-legacy-fetch";
import {
  createEcr001Wp15NativeFetch,
  type Ecr001Wp15NativeFetch,
  type Ecr001Wp15NativeFetchRequest,
} from "./ecr001-wp15-native-fetch";
import { projectEcr001Wp15GenerationRequest } from "./ecr001-wp15-wire";
import {
  readEcr001Wp15NativeAdmission,
  type Ecr001Wp15NativeAdmission,
} from "./ecr001-wp15-native-admission";
import type { Ecr001Wp15PersonalPairMaterial } from "./ecr001-wp15-personal-case-material";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export const ecr001Wp15PersonalPairPrompts = Object.freeze({
  first:
    "幫我寫兩段可以直接傳畀伴侶嘅短訊，兩段都係邀請佢傾點分家務。第一段係星期三晚上七點、喺屋企、十分鐘。第二段係星期六朝早十一點、喺公園、二十分鐘。保留兩個獨立選項。",
  followup: "請完整重列頭先兩段，只將第二段改為三十分鐘，其他照舊。",
});

type PersonalPairLane = "legacy" | "ecr";
type PersonalPairTurn = 1 | 2;
type PersonalPairSlotId =
  | "personal_legacy_1"
  | "personal_legacy_2"
  | "personal_ecr_1"
  | "personal_ecr_2";

export type Ecr001Wp15PersonalPairFetchRequest = Readonly<{
  url: string;
  method: string;
  serializedRequest: string;
  clientRequestId: string | null;
  abortSignal?: AbortSignal;
}>;

export type Ecr001Wp15PersonalPairFetchGuard = (
  request: Ecr001Wp15PersonalPairFetchRequest,
  transport: () => Promise<Response>,
) => Promise<Response>;

export function createEcr001Wp15PersonalPairLaneFetch(input: Readonly<{
  upstreamFetch: typeof globalThis.fetch;
  guard: Ecr001Wp15PersonalPairFetchGuard;
}>) {
  const fetch: typeof globalThis.fetch = async (requestInput, init) => {
    const request =
      requestInput instanceof Request && init === undefined
        ? requestInput
        : new Request(requestInput, init);
    const captured = Object.freeze({
      url: request.url,
      method: request.method.toUpperCase(),
      serializedRequest: await request.clone().text(),
      clientRequestId: request.headers.get("x-client-request-id"),
      abortSignal: request.signal,
    });
    return input.guard(captured, () => input.upstreamFetch(request));
  };
  return fetch;
}

export type Ecr001Wp15PersonalPairTurnInput = Readonly<{
  lane: PersonalPairLane;
  turn: PersonalPairTurn;
  slotId: PersonalPairSlotId;
  text: string;
  priorReplyText: string | null;
  priorReplySourceId?: string | null;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
}>;

export type Ecr001Wp15PersonalPairTurnResult<Observation> = Readonly<{
  status: "published";
  sourceMessageId: string;
  operationId: string;
  replyText: string;
  outputMessageId?: string;
  outputSourceId?: string;
  replayNoIo: boolean;
  priorReplyObserved: boolean | null;
  observation: Observation;
}>;

export type Ecr001Wp15PersonalPairNotPublished = Readonly<{
  status: "not_published";
  reason: "not_published" | "unknown" | "withheld";
  observation?: unknown;
}>;

export type Ecr001Wp15PersonalPairTurnOutcome<Observation> =
  | Ecr001Wp15PersonalPairTurnResult<Observation>
  | Ecr001Wp15PersonalPairNotPublished;

export type Ecr001Wp15PersonalPairTurnExecutor<Observation> = (
  input: Ecr001Wp15PersonalPairTurnInput,
) => Promise<Ecr001Wp15PersonalPairTurnOutcome<Observation>>;

export type Ecr001Wp15PersonalPairOptions = Readonly<{
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  material?: Ecr001Wp15PersonalPairMaterial;
}>;

type PersonalRuntimeService = Awaited<ReturnType<typeof createPrivateConversationRuntime>>["service"];
type PersonalPairNativeReplyProfile = NonNullable<
  ReturnType<typeof createPrivateConversationRuntime>["ecrDescriptor"]
>["providerProfiles"]["reply"];

export function createEcr001Wp15PersonalPairNativeFetch(input: Readonly<{
  connection: DatabaseConnection;
  fixtureNamespace: string;
  ownerId: string;
  threadId: string;
  sourceMessageId: string;
  operationKey: string;
  slotId: "personal_ecr_1" | "personal_ecr_2";
  profile: PersonalPairNativeReplyProfile;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  onVerifiedAdmission: (admission: Ecr001Wp15NativeAdmission) => void;
}>): Ecr001Wp15NativeFetch {
  const scope = Object.freeze({
    fixtureNamespace: input.fixtureNamespace,
    ownerId: input.ownerId,
    threadId: input.threadId,
    sourceMessageId: input.sourceMessageId,
    operationKey: input.operationKey,
  });

  return createEcr001Wp15NativeFetch({
    slotId: input.slotId,
    scope,
    budget: input.budget,
    receipt: input.receipt,
    resolveCountOperation: async (currentScope) =>
      input.connection.database.transaction(
        async (transaction) => {
          const operations = await transaction
            .select({
              operationId: privateRuntimeOperations.operationId,
              runId: privateModelRuns.id,
              taskId: privateModelRuns.taskId,
            })
            .from(privateRuntimeOperations)
            .innerJoin(
              privateModelRuns,
              and(
                eq(
                  privateModelRuns.fixtureNamespace,
                  privateRuntimeOperations.fixtureNamespace,
                ),
                eq(
                  privateModelRuns.ownerUserId,
                  privateRuntimeOperations.ownerUserId,
                ),
                eq(
                  privateModelRuns.threadId,
                  privateRuntimeOperations.threadId,
                ),
                eq(
                  privateModelRuns.sourceMessageId,
                  privateRuntimeOperations.sourceMessageId,
                ),
                eq(
                  privateModelRuns.id,
                  privateRuntimeOperations.operationId,
                ),
              ),
            )
            .where(
              and(
                eq(
                  privateRuntimeOperations.fixtureNamespace,
                  currentScope.fixtureNamespace,
                ),
                eq(
                  privateRuntimeOperations.ownerUserId,
                  currentScope.ownerId,
                ),
                eq(privateRuntimeOperations.threadId, currentScope.threadId),
                eq(
                  privateRuntimeOperations.sourceMessageId,
                  currentScope.sourceMessageId,
                ),
                eq(
                  privateRuntimeOperations.operationKey,
                  currentScope.operationKey,
                ),
                eq(
                  privateModelRuns.taskId,
                  privateConversationOperationAuthorityContract.taskId,
                ),
              ),
            )
            .limit(2);
          const operation = operations[0];
          if (
            operations.length !== 1 ||
            !operation ||
            operation.runId !== operation.operationId ||
            operation.taskId !== privateConversationOperationAuthorityContract.taskId
          ) {
            return null;
          }
          return { operationId: operation.operationId };
        },
        { isolationLevel: "repeatable read" },
      ),
    readVerifiedGenerationAdmission: async (request) => {
      const clientRequestId = request.request.clientRequestId;
      if (
        !clientRequestId ||
        request.slotId !== input.slotId ||
        (request.slotId !== "personal_ecr_1" &&
          request.slotId !== "personal_ecr_2")
      ) {
        return null;
      }
      const admission = await readEcr001Wp15NativeAdmission({
        database: input.connection.database,
        fixtureNamespace: request.scope.fixtureNamespace,
        operationId: request.operationId,
        clientRequestId,
        countId: request.countId,
        slotId: request.slotId,
        profile: input.profile,
        purpose: "reply",
        ordinal: 1,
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

type PersonalPairPublication = Readonly<{
  id: string;
  authorType: "private_ai";
  content: string;
}>;

type PersonalPairThreadMessage = Awaited<
  ReturnType<PersonalRuntimeService["getThreadPage"]>
>["messages"][number];

export type Ecr001Wp15PersonalPairPublicationReadback =
  | Readonly<{
      status: "published";
      replyText: string;
      publication: PersonalPairPublication;
      humanMessage: PersonalPairThreadMessage;
      visiblePublication: PersonalPairThreadMessage;
    }>
  | Readonly<{
      status: "missing";
      reason:
        | "publication_not_unique"
        | "publication_identity_mismatch"
        | "room_projection_missing";
      publicationCount: number;
    }>;

export async function readEcr001Wp15PersonalPairPublication(
  input: Readonly<{
    database: DatabaseConnection["database"];
    service: PersonalRuntimeService;
    fixtureNamespace: string;
    ownerId: string;
    threadId: string;
    sourceMessageId: string;
    sourceMessageText: string;
    operationId: string;
  }>,
): Promise<Ecr001Wp15PersonalPairPublicationReadback> {
  const publications = await input.database
    .select({
      id: privateMessages.id,
      authorType: privateMessages.authorType,
      content: privateMessages.content,
    })
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.fixtureNamespace, input.fixtureNamespace),
        eq(privateMessages.ownerUserId, input.ownerId),
        eq(privateMessages.threadId, input.threadId),
        eq(privateMessages.modelRunId, input.operationId),
      ),
    )
    .limit(2);
  if (publications.length !== 1) {
    return Object.freeze({
      status: "missing" as const,
      reason: "publication_not_unique" as const,
      publicationCount: publications.length,
    });
  }
  const publication = publications[0];
  if (
    !publication ||
    publication.authorType !== "private_ai" ||
    typeof publication.content !== "string" ||
    publication.content.length === 0
  ) {
    return Object.freeze({
      status: "missing" as const,
      reason: "publication_identity_mismatch" as const,
      publicationCount: publications.length,
    });
  }

  const page = await input.service.getThreadPage(input.ownerId, input.threadId);
  const humanMessage = page.messages.find(
    (message) =>
      message.id === input.sourceMessageId &&
      message.authorType === "human" &&
      message.content === input.sourceMessageText,
  );
  const visiblePublication = page.messages.find(
    (message) =>
      message.id === publication.id &&
      message.authorType === "private_ai" &&
      message.content === publication.content,
  );
  if (!humanMessage || !visiblePublication) {
    return Object.freeze({
      status: "missing" as const,
      reason: "room_projection_missing" as const,
      publicationCount: publications.length,
    });
  }
  return Object.freeze({
    status: "published" as const,
    replyText: publication.content,
    publication: Object.freeze({
      id: publication.id,
      authorType: "private_ai" as const,
      content: publication.content,
    }),
    humanMessage,
    visiblePublication,
  });
}

export async function executeEcr001Wp15PersonalPairTurn<Observation>(input: Readonly<{
  lane: PersonalPairLane;
  turn: PersonalPairTurn;
  slotId: PersonalPairSlotId;
  text: string;
  priorReplyText: string | null;
  priorReplySourceId?: string | null;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  service: PersonalRuntimeService;
  ownerId: string;
  threadId: string;
  operationKey: string;
  providerCallCount: () => number;
  beforeRun: (sourceMessageId: string) => Promise<void>;
  readPublishedReply: (input: Readonly<{
    sourceMessageId: string;
    operationId: string;
    text: string;
    priorReplyText: string | null;
    priorReplySourceId?: string | null;
    turn: PersonalPairTurn;
  }>) => Promise<
    | Readonly<{
        status: "published";
        replyText: string;
        priorReplyObserved: boolean | null;
        outputMessageId?: string;
        outputSourceId?: string;
        observation: Observation;
      }>
    | Readonly<{
        status: "missing";
        priorReplyObserved: boolean | null;
        observation: Observation;
      }>
  >;
}>) {
  const page = await input.service.getThreadPage(input.ownerId, input.threadId);
  const human = await input.service.appendHumanMessage(
    input.ownerId,
    input.threadId,
    {
      text: input.text,
      clientMessageId: `wp15_pair_${input.lane}_${input.turn}_${randomUUID()}`,
      expectedThreadVersion: page.version,
    },
  );
  await input.beforeRun(human.messageId);

  const result = await input.service.runPrivateConversation(
    input.ownerId,
    input.threadId,
    human.messageId,
    "success",
    input.operationKey,
  );
  if (result.latestRun?.status !== "validated" || !result.runId) {
    const failureKind = result.latestRun?.failureKind ?? null;
    return Object.freeze({
      status: "not_published" as const,
      reason: isAmbiguousPrivateConversationFailure(failureKind)
        ? ("unknown" as const)
        : result.latestRun?.status === "withheld"
          ? ("withheld" as const)
          : ("not_published" as const),
      observation: Object.freeze({
        latestRunStatus: result.latestRun?.status ?? null,
        failureKind,
      }),
    });
  }

  if (
    result.latestRun.id !== result.runId ||
    result.latestRun.sourceMessageId !== human.messageId ||
    result.latestRun.taskId !== "AI-PRI-CONVERSE-001"
  ) {
    return Object.freeze({
      status: "not_published" as const,
      reason: "unknown" as const,
      observation: Object.freeze({
        latestRunStatus: result.latestRun.status,
        runId: result.runId,
        latestRunId: result.latestRun.id,
        latestRunSourceMessageId: result.latestRun.sourceMessageId,
        expectedSourceMessageId: human.messageId,
        latestRunTaskId: result.latestRun.taskId,
      }),
    });
  }

  const published = await input.readPublishedReply({
    sourceMessageId: human.messageId,
    operationId: result.runId,
    text: input.text,
    priorReplyText: input.priorReplyText,
    ...(input.priorReplySourceId === undefined
      ? {}
      : { priorReplySourceId: input.priorReplySourceId }),
    turn: input.turn,
  });
  if (published.status === "missing" || !published.replyText) {
    return Object.freeze({
      status: "not_published" as const,
      reason: "unknown" as const,
      observation: published.observation,
    });
  }

  const callsBeforeReplay = input.providerCallCount();
  const replay = await input.service.runPrivateConversation(
    input.ownerId,
    input.threadId,
    human.messageId,
    "success",
    input.operationKey,
  );
  const replayNoIo =
    replay.idempotencyStatus === "replayed" &&
    replay.runId === result.runId &&
    input.providerCallCount() === callsBeforeReplay;

  return Object.freeze({
    status: "published" as const,
    sourceMessageId: human.messageId,
    operationId: result.runId,
    replyText: published.replyText,
    ...(published.outputMessageId === undefined
      ? {}
      : { outputMessageId: published.outputMessageId }),
    ...(published.outputSourceId === undefined
      ? {}
      : { outputSourceId: published.outputSourceId }),
    replayNoIo,
    priorReplyObserved: published.priorReplyObserved,
    observation: published.observation,
  });
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function createEcr001Wp15PersonalPairLane(input: Readonly<{
  connection: DatabaseConnection;
  environment: EnvironmentSource;
  fixtureNamespace: string;
  runtimeMode: "legacy" | "ecr_v1";
  fetch: typeof globalThis.fetch;
}>) {
  if (
    input.environment.APP_ENV !== "test" ||
    typeof input.fetch !== "function" ||
    input.fixtureNamespace.trim().length === 0
  ) {
    throw new Error("ecr001_wp15_personal_pair_fixture_only");
  }

  const identity = await input.connection.pool.query<{
    database_name: string;
  }>("select current_database() as database_name");
  if (
    identity.rows.length !== 1 ||
    identity.rows[0]?.database_name !== "emorapy_test"
  ) {
    throw new Error("ecr001_wp15_personal_pair_database_not_isolated");
  }
  const database = input.connection.database;

  const [owner] = await seedFictionalPrincipals(
    database,
    input.fixtureNamespace,
  );
  if (!owner) throw new Error("ecr001_wp15_personal_pair_owner_missing");

  const runtime = createPrivateConversationRuntime({
    environment: Object.freeze({
      ...input.environment,
      DEMO_FIXTURE_NAMESPACE: input.fixtureNamespace,
      PRIVATE_CONVERSATION_RUNTIME_MODE: input.runtimeMode,
    }),
    database,
    fetch: input.fetch,
  });
  const descriptor = runtime.ecrDescriptor;
  if (input.runtimeMode === "ecr_v1" && !descriptor) {
    throw new Error("ecr001_wp15_personal_pair_ecr_descriptor_missing");
  }
  if (input.runtimeMode === "legacy" && descriptor) {
    throw new Error("ecr001_wp15_personal_pair_legacy_descriptor_unexpected");
  }

  let attemptService: ReturnType<typeof createConversationRuntimeAttemptService> | null = null;
  if (descriptor) {
    const providerOperationService = createProviderOperationService({
      database,
      fixtureNamespace: input.fixtureNamespace,
    });
    attemptService = createConversationRuntimeAttemptService({
      database,
      fixtureNamespace: input.fixtureNamespace,
    });
    const replyProfile = descriptor.providerProfiles.reply;
    const availability = await providerOperationService.registerAvailabilityGate({
      gateId: randomUUID(),
      credentialProfileKey: replyProfile.profile.credentialProfileKey,
      projectKeyDigest: replyProfile.profile.projectKeyDigest,
      endpointClass: "responses",
      state: "available",
      revision: 1,
      notBefore: null,
      reasonCode: "synthetic_factory_availability",
      decisionDigest: digest(`factory-availability:${input.fixtureNamespace}`),
    });
    if (!availability.gateId) {
      throw new Error("ecr001_wp15_personal_pair_availability_missing");
    }

    for (const role of ["reply", "summary"] as const) {
      const semantic = await attemptService.registerProfileGate({
        profile: descriptor.providerProfiles[role],
        decision: {
          reasonCode: "synthetic_factory_profile_approval",
          decisionDigest: digest(
            `factory-profile:${input.fixtureNamespace}:${descriptor.providerProfiles[role].digest}`,
          ),
        },
      });
      if (semantic.status !== "registered") {
        throw new Error("ecr001_wp15_personal_pair_profile_gate_missing");
      }
    }
  }

  const thread = await runtime.service.getOrCreateDailyThread(owner.id);
  return Object.freeze({
    fixtureNamespace: input.fixtureNamespace,
    owner,
    runtime,
    descriptor,
    service: runtime.service,
    thread,
    attemptService,
  });
}

export type Ecr001Wp15PersonalPairLane = Awaited<
  ReturnType<typeof createEcr001Wp15PersonalPairLane>
>;

export type Ecr001Wp15PersonalPairTransportBundle = Readonly<{
  legacyFetch: typeof globalThis.fetch;
  nativeFetch: typeof globalThis.fetch;
  activateLegacy: (fetch: Ecr001Wp15LegacyFetch | null) => void;
  activateNative: (fetch: Ecr001Wp15NativeFetch | null) => void;
  legacyRequests: Ecr001Wp15LegacyFetchRequest[];
  nativeRequests: Ecr001Wp15NativeFetchRequest[];
  nativeAdmissions: Ecr001Wp15NativeAdmission[];
}>;

export function createEcr001Wp15PersonalPairTransports(input: Readonly<{
  upstreamFetch: typeof globalThis.fetch;
}>): Ecr001Wp15PersonalPairTransportBundle {
  let activeLegacyFetch: Ecr001Wp15LegacyFetch | null = null;
  let activeNativeFetch: Ecr001Wp15NativeFetch | null = null;
  const legacyRequests: Ecr001Wp15LegacyFetchRequest[] = [];
  const nativeRequests: Ecr001Wp15NativeFetchRequest[] = [];
  const nativeAdmissions: Ecr001Wp15NativeAdmission[] = [];
  const legacyFetch = createEcr001Wp15PersonalPairLaneFetch({
    upstreamFetch: input.upstreamFetch,
    guard: async (request, transport) => {
      legacyRequests.push(request);
      const selected = activeLegacyFetch;
      if (!selected) throw new Error("personal_pair_legacy_guard_missing");
      return selected(request, transport);
    },
  });
  const nativeFetch = createEcr001Wp15PersonalPairLaneFetch({
    upstreamFetch: input.upstreamFetch,
    guard: async (request, transport) => {
      nativeRequests.push(request);
      const selected = activeNativeFetch;
      if (!selected) throw new Error("personal_pair_native_guard_missing");
      return selected(request, transport);
    },
  });

  return Object.freeze({
    legacyFetch,
    nativeFetch,
    activateLegacy(fetch) {
      activeLegacyFetch = fetch;
    },
    activateNative(fetch) {
      activeNativeFetch = fetch;
    },
    legacyRequests,
    nativeRequests,
    nativeAdmissions,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function priorPersonalReplyObserved(input: Readonly<{
  lane: PersonalPairLane;
  serializedRequest: string;
  sourceId: string;
  text: string;
}>): boolean {
  let body: unknown;
  try {
    body = JSON.parse(input.serializedRequest) as unknown;
  } catch {
    return false;
  }
  if (!isRecord(body)) return false;

  if (input.lane === "legacy") {
    if (typeof body.input !== "string") return false;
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
          source.sourceId === input.sourceId &&
          source.authority === "private_ai_message_context" &&
          source.text === input.text,
      )
    );
  }

  if (!Array.isArray(body.input)) return false;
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
      envelope.sourceId === input.sourceId &&
      envelope.text === input.text
    );
  });
}

export function createEcr001Wp15PersonalPairExecutors(input: Readonly<{
  connection: DatabaseConnection;
  legacyLane: Ecr001Wp15PersonalPairLane;
  nativeLane: Ecr001Wp15PersonalPairLane;
  transports: Ecr001Wp15PersonalPairTransportBundle;
  legacyCountBoundary: Ecr001Wp15LegacyCountBoundary;
  budget: Ecr001Wp15BudgetGate;
  receipt: Ecr001Wp15BatchReceipt;
  operationKeyPrefix: string;
  providerCallCount: () => number;
  onVerifiedAdmission?: (admission: Ecr001Wp15NativeAdmission) => void;
}>): Readonly<{
  legacy: Ecr001Wp15PersonalPairTurnExecutor<unknown>;
  ecr: Ecr001Wp15PersonalPairTurnExecutor<unknown>;
}> {
  if (
    input.legacyLane.fixtureNamespace === input.nativeLane.fixtureNamespace ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{3,47}$/.test(input.operationKeyPrefix)
  ) {
    throw new Error("ecr001_wp15_personal_pair_executor_scope_invalid");
  }
  const nativeDescriptor = input.nativeLane.descriptor;
  if (!nativeDescriptor) {
    throw new Error("ecr001_wp15_personal_pair_native_descriptor_missing");
  }

  const legacy: Ecr001Wp15PersonalPairTurnExecutor<unknown> = async (
    turnInput,
  ) => {
    if (turnInput.lane !== "legacy") {
      throw new Error("ecr001_wp15_personal_pair_legacy_lane_mismatch");
    }
    const operationKey = `${input.operationKeyPrefix}-legacy-${turnInput.turn}-${randomUUID()}`;
    input.transports.activateLegacy(
      createEcr001Wp15LegacyFetch({
        slotId:
          turnInput.turn === 1 ? "personal_legacy_1" : "personal_legacy_2",
        budget: input.budget,
        receipt: input.receipt,
        countBoundary: input.legacyCountBoundary,
      }),
    );
    try {
      return await executeEcr001Wp15PersonalPairTurn<unknown>({
        ...turnInput,
        service: input.legacyLane.service,
        ownerId: input.legacyLane.owner.id,
        threadId: input.legacyLane.thread.id,
        operationKey,
        providerCallCount: input.providerCallCount,
        beforeRun: async () => undefined,
        readPublishedReply: async ({
          sourceMessageId,
          operationId,
          priorReplyText,
          priorReplySourceId,
          text,
          turn,
        }) => {
          const requests = input.transports.legacyRequests.filter(
            (request) =>
              request.url === "https://api.openai.com/v1/responses" &&
              request.clientRequestId !== null &&
              request.serializedRequest.includes(sourceMessageId),
          );
          const request = requests[0];
          const projection = request
            ? projectEcr001Wp15GenerationRequest({
                lane: "personal_legacy",
                serializedRequest: request.serializedRequest,
              })
            : null;
          if (
            requests.length !== 1 ||
            !request ||
            projection?.status !== "projected" ||
            projection.kind !== "legacy_personal_reply"
          ) {
            return {
              status: "missing" as const,
              priorReplyObserved: null,
              observation: Object.freeze({
                lane: "legacy",
                reason: "generation_wire_unverified",
                requestCount: requests.length,
              }),
            };
          }
          const readback = await readEcr001Wp15PersonalPairPublication({
            database: input.connection.database,
            service: input.legacyLane.service,
            fixtureNamespace: input.legacyLane.fixtureNamespace,
            ownerId: input.legacyLane.owner.id,
            threadId: input.legacyLane.thread.id,
            sourceMessageId,
            sourceMessageText: text,
            operationId,
          });
          const priorReplyObserved =
            priorReplyText === null
              ? null
              : priorReplySourceId !== null && priorReplySourceId !== undefined
                ? priorPersonalReplyObserved({
                    lane: "legacy",
                    serializedRequest: request.serializedRequest,
                    sourceId: priorReplySourceId,
                    text: priorReplyText,
                  })
                : false;
          if (readback.status !== "published") {
            return {
              status: "missing" as const,
              priorReplyObserved,
              observation: Object.freeze({ lane: "legacy", readback }),
            };
          }
          return {
            status: "published" as const,
            replyText: readback.replyText,
            priorReplyObserved,
            outputMessageId: readback.visiblePublication.id,
            outputSourceId: `private_message:${readback.visiblePublication.id}:v${readback.visiblePublication.version}`,
            observation: Object.freeze({
              lane: "legacy",
              slotId: turnInput.slotId,
              turn,
              requestDigest: projection.requestDigest,
              projectionDigest: projection.projectionDigest,
              model: projection.model,
              outputTokenLimit: projection.outputTokenLimit,
              clientRequestId: request.clientRequestId,
              readback,
            }),
          };
        },
      }).finally(() => input.transports.activateLegacy(null));
    } catch (error) {
      input.transports.activateLegacy(null);
      throw error;
    }
  };

  const ecr: Ecr001Wp15PersonalPairTurnExecutor<unknown> = async (
    turnInput,
  ) => {
    if (turnInput.lane !== "ecr") {
      throw new Error("ecr001_wp15_personal_pair_native_lane_mismatch");
    }
    const operationKey = `${input.operationKeyPrefix}-native-${turnInput.turn}-${randomUUID()}`;
    const slotId =
      turnInput.turn === 1 ? "personal_ecr_1" : "personal_ecr_2";
    return executeEcr001Wp15PersonalPairTurn<unknown>({
      ...turnInput,
      service: input.nativeLane.service,
      ownerId: input.nativeLane.owner.id,
      threadId: input.nativeLane.thread.id,
      operationKey,
      providerCallCount: input.providerCallCount,
      beforeRun: async (sourceMessageId) => {
        input.transports.activateNative(
          createEcr001Wp15PersonalPairNativeFetch({
            connection: input.connection,
            fixtureNamespace: input.nativeLane.fixtureNamespace,
            ownerId: input.nativeLane.owner.id,
            threadId: input.nativeLane.thread.id,
            sourceMessageId,
            operationKey,
            slotId,
            profile: nativeDescriptor.providerProfiles.reply,
            budget: input.budget,
            receipt: input.receipt,
            onVerifiedAdmission: (admission) => {
              input.transports.nativeAdmissions.push(admission);
              input.onVerifiedAdmission?.(admission);
            },
          }),
        );
      },
      readPublishedReply: async ({
        sourceMessageId,
        operationId,
        priorReplyText,
        priorReplySourceId,
        text,
        turn,
      }) => {
        const admissions = input.transports.nativeAdmissions.filter(
          (admission) => admission.operationId === operationId,
        );
        const admission = admissions[0];
        const requests = input.transports.nativeRequests.filter(
          (request) =>
            request.url === "https://api.openai.com/v1/responses" &&
            request.clientRequestId === admission?.clientRequestId,
        );
        const request = requests[0];
        const projection = request
          ? projectEcr001Wp15GenerationRequest({
              lane: "personal_ecr",
              serializedRequest: request.serializedRequest,
            })
          : null;
        if (
          admissions.length !== 1 ||
          !admission ||
          requests.length !== 1 ||
          !request ||
          projection?.status !== "projected" ||
          projection.kind !== "native_reply"
        ) {
          return {
            status: "missing" as const,
            priorReplyObserved: null,
            observation: Object.freeze({
              lane: "ecr",
              reason: "native_admission_or_wire_unverified",
              admissionCount: admissions.length,
              requestCount: requests.length,
            }),
          };
        }
        const countRequests = input.transports.nativeRequests.filter(
          (candidate) =>
            candidate.url ===
              "https://api.openai.com/v1/responses/input_tokens" &&
            candidate.clientRequestId === admission.evidence.countId,
        );
        const countRequest = countRequests[0];
        if (
          countRequests.length !== 1 ||
          !countRequest ||
          createHash("sha256")
            .update(countRequest.serializedRequest, "utf8")
            .digest("hex") !== projection.projectionDigest
        ) {
          return {
            status: "missing" as const,
            priorReplyObserved: null,
            observation: Object.freeze({
              lane: "ecr",
              reason: "native_count_wire_unverified",
              countRequestCount: countRequests.length,
            }),
          };
        }
        const readback = await readEcr001Wp15PersonalPairPublication({
          database: input.connection.database,
          service: input.nativeLane.service,
          fixtureNamespace: input.nativeLane.fixtureNamespace,
          ownerId: input.nativeLane.owner.id,
          threadId: input.nativeLane.thread.id,
          sourceMessageId,
          sourceMessageText: text,
          operationId,
        });
        const priorReplyObserved =
          priorReplyText === null
            ? null
            : priorReplySourceId !== null && priorReplySourceId !== undefined
              ? priorPersonalReplyObserved({
                  lane: "ecr",
                  serializedRequest: request.serializedRequest,
                  sourceId: priorReplySourceId,
                  text: priorReplyText,
                })
              : false;
        if (readback.status !== "published") {
          return {
            status: "missing" as const,
            priorReplyObserved,
            observation: Object.freeze({ lane: "ecr", readback }),
          };
        }
        return {
          status: "published" as const,
          replyText: readback.replyText,
          priorReplyObserved,
          outputMessageId: readback.visiblePublication.id,
          outputSourceId: readback.visiblePublication.id,
          observation: Object.freeze({
            lane: "ecr",
            slotId: admission.evidence.slotId,
            turn,
            requestDigest: projection.requestDigest,
            projectionDigest: projection.projectionDigest,
            model: projection.model,
            outputTokenLimit: projection.outputTokenLimit,
            countId: admission.evidence.countId,
            clientRequestId: request.clientRequestId,
            nodeId: admission.nodeId,
            attemptId: admission.attemptId,
            readback,
          }),
        };
      },
    }).finally(() => input.transports.activateNative(null));
  };

  return Object.freeze({ legacy, ecr });
}

export function createEcr001Wp15PersonalPair<Observation>(
  options: Ecr001Wp15PersonalPairOptions,
) {
  const { budget, receipt } = options;
  const material = Object.freeze({
    first: options.material?.first ?? ecr001Wp15PersonalPairPrompts.first,
    followup:
      options.material?.followup ?? ecr001Wp15PersonalPairPrompts.followup,
  });
  if (!material.first.trim() || !material.followup.trim()) {
    throw new Error("ecr001_wp15_personal_pair_material_invalid");
  }
  let started = false;

  async function runTurn(
    executor: Ecr001Wp15PersonalPairTurnExecutor<Observation>,
    lane: PersonalPairLane,
    turn: PersonalPairTurn,
    priorReplyText: string | null,
    priorReplySourceId: string | null,
  ): Promise<Ecr001Wp15PersonalPairTurnOutcome<Observation>> {
    const slotId: PersonalPairSlotId =
      lane === "legacy"
        ? turn === 1
          ? "personal_legacy_1"
          : "personal_legacy_2"
        : turn === 1
          ? "personal_ecr_1"
          : "personal_ecr_2";
    const result = await executor({
      lane,
      turn,
      slotId,
      text: turn === 1 ? material.first : material.followup,
      priorReplyText,
      priorReplySourceId,
      budget,
      receipt,
    });
    if (result.status === "not_published") return result;
    if (
      !result.sourceMessageId ||
      !result.operationId ||
      !result.replyText ||
      result.replayNoIo !== true ||
      (turn === 1 && result.priorReplyObserved !== null) ||
      (turn === 2 && typeof result.priorReplyObserved !== "boolean") ||
      (lane === "ecr" && turn === 2 && result.priorReplyObserved !== true)
    ) {
      throw new Error("ecr001_wp15_personal_pair_turn_unverified");
    }
    return result;
  }

  async function runLane(
    executor: Ecr001Wp15PersonalPairTurnExecutor<Observation>,
    lane: PersonalPairLane,
  ) {
    if (budget.snapshot().status === "stopped") {
      const skipped = Object.freeze({
        status: "not_run" as const,
        reason: "batch_stopped" as const,
      });
      return Object.freeze({ first: skipped, second: skipped });
    }
    const first = await runTurn(executor, lane, 1, null, null);
    if (first.status === "not_published") {
      return Object.freeze({
        first,
        second: Object.freeze({
          status: "not_run" as const,
          reason:
            first.reason === "unknown" || budget.snapshot().status === "stopped"
              ? ("batch_stopped" as const)
              : ("first_turn_not_published" as const),
        }),
      });
    }
    if (budget.snapshot().status === "stopped") {
      return Object.freeze({
        first,
        second: Object.freeze({
          status: "not_run" as const,
          reason: "batch_stopped" as const,
        }),
      });
    }
    const second = await runTurn(
      executor,
      lane,
      2,
      first.replyText,
      first.outputSourceId ?? null,
    );
    return Object.freeze({ first, second });
  }

  async function run(
    executors: Readonly<{
      legacy: Ecr001Wp15PersonalPairTurnExecutor<Observation>;
      ecr: Ecr001Wp15PersonalPairTurnExecutor<Observation>;
    }>,
  ) {
    if (started) throw new Error("ecr001_wp15_personal_pair_already_started");
    started = true;

    const legacy = await runLane(executors.legacy, "legacy");
    const legacyOutcomes = [legacy.first, legacy.second];
    const batchStopped =
      budget.snapshot().status === "stopped" ||
      legacyOutcomes.some(
        (outcome) =>
          outcome.status === "not_published" && outcome.reason === "unknown",
      );
    const ecr = batchStopped
      ? Object.freeze({
          first: Object.freeze({
            status: "not_run" as const,
            reason: "batch_stopped" as const,
          }),
          second: Object.freeze({
            status: "not_run" as const,
            reason: "batch_stopped" as const,
          }),
        })
      : await runLane(executors.ecr, "ecr");

    return Object.freeze({
      legacy,
      ecr,
      budget,
      receipt,
    });
  }

  return Object.freeze({ run, budget, receipt });
}
