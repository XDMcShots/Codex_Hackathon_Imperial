import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { sourceRefSchema } from "@/server/ai/conversation-runtime/contracts/turn";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerExposureAttempts,
  providerOperationGraphs,
} from "@/server/data/schema/provider-operation";
import {
  sharedRuntimeCheckpoints,
  sharedRuntimeOperations,
  sharedRuntimePublications,
} from "@/server/data/schema/shared-runtime";
import {
  sharedRuntimeCheckpointGenerationBindingDigest,
  sharedRuntimeCheckpointGenerationProofSchema,
  sharedRuntimeCheckpointSummaryDigest,
} from "@/server/domain/room/shared-runtime-compaction-contract";
import { readConversationRuntimeAttemptUsing } from "@/server/runtime/conversation-runtime-attempt-service";
import type { Ecr001Wp15NativeAdmission } from "./ecr001-wp15-native-admission";
import type { Ecr001Wp15ShortProviderObservationRecord } from "./ecr001-wp15-short-provider-observation";
import type { Ecr001Wp15SharedVerifiedNativeCount } from "./ecr001-wp15-shared-pair";
import { projectEcr001Wp15GenerationRequest } from "./ecr001-wp15-wire";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

type Checkpoint = Readonly<{
  id: string;
  revision: string;
  throughSeq: string;
  summaryDigest: string;
}>;

type RuntimeContext = Readonly<{
  snapshotId: string;
  operationId: string;
  threadId: string;
  scopeDigest: string;
  checkpoint: Checkpoint | null;
}>;
type ToolChoice = "auto" | "none";

type HumanMessage = Readonly<{ sourceId: string; speakerId: string; text: string }>;
type ToolCallCapture = Readonly<{
  callId: string;
  name: "search_history" | "read_source";
  argumentsDigest: string;
  query?: string;
  sourceId?: string;
  revision?: string | null;
  cursor: string | null;
}>;
type ToolOutputItemCapture = Readonly<{
  sourceId: string;
  revision: string;
  authorKind: "human" | "assistant";
  speakerId: string | null;
  text: string;
  isExcerpt: boolean;
  nextCursor: string | null;
}>;
type ToolOutputCapture = Readonly<{
  callId: string;
  resultDigest: string;
  status: "ok" | "empty" | "not_available" | "stale" | "budget_exhausted" | "error";
  reason: string | null;
  items: readonly ToolOutputItemCapture[];
  nextCursor: string | null;
  truncated: boolean;
}>;
type InputCapture = Readonly<{
  context: RuntimeContext | null;
  human: readonly HumanMessage[];
  toolCalls: readonly ToolCallCapture[];
  toolOutputs: readonly ToolOutputCapture[];
}>;

export type Ecr001Wp15SharedLongCountCapture = Readonly<{
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  actorId: string;
  sourceMessageId: string;
  operationId: string;
  countId: string;
  slotId: Ecr001Wp15SharedVerifiedNativeCount["slotId"];
  requestDigest: string;
  projectionDigest: string;
  inputTokens: number;
  model: string;
  toolChoice: ToolChoice;
  runtimeContext: RuntimeContext | null;
  humanMessages: readonly HumanMessage[];
  toolCalls: readonly ToolCallCapture[];
  toolOutputs: readonly ToolOutputCapture[];
}>;

export type Ecr001Wp15SharedLongGenerationCapture = Readonly<{
  clientRequestId: string;
  requestDigest: string;
  projectionDigest: string;
  kind: "native_summary" | "native_reply";
  model: string;
  outputTokenLimit: number;
  toolChoice: ToolChoice;
  runtimeContext: RuntimeContext | null;
  humanSourceIds: readonly string[];
  toolCalls: readonly ToolCallCapture[];
  toolOutputs: readonly ToolOutputCapture[];
}>;

export type Ecr001Wp15SharedLongProposal = Readonly<{
  sourceId: string;
  revision: string;
  authorUserId: string;
  text: string;
}>;

type Participant = Readonly<{
  userId: string;
  speaker: "participant_a" | "participant_b";
}>;

type SharedLongToolEvidence = Readonly<{
  name: "search_history" | "read_source";
  callId: string;
  argumentsDigest: string;
  resultCountId: string;
  postToolCounts: readonly Readonly<{
    countId: string;
    slotId: string;
    inputTokens: number;
    projectionDigest: string;
  }>[];
  resultDigest: string;
  predecessorAttemptId: string;
  continuationRequestDigest: string | null;
  sourceId: string | null;
  revision: string | null;
  speaker: Participant["speaker"] | null;
  status: string;
  proposalMatched: boolean;
  exactTextMatched: boolean;
  searchObservation?: Readonly<{
    queryMatchesProposalLiteral: boolean;
    page: "initial" | "continuation";
    hasNextPage: boolean;
  }>;
}>;

type EvidenceScope = Readonly<{
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  relationshipId: string;
  epoch: string;
  runtimeRevision: string;
  policyRevision: string;
}>;

export type Ecr001Wp15SharedLongCheckpointEvidence = Readonly<{
  schemaVersion: "ecr001_wp15_shared_long_checkpoint_evidence/2";
  disposition: "published" | "capacity_stop" | "tool_capacity_stop";
  operationId: string;
  scope: EvidenceScope;
  firstCount: Readonly<{
    countId: string;
    requestDigest: string;
    projectionDigest: string;
    inputTokens: number;
    proposalSourceId: string;
    proposalRevision: string;
    proposalSpeaker: Participant["speaker"];
  }>;
  summary: Readonly<{
    countId: string;
    inputTokens: number;
    attemptId: string;
    clientRequestId: string;
    requestDigest: string;
    resultDigest: string;
  }>;
  checkpoint: Readonly<{
    id: string;
    revision: string;
    throughSeq: string;
    prefixDigest: string;
    summaryDigest: string;
  }>;
  toolEvidence: readonly SharedLongToolEvidence[];
  reply: Readonly<{
    countId: string;
    inputTokens: number;
    attemptId: string;
    clientRequestId: string;
    requestDigest: string;
    toolChoice: ToolChoice;
    snapshotId: string;
    wireSnapshotId: string;
    proposalOmittedFromHumanMessages: true;
    publicationReceiptId: string;
    outputMessageId: string;
    outputContentHash: string;
  }> | null;
  capacityStop: Readonly<{
    phase: "after_summary" | "after_tool";
    toolName?: "search_history" | "read_source";
    countId: string;
    inputTokens: number;
    softTriggerTokens: number;
    replyAttemptCount: 0;
    publicationCount: 0;
  }> | null;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function captureInput(value: unknown): InputCapture | null {
  if (!Array.isArray(value)) return null;
  let context: RuntimeContext | null = null;
  const human: HumanMessage[] = [];
  const toolCalls: ToolCallCapture[] = [];
  const toolOutputs: ToolOutputCapture[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    if (item.type === "function_call") {
      if (
        typeof item.call_id !== "string" ||
        typeof item.name !== "string" ||
        typeof item.arguments !== "string"
      ) return null;
      let parsedArguments: unknown;
      try {
        parsedArguments = JSON.parse(item.arguments) as unknown;
      } catch {
        return null;
      }
      if (!isRecord(parsedArguments)) return null;
      if (item.name === "search_history") {
        if (
          typeof parsedArguments.query !== "string" ||
          parsedArguments.query.trim().length === 0 ||
          !(parsedArguments.cursor === null || typeof parsedArguments.cursor === "string")
        ) return null;
        toolCalls.push(Object.freeze({
          callId: item.call_id,
          name: item.name,
          argumentsDigest: sha256(item.arguments),
          query: parsedArguments.query,
          cursor: parsedArguments.cursor,
        }));
      } else if (item.name === "read_source") {
        if (
          typeof parsedArguments.sourceId !== "string" ||
          parsedArguments.sourceId.trim().length === 0 ||
          !(parsedArguments.revision === null || typeof parsedArguments.revision === "string") ||
          !(parsedArguments.cursor === null || typeof parsedArguments.cursor === "string")
        ) return null;
        toolCalls.push(Object.freeze({
          callId: item.call_id,
          name: item.name,
          argumentsDigest: sha256(item.arguments),
          sourceId: parsedArguments.sourceId,
          revision: parsedArguments.revision,
          cursor: parsedArguments.cursor,
        }));
      } else {
        return null;
      }
      continue;
    }
    if (item.type === "function_call_output") {
      if (typeof item.call_id !== "string" || typeof item.output !== "string") return null;
      let result: unknown;
      try {
        result = JSON.parse(item.output) as unknown;
      } catch {
        return null;
      }
      if (
        !isRecord(result) || result.callId !== item.call_id ||
        !["ok", "empty", "not_available", "stale", "budget_exhausted", "error"].includes(String(result.status)) ||
        !Array.isArray(result.items) ||
        !(result.nextCursor === null || typeof result.nextCursor === "string") ||
        typeof result.truncated !== "boolean" ||
        !(result.reason === null || typeof result.reason === "string")
      ) return null;
      const items: ToolOutputItemCapture[] = [];
      for (const candidate of result.items) {
        if (
          !isRecord(candidate) || !isRecord(candidate.ref) ||
          typeof candidate.ref.sourceId !== "string" ||
          typeof candidate.ref.revision !== "string" ||
          !isRecord(candidate.ref.author) ||
          (candidate.ref.author.kind !== "human" && candidate.ref.author.kind !== "assistant") ||
          !(candidate.ref.author.actorId === null || typeof candidate.ref.author.actorId === "string") ||
          typeof candidate.text !== "string" || typeof candidate.isExcerpt !== "boolean" ||
          !(candidate.nextCursor === null || typeof candidate.nextCursor === "string")
        ) return null;
        items.push(Object.freeze({
          sourceId: candidate.ref.sourceId,
          revision: candidate.ref.revision,
          authorKind: candidate.ref.author.kind,
          speakerId: candidate.ref.author.actorId,
          text: candidate.text,
          isExcerpt: candidate.isExcerpt,
          nextCursor: candidate.nextCursor,
        }));
      }
      toolOutputs.push(Object.freeze({
        callId: item.call_id,
        resultDigest: sha256(item.output),
        status: result.status as ToolOutputCapture["status"],
        reason: result.reason,
        items: Object.freeze(items),
        nextCursor: result.nextCursor,
        truncated: result.truncated,
      }));
      continue;
    }
    if (item.type !== "message" || item.role !== "user" || typeof item.content !== "string") continue;
    let envelope: unknown;
    try {
      envelope = JSON.parse(item.content) as unknown;
    } catch {
      continue;
    }
    if (!isRecord(envelope)) continue;
    if (envelope.kind === "runtime_context") {
      if (
        context !== null ||
        envelope.schemaVersion !== "runtime_context/2" ||
        typeof envelope.snapshotId !== "string" ||
        typeof envelope.operationId !== "string" ||
        typeof envelope.threadId !== "string" ||
        typeof envelope.scopeDigest !== "string" ||
        !digestSchema.safeParse(envelope.scopeDigest).success ||
        !("checkpoint" in envelope)
      ) return null;
      let checkpoint: Checkpoint | null = null;
      if (envelope.checkpoint !== null) {
        if (
          !isRecord(envelope.checkpoint) ||
          typeof envelope.checkpoint.id !== "string" ||
          typeof envelope.checkpoint.revision !== "string" ||
          typeof envelope.checkpoint.throughSeq !== "string" ||
          typeof envelope.checkpoint.summary !== "string"
        ) return null;
        checkpoint = Object.freeze({
          id: envelope.checkpoint.id,
          revision: envelope.checkpoint.revision,
          throughSeq: envelope.checkpoint.throughSeq,
          summaryDigest: sharedRuntimeCheckpointSummaryDigest(envelope.checkpoint.summary),
        });
      }
      context = Object.freeze({
        snapshotId: envelope.snapshotId,
        operationId: envelope.operationId,
        threadId: envelope.threadId,
        scopeDigest: envelope.scopeDigest,
        checkpoint,
      });
    } else if (envelope.kind === "human_message") {
      if (
        typeof envelope.sourceId !== "string" ||
        typeof envelope.speakerId !== "string" ||
        typeof envelope.text !== "string"
      ) return null;
      human.push({
        sourceId: envelope.sourceId,
        speakerId: envelope.speakerId,
        text: envelope.text,
      });
    }
  }
  if (
    new Set(toolCalls.map(({ callId }) => callId)).size !== toolCalls.length ||
    new Set(toolOutputs.map(({ callId }) => callId)).size !== toolOutputs.length
  ) return null;
  return Object.freeze({
    context,
    human: Object.freeze(human),
    toolCalls: Object.freeze(toolCalls),
    toolOutputs: Object.freeze(toolOutputs),
  });
}

export function captureEcr001Wp15SharedLongCount(
  count: Ecr001Wp15SharedVerifiedNativeCount,
): Ecr001Wp15SharedLongCountCapture | null {
  const request: unknown = count.preview.request;
  if (
    !isRecord(request) ||
    typeof request.model !== "string" ||
    (request.tool_choice !== "auto" && request.tool_choice !== "none")
  ) return null;
  const captured = captureInput(request.input);
  if (
    !captured ||
    !digestSchema.safeParse(count.countRequestDigest).success ||
    !digestSchema.safeParse(count.projectionDigest).success
  ) return null;
  return Object.freeze({
    fixtureNamespace: count.scope.fixtureNamespace,
    roomId: count.scope.roomId,
    caseId: count.scope.caseId,
    actorId: count.scope.actorId,
    sourceMessageId: count.scope.sourceMessageId,
    operationId: count.operationId,
    countId: count.countId,
    slotId: count.slotId,
    requestDigest: count.countRequestDigest,
    projectionDigest: count.projectionDigest,
    inputTokens: count.inputTokens,
    model: request.model,
    toolChoice: request.tool_choice,
    runtimeContext: captured.context,
    humanMessages: captured.human,
    toolCalls: captured.toolCalls,
    toolOutputs: captured.toolOutputs,
  });
}

export function captureEcr001Wp15SharedLongGeneration(input: Readonly<{
  url: string;
  method: string;
  clientRequestId: string | null;
  serializedRequest: string;
}>): Ecr001Wp15SharedLongGenerationCapture | null {
  if (
    input.method !== "POST" ||
    input.url !== "https://api.openai.com/v1/responses" ||
    input.clientRequestId === null
  ) return null;
  const projection = projectEcr001Wp15GenerationRequest({
    lane: "shared_long_history",
    serializedRequest: input.serializedRequest,
  });
  if (
    projection.status !== "projected" ||
    (projection.kind !== "native_summary" && projection.kind !== "native_reply")
  ) return null;
  let body: unknown;
  try {
    body = JSON.parse(input.serializedRequest) as unknown;
  } catch {
    return null;
  }
  if (
    !isRecord(body) ||
    (body.tool_choice !== "auto" && body.tool_choice !== "none")
  ) return null;
  const captured = captureInput(body.input);
  if (!captured) return null;
  return Object.freeze({
    clientRequestId: input.clientRequestId,
    requestDigest: projection.requestDigest,
    projectionDigest: projection.projectionDigest,
    kind: projection.kind,
    model: projection.model,
    outputTokenLimit: projection.outputTokenLimit,
    toolChoice: body.tool_choice,
    runtimeContext: captured.context,
    humanSourceIds: Object.freeze(captured.human.map(({ sourceId }) => sourceId)),
    toolCalls: captured.toolCalls,
    toolOutputs: captured.toolOutputs,
  });
}

function sameParticipants(left: readonly string[], right: readonly string[]): boolean {
  return left.length === 2 && right.length === 2 && left[0] !== left[1] && right[0] !== right[1] && left.every((id) => right.includes(id));
}

function matchesAdmission(
  admission: Ecr001Wp15NativeAdmission,
  generation: Ecr001Wp15SharedLongGenerationCapture,
  count: Ecr001Wp15SharedLongCountCapture,
  operationId: string,
): boolean {
  const evidence = admission.evidence;
  const sameWireContext = generation.kind === "native_summary"
    ? count.runtimeContext === null && generation.runtimeContext === null
    : sameRuntimeContext(count.runtimeContext, generation.runtimeContext);
  return (
    admission.operationId === operationId &&
    admission.clientRequestId === generation.clientRequestId &&
    evidence.operationId === operationId &&
    evidence.countId === count.countId &&
    evidence.slotId === count.slotId &&
    evidence.requestDigest === generation.requestDigest &&
    evidence.projectionDigest === generation.projectionDigest &&
    evidence.projectionDigest === count.projectionDigest &&
    evidence.inputTokens === count.inputTokens &&
    evidence.model === generation.model &&
    evidence.outputTokenLimit === generation.outputTokenLimit &&
    count.toolChoice === generation.toolChoice &&
    sameWireContext
  );
}

function matchesObservation(
  observations: readonly Ecr001Wp15ShortProviderObservationRecord[],
  generation: Ecr001Wp15SharedLongGenerationCapture,
): boolean {
  const matches = observations.filter(({ clientRequestId }) => clientRequestId === generation.clientRequestId);
  const observation = matches[0];
  return matches.length === 1 &&
    observation?.requestDigest === generation.requestDigest &&
    observation.requestedModel === generation.model &&
    observation.responseKind === "http_response" &&
    observation.providerStatus === "completed" &&
    observation.returnedModel === generation.model;
}

function sameCheckpoint(actual: RuntimeContext["checkpoint"], expected: Checkpoint): boolean {
  return actual !== null && actual.id === expected.id && actual.revision === expected.revision && actual.throughSeq === expected.throughSeq && actual.summaryDigest === expected.summaryDigest;
}

function sameRuntimeContext(
  left: RuntimeContext | null,
  right: RuntimeContext | null,
): boolean {
  if (
    !left || !right || left.snapshotId !== right.snapshotId ||
    left.operationId !== right.operationId || left.threadId !== right.threadId ||
    left.scopeDigest !== right.scopeDigest
  ) return false;
  if (left.checkpoint === null || right.checkpoint === null) {
    return left.checkpoint === right.checkpoint;
  }
  return sameCheckpoint(left.checkpoint, right.checkpoint);
}

function countSlotNumber(slotId: string): number | null {
  const match = /^shared_long_history_([1-4])$/.exec(slotId);
  return match ? Number(match[1]) : null;
}

type ToolTranscript = Pick<InputCapture, "toolCalls" | "toolOutputs">;

function foldLiteral(value: string): string {
  return Array.from(value)
    .map((point) => point.toLowerCase())
    .join("");
}

function sameToolTranscript(left: ToolTranscript, right: ToolTranscript): boolean {
  return (
    JSON.stringify(left.toolCalls.map(({ callId, name, argumentsDigest }) => ({ callId, name, argumentsDigest }))) ===
      JSON.stringify(right.toolCalls.map(({ callId, name, argumentsDigest }) => ({ callId, name, argumentsDigest }))) &&
    JSON.stringify(left.toolOutputs.map(({ callId, resultDigest }) => ({ callId, resultDigest }))) ===
      JSON.stringify(right.toolOutputs.map(({ callId, resultDigest }) => ({ callId, resultDigest })))
  );
}

function verifiedToolEvidence(input: Readonly<{
  source: ToolTranscript;
  continuation: ToolTranscript | null;
  postToolCounts: readonly Ecr001Wp15SharedLongCountCapture[];
  name: ToolCallCapture["name"];
  callId: string;
  countId: string;
  predecessorAttemptId: string;
  continuationRequestDigest: string | null;
  proposal: Ecr001Wp15SharedLongProposal;
  speaker: Participant["speaker"];
}>): SharedLongToolEvidence | null {
  const calls = input.source.toolCalls.filter(({ name, callId }) =>
    name === input.name && callId === input.callId
  );
  if (calls.length !== 1) return null;
  const call = calls[0];
  if (!call) return null;
  const outputs = input.source.toolOutputs.filter(({ callId }) => callId === call.callId);
  if (outputs.length !== 1) return null;
  const output = outputs[0];
  if (
    !output ||
    input.postToolCounts.length === 0 ||
    (input.continuation !== null && !sameToolTranscript(input.source, input.continuation)) ||
    input.postToolCounts.some((count) => !sameToolTranscript(input.source, count))
  ) return null;
  const items = output.items.filter((item) =>
    item.sourceId === input.proposal.sourceId &&
    item.revision === input.proposal.revision &&
    item.authorKind === "human" && item.speakerId === input.speaker &&
    (input.name !== "read_source" ||
      (call.sourceId === input.proposal.sourceId &&
        (call.revision === null || call.revision === input.proposal.revision)))
  );
  const item = items.length === 1 ? items[0] : undefined;
  const searchObservation = input.name === "search_history" && call.query
    ? Object.freeze({
        queryMatchesProposalLiteral: foldLiteral(input.proposal.text).includes(
          foldLiteral(call.query.trim()),
        ),
        page: call.cursor === null ? "initial" as const : "continuation" as const,
        hasNextPage: output.nextCursor !== null,
      })
    : undefined;
  if (input.name === "search_history") {
    if (!call.query || call.query.trim().length === 0) return null;
  } else if (
    !call.sourceId || call.sourceId.trim().length === 0
  ) {
    return null;
  }
  return Object.freeze({
    name: call.name,
    callId: call.callId,
    argumentsDigest: call.argumentsDigest,
    resultCountId: input.countId,
    postToolCounts: Object.freeze(input.postToolCounts.map((count) => Object.freeze({
      countId: count.countId,
      slotId: count.slotId,
      inputTokens: count.inputTokens,
      projectionDigest: count.projectionDigest,
    }))),
    resultDigest: output.resultDigest,
    predecessorAttemptId: input.predecessorAttemptId,
    continuationRequestDigest: input.continuationRequestDigest,
    sourceId: item?.sourceId ?? null,
    revision: item?.revision ?? null,
    speaker: item ? input.speaker : null,
    status: output.status,
    proposalMatched: item !== undefined,
    exactTextMatched: input.name === "read_source" && output.status === "ok" &&
      output.items.length === 1 && output.nextCursor === null && !output.truncated &&
      call.cursor === null && item?.nextCursor === null && item !== undefined &&
      !item.isExcerpt && item.text === input.proposal.text,
    ...(searchObservation === undefined ? {} : { searchObservation }),
  });
}

function containsToolEvidence(
  input: ToolTranscript,
  evidence: SharedLongToolEvidence,
): boolean {
  return input.toolCalls.some((call) =>
    call.callId === evidence.callId && call.name === evidence.name &&
    call.argumentsDigest === evidence.argumentsDigest
  ) && input.toolOutputs.some((output) =>
    output.callId === evidence.callId && output.resultDigest === evidence.resultDigest
  );
}

type VerifyInput = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  roomId: string;
  caseId: string;
  operationId: string;
  maxCountCalls: number;
  triggerSourceId: string;
  triggerActorId: string;
  softTriggerTokens: number;
  proposal: Ecr001Wp15SharedLongProposal;
  participants: Readonly<{ maya: Participant; daniel: Participant }>;
  counts: readonly Ecr001Wp15SharedLongCountCapture[];
  generations: readonly Ecr001Wp15SharedLongGenerationCapture[];
  admissions: readonly Ecr001Wp15NativeAdmission[];
  observations: readonly Ecr001Wp15ShortProviderObservationRecord[];
  generatedSlots: readonly string[];
  publishedOutputMessageId: string | null;
  disposition: "published" | "capacity_stop" | "tool_capacity_stop";
}>;

export async function verifyEcr001Wp15SharedLongCheckpointEvidence(
  input: VerifyInput,
): Promise<Ecr001Wp15SharedLongCheckpointEvidence | null> {
  const initial = input.counts[0];
  const summaryCount = input.counts[1];
  const finalCount = input.counts.at(-1);
  const toolFlow = input.generations.some((generation) =>
    generation.toolCalls.length > 0 || generation.toolOutputs.length > 0
  ) || input.counts.some((count) => count.toolCalls.length > 0 || count.toolOutputs.length > 0);
  const replyCount = input.disposition === "capacity_stop" ? input.counts[2] : finalCount;
  const replyContext = replyCount?.runtimeContext ?? null;
  const speaker = input.proposal.authorUserId === input.participants.maya.userId
    ? input.participants.maya.speaker
    : input.proposal.authorUserId === input.participants.daniel.userId
      ? input.participants.daniel.speaker
      : null;
  const countById = (countId: string): Ecr001Wp15SharedLongCountCapture | null => {
    const matches = input.counts.filter((count) => count.countId === countId);
    return matches.length === 1 ? matches[0] ?? null : null;
  };
  if (
    !initial || !summaryCount || !replyCount || !finalCount ||
    !Number.isSafeInteger(input.maxCountCalls) || input.maxCountCalls <= 0 ||
    input.counts.length > input.maxCountCalls || input.generations.length > 4 ||
    new Set(input.counts.map(({ countId }) => countId)).size !== input.counts.length ||
    (input.disposition === "published" &&
      (input.generations.length < 2 || input.generations.length > 4 ||
        input.counts.length < input.generations.length + 1 ||
        input.counts.length > input.generations.length + 3)) ||
    (input.disposition === "capacity_stop" && input.counts.length !== 3) ||
    (input.disposition === "capacity_stop" && input.generations.length !== 1) ||
    (input.disposition === "tool_capacity_stop" &&
      (input.generations.length < 2 || input.generations.length > 3 ||
        input.counts.length < input.generations.length + 2 || !toolFlow)) ||
    (input.disposition !== "capacity_stop" &&
      input.admissions.length !== input.generations.length) ||
    !speaker ||
    input.counts.some((count) =>
      count.fixtureNamespace !== input.fixtureNamespace ||
      count.roomId !== input.roomId || count.caseId !== input.caseId ||
      count.actorId !== input.triggerActorId || count.sourceMessageId !== input.triggerSourceId ||
      count.operationId !== input.operationId
    ) ||
    initial.slotId !== "shared_long_history_1" || summaryCount.slotId !== "shared_long_history_1" ||
    input.counts.some((count, index) => {
      const slotNumber = countSlotNumber(count.slotId);
      if (slotNumber === null || (index < 2 && slotNumber !== 1)) return true;
      if (index < 2) return false;
      const previous = input.counts[index - 1];
      const previousSlotNumber = previous ? countSlotNumber(previous.slotId) : null;
      const maxSlot = input.disposition === "capacity_stop"
        ? 2
        : input.disposition === "tool_capacity_stop"
          ? input.generations.length + 1
          : input.generations.length;
      return slotNumber > maxSlot || previousSlotNumber === null ||
        slotNumber < previousSlotNumber || slotNumber > previousSlotNumber + 1;
    }) ||
    initial.inputTokens <= input.softTriggerTokens ||
    initial.runtimeContext?.operationId !== input.operationId || initial.runtimeContext.threadId !== input.roomId ||
    initial.runtimeContext.checkpoint !== null ||
    initial.humanMessages.filter((m) => m.sourceId === input.proposal.sourceId && m.speakerId === speaker && m.text === input.proposal.text).length !== 1 ||
    !replyContext || replyContext.operationId !== input.operationId ||
    replyContext.threadId !== input.roomId || !replyContext.checkpoint ||
    input.generations.some((generation, index) => {
      const admission = input.admissions[index];
      const count = admission ? countById(admission.evidence.countId) : null;
      return !admission || !count ||
        generation.kind !== (index === 0 ? "native_summary" : "native_reply") ||
        !matchesAdmission(admission, generation, count, input.operationId) ||
        !matchesObservation(input.observations, generation);
    }) ||
    input.generatedSlots.length !== input.generations.length ||
    input.generatedSlots.some((slotId, index) => slotId !== `shared_long_history_${index + 1}`) ||
    input.counts.slice(2).some((count) =>
      count.runtimeContext?.operationId !== input.operationId ||
      count.runtimeContext.threadId !== input.roomId ||
      !count.runtimeContext.checkpoint ||
      count.humanMessages.some((m) => m.sourceId === input.proposal.sourceId)
    )
  ) return null;

  if (
    input.generations[0]?.toolCalls.length !== 0 ||
    input.generations[0]?.toolOutputs.length !== 0
  ) return null;

  const summaryGeneration = input.generations[0];
  const summaryAdmission = input.admissions[0];
  if (
    !summaryGeneration || !summaryAdmission || summaryGeneration.kind !== "native_summary" ||
    !matchesAdmission(summaryAdmission, summaryGeneration, summaryCount, input.operationId) ||
    !matchesObservation(input.observations, summaryGeneration)
  ) return null;

  try {
    return await input.database.transaction(async (tx) => {
      const [op, ...extraOps] = await tx.select({
        relationshipId: sharedRuntimeOperations.relationshipId,
        epoch: sharedRuntimeOperations.epoch,
        runtimeRevision: sharedRuntimeOperations.runtimeRevision,
        policyRevision: sharedRuntimeOperations.policyRevision,
        participants: sharedRuntimeOperations.participantUserIds,
        actorId: sharedRuntimeOperations.actorUserId,
        sourceId: sharedRuntimeOperations.sourceMessageId,
        triggerSeq: sharedRuntimeOperations.triggerSeq,
      }).from(sharedRuntimeOperations).where(and(
        eq(sharedRuntimeOperations.fixtureNamespace, input.fixtureNamespace),
        eq(sharedRuntimeOperations.operationId, input.operationId),
        eq(sharedRuntimeOperations.roomId, input.roomId),
        eq(sharedRuntimeOperations.caseId, input.caseId),
      )).limit(2);
      if (
        !op || extraOps.length || op.actorId !== input.triggerActorId ||
        op.sourceId !== input.triggerSourceId ||
        !sameParticipants(op.participants, [input.participants.maya.userId, input.participants.daniel.userId])
      ) return null;

      const [row, ...extraCheckpoints] = await tx.select({
        id: sharedRuntimeCheckpoints.id,
        revision: sharedRuntimeCheckpoints.revision,
        throughSeq: sharedRuntimeCheckpoints.throughSeq,
        prefixDigest: sharedRuntimeCheckpoints.prefixDigest,
        summary: sharedRuntimeCheckpoints.summary,
        sourceRefs: sharedRuntimeCheckpoints.sourceRefs,
        generationProof: sharedRuntimeCheckpoints.generationProof,
      }).from(sharedRuntimeCheckpoints).where(and(
        eq(sharedRuntimeCheckpoints.fixtureNamespace, input.fixtureNamespace),
        eq(sharedRuntimeCheckpoints.roomId, input.roomId),
        eq(sharedRuntimeCheckpoints.caseId, input.caseId),
        eq(sharedRuntimeCheckpoints.relationshipId, op.relationshipId),
        eq(sharedRuntimeCheckpoints.epoch, op.epoch),
        eq(sharedRuntimeCheckpoints.runtimeRevision, op.runtimeRevision),
        eq(sharedRuntimeCheckpoints.policyRevision, op.policyRevision),
      )).limit(2);
      if (!row || extraCheckpoints.length) return null;
      const refs = z.array(sourceRefSchema).min(1).safeParse(row.sourceRefs);
      const parsedProof = sharedRuntimeCheckpointGenerationProofSchema.safeParse(row.generationProof);
      if (!refs.success || !parsedProof.success) return null;
      const proof = parsedProof.data;
      const proposalRef = refs.data.find(({ sourceId }) => sourceId === input.proposal.sourceId);
      if (
        !proposalRef || proposalRef.threadId !== input.roomId ||
        proposalRef.revision !== input.proposal.revision || proposalRef.author.kind !== "human" ||
        proposalRef.author.actorId !== input.proposal.authorUserId ||
        BigInt(proposalRef.seq) > row.throughSeq || row.throughSeq >= op.triggerSeq ||
        refs.data.some((ref) => ref.threadId !== input.roomId || BigInt(ref.seq) > row.throughSeq) ||
        proof.operationId !== input.operationId || proof.actorId !== op.actorId ||
        proof.previousCheckpoint !== null || proof.summaryDigest !== sharedRuntimeCheckpointSummaryDigest(row.summary) ||
        proof.phases.length !== 1
      ) return null;
      const { bindingDigest, ...proofBody } = proof;
      const checkpoint: Checkpoint = {
        id: row.id,
        revision: row.revision.toString(),
        throughSeq: row.throughSeq.toString(),
        summaryDigest: proof.summaryDigest,
      };
      if (sharedRuntimeCheckpointGenerationBindingDigest(proofBody, {
        fixtureNamespace: input.fixtureNamespace,
        roomId: input.roomId,
        caseId: input.caseId,
        relationshipId: op.relationshipId,
        epoch: op.epoch.toString(),
        runtimeRevision: op.runtimeRevision,
        policyRevision: op.policyRevision,
        checkpointId: row.id,
        revision: checkpoint.revision,
        throughSeq: checkpoint.throughSeq,
        prefixDigest: row.prefixDigest,
      }) !== bindingDigest) return null;
      if (input.counts.slice(2).some((count) =>
        !sameCheckpoint(count.runtimeContext?.checkpoint ?? null, checkpoint)
      )) return null;

      const summaryRead = await readConversationRuntimeAttemptUsing(tx, {
        fixtureNamespace: input.fixtureNamespace,
        operationId: input.operationId,
        nodeId: summaryAdmission.nodeId,
      });
      if (summaryRead.status !== "found") return null;
      const summaryTerminal = summaryRead.receipt.firstTerminal;
      const summaryPhase = proof.phases[0];
      if (
        summaryRead.receipt.attemptId !== summaryAdmission.attemptId ||
        summaryRead.receipt.clientRequestId !== summaryGeneration.clientRequestId ||
        summaryRead.receipt.admission.snapshotId !==
          summaryRead.receipt.admission.authorityProof.snapshotId ||
        summaryRead.receipt.admission.authorityProof.snapshotId !== proof.sourceSnapshotId ||
        !summaryTerminal || summaryTerminal.payload.source !== "provider" ||
        summaryTerminal.payload.outcomeKind !== "summary" ||
        summaryTerminal.payload.observation.purpose !== "compaction" ||
        !summaryPhase || summaryPhase.nodeId !== summaryAdmission.nodeId ||
        summaryPhase.attemptId !== summaryAdmission.attemptId ||
        summaryPhase.admissionEventDigest !== summaryRead.receipt.eventDigest ||
        summaryPhase.resultEventDigest !== summaryTerminal.eventDigest ||
        summaryPhase.resultDigest !== summaryTerminal.payload.resultDigest
      ) return null;

      const toolEvidence: SharedLongToolEvidence[] = [];
      if (toolFlow) {
        const readSuccessfulToolPredecessor = async (index: number): Promise<Readonly<{
          admission: Ecr001Wp15NativeAdmission;
          generation: Ecr001Wp15SharedLongGenerationCapture;
          count: Ecr001Wp15SharedLongCountCapture;
        }> | null> => {
          const admission = input.admissions[index];
          const generation = input.generations[index];
          const count = admission ? countById(admission.evidence.countId) : null;
          if (
            !admission || !generation || !count || generation.kind !== "native_reply" ||
            !matchesAdmission(admission, generation, count, input.operationId) ||
            !matchesObservation(input.observations, generation)
          ) return null;
          const read = await readConversationRuntimeAttemptUsing(tx, {
            fixtureNamespace: input.fixtureNamespace,
            operationId: input.operationId,
            nodeId: admission.nodeId,
          });
          if (read.status !== "found") return null;
          const terminal = read.receipt.firstTerminal;
          return (
            read.receipt.attemptId === admission.attemptId &&
            read.receipt.clientRequestId === generation.clientRequestId &&
            read.receipt.admission.snapshotId ===
              read.receipt.admission.authorityProof.snapshotId &&
            terminal?.payload.source === "provider" &&
            terminal.payload.outcomeKind === "tool_continuation"
          ) ? Object.freeze({ admission, generation, count }) : null;
        };
        const toolCount = input.disposition === "tool_capacity_stop"
          ? input.generations.length - 1
          : input.generations.length - 2;
        if (toolCount < 1 || toolCount > 2) return null;
        for (let toolIndex = 0; toolIndex < toolCount; toolIndex += 1) {
          const generationIndex = toolIndex + 1;
          const predecessor = await readSuccessfulToolPredecessor(generationIndex);
          if (!predecessor) return null;
          const beforeCount = predecessor.count;
          if (!sameToolTranscript(beforeCount, predecessor.generation)) return null;
          const continuationIndex = generationIndex + 1;
          const continuation = input.generations[continuationIndex] ?? null;
          const continuationAdmission = input.admissions[continuationIndex];
          const resultCount = continuationAdmission
            ? countById(continuationAdmission.evidence.countId)
            : input.disposition === "tool_capacity_stop"
              ? finalCount
              : null;
          if (!resultCount) return null;
          const beforeIndex = input.counts.indexOf(beforeCount);
          const resultIndex = input.counts.indexOf(resultCount);
          if (beforeIndex < 0 || resultIndex <= beforeIndex) return null;
          const postToolCounts = input.counts.slice(beforeIndex + 1, resultIndex + 1);
          if (postToolCounts.length === 0 || postToolCounts.length > 2) {
            return null;
          }
          const priorCalls = beforeCount.toolCalls.map(({ callId, name, argumentsDigest }) =>
            ({ callId, name, argumentsDigest })
          );
          const resultCalls = resultCount.toolCalls.map(({ callId, name, argumentsDigest }) =>
            ({ callId, name, argumentsDigest })
          );
          const priorOutputs = beforeCount.toolOutputs.map(({ callId, resultDigest }) =>
            ({ callId, resultDigest })
          );
          const resultOutputs = resultCount.toolOutputs.map(({ callId, resultDigest }) =>
            ({ callId, resultDigest })
          );
          if (
            resultCalls.length !== priorCalls.length + 1 ||
            resultOutputs.length !== priorOutputs.length + 1 ||
            JSON.stringify(resultCalls.slice(0, priorCalls.length)) !== JSON.stringify(priorCalls) ||
            JSON.stringify(resultOutputs.slice(0, priorOutputs.length)) !== JSON.stringify(priorOutputs)
          ) return null;
          const newCall = resultCount.toolCalls.at(-1);
          const newOutput = resultCount.toolOutputs.at(-1);
          if (!newCall || !newOutput || newCall.callId !== newOutput.callId) return null;
          if (continuation && !sameToolTranscript(resultCount, continuation)) return null;
          if (postToolCounts.some((count) =>
            count.slotId !== resultCount.slotId ||
            !sameToolTranscript(count, resultCount)
          )) return null;
          const firstPostToolCount = postToolCounts[0];
          if (
            !firstPostToolCount ||
            !sameRuntimeContext(
              firstPostToolCount.runtimeContext,
              predecessor.generation.runtimeContext,
            )
          ) return null;
          if (postToolCounts.slice(0, -1).some((count) =>
            count.inputTokens <= input.softTriggerTokens
          )) return null;
          if (input.disposition === "tool_capacity_stop" && continuation === null && (
            toolIndex !== toolCount - 1 || postToolCounts.length !== 2 ||
            postToolCounts.at(-1)!.inputTokens <= input.softTriggerTokens
          )) return null;
          const evidence = verifiedToolEvidence({
            source: resultCount,
            continuation,
            postToolCounts,
            name: newCall.name,
            callId: newCall.callId,
            countId: resultCount.countId,
            predecessorAttemptId: predecessor.admission.attemptId,
            continuationRequestDigest: continuation?.requestDigest ?? null,
            proposal: input.proposal,
            speaker,
          });
          if (!evidence || (continuation !== null && !containsToolEvidence(continuation, evidence))) {
            return null;
          }
          if (toolEvidence.length > 0 && !containsToolEvidence(resultCount, toolEvidence[toolEvidence.length - 1]!)) {
            return null;
          }
          toolEvidence.push(evidence);
        }
      }

      const scope: EvidenceScope = Object.freeze({
        fixtureNamespace: input.fixtureNamespace,
        roomId: input.roomId,
        caseId: input.caseId,
        relationshipId: op.relationshipId,
        epoch: op.epoch.toString(),
        runtimeRevision: op.runtimeRevision,
        policyRevision: op.policyRevision,
      });
      const common = {
        schemaVersion: "ecr001_wp15_shared_long_checkpoint_evidence/2" as const,
        operationId: input.operationId,
        scope,
        firstCount: {
          countId: initial.countId,
          requestDigest: initial.requestDigest,
          projectionDigest: initial.projectionDigest,
          inputTokens: initial.inputTokens,
          proposalSourceId: proposalRef.sourceId,
          proposalRevision: proposalRef.revision,
          proposalSpeaker: speaker,
        },
        summary: {
          countId: summaryCount.countId,
          inputTokens: summaryCount.inputTokens,
          attemptId: summaryAdmission.attemptId,
          clientRequestId: summaryGeneration.clientRequestId,
          requestDigest: summaryGeneration.requestDigest,
          resultDigest: summaryTerminal.payload.resultDigest,
        },
        checkpoint: {
          ...checkpoint,
          prefixDigest: row.prefixDigest,
        },
        toolEvidence: Object.freeze(toolEvidence),
      };

      if (input.disposition !== "published") {
        const [attempts, publications] = await Promise.all([
          tx.select({ attemptId: providerExposureAttempts.attemptId }).from(providerExposureAttempts)
            .innerJoin(providerOperationGraphs, and(
              eq(providerOperationGraphs.fixtureNamespace, providerExposureAttempts.fixtureNamespace),
              eq(providerOperationGraphs.graphId, providerExposureAttempts.graphId),
            )).where(and(
              eq(providerExposureAttempts.fixtureNamespace, input.fixtureNamespace),
              eq(providerOperationGraphs.operationId, input.operationId),
            )),
          tx.select({ receiptId: sharedRuntimePublications.receiptId }).from(sharedRuntimePublications)
            .where(and(
              eq(sharedRuntimePublications.fixtureNamespace, input.fixtureNamespace),
              eq(sharedRuntimePublications.operationId, input.operationId),
            )),
        ]);
        const attemptIds = attempts.map(({ attemptId }) => attemptId).sort();
        const expectedAttemptIds = [
          summaryAdmission.attemptId,
          ...toolEvidence.map(({ predecessorAttemptId }) => predecessorAttemptId),
        ].sort();
        if (
          attempts.length !== expectedAttemptIds.length ||
          attemptIds.some((attemptId, index) => attemptId !== expectedAttemptIds[index]) ||
          publications.length !== 0 || input.publishedOutputMessageId !== null ||
          replyCount.inputTokens <= input.softTriggerTokens ||
          !sameCheckpoint(replyContext.checkpoint, checkpoint)
        ) return null;
        if (
          input.disposition === "capacity_stop" &&
          (input.generations.length !== 1 || input.admissions.length !== 1 ||
            input.generatedSlots.join(",") !== "shared_long_history_1")
        ) return null;
        if (
          input.disposition === "tool_capacity_stop" &&
          (input.admissions.length !== input.generations.length ||
            input.generations.length !== toolEvidence.length + 1 ||
            input.generatedSlots.join(",") !== input.generations
              .map((_, index) => `shared_long_history_${index + 1}`)
              .join(","))
        ) return null;
        if (toolEvidence.some(({ status }) => status !== "ok")) return null;
        return Object.freeze({
          ...common,
          disposition: input.disposition,
          reply: null,
          capacityStop: Object.freeze({
            phase: input.disposition === "tool_capacity_stop" ? "after_tool" : "after_summary",
            ...(input.disposition === "tool_capacity_stop"
              ? { toolName: toolEvidence.at(-1)?.name ?? "search_history" }
              : {}),
            countId: replyCount.countId,
            inputTokens: replyCount.inputTokens,
            softTriggerTokens: input.softTriggerTokens,
            replyAttemptCount: 0,
            publicationCount: 0,
          }),
        });
      }

      const replyIndex = input.generations.length - 1;
      const replyGeneration = input.generations[replyIndex];
      const replyAdmission = input.admissions[replyIndex];
      const wireSnapshotId = replyGeneration?.runtimeContext?.snapshotId;
      if (
        input.admissions.length !== input.generations.length ||
        input.generatedSlots.join(",") !== input.generations
          .map((_, index) => `shared_long_history_${index + 1}`)
          .join(",") ||
        !replyGeneration || !replyAdmission || replyGeneration.kind !== "native_reply" ||
        !matchesAdmission(replyAdmission, replyGeneration, replyCount, input.operationId) ||
        !matchesObservation(input.observations, replyGeneration) ||
        !replyContext || !sameCheckpoint(replyContext.checkpoint, checkpoint) ||
        typeof wireSnapshotId !== "string" ||
        replyContext.operationId !== input.operationId || replyContext.threadId !== input.roomId ||
        !sameCheckpoint(replyGeneration.runtimeContext?.checkpoint ?? null, checkpoint) ||
        replyCount.humanMessages.some((message) => message.sourceId === input.proposal.sourceId) ||
        replyGeneration.humanSourceIds.includes(input.proposal.sourceId) || !input.publishedOutputMessageId
      ) return null;

      const replyRead = await readConversationRuntimeAttemptUsing(tx, {
        fixtureNamespace: input.fixtureNamespace,
        operationId: input.operationId,
        nodeId: replyAdmission.nodeId,
      });
      if (replyRead.status !== "found") return null;
      const replyTerminal = replyRead.receipt.firstTerminal;
      const binding = replyRead.receipt.publicationBinding;
      const admissionSnapshotId = replyRead.receipt.admission.snapshotId;
      const authoritySnapshotId = replyRead.receipt.admission.authorityProof.snapshotId;
      if (
        replyRead.receipt.attemptId !== replyAdmission.attemptId ||
        replyRead.receipt.clientRequestId !== replyGeneration.clientRequestId ||
        typeof authoritySnapshotId !== "string" || authoritySnapshotId.length === 0 ||
        admissionSnapshotId !== authoritySnapshotId ||
        (!toolFlow && wireSnapshotId !== authoritySnapshotId) ||
        !replyTerminal || replyTerminal.payload.source !== "provider" ||
        replyTerminal.payload.outcomeKind !== "reply" || binding?.publicationKind !== "shared_reply" ||
        binding.resultEventDigest !== replyTerminal.eventDigest
      ) return null;
      const [publication, ...extraPublications] = await tx.select({
        receiptId: sharedRuntimePublications.receiptId,
        snapshotId: sharedRuntimePublications.snapshotId,
        outputMessageId: sharedRuntimePublications.outputMessageId,
        outputContentHash: sharedRuntimePublications.outputContentHash,
        actorUserId: sharedRuntimePublications.actorUserId,
        participantUserIds: sharedRuntimePublications.participantUserIds,
        admissionEventDigest: sharedRuntimePublications.admissionEventDigest,
        resultEventDigest: sharedRuntimePublications.resultEventDigest,
        resultDigest: sharedRuntimePublications.resultDigest,
      }).from(sharedRuntimePublications).where(and(
        eq(sharedRuntimePublications.fixtureNamespace, input.fixtureNamespace),
        eq(sharedRuntimePublications.operationId, input.operationId),
        eq(sharedRuntimePublications.roomId, input.roomId),
        eq(sharedRuntimePublications.caseId, input.caseId),
        eq(sharedRuntimePublications.relationshipId, op.relationshipId),
        eq(sharedRuntimePublications.epoch, op.epoch),
        eq(sharedRuntimePublications.runtimeRevision, op.runtimeRevision),
        eq(sharedRuntimePublications.policyRevision, op.policyRevision),
        eq(sharedRuntimePublications.outputMessageId, input.publishedOutputMessageId),
        eq(sharedRuntimePublications.graphId, replyAdmission.graphId),
        eq(sharedRuntimePublications.nodeId, replyAdmission.nodeId),
        eq(sharedRuntimePublications.attemptId, replyAdmission.attemptId),
      )).limit(2);
      if (
        !publication || extraPublications.length || publication.snapshotId !== authoritySnapshotId ||
        publication.actorUserId !== input.triggerActorId ||
        !sameParticipants(publication.participantUserIds, [input.participants.maya.userId, input.participants.daniel.userId]) ||
        publication.admissionEventDigest !== replyRead.receipt.eventDigest ||
        publication.resultEventDigest !== replyTerminal.eventDigest ||
        publication.resultDigest !== replyTerminal.payload.resultDigest ||
        publication.receiptId !== binding.publicationReceiptId
      ) return null;
      return Object.freeze({
        ...common,
        disposition: "published",
        reply: Object.freeze({
          countId: replyCount.countId,
          inputTokens: replyCount.inputTokens,
          attemptId: replyAdmission.attemptId,
          clientRequestId: replyGeneration.clientRequestId,
          requestDigest: replyGeneration.requestDigest,
          toolChoice: replyGeneration.toolChoice,
          snapshotId: authoritySnapshotId,
          wireSnapshotId,
          proposalOmittedFromHumanMessages: true,
          publicationReceiptId: publication.receiptId,
          outputMessageId: publication.outputMessageId,
          outputContentHash: publication.outputContentHash,
        }),
        capacityStop: null,
      });
    }, { isolationLevel: "repeatable read" });
  } catch {
    return null;
  }
}
