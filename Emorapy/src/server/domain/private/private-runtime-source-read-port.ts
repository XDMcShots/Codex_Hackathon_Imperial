import { isDeepStrictEqual } from "node:util";

import { and, asc, eq, inArray } from "drizzle-orm";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  canonicalSourceInspectInputSchema,
  canonicalSourceReadContentsInputSchema,
  type CanonicalSourceAuthorityView,
  type CanonicalSourceInspectInput,
  type CanonicalSourceInspectResult,
  type CanonicalSourceReadContentsResult,
  type CanonicalSourceReadPort,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import type {
  SourceRef,
  TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type { PrivateMemoryProjection } from "@/server/ai/conversation-runtime/contracts/context";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateMessages } from "@/server/data/schema/private";
import {
  reauthorizePrivateConversationMemoryUsing,
  type PrivateConversationMemoryDependency,
} from "@/server/domain/memory/private-conversation-memory-compiler";
import { loadPrivateContextAuthorityUsing } from "./private-context-authority-read-model";
import { loadPrivateRuntimePublicationsUsing } from "./private-runtime-publication-read-model";
import { readPrivateRuntimeExecutionClaimUsing } from "./private-runtime-execution-store";
import { lockPrivateReflectionMemorySources } from "./private-reflection-memory-lock";
import {
  readPrivateRuntimePublishedMemoryUsing,
  type PrivateRuntimeCapturedMemoryResult,
} from "./private-runtime-memory-dependencies";
import { supportsPrivateRuntimeMemory } from "./private-runtime-capabilities";
import {
  findNextPrivateRuntimeMemoryCandidate,
  mapPrivateRuntimeSources,
  type PrivateRuntimeMemorySourceEligibility,
  type PrivateRuntimeSourceMappingInput,
} from "./private-runtime-source-mapping";

export type PrivateRuntimeSourceReadTransaction = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export type CreatePrivateRuntimeSourceReadPortOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  supportedPublicationRuntimeRevisions: readonly string[];
  sourceContentReadBatchSize: number;
}>;

export type PrivateRuntimeSourceViewLoadResult =
  | Readonly<{
      status: "available";
      view: CanonicalSourceAuthorityView;
      mappingInput: PrivateRuntimeSourceMappingInput;
    }>
  | Readonly<{ status: "denied" }>
  | Readonly<{ status: "changed" }>
  | Readonly<{ status: "unavailable"; reason: string }>;

function unavailableInspect(reason: string): CanonicalSourceInspectResult {
  return Object.freeze({ status: "unavailable", reason });
}

function unavailableRead(reason: string): CanonicalSourceReadContentsResult {
  return Object.freeze({ status: "unavailable", reason });
}

function invalidInspectInput(
  input: CanonicalSourceInspectInput,
): CanonicalSourceInspectResult {
  if (
    input.principalId !== input.turn.actorId ||
    input.turn.mode !== "personal"
  ) {
    return { status: "denied" };
  }
  return unavailableInspect("invalid_input");
}

function dependenciesFromMemoryProjections(
  projections: readonly PrivateMemoryProjection[],
): readonly PrivateConversationMemoryDependency[] {
  return projections.map((projection, ordinal) => ({
    id: projection.id,
    version: projection.version,
    exactText: projection.exactText,
    claimType: projection.claimType,
    purpose: projection.purpose,
    ordinal,
    contentHash: projection.contentHash,
  }));
}

async function memoryEligibilityForPublishedSourcesUsing(
  transaction: PrivateRuntimeSourceReadTransaction,
  input: PrivateRuntimeSourceMappingInput,
): Promise<readonly PrivateRuntimeMemorySourceEligibility[] | null> {
  const knownEligibility: PrivateRuntimeMemorySourceEligibility[] = [];
  const projectionsByReceiptId = new Map<
    string,
    readonly PrivateMemoryProjection[]
  >();
  const maximumCandidates = input.publications.length;
  let candidateCount = 0;

  while (candidateCount <= maximumCandidates) {
    const selection = findNextPrivateRuntimeMemoryCandidate(
      input,
      knownEligibility,
    );
    if (selection.status === "done") break;
    if (selection.status !== "candidate") return null;
    if (candidateCount === maximumCandidates) return null;

    const publication = input.publications.find(
      ({ receiptId }) => receiptId === selection.receiptId,
    );
    if (
      publication === undefined ||
      !supportsPrivateRuntimeMemory(publication.runtimeRevision)
    ) {
      return null;
    }

    const captured: PrivateRuntimeCapturedMemoryResult =
      await readPrivateRuntimePublishedMemoryUsing(transaction, {
        fixtureNamespace: input.fixtureNamespace,
        ownerUserId: input.principalId,
        threadId: input.turn.threadId,
        operationId: publication.runId,
        sourceManifestDigest: publication.sourceManifestDigest,
      });
    if (captured.status !== "available") {
      knownEligibility.push({
        receiptId: publication.receiptId,
        status: "unavailable",
      });
      candidateCount += 1;
      continue;
    }

    const memoryProjections = captured.memoryProjections;
    projectionsByReceiptId.set(publication.receiptId, memoryProjections);
    const current =
      memoryProjections.length === 0 ||
      (await reauthorizePrivateConversationMemoryUsing(
        transaction,
        input.fixtureNamespace,
        input.principalId,
        dependenciesFromMemoryProjections(memoryProjections),
      ));
    knownEligibility.push({
      receiptId: publication.receiptId,
      status: current ? "current" : "changed",
    });
    candidateCount += 1;
  }

  const selectedIds = new Set<string>();
  for (const result of knownEligibility) {
    if (result.status !== "current") continue;
    for (const projection of projectionsByReceiptId.get(result.receiptId) ??
      []) {
      selectedIds.add(projection.id);
    }
  }
  if (selectedIds.size === 0) return knownEligibility;

  const locked = await lockPrivateReflectionMemorySources(
    transaction,
    input.fixtureNamespace,
    input.principalId,
    [...selectedIds].sort().map((id) => ({ id })),
  );
  for (let index = 0; index < knownEligibility.length; index += 1) {
    const result = knownEligibility[index]!;
    if (result.status !== "current") continue;
    const memoryProjections = projectionsByReceiptId.get(result.receiptId);
    if (memoryProjections === undefined || memoryProjections.length === 0) {
      continue;
    }
    const remainsEligible = await reauthorizePrivateConversationMemoryUsing(
      transaction,
      input.fixtureNamespace,
      input.principalId,
      dependenciesFromMemoryProjections(memoryProjections),
    );
    knownEligibility[index] = {
      receiptId: result.receiptId,
      status: remainsEligible
        ? locked
          ? "current"
          : "unavailable"
        : "changed",
    };
  }

  return knownEligibility;
}

export async function loadPrivateSourceViewUsing(
  transaction: PrivateRuntimeSourceReadTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    turn: TurnIdentity;
    supportedPublicationRuntimeRevisions: readonly string[];
    revokedAsChanged: boolean;
  }>,
): Promise<PrivateRuntimeSourceViewLoadResult> {
  const observed = await readPrivateRuntimeExecutionClaimUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    principalId: input.principalId,
    turn: input.turn,
  });
  if (observed.status !== "observed") {
    if (observed.status === "denied") return { status: "denied" };
    return {
      status: "unavailable",
      reason:
        observed.status === "invalid_input"
          ? "invalid_input"
          : "authority_unavailable",
    };
  }
  if (observed.claim === null || observed.claim.state !== "active") {
    return input.revokedAsChanged
      ? { status: "changed" }
      : { status: "unavailable", reason: "authority_changed" };
  }

  try {
    const model = await loadPrivateContextAuthorityUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      ownerUserId: input.principalId,
      threadId: input.turn.threadId,
    });
    const publications = await loadPrivateRuntimePublicationsUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        ownerUserId: input.principalId,
        threadId: input.turn.threadId,
      },
    );
    const initialMappingInput: PrivateRuntimeSourceMappingInput = {
      fixtureNamespace: input.fixtureNamespace,
      principalId: input.principalId,
      turn: input.turn,
      model,
      executionClaim: observed.claim,
      supportedPublicationRuntimeRevisions:
        input.supportedPublicationRuntimeRevisions,
      publications,
    };
    const memorySourceEligibility =
      await memoryEligibilityForPublishedSourcesUsing(
        transaction,
        initialMappingInput,
      );
    if (memorySourceEligibility === null) {
      return { status: "unavailable", reason: "memory_authority_unavailable" };
    }
    const mappingInput: PrivateRuntimeSourceMappingInput = {
      ...initialMappingInput,
      memorySourceEligibility,
    };
    const mapped = mapPrivateRuntimeSources(mappingInput);
    if (mapped.status === "denied") return { status: "denied" };
    if (mapped.status === "unavailable") {
      return { status: "unavailable", reason: mapped.reason };
    }
    return { status: "available", view: mapped.view, mappingInput };
  } catch {
    return { status: "unavailable", reason: "authority_unavailable" };
  }
}

function inspectResultFromLoad(
  loaded: PrivateRuntimeSourceViewLoadResult,
): CanonicalSourceInspectResult {
  if (loaded.status === "available") {
    return Object.freeze({ status: "available", view: loaded.view });
  }
  if (loaded.status === "denied") return Object.freeze({ status: "denied" });
  if (loaded.status === "changed") {
    return unavailableInspect("authority_changed");
  }
  return unavailableInspect(loaded.reason);
}

function readResultFromLoad(
  loaded: PrivateRuntimeSourceViewLoadResult,
): CanonicalSourceReadContentsResult | null {
  if (loaded.status === "available") return null;
  if (loaded.status === "denied") return Object.freeze({ status: "denied" });
  if (loaded.status === "changed") return Object.freeze({ status: "changed" });
  if (loaded.reason === "authority_changed") {
    return Object.freeze({ status: "changed" });
  }
  return unavailableRead(loaded.reason);
}

export function createPrivateRuntimeSourceReadPort(
  options: CreatePrivateRuntimeSourceReadPortOptions,
): CanonicalSourceReadPort {
  const fixtureNamespace = options.fixtureNamespace;
  const supportedPublicationRuntimeRevisions = Object.freeze([
    ...options.supportedPublicationRuntimeRevisions,
  ]);
  const sourceContentReadBatchSize = options.sourceContentReadBatchSize;
  const optionsValid =
    fixtureNamespace.trim().length > 0 &&
    Number.isSafeInteger(sourceContentReadBatchSize) &&
    sourceContentReadBatchSize > 0;

  async function inspect(
    untrustedInput: unknown,
  ): Promise<CanonicalSourceInspectResult> {
    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return unavailableInspect("invalid_input");
    }
    let parsed: ReturnType<typeof canonicalSourceInspectInputSchema.safeParse>;
    try {
      parsed = canonicalSourceInspectInputSchema.safeParse(capturedInput);
    } catch {
      return unavailableInspect("invalid_input");
    }
    if (!parsed.success) return unavailableInspect("invalid_input");
    const input = parsed.data;
    if (
      input.principalId !== input.turn.actorId ||
      input.turn.mode !== "personal"
    ) {
      return Object.freeze({ status: "denied" });
    }
    if (!optionsValid) return invalidInspectInput(input);

    try {
      const loaded = await options.database.transaction((transaction) =>
        loadPrivateSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: input.principalId,
          turn: input.turn,
          supportedPublicationRuntimeRevisions,
          revokedAsChanged: false,
        }),
      );
      return inspectResultFromLoad(loaded);
    } catch {
      return unavailableInspect("authority_unavailable");
    }
  }

  async function readContents(
    untrustedInput: unknown,
  ): Promise<CanonicalSourceReadContentsResult> {
    let capturedInput: unknown;
    try {
      capturedInput = structuredClone(untrustedInput);
    } catch {
      return unavailableRead("invalid_input");
    }
    let parsed: ReturnType<
      typeof canonicalSourceReadContentsInputSchema.safeParse
    >;
    try {
      parsed = canonicalSourceReadContentsInputSchema.safeParse(capturedInput);
    } catch {
      return unavailableRead("invalid_input");
    }
    if (!parsed.success) return unavailableRead("invalid_input");
    const input = parsed.data;
    if (
      input.principalId !== input.turn.actorId ||
      input.turn.mode !== "personal"
    ) {
      return Object.freeze({ status: "denied" });
    }
    if (!optionsValid) return unavailableRead("invalid_input");

    try {
      return await options.database.transaction(async (transaction) => {
        const loaded = await loadPrivateSourceViewUsing(transaction, {
          fixtureNamespace,
          principalId: input.principalId,
          turn: input.turn,
          supportedPublicationRuntimeRevisions,
          revokedAsChanged: true,
        });
        const loadFailure = readResultFromLoad(loaded);
        if (loadFailure !== null) return loadFailure;
        if (loaded.status !== "available") {
          return unavailableRead("authority_unavailable");
        }

        const assessment = assessCanonicalSourceView(
          { principalId: input.principalId, turn: input.turn },
          loaded.view,
        );
        if (assessment.status === "denied") {
          return Object.freeze({ status: "denied" });
        }
        if (assessment.status === "unavailable") {
          if (assessment.reason === "authority_changed") {
            return Object.freeze({ status: "changed" });
          }
          return unavailableRead(assessment.reason);
        }
        if (assessment.viewDigest !== input.expectedViewDigest) {
          return Object.freeze({ status: "changed" });
        }

        const eligibleById = new Map(
          assessment.eligibleRefs.map((ref) => [ref.sourceId, ref]),
        );
        const requestedIds = new Set<string>();
        for (const ref of input.refs) {
          const eligible = eligibleById.get(ref.sourceId);
          if (
            ref.threadId !== input.turn.threadId ||
            eligible === undefined ||
            requestedIds.has(ref.sourceId) ||
            !isDeepStrictEqual(eligible, ref)
          ) {
            return Object.freeze({ status: "denied" });
          }
          requestedIds.add(ref.sourceId);
        }

        const items: { ref: SourceRef; content: string }[] = [];
        for (
          let offset = 0;
          offset < input.refs.length;
          offset += sourceContentReadBatchSize
        ) {
          const batchRefs = input.refs.slice(
            offset,
            offset + sourceContentReadBatchSize,
          );
          const rows = await transaction
            .select({
              id: privateMessages.id,
              threadId: privateMessages.threadId,
              ownerUserId: privateMessages.ownerUserId,
              fixtureNamespace: privateMessages.fixtureNamespace,
              authorType: privateMessages.authorType,
              status: privateMessages.status,
              version: privateMessages.version,
              threadSequence: privateMessages.threadSequence,
              futureModelUseVersion: privateMessages.futureModelUseVersion,
              content: privateMessages.content,
            })
            .from(privateMessages)
            .where(
              and(
                eq(privateMessages.fixtureNamespace, fixtureNamespace),
                eq(privateMessages.ownerUserId, input.principalId),
                eq(privateMessages.threadId, input.turn.threadId),
                eq(privateMessages.status, "committed"),
                inArray(
                  privateMessages.id,
                  batchRefs.map(({ sourceId }) => sourceId),
                ),
              ),
            )
            .orderBy(
              asc(privateMessages.threadSequence),
              asc(privateMessages.id),
            );

          if (rows.length !== batchRefs.length) {
            return Object.freeze({ status: "changed" });
          }
          const rowsById = new Map(rows.map((row) => [row.id, row]));
          for (const ref of batchRefs) {
            const row = rowsById.get(ref.sourceId);
            const authorMatches =
              row !== undefined &&
              (ref.author.kind === "human"
                ? row.authorType === "human" &&
                  ref.author.actorId === row.ownerUserId
                : ref.author.kind === "assistant" &&
                  ref.author.actorId === null &&
                  row.authorType === "private_ai");
            if (
              !row ||
              !authorMatches ||
              row.threadId !== ref.threadId ||
              row.ownerUserId !== input.principalId ||
              row.fixtureNamespace !== fixtureNamespace ||
              row.status !== "committed" ||
              String(row.version) !== ref.revision ||
              String(row.threadSequence) !== ref.seq ||
              (ref.author.kind === "human" &&
                String(row.futureModelUseVersion) !== ref.eligibilityRevision)
            ) {
              return Object.freeze({ status: "changed" });
            }
            items.push({ ref: structuredClone(ref), content: row.content });
          }
        }

        return Object.freeze({
          status: "read",
          viewDigest: assessment.viewDigest,
          items,
        });
      });
    } catch {
      return unavailableRead("read_failed");
    }
  }

  return Object.freeze({ inspect, readContents });
}
