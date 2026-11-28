import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import type {
  CanonicalSourceInspectInput,
  CanonicalSourceInspectResult,
  CanonicalSourceMetadata,
  CanonicalSourceReadUnavailableReason,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import { canonicalSourceInspectInputSchema } from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  sourceRefSchema,
  type SourceRef,
} from "@/server/ai/conversation-runtime/contracts/turn";
import {
  reconcilePrivateContextAuthority,
  type PrivateContextAuthorityReadModel,
} from "@/server/domain/private/private-context-authority";
import { supportsPrivateRuntimeMemory } from "@/server/domain/private/private-runtime-capabilities";

const idSchema = z.string().min(1);
const positiveDecimalStringSchema = z.string().regex(/^[1-9][0-9]*$/);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const supportedPublicationRuntimeRevisionsSchema = z.array(idSchema);
const privateRuntimeMemorySourceEligibilitySchema = z
  .array(
    z
      .object({
        receiptId: idSchema,
        status: z.enum(["current", "changed", "unavailable"]),
      })
      .strict(),
  )
  .superRefine((results, context) => {
    const receiptIds = results.map(({ receiptId }) => receiptId);
    if (new Set(receiptIds).size !== receiptIds.length) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Memory eligibility receipt ids must be unique.",
      });
    }
  });

export type PrivateRuntimeMemorySourceEligibility = Readonly<{
  receiptId: string;
  status: "current" | "changed" | "unavailable";
}>;

const executionClaimSchema = z
  .object({
    operationId: idSchema,
    threadId: idSchema,
    epoch: positiveDecimalStringSchema,
    fence: positiveDecimalStringSchema,
    state: z.enum(["active", "revoked"]),
  })
  .strict();

export const privateRuntimePublicationSchema = z
  .object({
    schemaVersion: z.literal("private_runtime_publication/1"),
    receiptId: idSchema,
    revision: positiveDecimalStringSchema,
    fixtureNamespace: idSchema,
    threadId: idSchema,
    ownerId: idSchema,
    contextSegmentId: idSchema,
    epoch: positiveDecimalStringSchema,
    output: z
      .object({
        sourceId: idSchema,
        revision: positiveDecimalStringSchema,
        seq: positiveDecimalStringSchema,
      })
      .strict(),
    runId: idSchema,
    trigger: sourceRefSchema,
    runtimeRevision: idSchema,
    sourceManifestDigest: digestSchema,
    dependencies: z.array(sourceRefSchema),
    state: z.enum(["published", "revoked"]),
  })
  .strict();

const privateRuntimePublicationsSchema = z.array(
  privateRuntimePublicationSchema,
);

export type PrivateRuntimePublication = z.infer<
  typeof privateRuntimePublicationSchema
>;

export type PrivateRuntimeExecutionClaim = Readonly<{
  operationId: string;
  threadId: string;
  epoch: string;
  fence: string;
  state: "active" | "revoked";
}>;

export type PrivateRuntimeSourceMappingInput = CanonicalSourceInspectInput &
  Readonly<{
    fixtureNamespace: string;
    model: PrivateContextAuthorityReadModel;
    executionClaim: PrivateRuntimeExecutionClaim | null;
    supportedPublicationRuntimeRevisions: readonly string[];
    publications: readonly PrivateRuntimePublication[];
    memorySourceEligibility?: readonly PrivateRuntimeMemorySourceEligibility[];
  }>;

export type PrivateRuntimeCheckpointPrefixProof =
  | Readonly<{
      status: "proven";
      throughSeq: string;
      sourceRefs: readonly SourceRef[];
      prefixDigest: string;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{
      status: "unavailable";
      reason: MappingUnavailableReason | CanonicalSourceReadUnavailableReason;
    }>;

type MappingUnavailableReason =
  | "invalid_input"
  | "invalid_authority"
  | "execution_unavailable"
  | "authority_changed";

type Message = PrivateContextAuthorityReadModel["messages"][number];
type ModelRunSourceBinding =
  PrivateContextAuthorityReadModel["modelRunSourceBindings"][number];
type PrivateRuntimePrefix = Readonly<{
  messages: readonly Message[];
  runBindings: readonly ModelRunSourceBinding[];
  publications: readonly PrivateRuntimePublication[];
}>;

type MappedSource = Readonly<{
  message: Message;
  metadata: CanonicalSourceMetadata;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unavailable(
  reason: MappingUnavailableReason,
): CanonicalSourceInspectResult {
  return Object.freeze({ status: "unavailable", reason });
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite canonical value.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  throw new Error("Unsupported canonical value.");
}

function digest(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function sourceRefForMessage(
  message: Message,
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

function sameSourceRef(first: SourceRef, second: SourceRef): boolean {
  return isDeepStrictEqual(first, second);
}

function sameSourceIdentity(first: SourceRef, second: SourceRef): boolean {
  return (
    first.threadId === second.threadId &&
    first.sourceId === second.sourceId &&
    first.seq === second.seq &&
    isDeepStrictEqual(first.author, second.author)
  );
}

function isEligibleHuman(message: Message): boolean {
  return (
    message.authorType === "human" &&
    message.status === "committed" &&
    message.contextAuthorityProvenance === "new_write" &&
    message.effectiveFutureUse.eligible
  );
}

function sourceMetadata(
  message: Message,
  options: {
    provenance?: CanonicalSourceMetadata["provenance"];
    eligibility?: CanonicalSourceMetadata["eligibility"];
    eligibilityRevision?: string;
  } = {},
): CanonicalSourceMetadata {
  return {
    ref: sourceRefForMessage(message, options.eligibilityRevision),
    epoch: String(message.continuityEpoch),
    publication:
      message.status === "committed"
        ? message.authorType === "human"
          ? "human_committed"
          : "assistant_published"
        : "not_published",
    provenance:
      options.provenance ??
      (message.contextAuthorityProvenance === "new_write"
        ? "native"
        : "legacy_unknown"),
    eligibility:
      options.eligibility ??
      (isEligibleHuman(message) ? "eligible" : "excluded"),
  };
}

function unavailableMetadata(
  message: Message,
  receipt?: PrivateRuntimePublication,
) {
  return sourceMetadata(message, {
    provenance: "native",
    eligibility: "unavailable",
    eligibilityRevision:
      receipt?.revision ?? String(message.futureModelUseVersion),
  });
}

function outputRawMetadata(message: Message) {
  return {
    id: message.id,
    threadId: message.threadId,
    ownerUserId: message.ownerUserId,
    authorType: message.authorType,
    status: message.status,
    version: message.version,
    threadSequence: message.threadSequence,
    modelRunId: message.modelRunId,
    contextSegmentId: message.contextSegmentId,
    continuityEpoch: message.continuityEpoch,
    triggerOrdinal: message.triggerOrdinal,
    replyToTriggerOrdinal: message.replyToTriggerOrdinal,
    futureModelUseState: message.futureModelUseState,
    futureModelUseVersion: message.futureModelUseVersion,
    contextAuthorityProvenance: message.contextAuthorityProvenance,
    fixtureNamespace: message.fixtureNamespace,
  };
}

function createPrivateRuntimePrefix(
  model: PrivateContextAuthorityReadModel,
  publications: readonly PrivateRuntimePublication[],
  throughSeq: bigint,
): PrivateRuntimePrefix {
  const messages = model.messages.filter(
    (message) => BigInt(message.threadSequence) <= throughSeq,
  );
  const prefixMessageIds = new Set(messages.map((message) => message.id));
  const prefixRunIds = new Set(
    messages.flatMap((message) =>
      message.authorType === "private_ai" && message.modelRunId !== null
        ? [message.modelRunId]
        : [],
    ),
  );
  const runBindings = model.modelRunSourceBindings
    .filter((binding) => prefixRunIds.has(binding.runId))
    .map((binding) => ({
      runId: binding.runId,
      threadId: binding.threadId,
      ownerUserId: binding.ownerUserId,
      sourceMessageId: binding.sourceMessageId,
      status: binding.status,
      fixtureNamespace: binding.fixtureNamespace,
    }))
    .sort((left, right) => left.runId.localeCompare(right.runId));
  const prefixPublications = publications
    .filter((publication) => prefixMessageIds.has(publication.output.sourceId))
    .sort((left, right) =>
      BigInt(left.output.seq) < BigInt(right.output.seq)
        ? -1
        : BigInt(left.output.seq) > BigInt(right.output.seq)
          ? 1
          : left.receiptId.localeCompare(right.receiptId),
    );

  return { messages, runBindings, publications: prefixPublications };
}

function privateRuntimeAuthorityDigest(
  model: PrivateContextAuthorityReadModel,
  prefix: readonly MappedSource[],
  prefixRunBindings: readonly PrivateContextAuthorityReadModel["modelRunSourceBindings"][number][],
  prefixPublications: readonly PrivateRuntimePublication[],
  supportedPublicationRuntimeRevisions: readonly string[],
): string {
  return digest({
    schemaVersion: "private_runtime_authority/1",
    fixtureNamespace: model.thread.fixtureNamespace,
    threadId: model.thread.id,
    ownerId: model.thread.ownerUserId,
    threadStatus: model.thread.status,
    authority: {
      currentContextSegmentId: model.authority.currentContextSegmentId,
      continuityEpoch: model.authority.continuityEpoch,
      eligibilityEpoch: model.authority.eligibilityEpoch,
      authorityVersion: model.authority.authorityVersion,
      lifecycleVersion: model.authority.lifecycleVersion,
      correctionVersion: model.authority.correctionVersion,
      safetyVersion: model.authority.safetyVersion,
      contextMode: model.authority.contextMode,
      contextModeVersion: model.authority.contextModeVersion,
      provenance: model.authority.provenance,
    },
    currentSegmentDigest: model.currentSegment.contextSegmentDigest,
    sources: prefix.map(({ message, metadata }) => ({
      ...outputRawMetadata(message),
      source: metadata,
    })),
    modelRunSourceBindings: prefixRunBindings,
    publications: prefixPublications,
    supportedPublicationRuntimeRevisions,
  });
}

function validatePublicationSet(
  publications: readonly PrivateRuntimePublication[],
  model: PrivateContextAuthorityReadModel,
):
  | { ok: true; receiptsByOutputId: Map<string, PrivateRuntimePublication> }
  | { ok: false } {
  const messageById = new Map(
    model.messages.map((message) => [message.id, message]),
  );
  const receiptIds = new Set<string>();
  const outputIds = new Set<string>();
  const runById = new Map(
    model.modelRunSourceBindings.map((binding) => [binding.runId, binding]),
  );
  const receiptsByOutputId = new Map<string, PrivateRuntimePublication>();

  for (const publication of publications) {
    if (
      publication.fixtureNamespace !== model.thread.fixtureNamespace ||
      publication.threadId !== model.thread.id ||
      publication.ownerId !== model.thread.ownerUserId ||
      receiptIds.has(publication.receiptId) ||
      outputIds.has(publication.output.sourceId)
    ) {
      return { ok: false };
    }
    receiptIds.add(publication.receiptId);
    outputIds.add(publication.output.sourceId);

    const output = messageById.get(publication.output.sourceId);
    const run = runById.get(publication.runId);
    const trigger = run ? messageById.get(run.sourceMessageId) : undefined;
    const currentTriggerRef =
      trigger === undefined ? null : sourceRefForMessage(trigger);
    if (
      output === undefined ||
      output.authorType !== "private_ai" ||
      output.threadSequence.toString() !== publication.output.seq ||
      output.modelRunId !== publication.runId ||
      run?.status !== "validated" ||
      run.sourceMessageId === "" ||
      trigger === undefined ||
      trigger.authorType !== "human" ||
      trigger.triggerOrdinal !== output.replyToTriggerOrdinal ||
      trigger.continuityEpoch !== output.continuityEpoch ||
      trigger.contextSegmentId !== output.contextSegmentId ||
      publication.contextSegmentId !== output.contextSegmentId ||
      publication.epoch !== String(output.continuityEpoch) ||
      currentTriggerRef === null ||
      !sameSourceIdentity(publication.trigger, currentTriggerRef) ||
      !publication.dependencies.some((dependency) =>
        sameSourceRef(dependency, publication.trigger),
      )
    ) {
      return { ok: false };
    }

    const dependencyIds = new Set<string>();
    const dependencySequences = new Set<string>();
    let previousSequence: bigint | null = null;
    for (const dependency of publication.dependencies) {
      const sequence = BigInt(dependency.seq);
      if (
        dependency.threadId !== publication.threadId ||
        dependency.author.kind === "tool" ||
        sequence >= BigInt(publication.output.seq) ||
        dependencyIds.has(dependency.sourceId) ||
        dependencySequences.has(dependency.seq) ||
        (previousSequence !== null && sequence <= previousSequence)
      ) {
        return { ok: false };
      }
      dependencyIds.add(dependency.sourceId);
      dependencySequences.add(dependency.seq);
      previousSequence = sequence;
    }

    receiptsByOutputId.set(output.id, publication);
  }

  return { ok: true, receiptsByOutputId };
}

function messageIsCurrentForRuntime(
  message: Message,
  model: PrivateContextAuthorityReadModel,
): boolean {
  return (
    message.status === "committed" &&
    message.continuityEpoch === model.authority.continuityEpoch &&
    message.contextSegmentId === model.authority.currentContextSegmentId
  );
}

function receiptDependencyEligibility(
  receipt: PrivateRuntimePublication,
  sourcesById: ReadonlyMap<string, MappedSource>,
): "eligible" | "excluded" | "unavailable" {
  for (const dependency of receipt.dependencies) {
    const source = sourcesById.get(dependency.sourceId);
    if (source === undefined) return "unavailable";
    if (!sameSourceRef(source.metadata.ref, dependency)) return "excluded";
    if (
      source.metadata.provenance !== "native" ||
      source.metadata.publication === "not_published" ||
      source.metadata.eligibility === "excluded"
    ) {
      return "excluded";
    }
    if (source.metadata.eligibility === "unavailable") return "unavailable";
  }
  return "eligible";
}

function createSourceMetadata(
  prefixMessages: readonly Message[],
  model: PrivateContextAuthorityReadModel,
  receiptsByOutputId: ReadonlyMap<string, PrivateRuntimePublication>,
  supportedRuntimeRevisions: ReadonlySet<string>,
  memoryEligibilityByReceiptId: ReadonlyMap<
    string,
    PrivateRuntimeMemorySourceEligibility["status"]
  >,
): MappedSource[] {
  const mapped: MappedSource[] = [];
  const sourcesById = new Map<string, MappedSource>();

  for (const message of prefixMessages) {
    let metadata: CanonicalSourceMetadata;
    if (message.authorType === "human") {
      metadata = sourceMetadata(message, {
        provenance:
          message.contextAuthorityProvenance === "new_write"
            ? "native"
            : "legacy_unknown",
        eligibility: isEligibleHuman(message) ? "eligible" : "excluded",
      });
    } else {
      const receipt = receiptsByOutputId.get(message.id);
      const baseMetadata = sourceMetadata(message, {
        provenance: "legacy_unknown",
        eligibility: "excluded",
        ...(receipt === undefined
          ? {}
          : { eligibilityRevision: receipt.revision }),
      });

      if (
        receipt === undefined ||
        receipt.state !== "published" ||
        !supportedRuntimeRevisions.has(receipt.runtimeRevision) ||
        message.contextAuthorityProvenance !== "new_write" ||
        message.futureModelUseState !== "legacy_unknown" ||
        message.futureModelUseVersion !== 0 ||
        !messageIsCurrentForRuntime(message, model)
      ) {
        metadata = baseMetadata;
      } else if (receipt.output.revision !== String(message.version)) {
        metadata = sourceMetadata(message, {
          provenance: "native",
          eligibility: "excluded",
          eligibilityRevision: receipt.revision,
        });
      } else {
        const dependencyEligibility = receiptDependencyEligibility(
          receipt,
          sourcesById,
        );
        const memoryEligibility =
          dependencyEligibility !== "eligible" ||
          !supportsPrivateRuntimeMemory(receipt.runtimeRevision)
            ? "current"
            : (memoryEligibilityByReceiptId.get(receipt.receiptId) ??
              "unavailable");
        metadata =
          dependencyEligibility === "unavailable"
            ? unavailableMetadata(message, receipt)
            : sourceMetadata(message, {
                provenance: "native",
                eligibility:
                  dependencyEligibility === "excluded" ||
                  memoryEligibility === "changed"
                    ? "excluded"
                    : memoryEligibility === "unavailable"
                      ? "unavailable"
                      : "eligible",
                eligibilityRevision: receipt.revision,
              });
      }
    }

    const entry = { message, metadata };
    mapped.push(entry);
    sourcesById.set(message.id, entry);
  }

  return mapped;
}

export function mapPrivateRuntimeSources(
  untrustedInput: unknown,
): CanonicalSourceInspectResult {
  let capturedInput: unknown;
  try {
    capturedInput = structuredClone(untrustedInput);
  } catch {
    return unavailable("invalid_input");
  }
  if (!isRecord(capturedInput)) return unavailable("invalid_input");

  let inspectInput: ReturnType<
    typeof canonicalSourceInspectInputSchema.safeParse
  >;
  try {
    inspectInput = canonicalSourceInspectInputSchema.safeParse({
      principalId: capturedInput.principalId,
      turn: capturedInput.turn,
    });
  } catch {
    return unavailable("invalid_input");
  }
  if (!inspectInput.success) return unavailable("invalid_input");
  if (
    typeof capturedInput.fixtureNamespace !== "string" ||
    capturedInput.fixtureNamespace.length === 0
  ) {
    return unavailable("invalid_input");
  }

  let supportedRuntimeParse: ReturnType<
    typeof supportedPublicationRuntimeRevisionsSchema.safeParse
  >;
  let publicationsParse: ReturnType<
    typeof privateRuntimePublicationsSchema.safeParse
  >;
  let executionClaimParse: ReturnType<
    typeof executionClaimSchema.safeParse
  > | null;
  let memoryEligibilityParse: ReturnType<
    typeof privateRuntimeMemorySourceEligibilitySchema.safeParse
  > | null;
  try {
    supportedRuntimeParse =
      supportedPublicationRuntimeRevisionsSchema.safeParse(
        capturedInput.supportedPublicationRuntimeRevisions,
      );
    publicationsParse = privateRuntimePublicationsSchema.safeParse(
      capturedInput.publications,
    );
    executionClaimParse =
      capturedInput.executionClaim === null
        ? null
        : executionClaimSchema.safeParse(capturedInput.executionClaim);
    memoryEligibilityParse =
      capturedInput.memorySourceEligibility === undefined
        ? null
        : privateRuntimeMemorySourceEligibilitySchema.safeParse(
            capturedInput.memorySourceEligibility,
          );
  } catch {
    return unavailable("invalid_authority");
  }
  if (
    !supportedRuntimeParse.success ||
    !publicationsParse.success ||
    (executionClaimParse !== null && !executionClaimParse.success) ||
    (memoryEligibilityParse !== null && !memoryEligibilityParse.success)
  ) {
    return unavailable("invalid_authority");
  }

  const publicationReceiptIds = new Set(
    publicationsParse.data.map(({ receiptId }) => receiptId),
  );
  const memoryEligibility = memoryEligibilityParse?.success
    ? memoryEligibilityParse.data
    : [];
  if (
    memoryEligibility.some(
      ({ receiptId }) => !publicationReceiptIds.has(receiptId),
    )
  ) {
    return unavailable("invalid_authority");
  }
  const memoryEligibilityByReceiptId = new Map(
    memoryEligibility.map(({ receiptId, status }) => [receiptId, status]),
  );

  const input = inspectInput.data;
  const model = capturedInput.model as PrivateContextAuthorityReadModel;
  try {
    reconcilePrivateContextAuthority(model);
  } catch {
    return unavailable("invalid_authority");
  }

  if (
    input.turn.mode !== "personal" ||
    input.principalId !== input.turn.actorId ||
    model.thread.ownerUserId !== input.principalId ||
    model.thread.fixtureNamespace !== capturedInput.fixtureNamespace ||
    model.thread.id !== input.turn.threadId ||
    input.turn.participants.length !== 1 ||
    input.turn.participants[0] !== input.principalId
  ) {
    return Object.freeze({ status: "denied" });
  }

  const supportedRuntimeRevisions = supportedRuntimeParse.data;
  if (
    supportedRuntimeRevisions.length === 0 ||
    supportedRuntimeRevisions.some(
      (revision, index) =>
        index > 0 && supportedRuntimeRevisions[index - 1]! >= revision,
    ) ||
    !supportedRuntimeRevisions.includes(input.turn.runtimeRevision)
  ) {
    return unavailable("invalid_authority");
  }

  const claim = executionClaimParse?.success ? executionClaimParse.data : null;
  if (
    claim === null ||
    claim.state !== "active" ||
    claim.operationId !== input.turn.operationId ||
    claim.threadId !== input.turn.threadId ||
    claim.epoch !== input.turn.epoch ||
    claim.fence !== input.turn.authority.fence
  ) {
    return unavailable("execution_unavailable");
  }

  if (
    input.turn.epoch !== String(model.authority.continuityEpoch) ||
    model.thread.status !== "active" ||
    input.turn.authority.continuityEpoch !==
      String(model.authority.continuityEpoch) ||
    input.turn.authority.membershipRevision !==
      String(model.authority.lifecycleVersion) ||
    input.turn.authority.eligibilityRevision !==
      String(model.authority.eligibilityEpoch)
  ) {
    return unavailable("authority_changed");
  }

  const publicationValidation = validatePublicationSet(
    publicationsParse.data,
    model,
  );
  if (!publicationValidation.ok) return unavailable("invalid_authority");

  let previousSequence = 0;
  for (const message of model.messages) {
    if (message.threadSequence <= previousSequence) {
      return unavailable("invalid_authority");
    }
    previousSequence = message.threadSequence;
  }
  const allMessages = [...model.messages];
  const availableThroughSeq =
    allMessages.length === 0
      ? "0"
      : String(allMessages[allMessages.length - 1]!.threadSequence);
  const turnWatermark = BigInt(input.turn.readThroughSeq);
  const prefix = createPrivateRuntimePrefix(
    model,
    publicationsParse.data,
    turnWatermark,
  );
  const mappedSources = createSourceMetadata(
    prefix.messages,
    model,
    publicationValidation.receiptsByOutputId,
    new Set(supportedRuntimeRevisions),
    memoryEligibilityByReceiptId,
  );
  const view = {
    schemaVersion: "source_authority_view/1" as const,
    threadId: model.thread.id,
    mode: "personal" as const,
    epoch: String(model.authority.continuityEpoch),
    ownerId: model.thread.ownerUserId,
    relationshipId: null,
    participants: [model.thread.ownerUserId],
    authority: {
      membershipRevision: String(model.authority.lifecycleVersion),
      eligibilityRevision: String(model.authority.eligibilityEpoch),
      continuityEpoch: String(model.authority.continuityEpoch),
      fence: claim.fence,
    },
    domainAuthorityDigest: privateRuntimeAuthorityDigest(
      model,
      mappedSources,
      prefix.runBindings,
      prefix.publications,
      supportedRuntimeRevisions,
    ),
    availableThroughSeq,
    completeness: "complete" as const,
    sources: mappedSources.map(({ metadata }) => metadata),
  };

  return deepFreeze({ status: "available" as const, view });
}

export type PrivateRuntimeMemoryCandidateSelection =
  | Readonly<{ status: "candidate"; receiptId: string }>
  | Readonly<{ status: "done" }>
  | Readonly<{ status: "denied" | "unavailable" }>;

export function findNextPrivateRuntimeMemoryCandidate(
  input: PrivateRuntimeSourceMappingInput,
  knownEligibility: readonly PrivateRuntimeMemorySourceEligibility[],
): PrivateRuntimeMemoryCandidateSelection {
  const knownByReceiptId = new Map(
    knownEligibility.map(({ receiptId, status }) => [receiptId, status]),
  );
  const candidateViewInput: PrivateRuntimeSourceMappingInput = {
    ...input,
    memorySourceEligibility: input.publications
      .filter((publication) =>
        supportsPrivateRuntimeMemory(publication.runtimeRevision),
      )
      .map((publication) => ({
        receiptId: publication.receiptId,
        status: knownByReceiptId.get(publication.receiptId) ?? "current",
      })),
  };
  const mapped = mapPrivateRuntimeSources(candidateViewInput);
  if (mapped.status === "denied") return { status: "denied" };
  if (mapped.status !== "available") return { status: "unavailable" };

  const publicationsByOutputId = new Map(
    input.publications.map((publication) => [
      publication.output.sourceId,
      publication,
    ]),
  );
  for (const source of mapped.view.sources) {
    if (source.eligibility !== "eligible") continue;
    const publication = publicationsByOutputId.get(source.ref.sourceId);
    if (
      publication !== undefined &&
      supportsPrivateRuntimeMemory(publication.runtimeRevision) &&
      !knownByReceiptId.has(publication.receiptId)
    ) {
      return { status: "candidate", receiptId: publication.receiptId };
    }
  }
  return { status: "done" };
}

export function provePrivateRuntimeCheckpointPrefix(
  untrustedInput: unknown,
  untrustedThroughSeq: unknown,
): PrivateRuntimeCheckpointPrefixProof {
  let capturedInput: unknown;
  try {
    capturedInput = structuredClone(untrustedInput);
  } catch {
    return deepFreeze({ status: "unavailable", reason: "invalid_input" });
  }
  if (!isRecord(capturedInput)) {
    return deepFreeze({ status: "unavailable", reason: "invalid_input" });
  }

  const mapped = mapPrivateRuntimeSources(capturedInput);
  if (mapped.status === "denied") return deepFreeze({ status: "denied" });
  if (mapped.status === "unavailable") {
    return deepFreeze({
      status: "unavailable",
      reason: mapped.reason as MappingUnavailableReason,
    });
  }

  const inspectInput = canonicalSourceInspectInputSchema.safeParse({
    principalId: capturedInput.principalId,
    turn: capturedInput.turn,
  });
  if (!inspectInput.success) {
    return deepFreeze({ status: "unavailable", reason: "invalid_input" });
  }

  const assessment = assessCanonicalSourceView(inspectInput.data, mapped.view);
  if (assessment.status === "denied") {
    return deepFreeze({ status: "denied" });
  }
  if (assessment.status === "unavailable") {
    return deepFreeze({
      status: "unavailable",
      reason: assessment.reason,
    });
  }

  const throughSeqParse =
    positiveDecimalStringSchema.safeParse(untrustedThroughSeq);
  if (!throughSeqParse.success) {
    return deepFreeze({ status: "unavailable", reason: "invalid_input" });
  }
  const throughSeq = throughSeqParse.data;
  const throughSequence = BigInt(throughSeq);
  const turn = inspectInput.data.turn;
  if (
    throughSequence >= BigInt(turn.trigger.source.seq) ||
    throughSequence > BigInt(turn.readThroughSeq)
  ) {
    return deepFreeze({ status: "unavailable", reason: "invalid_input" });
  }

  const sourceRefs = assessment.eligibleRefs.filter(
    (ref) => BigInt(ref.seq) <= throughSequence,
  );
  const throughSequenceIsKnown = mapped.view.sources.some(
    ({ ref }) => ref.seq === throughSeq,
  );
  if (sourceRefs.length === 0 || !throughSequenceIsKnown) {
    return deepFreeze({ status: "unavailable", reason: "invalid_input" });
  }

  const model = capturedInput.model as PrivateContextAuthorityReadModel;
  const publicationsParse = privateRuntimePublicationsSchema.safeParse(
    capturedInput.publications,
  );
  const supportedRuntimeParse =
    supportedPublicationRuntimeRevisionsSchema.safeParse(
      capturedInput.supportedPublicationRuntimeRevisions,
    );
  const memoryEligibilityParse =
    capturedInput.memorySourceEligibility === undefined
      ? null
      : privateRuntimeMemorySourceEligibilitySchema.safeParse(
          capturedInput.memorySourceEligibility,
        );
  if (
    !publicationsParse.success ||
    !supportedRuntimeParse.success ||
    (memoryEligibilityParse !== null && !memoryEligibilityParse.success)
  ) {
    return deepFreeze({ status: "unavailable", reason: "invalid_authority" });
  }
  const memoryEligibility = memoryEligibilityParse?.success
    ? memoryEligibilityParse.data
    : [];
  const publicationReceiptIds = new Set(
    publicationsParse.data.map(({ receiptId }) => receiptId),
  );
  if (
    memoryEligibility.some(
      ({ receiptId }) => !publicationReceiptIds.has(receiptId),
    )
  ) {
    return deepFreeze({ status: "unavailable", reason: "invalid_authority" });
  }
  const memoryEligibilityByReceiptId = new Map(
    memoryEligibility.map(({ receiptId, status }) => [receiptId, status]),
  );
  const publicationValidation = validatePublicationSet(
    publicationsParse.data,
    model,
  );
  if (!publicationValidation.ok) {
    return deepFreeze({ status: "unavailable", reason: "invalid_authority" });
  }

  const prefix = createPrivateRuntimePrefix(
    model,
    publicationsParse.data,
    throughSequence,
  );
  const mappedPrefix = createSourceMetadata(
    prefix.messages,
    model,
    publicationValidation.receiptsByOutputId,
    new Set(supportedRuntimeParse.data),
    memoryEligibilityByReceiptId,
  );

  return deepFreeze({
    status: "proven" as const,
    throughSeq,
    sourceRefs: sourceRefs.map((ref) => structuredClone(ref)),
    prefixDigest: privateRuntimeAuthorityDigest(
      model,
      mappedPrefix,
      prefix.runBindings,
      prefix.publications,
      supportedRuntimeParse.data,
    ),
  });
}
