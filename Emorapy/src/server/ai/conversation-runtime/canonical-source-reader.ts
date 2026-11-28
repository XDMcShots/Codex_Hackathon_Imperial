import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  canonicalSourceAuthorityViewSchema,
  canonicalSourceInspectInputSchema,
  canonicalSourceInspectResultSchema,
  canonicalSourceReadContentsResultSchema,
  canonicalSourceReadInputSchema,
  type CanonicalSourceAuthorityView,
  type CanonicalSourceMetadata,
  type CanonicalSourceReadInput,
  type CanonicalSourceReadPort,
  type CanonicalSourceReadResult,
  type CanonicalSourceReadUnavailableReason,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  scopeProjectionSchema,
  type ContextSnapshot,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import type { SourceRef } from "@/server/ai/conversation-runtime/contracts/turn";

type CanonicalSourceMessage = ContextSnapshot["messages"][number];

type EligibleSource = Readonly<{
  metadata: CanonicalSourceMetadata;
  ref: SourceRef;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function unavailable(
  reason: CanonicalSourceReadUnavailableReason,
): Extract<CanonicalSourceReadResult, { status: "unavailable" }> {
  return deepFreeze({ status: "unavailable" as const, reason });
}

function denied(): Extract<CanonicalSourceReadResult, { status: "denied" }> {
  return deepFreeze({ status: "denied" as const });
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

function viewDigest(
  principalId: string,
  turn: CanonicalSourceReadInput["turn"],
  view: CanonicalSourceAuthorityView,
): string {
  const canonicalView = {
    schemaVersion: "canonical_source_view/1",
    principalId,
    turn,
    view: {
      threadId: view.threadId,
      mode: view.mode,
      epoch: view.epoch,
      ownerId: view.ownerId,
      relationshipId: view.relationshipId,
      participants: view.participants,
      authority: view.authority,
      domainAuthorityDigest: view.domainAuthorityDigest,
      sources: view.sources,
    },
  };
  return createHash("sha256")
    .update(canonicalJson(canonicalView))
    .digest("hex");
}

function sameSourceRef(first: SourceRef, second: SourceRef): boolean {
  return isDeepStrictEqual(first, second);
}

function sourceRowsForRead(
  turn: CanonicalSourceReadInput["turn"],
  view: CanonicalSourceAuthorityView,
):
  | { ok: true; selected: EligibleSource[]; excludedCount: number }
  | {
      ok: false;
      result: Extract<
        CanonicalSourceReadResult,
        { status: "denied" | "unavailable" }
      >;
    } {
  const selected: EligibleSource[] = [];
  const seenSourceIds = new Set<string>();
  const seenSequences = new Set<string>();
  let previousSequence: bigint | null = null;
  let excludedCount = 0;
  const watermark = BigInt(turn.readThroughSeq);
  const currentEpoch = BigInt(turn.epoch);

  for (const metadata of view.sources) {
    const { ref } = metadata;
    const sequence = BigInt(ref.seq);
    const sourceEpoch = BigInt(metadata.epoch);

    if (
      ref.threadId !== turn.threadId ||
      sequence > watermark ||
      seenSourceIds.has(ref.sourceId) ||
      seenSequences.has(ref.seq) ||
      (previousSequence !== null && sequence <= previousSequence) ||
      sourceEpoch > currentEpoch ||
      ref.author.kind === "tool"
    ) {
      return {
        ok: false,
        result: unavailable("invalid_view"),
      };
    }

    seenSourceIds.add(ref.sourceId);
    seenSequences.add(ref.seq);
    previousSequence = sequence;

    if (
      sourceEpoch < currentEpoch ||
      metadata.provenance === "legacy_unknown" ||
      metadata.publication === "not_published" ||
      metadata.eligibility === "excluded"
    ) {
      excludedCount += 1;
      continue;
    }

    if (metadata.eligibility === "unavailable") {
      return {
        ok: false,
        result: unavailable("authority_unavailable"),
      };
    }

    const validHuman =
      ref.author.kind === "human" &&
      ref.author.actorId !== null &&
      view.participants.includes(ref.author.actorId) &&
      metadata.publication === "human_committed";
    const validAssistant =
      ref.author.kind === "assistant" &&
      ref.author.actorId === null &&
      metadata.publication === "assistant_published";
    if (!validHuman && !validAssistant) {
      return {
        ok: false,
        result: unavailable("invalid_view"),
      };
    }

    selected.push({ metadata, ref });
  }

  const triggerIsSelected = selected.some(({ ref }) =>
    sameSourceRef(ref, turn.trigger.source),
  );
  if (!triggerIsSelected) return { ok: false, result: denied() };

  return { ok: true, selected, excludedCount };
}

function identityFailure(
  input: Pick<CanonicalSourceReadInput, "principalId" | "turn">,
  view: CanonicalSourceAuthorityView,
): Extract<
  CanonicalSourceReadResult,
  { status: "denied" | "unavailable" }
> | null {
  const turn = input.turn;
  if (view.threadId !== turn.threadId || view.mode !== turn.mode) {
    return unavailable("invalid_view");
  }
  if (
    (turn.mode === "personal" && view.relationshipId !== null) ||
    (turn.mode === "shared" &&
      (view.ownerId !== null || view.relationshipId === null))
  ) {
    return unavailable("invalid_view");
  }

  const expectedParticipants = [...turn.participants].sort();
  if (
    !isDeepStrictEqual(view.participants, expectedParticipants) ||
    !view.participants.includes(input.principalId) ||
    (turn.mode === "personal" && view.ownerId !== input.principalId)
  ) {
    return denied();
  }

  if (
    view.epoch !== turn.epoch ||
    !isDeepStrictEqual(view.authority, turn.authority)
  ) {
    return unavailable("authority_changed");
  }
  return null;
}

export type CanonicalSourceViewAssessment =
  | Readonly<{
      status: "ready";
      eligibleRefs: readonly SourceRef[];
      excludedCount: number;
      viewDigest: string;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{
      status: "unavailable";
      reason: CanonicalSourceReadUnavailableReason;
    }>;

export function assessCanonicalSourceView(
  untrustedInput: unknown,
  untrustedView: unknown,
): CanonicalSourceViewAssessment {
  let inputParse: ReturnType<
    typeof canonicalSourceInspectInputSchema.safeParse
  >;
  let viewParse: ReturnType<
    typeof canonicalSourceAuthorityViewSchema.safeParse
  >;
  try {
    inputParse = canonicalSourceInspectInputSchema.safeParse(untrustedInput);
    viewParse = canonicalSourceAuthorityViewSchema.safeParse(untrustedView);
  } catch {
    return { status: "unavailable", reason: "invalid_view" };
  }
  if (!inputParse.success) {
    return { status: "unavailable", reason: "invalid_input" };
  }
  if (!viewParse.success) {
    return { status: "unavailable", reason: "invalid_view" };
  }

  const input = inputParse.data;
  const view = viewParse.data;
  if (input.principalId !== input.turn.actorId) return { status: "denied" };

  const identityResult = identityFailure(input, view);
  if (identityResult !== null) {
    return identityResult.status === "denied"
      ? { status: "denied" }
      : { status: "unavailable", reason: identityResult.reason };
  }
  if (
    BigInt(view.availableThroughSeq) < BigInt(input.turn.readThroughSeq) ||
    view.completeness !== "complete"
  ) {
    return { status: "unavailable", reason: "incomplete_view" };
  }

  const rows = sourceRowsForRead(input.turn, view);
  if (!rows.ok) {
    return rows.result.status === "denied"
      ? { status: "denied" }
      : { status: "unavailable", reason: rows.result.reason };
  }

  return deepFreeze({
    status: "ready" as const,
    eligibleRefs: rows.selected.map(({ ref }) => structuredClone(ref)),
    excludedCount: rows.excludedCount,
    viewDigest: viewDigest(input.principalId, input.turn, view),
  });
}

function messageFor(ref: SourceRef, content: string): CanonicalSourceMessage {
  return {
    id: ref.sourceId,
    role: ref.author.kind === "human" ? "user" : "assistant",
    sourceRef: structuredClone(ref),
    speakerId: ref.author.kind === "human" ? ref.author.actorId : null,
    content,
    toolCalls: [],
    toolCallId: null,
  };
}

export function createCanonicalSourceReader(
  port: CanonicalSourceReadPort,
): (input: CanonicalSourceReadInput) => Promise<CanonicalSourceReadResult> {
  return async (untrustedInput) => {
    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return unavailable("invalid_input");
    }
    let parsedInput: ReturnType<
      typeof canonicalSourceReadInputSchema.safeParse
    >;
    try {
      parsedInput = canonicalSourceReadInputSchema.safeParse(capturedInput);
    } catch {
      return unavailable("invalid_input");
    }
    if (!parsedInput.success) return unavailable("invalid_input");
    const input = parsedInput.data;
    if (input.principalId !== input.turn.actorId) return denied();

    let inspectMethod: unknown;
    let readContentsMethod: unknown;
    try {
      if (!isRecord(port)) return unavailable("authority_unavailable");
      inspectMethod = port.inspect;
      readContentsMethod = port.readContents;
    } catch {
      return unavailable("authority_unavailable");
    }
    if (typeof inspectMethod !== "function") {
      return unavailable("authority_unavailable");
    }
    const inspect = inspectMethod.bind(
      port,
    ) as CanonicalSourceReadPort["inspect"];
    const readContents =
      typeof readContentsMethod === "function"
        ? (readContentsMethod.bind(
            port,
          ) as CanonicalSourceReadPort["readContents"])
        : null;

    let inspectRaw: unknown;
    try {
      inspectRaw = await inspect({
        principalId: input.principalId,
        turn: structuredClone(input.turn),
      });
    } catch {
      return unavailable("authority_unavailable");
    }
    let inspectResult: ReturnType<
      typeof canonicalSourceInspectResultSchema.safeParse
    >;
    try {
      inspectResult = canonicalSourceInspectResultSchema.safeParse(inspectRaw);
    } catch {
      return unavailable("invalid_view");
    }
    if (!inspectResult.success) return unavailable("invalid_view");
    if (inspectResult.data.status === "denied") return denied();
    if (inspectResult.data.status === "unavailable") {
      return unavailable("authority_unavailable");
    }

    const view = inspectResult.data.view;
    const assessment = assessCanonicalSourceView(
      {
        principalId: input.principalId,
        turn: input.turn,
      },
      view,
    );
    if (assessment.status === "denied") return denied();
    if (assessment.status === "unavailable") {
      return unavailable(assessment.reason);
    }
    const selectedRefs = assessment.eligibleRefs.map((ref) =>
      structuredClone(ref),
    );
    const expectedViewDigest = assessment.viewDigest;
    if (readContents === null) return unavailable("read_failed");

    let readRaw: unknown;
    try {
      readRaw = await readContents({
        principalId: input.principalId,
        turn: structuredClone(input.turn),
        expectedViewDigest,
        refs: structuredClone(selectedRefs),
      });
    } catch {
      return unavailable("read_failed");
    }
    let readResult: ReturnType<
      typeof canonicalSourceReadContentsResultSchema.safeParse
    >;
    try {
      readResult = canonicalSourceReadContentsResultSchema.safeParse(readRaw);
    } catch {
      return unavailable("source_changed");
    }
    if (!readResult.success) return unavailable("source_changed");
    if (readResult.data.status === "denied") return denied();
    if (readResult.data.status === "unavailable") {
      return unavailable("read_failed");
    }
    if (readResult.data.status === "changed") {
      return unavailable("authority_changed");
    }
    if (readResult.data.viewDigest !== expectedViewDigest) {
      return unavailable("authority_changed");
    }

    const itemsBySourceId = new Map<
      string,
      { ref: SourceRef; content: string }
    >();
    for (const item of readResult.data.items) {
      const expected = selectedRefs.find(
        (ref) => ref.sourceId === item.ref.sourceId,
      );
      if (
        expected === undefined ||
        !sameSourceRef(expected, item.ref) ||
        itemsBySourceId.has(item.ref.sourceId)
      ) {
        return unavailable("source_changed");
      }
      itemsBySourceId.set(item.ref.sourceId, item);
    }
    if (itemsBySourceId.size !== selectedRefs.length) {
      return unavailable("source_changed");
    }

    const messages: CanonicalSourceMessage[] = [];
    for (const ref of selectedRefs) {
      const item = itemsBySourceId.get(ref.sourceId);
      if (item === undefined) return unavailable("source_changed");
      messages.push(messageFor(ref, item.content));
    }

    const scope: ScopeProjection = scopeProjectionSchema.parse({
      schemaVersion: "scope/1",
      scopeId: input.scopeId,
      threadId: input.turn.threadId,
      epoch: input.turn.epoch,
      audience: [...input.turn.participants].sort(),
      relationshipId: view.relationshipId,
      purpose: "conversation",
      authorityRevisions: {
        membership: input.turn.authority.membershipRevision,
        eligibility: input.turn.authority.eligibilityRevision,
        profilePolicies: [],
      },
      profileProjections: [],
      result: "allowed",
      dependencyRefs: structuredClone(selectedRefs),
      scopeDigest: expectedViewDigest,
    });
    return deepFreeze(
      structuredClone({
        status: "allowed" as const,
        scope,
        messages,
        readStamp: {
          viewDigest: expectedViewDigest,
          readThroughSeq: input.turn.readThroughSeq,
        },
        excludedCount: assessment.excludedCount,
      }),
    );
  };
}
