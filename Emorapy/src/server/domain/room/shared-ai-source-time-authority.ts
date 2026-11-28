import { createHash, randomUUID } from "node:crypto";

import { and, asc, desc, eq, isNull, lte, sql } from "drizzle-orm";

import type {
  SharedAiSourceTimeEnvironment,
  SharedAiSourceTimeMode,
} from "@/server/config/shared-ai-source-time-environment";
import {
  sharedAiSourceTimeCompatibilityRevision,
  sharedAiSourceTimeSelectorRevision,
} from "@/server/config/shared-ai-source-time-environment";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  aiInterventions,
  decisionCoreManifestItems,
  decisionCoreManifests,
  relationshipParticipants,
  relationshipRooms,
  relationships,
  roomMessageRetrospectiveGrants,
  roomMessageRetrospectiveGrantParticipants,
  roomMessageRetrospectiveGrantSources,
  roomMessages,
  sharedAiSourceTimeControls,
  sharedAiSourceTimeReceipts,
} from "@/server/data/schema";
import { readCurrentLivingMemoryHistoricalDependenciesUsing } from "@/server/domain/living-memory/living-memory-public-response-historical-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

type SourceTimeTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];
export type SourceTimeDatabase = EmorapyDatabase | SourceTimeTransaction;
type DecisionCoreManifestTaskId =
  (typeof decisionCoreManifests.$inferSelect)["taskId"];

export type SharedAiSourceTimePurpose =
  "shared_conversation" | "facilitator_intervention";

export type SharedAiSourceTimeRuntime = SharedAiSourceTimeEnvironment &
  Readonly<{ modelProvider: "fake" | "openai" }>;

export type SharedAiSourceTimeQualification = Readonly<{
  status: "unavailable" | "mismatch" | "enforced";
  observedCompatibilityRevision: number | null;
  observedSelectorRevision: string | null;
}>;

export type EligibleConversationMessage = Readonly<{
  messageId: string;
  messageVersion: number;
  messageSequence: number;
  roomVersion: number;
  authorType: "human" | "shared_facilitator";
  authorUserId: string | null;
  exactText: string;
  createdAt: Date;
  facilitatorRequested: boolean;
  sourceAuthorFutureUseVersion: number | null;
}>;

type SelectedRoomMessageRow = EligibleConversationMessage &
  Readonly<{
    invalidatedAt: Date | null;
    charterVersionAtCreation: number | null;
    creationSharedAiUseClass:
      "ordinary_allowed" | "ordinary_prohibited" | "legacy_unknown" | null;
    sourceAuthorFutureUseVersion: number | null;
    sourceAuthorFutureUseState:
      | "eligible"
      | "withdrawn"
      | "deleted_or_ineligible"
      | "legacy_unknown"
      | null;
    retrospectiveGrantId: string | null;
    retrospectiveGrantVersion: number | null;
    futureSharedAiUseStatus:
      "eligible" | "prohibited" | "legacy_unknown" | null;
    sourceTimeCompatibilityRevision: number | null;
    producingModelCompatibilityDigest: string | null;
  }>;

export const sharedAiSourceTimeScanLimit = 64;
const sharedAiHistoricalDependencyDepth = 8;

type MessageEligibilityMemo = Map<string, Promise<boolean>>;

type MessageEligibilityInput = Readonly<{
  fixtureNamespace: string;
  caseId: string;
  roomId: string;
  purpose: SharedAiSourceTimePurpose;
  participantUserIds: ReadonlySet<string>;
  message: SelectedRoomMessageRow;
  now: Date;
  aiPath: ReadonlySet<string>;
  remainingAiDepth: number;
  memo: MessageEligibilityMemo;
}>;

function sha256(value: unknown) {
  return createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
}

export function sharedAiSourceTimeSourceSetDigest(
  messages: readonly Readonly<{
    messageId: string;
    messageVersion: number;
    sourceAuthorFutureUseVersion: number | null;
  }>[],
) {
  return sha256(
    messages.map((message) => ({
      id: message.messageId,
      version: message.messageVersion,
      futureUseVersion: message.sourceAuthorFutureUseVersion,
    })),
  );
}

export function deriveRoomMessageSourceTime(
  charter: Readonly<{
    version: number;
    mode: "listen" | "mention" | "guide";
  }>,
) {
  const ordinaryAllowed = charter.mode !== "listen";
  return {
    charterVersionAtCreation: charter.version,
    creationSharedAiUseClass: ordinaryAllowed
      ? ("ordinary_allowed" as const)
      : ("ordinary_prohibited" as const),
    sourceAuthorFutureUseVersion: 1,
    sourceAuthorFutureUseState: "eligible" as const,
    retrospectiveGrantId: null,
    retrospectiveGrantVersion: null,
    futureSharedAiUseStatus: ordinaryAllowed
      ? ("eligible" as const)
      : ("prohibited" as const),
    sourceTimeCompatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
    sourceTimeMigrationProvenance: "new_write",
  };
}

export function historicalAiCompatibilityDigest(
  input: Readonly<{
    taskId: string;
    taskVersion: string;
    promptVersion: string;
    schemaVersion: string;
    manifestHash: string;
    compatibilityRevision: number;
  }>,
) {
  return sha256({
    contract: "historical_ai_compatibility.v1",
    ...input,
  });
}

export async function ensureSharedAiSourceTimeControlUsing(
  database: SourceTimeDatabase,
  fixtureNamespace: string,
) {
  await database
    .insert(sharedAiSourceTimeControls)
    .values({
      fixtureNamespace,
      compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      selectorRevision: sharedAiSourceTimeSelectorRevision,
      executionState: "disabled",
    })
    .onConflictDoNothing();
}

export async function setSharedAiSourceTimeControlUsing(
  database: SourceTimeDatabase,
  fixtureNamespace: string,
  input: Readonly<{
    executionState: "disabled" | "enforced";
    now: Date;
  }>,
) {
  await database
    .insert(sharedAiSourceTimeControls)
    .values({
      fixtureNamespace,
      compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
      selectorRevision: sharedAiSourceTimeSelectorRevision,
      executionState: input.executionState,
      activatedAt: input.executionState === "enforced" ? input.now : null,
      updatedAt: input.now,
    })
    .onConflictDoUpdate({
      target: sharedAiSourceTimeControls.fixtureNamespace,
      set: {
        compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
        selectorRevision: sharedAiSourceTimeSelectorRevision,
        executionState: input.executionState,
        activatedAt: input.executionState === "enforced" ? input.now : null,
        updatedAt: input.now,
      },
    });
}

async function readControlUsing(
  database: SourceTimeDatabase,
  fixtureNamespace: string,
  lock?: "share",
) {
  const query = database
    .select({
      compatibilityRevision: sharedAiSourceTimeControls.compatibilityRevision,
      selectorRevision: sharedAiSourceTimeControls.selectorRevision,
      executionState: sharedAiSourceTimeControls.executionState,
    })
    .from(sharedAiSourceTimeControls)
    .where(eq(sharedAiSourceTimeControls.fixtureNamespace, fixtureNamespace));
  const [control] =
    lock === "share" ? await query.for("share").limit(1) : await query.limit(1);
  return control ?? null;
}

function sourceTimeControlMatches(
  control: Awaited<ReturnType<typeof readControlUsing>>,
  runtime: SharedAiSourceTimeEnvironment,
) {
  return (
    classifySourceTimeQualification(control, runtime).status === "enforced"
  );
}

function classifySourceTimeQualification(
  control: Awaited<ReturnType<typeof readControlUsing>>,
  runtime: SharedAiSourceTimeEnvironment,
): SharedAiSourceTimeQualification {
  const observedCompatibilityRevision = control?.compatibilityRevision ?? null;
  const observedSelectorRevision = control?.selectorRevision ?? null;
  if (!control || control.executionState !== "enforced") {
    return {
      status: "unavailable",
      observedCompatibilityRevision,
      observedSelectorRevision,
    };
  }
  if (runtime.mode !== "enforced") {
    return {
      status: "unavailable",
      observedCompatibilityRevision,
      observedSelectorRevision,
    };
  }
  if (
    control.compatibilityRevision !== runtime.expectedCompatibilityRevision ||
    control.selectorRevision !== runtime.selectorRevision
  ) {
    return {
      status: "mismatch",
      observedCompatibilityRevision,
      observedSelectorRevision,
    };
  }
  return {
    status: "enforced",
    observedCompatibilityRevision,
    observedSelectorRevision,
  };
}

export async function readSharedAiSourceTimeQualificationUsing(
  database: SourceTimeDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    runtime: SharedAiSourceTimeEnvironment;
  }>,
): Promise<SharedAiSourceTimeQualification> {
  const control = await readControlUsing(database, input.fixtureNamespace);
  return classifySourceTimeQualification(control, input.runtime);
}

export async function isSharedAiSourceTimeSelectionEnabledUsing(
  database: SourceTimeDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    runtime: SharedAiSourceTimeEnvironment;
  }>,
) {
  if (input.runtime.mode !== "enforced") return false;
  const control = await readControlUsing(database, input.fixtureNamespace);
  return sourceTimeControlMatches(control, input.runtime);
}

export async function lockSharedAiSourceTimeControlForDispatchUsing(
  transaction: SourceTimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    runtime: SharedAiSourceTimeEnvironment;
  }>,
): Promise<boolean> {
  if (input.runtime.mode !== "enforced") return false;
  const control = await readControlUsing(
    transaction,
    input.fixtureNamespace,
    "share",
  );
  return sourceTimeControlMatches(control, input.runtime);
}

export async function recordSharedAiSourceTimeReceiptUsing(
  database: SourceTimeDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    operationId: string | null;
    caseId: string | null;
    taskId: DecisionCoreManifestTaskId;
    purpose: SharedAiSourceTimePurpose;
    phase: "selection" | "dispatch" | "publication";
    runtimeMode: SharedAiSourceTimeMode;
    compatibilityRevision: number | null;
    selectedSourceCount: number;
    omittedSourceCount: number;
    sourceSetDigest: string | null;
    outcome: "allowed" | "denied";
    reasonCode: string;
    providerHandoffAllowed: boolean;
    createdAt: Date;
  }>,
) {
  const selectorRevision =
    input.compatibilityRevision === null
      ? null
      : sharedAiSourceTimeSelectorRevision;
  const [inserted] = await database
    .insert(sharedAiSourceTimeReceipts)
    .values({
      id: randomUUID(),
      operationId: input.operationId,
      caseId: input.caseId,
      taskId: input.taskId,
      purpose: input.purpose,
      phase: input.phase,
      runtimeMode: input.runtimeMode,
      compatibilityRevision: input.compatibilityRevision,
      selectorRevision,
      selectedSourceCount: input.selectedSourceCount,
      omittedSourceCount: input.omittedSourceCount,
      sourceSetDigest: input.sourceSetDigest,
      outcome: input.outcome,
      reasonCode: input.reasonCode,
      providerHandoffAllowed: input.providerHandoffAllowed,
      createdAt: input.createdAt,
      fixtureNamespace: input.fixtureNamespace,
    })
    .onConflictDoNothing()
    .returning({ id: sharedAiSourceTimeReceipts.id });
  if (inserted) return;

  if (input.operationId === null) {
    throw new ApplicationError("conflict", {
      currentState: "source_time_receipt_conflict",
    });
  }
  const [existing] = await database
    .select({
      caseId: sharedAiSourceTimeReceipts.caseId,
      taskId: sharedAiSourceTimeReceipts.taskId,
      purpose: sharedAiSourceTimeReceipts.purpose,
      runtimeMode: sharedAiSourceTimeReceipts.runtimeMode,
      compatibilityRevision: sharedAiSourceTimeReceipts.compatibilityRevision,
      selectorRevision: sharedAiSourceTimeReceipts.selectorRevision,
      selectedSourceCount: sharedAiSourceTimeReceipts.selectedSourceCount,
      omittedSourceCount: sharedAiSourceTimeReceipts.omittedSourceCount,
      sourceSetDigest: sharedAiSourceTimeReceipts.sourceSetDigest,
      outcome: sharedAiSourceTimeReceipts.outcome,
      reasonCode: sharedAiSourceTimeReceipts.reasonCode,
      providerHandoffAllowed: sharedAiSourceTimeReceipts.providerHandoffAllowed,
    })
    .from(sharedAiSourceTimeReceipts)
    .where(
      and(
        eq(sharedAiSourceTimeReceipts.fixtureNamespace, input.fixtureNamespace),
        eq(sharedAiSourceTimeReceipts.operationId, input.operationId),
        eq(sharedAiSourceTimeReceipts.phase, input.phase),
      ),
    )
    .limit(1);
  if (
    !existing ||
    existing.caseId !== input.caseId ||
    existing.taskId !== input.taskId ||
    existing.purpose !== input.purpose ||
    existing.runtimeMode !== input.runtimeMode ||
    existing.compatibilityRevision !== input.compatibilityRevision ||
    existing.selectorRevision !== selectorRevision ||
    existing.selectedSourceCount !== input.selectedSourceCount ||
    existing.omittedSourceCount !== input.omittedSourceCount ||
    existing.sourceSetDigest !== input.sourceSetDigest ||
    existing.outcome !== input.outcome ||
    existing.reasonCode !== input.reasonCode ||
    existing.providerHandoffAllowed !== input.providerHandoffAllowed
  ) {
    throw new ApplicationError("conflict", {
      currentState: "source_time_receipt_conflict",
    });
  }
}

export async function assertSharedAiSourceTimeGateUsing(
  database: SourceTimeDatabase,
  input: Readonly<{
    runtime: SharedAiSourceTimeRuntime;
    fixtureNamespace: string;
    operationId: string | null;
    caseId: string;
    taskId: DecisionCoreManifestTaskId;
    purpose: SharedAiSourceTimePurpose;
    phase: "selection" | "dispatch";
    directMentionProviderIntegrated?: boolean;
    now: Date;
  }>,
) {
  const control = await readControlUsing(database, input.fixtureNamespace);
  let reasonCode: string | null = null;
  if (input.runtime.mode === "disabled") reasonCode = "runtime_disabled";
  if (input.runtime.mode === "shadow") reasonCode = "shadow_zero_handoff";
  if (!control) reasonCode ??= "control_missing";
  if (control?.executionState !== "enforced") {
    reasonCode ??= "control_disabled";
  }
  if (
    control &&
    (control.compatibilityRevision !==
      input.runtime.expectedCompatibilityRevision ||
      control.selectorRevision !== input.runtime.selectorRevision)
  ) {
    reasonCode ??= "compatibility_mismatch";
  }
  if (
    input.phase === "dispatch" &&
    input.runtime.modelProvider === "openai" &&
    !(
      input.taskId === "AI-SHR-CONVERSE-001" &&
      input.purpose === "shared_conversation" &&
      input.directMentionProviderIntegrated
    )
  ) {
    reasonCode ??= "provider_control_plane_not_integrated";
  }
  if (reasonCode) {
    await recordSharedAiSourceTimeReceiptUsing(database, {
      fixtureNamespace: input.fixtureNamespace,
      operationId: input.operationId,
      caseId: input.caseId,
      taskId: input.taskId,
      purpose: input.purpose,
      phase: input.phase,
      runtimeMode: input.runtime.mode,
      compatibilityRevision: control?.compatibilityRevision ?? null,
      selectedSourceCount: 0,
      omittedSourceCount: 0,
      sourceSetDigest: null,
      outcome: "denied",
      reasonCode,
      providerHandoffAllowed: false,
      createdAt: input.now,
    });
    throw new ApplicationError("model_unavailable", {
      currentState: reasonCode,
    });
  }
  return control!;
}

const roomMessageSelection = {
  messageId: roomMessages.id,
  messageVersion: roomMessages.version,
  messageSequence: roomMessages.messageSequence,
  roomVersion: roomMessages.roomVersion,
  authorType: roomMessages.authorType,
  authorUserId: roomMessages.authorUserId,
  exactText: roomMessages.displayContent,
  createdAt: roomMessages.createdAt,
  facilitatorRequested: roomMessages.facilitatorRequested,
  invalidatedAt: roomMessages.invalidatedAt,
  charterVersionAtCreation: roomMessages.charterVersionAtCreation,
  creationSharedAiUseClass: roomMessages.creationSharedAiUseClass,
  sourceAuthorFutureUseVersion: roomMessages.sourceAuthorFutureUseVersion,
  sourceAuthorFutureUseState: roomMessages.sourceAuthorFutureUseState,
  retrospectiveGrantId: roomMessages.retrospectiveGrantId,
  retrospectiveGrantVersion: roomMessages.retrospectiveGrantVersion,
  futureSharedAiUseStatus: roomMessages.futureSharedAiUseStatus,
  sourceTimeCompatibilityRevision: roomMessages.sourceTimeCompatibilityRevision,
  producingModelCompatibilityDigest:
    roomMessages.producingModelCompatibilityDigest,
} as const;

async function hasCurrentRetrospectiveGrantUsing(
  database: SourceTimeDatabase,
  fixtureNamespace: string,
  caseId: string,
  roomId: string,
  purpose: SharedAiSourceTimePurpose,
  participantUserIds: ReadonlySet<string>,
  message: SelectedRoomMessageRow,
  now: Date,
) {
  if (
    !message.retrospectiveGrantId ||
    !message.retrospectiveGrantVersion ||
    !message.messageSequence ||
    !message.authorUserId ||
    !message.sourceAuthorFutureUseVersion
  ) {
    return false;
  }
  const [grant] = await database
    .select({
      id: roomMessageRetrospectiveGrants.id,
      version: roomMessageRetrospectiveGrants.version,
      participantSetVersion:
        roomMessageRetrospectiveGrants.participantSetVersion,
      participantSetDigest: roomMessageRetrospectiveGrants.participantSetDigest,
      relationshipId: relationshipRooms.relationshipId,
    })
    .from(roomMessageRetrospectiveGrants)
    .innerJoin(
      roomMessageRetrospectiveGrantSources,
      and(
        eq(
          roomMessageRetrospectiveGrantSources.grantId,
          roomMessageRetrospectiveGrants.id,
        ),
        eq(
          roomMessageRetrospectiveGrantSources.grantVersion,
          roomMessageRetrospectiveGrants.version,
        ),
      ),
    )
    .innerJoin(
      relationshipRooms,
      and(
        eq(relationshipRooms.id, roomMessageRetrospectiveGrants.roomId),
        eq(relationshipRooms.caseId, roomMessageRetrospectiveGrants.caseId),
        eq(
          relationshipRooms.fixtureNamespace,
          roomMessageRetrospectiveGrants.fixtureNamespace,
        ),
      ),
    )
    .innerJoin(
      relationships,
      and(
        eq(relationships.id, relationshipRooms.relationshipId),
        eq(
          relationships.fixtureNamespace,
          roomMessageRetrospectiveGrants.fixtureNamespace,
        ),
      ),
    )
    .where(
      and(
        eq(roomMessageRetrospectiveGrants.id, message.retrospectiveGrantId),
        eq(
          roomMessageRetrospectiveGrants.version,
          message.retrospectiveGrantVersion,
        ),
        eq(roomMessageRetrospectiveGrants.purpose, purpose),
        eq(roomMessageRetrospectiveGrants.status, "effective"),
        sql`${roomMessageRetrospectiveGrants.expiresAt} > ${now}`,
        eq(roomMessageRetrospectiveGrants.fixtureNamespace, fixtureNamespace),
        eq(roomMessageRetrospectiveGrants.caseId, caseId),
        eq(roomMessageRetrospectiveGrants.roomId, roomId),
        eq(relationships.status, "linked"),
        eq(
          relationships.version,
          roomMessageRetrospectiveGrants.participantSetVersion,
        ),
        sql`${roomMessageRetrospectiveGrants.fromSequence} <= ${message.messageSequence}`,
        sql`${roomMessageRetrospectiveGrants.throughSequence} >= ${message.messageSequence}`,
        eq(roomMessageRetrospectiveGrantSources.messageId, message.messageId),
        eq(
          roomMessageRetrospectiveGrantSources.messageVersion,
          message.messageVersion,
        ),
        eq(
          roomMessageRetrospectiveGrantSources.messageSequence,
          message.messageSequence,
        ),
        eq(
          roomMessageRetrospectiveGrantSources.sourceUserId,
          message.authorUserId,
        ),
        eq(
          roomMessageRetrospectiveGrantSources.sourceAuthorFutureUseVersion,
          message.sourceAuthorFutureUseVersion,
        ),
        eq(
          roomMessageRetrospectiveGrantSources.contentHash,
          sha256(message.exactText),
        ),
      ),
    )
    .limit(1);
  if (!grant) return false;
  const currentParticipants = await database
    .select({
      userId: relationshipParticipants.userId,
      version: relationshipParticipants.version,
      accessEndedAt: relationshipParticipants.accessEndedAt,
    })
    .from(relationshipParticipants)
    .where(
      and(
        eq(relationshipParticipants.relationshipId, grant.relationshipId),
        eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
      ),
    )
    .orderBy(asc(relationshipParticipants.userId));
  if (
    currentParticipants.length !== 2 ||
    currentParticipants.some(
      (participant) => participant.accessEndedAt !== null,
    ) ||
    participantUserIds.size !== currentParticipants.length ||
    currentParticipants.some(
      (participant) => !participantUserIds.has(participant.userId),
    )
  ) {
    return false;
  }
  const exactCurrentParticipants = currentParticipants.map((participant) => ({
    userId: participant.userId,
    version: participant.version,
  }));
  if (sha256(exactCurrentParticipants) !== grant.participantSetDigest) {
    return false;
  }
  const participantSnapshot = await database
    .select({
      userId: roomMessageRetrospectiveGrantParticipants.participantUserId,
      version: roomMessageRetrospectiveGrantParticipants.participantVersion,
    })
    .from(roomMessageRetrospectiveGrantParticipants)
    .where(
      and(
        eq(roomMessageRetrospectiveGrantParticipants.grantId, grant.id),
        eq(
          roomMessageRetrospectiveGrantParticipants.grantVersion,
          grant.version,
        ),
      ),
    )
    .orderBy(asc(roomMessageRetrospectiveGrantParticipants.participantUserId));
  return (
    participantSnapshot.length === exactCurrentParticipants.length &&
    sha256(participantSnapshot) === grant.participantSetDigest &&
    participantSnapshot.every(
      (participant, index) =>
        participant.userId === exactCurrentParticipants[index]?.userId &&
        participant.version === exactCurrentParticipants[index]?.version,
    )
  );
}

function messageEligibilityMemoKey(
  message: SelectedRoomMessageRow,
  remainingAiDepth: number,
) {
  return `${message.messageId}:v${message.messageVersion}:remaining-ai-depth:${remainingAiDepth}`;
}

function isMessageEligibleUsing(
  database: SourceTimeDatabase,
  input: MessageEligibilityInput,
): Promise<boolean> {
  if (input.aiPath.has(input.message.messageId)) {
    return Promise.resolve(false);
  }

  const memoKey = messageEligibilityMemoKey(
    input.message,
    input.remainingAiDepth,
  );
  const cached = input.memo.get(memoKey);
  if (cached) return cached;

  const eligibility = Promise.resolve().then(() =>
    evaluateMessageEligibilityUsing(database, input),
  );
  input.memo.set(memoKey, eligibility);
  return eligibility;
}

async function evaluateMessageEligibilityUsing(
  database: SourceTimeDatabase,
  input: MessageEligibilityInput,
): Promise<boolean> {
  const message = input.message;
  if (
    message.invalidatedAt ||
    !message.messageSequence ||
    message.messageVersion < 1 ||
    !message.charterVersionAtCreation ||
    !message.sourceAuthorFutureUseVersion ||
    message.sourceAuthorFutureUseState !== "eligible" ||
    message.sourceTimeCompatibilityRevision !==
      sharedAiSourceTimeCompatibilityRevision ||
    message.creationSharedAiUseClass === "legacy_unknown" ||
    message.futureSharedAiUseStatus !== "eligible"
  ) {
    return false;
  }
  const creationAllowed =
    message.creationSharedAiUseClass === "ordinary_allowed" ||
    (message.creationSharedAiUseClass === "ordinary_prohibited" &&
      (await hasCurrentRetrospectiveGrantUsing(
        database,
        input.fixtureNamespace,
        input.caseId,
        input.roomId,
        input.purpose,
        input.participantUserIds,
        message,
        input.now,
      )));
  if (!creationAllowed) return false;
  if (message.authorType === "human") {
    return (
      Boolean(message.authorUserId) &&
      input.participantUserIds.has(message.authorUserId!) &&
      message.producingModelCompatibilityDigest === null
    );
  }
  if (
    message.authorUserId !== null ||
    !message.producingModelCompatibilityDigest ||
    input.remainingAiDepth <= 0
  ) {
    return false;
  }
  const [producer] = await database
    .select({
      interventionId: aiInterventions.id,
      executionKind: aiInterventions.executionKind,
      taskId: aiInterventions.taskId,
      taskVersion: aiInterventions.taskVersion,
      promptVersion: aiInterventions.promptVersion,
      schemaVersion: aiInterventions.schemaVersion,
      manifestId: aiInterventions.manifestId,
      sourceTimeCompatibilityRevision:
        aiInterventions.sourceTimeCompatibilityRevision,
      sourceTimeSelectorRevision: aiInterventions.sourceTimeSelectorRevision,
      sourceTimeSourceSetDigest: aiInterventions.sourceTimeSourceSetDigest,
    })
    .from(aiInterventions)
    .where(
      and(
        eq(aiInterventions.displayMessageId, message.messageId),
        eq(aiInterventions.status, "displayed"),
        isNull(aiInterventions.invalidatedAt),
        eq(aiInterventions.caseId, input.caseId),
        eq(aiInterventions.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!producer) return false;

  const dependencyIdentities:
    | readonly Readonly<{
        messageId: string;
        messageVersion: number;
        messageSequence: number | null;
        contentHash: string;
        sourceId: string;
      }>[]
    | null =
    producer.executionKind === "living_memory_two_stage"
      ? ((
          await readCurrentLivingMemoryHistoricalDependenciesUsing(database, {
            fixtureNamespace: input.fixtureNamespace,
            interventionId: producer.interventionId,
            caseId: input.caseId,
            roomId: input.roomId,
            displayMessageId: message.messageId,
            displayMessageVersion: message.messageVersion,
            displayMessageSequence: message.messageSequence,
            producingModelCompatibilityDigest:
              message.producingModelCompatibilityDigest,
            currentTime: input.now,
          })
        )?.map((dependency) => ({
          ...dependency,
          sourceId: `message:${dependency.messageId}:v${dependency.messageVersion}`,
        })) ?? null)
      : await (async () => {
          if (
            producer.executionKind !== "single_model" ||
            !producer.manifestId ||
            !producer.taskId ||
            !producer.taskVersion ||
            !producer.promptVersion ||
            !producer.schemaVersion ||
            producer.sourceTimeCompatibilityRevision !==
              sharedAiSourceTimeCompatibilityRevision ||
            producer.sourceTimeSelectorRevision !==
              sharedAiSourceTimeSelectorRevision ||
            !producer.sourceTimeSourceSetDigest
          ) {
            return null;
          }
          const [manifest] = await database
            .select({ manifestHash: decisionCoreManifests.manifestHash })
            .from(decisionCoreManifests)
            .where(
              and(
                eq(decisionCoreManifests.id, producer.manifestId),
                eq(decisionCoreManifests.caseId, input.caseId),
                eq(decisionCoreManifests.operationId, producer.interventionId),
                eq(decisionCoreManifests.taskId, producer.taskId),
                eq(
                  decisionCoreManifests.fixtureNamespace,
                  input.fixtureNamespace,
                ),
              ),
            )
            .limit(1);
          if (!manifest) return null;
          const expectedDigest = historicalAiCompatibilityDigest({
            taskId: producer.taskId,
            taskVersion: producer.taskVersion,
            promptVersion: producer.promptVersion,
            schemaVersion: producer.schemaVersion,
            manifestHash: manifest.manifestHash,
            compatibilityRevision: sharedAiSourceTimeCompatibilityRevision,
          });
          if (message.producingModelCompatibilityDigest !== expectedDigest) {
            return null;
          }
          const dependencies = await database
            .select({
              subjectType: decisionCoreManifestItems.subjectType,
              sourceId: decisionCoreManifestItems.sourceId,
              sourceVersion: decisionCoreManifestItems.sourceVersion,
              contentHash: decisionCoreManifestItems.contentHash,
              roomMessageId: decisionCoreManifestItems.roomMessageId,
            })
            .from(decisionCoreManifestItems)
            .where(
              eq(decisionCoreManifestItems.manifestId, producer.manifestId),
            )
            .orderBy(asc(decisionCoreManifestItems.ordinal));
          if (
            dependencies.length === 0 ||
            dependencies.some(
              (dependency) =>
                dependency.subjectType !== "room_message" ||
                !dependency.roomMessageId,
            )
          ) {
            return null;
          }
          return dependencies.map((dependency) => ({
            messageId: dependency.roomMessageId!,
            messageVersion: dependency.sourceVersion,
            messageSequence: null,
            contentHash: dependency.contentHash,
            sourceId: dependency.sourceId,
          }));
        })();
  if (!dependencyIdentities?.length) return false;

  const nextAiPath = new Set(input.aiPath);
  nextAiPath.add(message.messageId);
  const directDependencySources: SelectedRoomMessageRow[] = [];
  for (const dependency of dependencyIdentities) {
    const [source] = await database
      .select(roomMessageSelection)
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.id, dependency.messageId),
          eq(roomMessages.version, dependency.messageVersion),
          eq(roomMessages.caseId, input.caseId),
          eq(roomMessages.roomId, input.roomId),
          eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        ),
      )
      .limit(1);
    if (
      !source ||
      !source.messageSequence ||
      source.messageSequence >= message.messageSequence ||
      (dependency.messageSequence !== null &&
        dependency.messageSequence !== source.messageSequence) ||
      dependency.sourceId !==
        `message:${source.messageId}:v${source.messageVersion}` ||
      dependency.contentHash !== sha256(source.exactText)
    ) {
      return false;
    }
    directDependencySources.push(source as SelectedRoomMessageRow);
  }
  if (
    producer.executionKind === "single_model" &&
    sharedAiSourceTimeSourceSetDigest(directDependencySources) !==
      producer.sourceTimeSourceSetDigest
  ) {
    return false;
  }
  for (const source of directDependencySources) {
    if (
      !(await isMessageEligibleUsing(database, {
        ...input,
        message: source,
        aiPath: nextAiPath,
        remainingAiDepth: input.remainingAiDepth - 1,
      }))
    ) {
      return false;
    }
  }
  return true;
}

export async function selectEligibleConversationMessagesUsing(
  database: SourceTimeDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    purpose: SharedAiSourceTimePurpose;
    participantUserIds: readonly string[];
    throughMessageSequence: number;
    mandatoryMessageId: string;
    now: Date;
  }>,
) {
  const rows = (
    await database
      .select(roomMessageSelection)
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.caseId, input.caseId),
          eq(roomMessages.roomId, input.roomId),
          eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
          lte(roomMessages.messageSequence, input.throughMessageSequence),
          isNull(roomMessages.invalidatedAt),
        ),
      )
      .orderBy(desc(roomMessages.messageSequence), desc(roomMessages.id))
      .limit(sharedAiSourceTimeScanLimit)
  ).reverse() as readonly SelectedRoomMessageRow[];
  const participantUserIds = new Set(input.participantUserIds);
  const eligibilityMemo: MessageEligibilityMemo = new Map();
  const eligible: EligibleConversationMessage[] = [];
  let omittedSourceCount = 0;
  for (const message of rows) {
    if (
      await isMessageEligibleUsing(database, {
        fixtureNamespace: input.fixtureNamespace,
        caseId: input.caseId,
        roomId: input.roomId,
        purpose: input.purpose,
        participantUserIds,
        message,
        now: input.now,
        aiPath: new Set(),
        remainingAiDepth: sharedAiHistoricalDependencyDepth,
        memo: eligibilityMemo,
      })
    ) {
      eligible.push(message);
    } else {
      omittedSourceCount += 1;
    }
  }
  if (
    !eligible.some((message) => message.messageId === input.mandatoryMessageId)
  ) {
    throw new ApplicationError("consent_required", {
      currentState: "mandatory_source_ineligible",
    });
  }
  const sourceSetDigest = sharedAiSourceTimeSourceSetDigest(eligible);
  return {
    messages: eligible,
    omittedSourceCount,
    sourceSetDigest,
  };
}

export async function readEligibleRoomMessageUsing(
  database: SourceTimeDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    messageId: string;
    purpose: SharedAiSourceTimePurpose;
    participantUserIds: readonly string[];
    now: Date;
  }>,
) {
  const [message] = await database
    .select(roomMessageSelection)
    .from(roomMessages)
    .where(
      and(
        eq(roomMessages.id, input.messageId),
        eq(roomMessages.caseId, input.caseId),
        eq(roomMessages.roomId, input.roomId),
        eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        isNull(roomMessages.invalidatedAt),
      ),
    )
    .limit(1);
  if (!message) return null;
  const eligibilityMemo: MessageEligibilityMemo = new Map();
  const eligible = await isMessageEligibleUsing(database, {
    fixtureNamespace: input.fixtureNamespace,
    caseId: input.caseId,
    roomId: input.roomId,
    purpose: input.purpose,
    participantUserIds: new Set(input.participantUserIds),
    message: message as SelectedRoomMessageRow,
    now: input.now,
    aiPath: new Set(),
    remainingAiDepth: sharedAiHistoricalDependencyDepth,
    memo: eligibilityMemo,
  });
  return eligible ? (message as SelectedRoomMessageRow) : null;
}

export async function assertExactSelectedRoomMessagesUsing(
  database: SourceTimeDatabase,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    operationId: string;
    taskId: DecisionCoreManifestTaskId;
    purpose: SharedAiSourceTimePurpose;
    participantUserIds: readonly string[];
    manifestId: string;
    expectedSourceSetDigest: string;
    now: Date;
  }>,
) {
  const [manifest] = await database
    .select({ id: decisionCoreManifests.id })
    .from(decisionCoreManifests)
    .where(
      and(
        eq(decisionCoreManifests.id, input.manifestId),
        eq(decisionCoreManifests.caseId, input.caseId),
        eq(decisionCoreManifests.operationId, input.operationId),
        eq(decisionCoreManifests.taskId, input.taskId),
        eq(decisionCoreManifests.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .limit(1);
  if (!manifest) {
    throw new ApplicationError("consent_required", {
      currentState: "manifest_scope_mismatch",
    });
  }
  const items = await database
    .select({
      subjectType: decisionCoreManifestItems.subjectType,
      roomMessageId: decisionCoreManifestItems.roomMessageId,
      sourceVersion: decisionCoreManifestItems.sourceVersion,
      sourceId: decisionCoreManifestItems.sourceId,
      contentHash: decisionCoreManifestItems.contentHash,
    })
    .from(decisionCoreManifestItems)
    .where(eq(decisionCoreManifestItems.manifestId, input.manifestId))
    .orderBy(asc(decisionCoreManifestItems.ordinal));
  const participantUserIds = new Set(input.participantUserIds);
  const eligibilityMemo: MessageEligibilityMemo = new Map();
  const exactRows: SelectedRoomMessageRow[] = [];
  for (const item of items) {
    if (item.subjectType !== "room_message") continue;
    const [message] = await database
      .select(roomMessageSelection)
      .from(roomMessages)
      .where(
        and(
          eq(roomMessages.id, item.roomMessageId!),
          eq(roomMessages.version, item.sourceVersion),
          eq(roomMessages.caseId, input.caseId),
          eq(roomMessages.roomId, input.roomId),
          eq(roomMessages.fixtureNamespace, input.fixtureNamespace),
        ),
      )
      .limit(1);
    if (
      !message ||
      item.sourceId !==
        `message:${message.messageId}:v${message.messageVersion}` ||
      item.contentHash !== sha256(message.exactText) ||
      !(await isMessageEligibleUsing(database, {
        fixtureNamespace: input.fixtureNamespace,
        caseId: input.caseId,
        roomId: input.roomId,
        purpose: input.purpose,
        participantUserIds,
        message: message as SelectedRoomMessageRow,
        now: input.now,
        aiPath: new Set(),
        remainingAiDepth: sharedAiHistoricalDependencyDepth,
        memo: eligibilityMemo,
      }))
    ) {
      throw new ApplicationError("consent_required", {
        currentState: "selected_source_ineligible",
      });
    }
    exactRows.push(message as SelectedRoomMessageRow);
  }
  const sourceSetDigest = sharedAiSourceTimeSourceSetDigest(exactRows);
  if (sourceSetDigest !== input.expectedSourceSetDigest) {
    throw new ApplicationError("consent_required", {
      currentState: "source_set_drifted",
    });
  }
  return { sourceSetDigest, selectedSourceCount: exactRows.length };
}

export async function lockSourceTimeDispatchAuthorityUsing(
  transaction: SourceTimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    operationId: string;
    taskId: DecisionCoreManifestTaskId;
    charterVersion: number;
    manifestId: string;
  }>,
) {
  const [manifest] = await transaction
    .select({ id: decisionCoreManifests.id })
    .from(decisionCoreManifests)
    .where(
      and(
        eq(decisionCoreManifests.id, input.manifestId),
        eq(decisionCoreManifests.caseId, input.caseId),
        eq(decisionCoreManifests.operationId, input.operationId),
        eq(decisionCoreManifests.taskId, input.taskId),
        eq(decisionCoreManifests.fixtureNamespace, input.fixtureNamespace),
      ),
    )
    .for("update")
    .limit(1);
  if (!manifest) {
    throw new ApplicationError("consent_required", {
      currentState: "manifest_scope_mismatch",
    });
  }
  await transaction.execute(sql`
    select compatibility_revision
    from shared_ai_source_time_controls
    where fixture_namespace = ${input.fixtureNamespace}
    for update
  `);
  await transaction.execute(sql`
    select id
    from room_charter_versions
    where fixture_namespace = ${input.fixtureNamespace}
      and case_id = ${input.caseId}
      and version = ${input.charterVersion}
      and status = 'effective'
    for update
  `);
  await transaction.execute(sql`
    select grant_record.id
    from decision_core_manifest_items as item
    join room_messages as message
      on message.id = item.room_message_id
      and message.version = item.source_version
    join room_message_retrospective_grants as grant_record
      on grant_record.id = message.retrospective_grant_id
      and grant_record.version = message.retrospective_grant_version
    where item.manifest_id = ${input.manifestId}
      and item.subject_type = 'room_message'
      and message.fixture_namespace = ${input.fixtureNamespace}
      and message.case_id = ${input.caseId}
      and message.room_id = ${input.roomId}
    order by grant_record.id
    for update of grant_record
  `);
  await transaction.execute(sql`
    select message.id
    from decision_core_manifest_items as item
    join room_messages as message
      on message.id = item.room_message_id
      and message.version = item.source_version
    where item.manifest_id = ${input.manifestId}
      and item.subject_type = 'room_message'
      and message.fixture_namespace = ${input.fixtureNamespace}
      and message.case_id = ${input.caseId}
      and message.room_id = ${input.roomId}
    order by message.id
    for update of message
  `);
}
