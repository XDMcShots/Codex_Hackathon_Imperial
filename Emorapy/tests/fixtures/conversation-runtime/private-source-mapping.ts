import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type { CanonicalSourceReadInput } from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  effectivePrivateMessageFutureUse,
  privateContextAuthorityContractVersion,
  privateContextSegmentDigest,
  type PrivateContextAuthorityReadModel,
  type PrivateMessageContextAuthority,
} from "@/server/domain/private/private-context-authority";
import type {
  PrivateRuntimePublication,
  PrivateRuntimeSourceMappingInput,
} from "@/server/domain/private/private-runtime-source-mapping";
import { personalWireInput } from "./wire";

const fixtureNamespace = "private-runtime-source-mapping-test";
const threadId = "thread-private-runtime-1";
const ownerId = "private-runtime-owner-1";
const segmentId = "private-runtime-segment-1";

function makeModel(options: { withdrawnFirstHuman?: boolean } = {}) {
  const segment = {
    id: segmentId,
    threadId,
    ownerUserId: ownerId,
    segmentOrdinal: 1,
    provenance: "new_write" as const,
    fixtureNamespace,
    createdAt: "2026-08-01T12:00:00.000Z",
  };
  const segmentWithDigest = {
    ...segment,
    contextSegmentDigest: privateContextSegmentDigest(segment),
  };
  const thread = {
    id: threadId,
    ownerUserId: ownerId,
    status: "active" as const,
    version: 4,
    fixtureNamespace,
  };
  const authority = {
    threadId,
    ownerUserId: ownerId,
    currentContextSegmentId: segmentId,
    continuityEpoch: 1,
    eligibilityEpoch: 1,
    lastTriggerOrdinal: 2,
    authorityVersion: 1,
    lifecycleVersion: 1,
    correctionVersion: 0,
    safetyVersion: 0,
    contextMode: "ordinary" as const,
    contextModeVersion: 1,
    provenance: "new_write" as const,
    fixtureNamespace,
    createdAt: "2026-08-01T12:00:00.000Z",
    updatedAt: "2026-08-01T12:03:00.000Z",
  };
  const humanOne: PrivateMessageContextAuthority = {
    id: "private-runtime-human-1",
    threadId,
    ownerUserId: ownerId,
    authorType: "human",
    status: "committed",
    version: 1,
    threadSequence: 1,
    modelRunId: null,
    contextSegmentId: segmentId,
    continuityEpoch: 1,
    triggerOrdinal: 1,
    replyToTriggerOrdinal: null,
    futureModelUseState: options.withdrawnFirstHuman ? "withdrawn" : "eligible",
    futureModelUseVersion: options.withdrawnFirstHuman ? 2 : 1,
    contextAuthorityProvenance: "new_write",
    contextAuthorityRecordedAt: "2026-08-01T12:01:00.000Z",
    fixtureNamespace,
  };
  const aiReply: PrivateMessageContextAuthority = {
    id: "private-runtime-ai-1",
    threadId,
    ownerUserId: ownerId,
    authorType: "private_ai",
    status: "committed",
    version: 1,
    threadSequence: 2,
    modelRunId: "private-runtime-run-1",
    contextSegmentId: segmentId,
    continuityEpoch: 1,
    triggerOrdinal: null,
    replyToTriggerOrdinal: 1,
    futureModelUseState: "legacy_unknown",
    futureModelUseVersion: 0,
    contextAuthorityProvenance: "new_write",
    contextAuthorityRecordedAt: "2026-08-01T12:02:00.000Z",
    fixtureNamespace,
  };
  const humanTwo: PrivateMessageContextAuthority = {
    ...humanOne,
    id: "private-runtime-human-2",
    threadSequence: 3,
    triggerOrdinal: 2,
    futureModelUseState: "eligible",
    futureModelUseVersion: 1,
    contextAuthorityRecordedAt: "2026-08-01T12:03:00.000Z",
  };
  const messages = [humanOne, aiReply, humanTwo].map((message) => ({
    ...message,
    effectiveFutureUse: effectivePrivateMessageFutureUse(
      thread,
      authority,
      message,
    ),
  }));

  const model: PrivateContextAuthorityReadModel = {
    contractVersion: privateContextAuthorityContractVersion,
    thread,
    authority,
    currentSegment: segmentWithDigest,
    segments: [segmentWithDigest],
    messages,
    modelRunSourceBindings: [
      {
        runId: "private-runtime-run-1",
        threadId,
        ownerUserId: ownerId,
        sourceMessageId: humanOne.id,
        status: "validated",
        fixtureNamespace,
      },
    ],
  };
  return { model, humanOne, aiReply, humanTwo };
}

function sourceRef(
  message: PrivateMessageContextAuthority,
  eligibilityRevision = String(message.futureModelUseVersion),
): SourceRef {
  return {
    threadId: message.threadId,
    sourceId: message.id,
    revision: String(message.version),
    seq: String(message.threadSequence),
    author:
      message.authorType === "human"
        ? { kind: "human", actorId: message.ownerUserId }
        : { kind: "assistant", actorId: null },
    eligibilityRevision,
  };
}

function publicationFor(
  human: PrivateMessageContextAuthority,
  output: PrivateMessageContextAuthority,
  options: {
    receiptId?: string;
    revision?: string;
    runtimeRevision?: string;
    dependencies?: SourceRef[];
    state?: "published" | "revoked";
  } = {},
): PrivateRuntimePublication {
  const dependency = sourceRef(human);
  return {
    schemaVersion: "private_runtime_publication/1",
    receiptId: options.receiptId ?? "7dc7641e-9b92-4ef1-9004-5a896edab584",
    revision: options.revision ?? "1",
    fixtureNamespace,
    threadId,
    ownerId,
    contextSegmentId: segmentId,
    epoch: "1",
    output: {
      sourceId: output.id,
      revision: String(output.version),
      seq: String(output.threadSequence),
    },
    runId: output.modelRunId ?? "",
    trigger: dependency,
    runtimeRevision: options.runtimeRevision ?? "runtime-1",
    sourceManifestDigest: "a".repeat(64),
    dependencies: options.dependencies ?? [dependency],
    state: options.state ?? "published",
  };
}

export function privateSourceMappingFixture(
  options: {
    includePublication?: boolean;
    withdrawnFirstHuman?: boolean;
  } = {},
) {
  const { model, humanOne, aiReply, humanTwo } = makeModel(options);
  const triggerRef = sourceRef(humanTwo);
  const wireTurn = structuredClone(personalWireInput().turn);
  const turn: TurnIdentity = {
    ...wireTurn,
    threadId,
    epoch: String(model.authority.continuityEpoch),
    trigger: { source: triggerRef, kind: "personal_send" },
    actorId: ownerId,
    participants: [ownerId],
    readThroughSeq: String(humanTwo.threadSequence),
    authority: {
      membershipRevision: String(model.authority.lifecycleVersion),
      eligibilityRevision: String(model.authority.eligibilityEpoch),
      continuityEpoch: String(model.authority.continuityEpoch),
      fence: "9",
    },
  };
  const publications = options.includePublication
    ? [publicationFor(humanOne, aiReply)]
    : [];
  const input: PrivateRuntimeSourceMappingInput = {
    principalId: ownerId,
    turn,
    fixtureNamespace,
    model,
    executionClaim: {
      operationId: turn.operationId,
      threadId,
      epoch: turn.epoch,
      fence: turn.authority.fence,
      state: "active",
    },
    supportedPublicationRuntimeRevisions: [turn.runtimeRevision],
    publications,
  };
  const readInput: CanonicalSourceReadInput = {
    principalId: ownerId,
    turn,
    scopeId: "scope-private-runtime-source-mapping-1",
  };
  const contents = new Map([
    [humanOne.id, "A private human message."],
    [aiReply.id, "A published private assistant reply."],
    [humanTwo.id, "The current private human trigger."],
  ]);

  return { model, input, publications, readInput, contents };
}

export function privateSourceMappingTransitiveFixture(
  options: {
    withdrawnFirstHuman?: boolean;
  } = {},
) {
  const base = privateSourceMappingFixture({
    includePublication: true,
    ...(options.withdrawnFirstHuman === undefined
      ? {}
      : { withdrawnFirstHuman: options.withdrawnFirstHuman }),
  });
  const first = base.model.messages[0];
  const aiOne = base.model.messages[1];
  const second = base.model.messages[2];
  const firstReceipt = base.publications[0];
  if (
    first === undefined ||
    aiOne === undefined ||
    second === undefined ||
    firstReceipt === undefined
  ) {
    throw new Error("expected the three-source Personal fixture");
  }

  const aiTwo: PrivateMessageContextAuthority = {
    ...aiOne,
    id: "private-runtime-ai-2",
    threadSequence: 4,
    modelRunId: "private-runtime-run-2",
    replyToTriggerOrdinal: 2,
    contextAuthorityRecordedAt: "2026-08-01T12:04:00.000Z",
  };
  const humanThree: PrivateMessageContextAuthority = {
    ...second,
    id: "private-runtime-human-3",
    threadSequence: 5,
    triggerOrdinal: 3,
    contextAuthorityRecordedAt: "2026-08-01T12:05:00.000Z",
  };
  const authority = {
    ...base.model.authority,
    lastTriggerOrdinal: 3,
    updatedAt: "2026-08-01T12:05:00.000Z",
  };
  const rows = [first, aiOne, second, aiTwo, humanThree].map((message) => ({
    ...message,
    effectiveFutureUse: effectivePrivateMessageFutureUse(
      base.model.thread,
      authority,
      message,
    ),
  }));
  const model: PrivateContextAuthorityReadModel = {
    ...base.model,
    thread: { ...base.model.thread, version: 6 },
    authority,
    messages: rows,
    modelRunSourceBindings: [
      ...base.model.modelRunSourceBindings,
      {
        runId: "private-runtime-run-2",
        threadId,
        ownerUserId: ownerId,
        sourceMessageId: second.id,
        status: "validated",
        fixtureNamespace,
      },
    ],
  };
  const aiOneRef = sourceRef(aiOne, firstReceipt.revision);
  const secondRef = sourceRef(second);
  const secondReceipt = publicationFor(second, aiTwo, {
    receiptId: "7dc7641e-9b92-4ef1-9004-5a896edab585",
    dependencies: [aiOneRef, secondRef],
  });
  const turn: TurnIdentity = {
    ...base.input.turn,
    trigger: {
      source: sourceRef(humanThree),
      kind: "personal_send",
    },
    readThroughSeq: String(humanThree.threadSequence),
  };
  const publications = [firstReceipt, secondReceipt];
  const input: PrivateRuntimeSourceMappingInput = {
    ...base.input,
    turn,
    model,
    publications,
  };
  const readInput: CanonicalSourceReadInput = {
    ...base.readInput,
    turn,
  };
  const contents = new Map(base.contents);
  contents.set(aiTwo.id, "A second published private assistant reply.");
  contents.set(humanThree.id, "The latest private human trigger.");

  return {
    model,
    input,
    publications,
    readInput,
    contents,
    first,
    aiOne,
    second,
    aiTwo,
    humanThree,
  };
}

export function privateSourceMappingMissingDependencyFixture() {
  const base = privateSourceMappingFixture({ includePublication: true });
  const first = base.model.messages[0];
  const ai = base.model.messages[1];
  const second = base.model.messages[2];
  const receipt = base.publications[0];
  if (
    first === undefined ||
    ai === undefined ||
    second === undefined ||
    receipt === undefined
  ) {
    throw new Error("expected the three-source Personal fixture");
  }

  const aiWithGap: PrivateMessageContextAuthority = {
    ...ai,
    threadSequence: 3,
  };
  const currentHumanWithGap: PrivateMessageContextAuthority = {
    ...second,
    threadSequence: 4,
  };
  const messages = [first, aiWithGap, currentHumanWithGap].map((message) => ({
    ...message,
    effectiveFutureUse: effectivePrivateMessageFutureUse(
      base.model.thread,
      base.model.authority,
      message,
    ),
  }));
  const model: PrivateContextAuthorityReadModel = {
    ...base.model,
    messages,
  };
  const missingDependency: SourceRef = {
    ...sourceRef(first),
    sourceId: "private-runtime-missing-dependency",
    seq: "2",
  };
  const updatedReceipt: PrivateRuntimePublication = {
    ...receipt,
    output: { ...receipt.output, seq: "3" },
    dependencies: [receipt.trigger, missingDependency],
  };
  const turn: TurnIdentity = {
    ...base.input.turn,
    trigger: {
      source: sourceRef(currentHumanWithGap),
      kind: "personal_send",
    },
    readThroughSeq: "4",
  };
  const input: PrivateRuntimeSourceMappingInput = {
    ...base.input,
    turn,
    model,
    publications: [updatedReceipt],
  };

  return {
    ...base,
    model,
    input,
    publications: [updatedReceipt],
    readInput: { ...base.readInput, turn },
  };
}

export function privateSourceMappingAppendFixture() {
  const base = privateSourceMappingFixture({ includePublication: true });
  const last = base.model.messages[base.model.messages.length - 1];
  if (last === undefined) throw new Error("expected a current human source");

  const thread = {
    ...base.model.thread,
    version: base.model.thread.version + 1,
  };
  const authority = {
    ...base.model.authority,
    lastTriggerOrdinal: base.model.authority.lastTriggerOrdinal + 1,
    updatedAt: "2026-08-01T12:04:00.000Z",
  };
  const appendedHuman: PrivateMessageContextAuthority = {
    ...last,
    id: "private-runtime-human-after-watermark",
    threadSequence: last.threadSequence + 1,
    triggerOrdinal:
      last.triggerOrdinal === null ? null : last.triggerOrdinal + 1,
    contextAuthorityRecordedAt: "2026-08-01T12:04:00.000Z",
  };
  const newMessage = {
    ...appendedHuman,
    effectiveFutureUse: effectivePrivateMessageFutureUse(
      thread,
      authority,
      appendedHuman,
    ),
  };
  const model: PrivateContextAuthorityReadModel = {
    ...base.model,
    thread,
    authority,
    messages: [...base.model.messages, newMessage],
  };

  return {
    ...base,
    model,
    input: { ...base.input, model },
  };
}
