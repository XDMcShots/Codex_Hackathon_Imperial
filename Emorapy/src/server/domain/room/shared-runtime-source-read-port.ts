import { isDeepStrictEqual } from "node:util";

import { sql } from "drizzle-orm";

import { assessCanonicalSourceView } from "@/server/ai/conversation-runtime/canonical-source-reader";
import {
  canonicalSourceInspectInputSchema,
  canonicalSourceReadContentsInputSchema,
  type CanonicalSourceAuthorityView,
  type CanonicalSourceInspectResult,
  type CanonicalSourceReadContentsResult,
} from "@/server/ai/conversation-runtime/contracts/source-access";
import {
  sourceRefSchema,
  type SourceRef,
  type TurnIdentity,
} from "@/server/ai/conversation-runtime/contracts/turn";
import type { EmorapyDatabase } from "@/server/data/database";
import type { RelationshipAuthorityTransaction } from "@/server/domain/relationship/relationship-authority-lock";
import { readSharedRuntimeExecutionAuthorityUsing } from "@/server/domain/room/shared-runtime-authority-read-model";
import { readSharedRuntimeExecutionClaimUsing } from "@/server/domain/room/shared-runtime-execution-store";
import { readSharedRuntimeAssistantProofUsing } from "@/server/domain/room/shared-runtime-assistant-proof";
import { readSharedRuntimeGrantProofUsing } from "@/server/domain/room/shared-runtime-grant-proof";
import {
  classifySharedRuntimeSourceMetadata,
  mapSharedRuntimeSourceView,
  type SharedRuntimeSourceMappingInput,
  type SharedRuntimeSourceAssistantProof,
  type SharedRuntimeSourceGrantProof,
} from "@/server/domain/room/shared-runtime-source-mapping";
import { readSharedRuntimeSourceMetadataUsing } from "@/server/domain/room/shared-runtime-source-read-model";

type SourcePortTransaction = RelationshipAuthorityTransaction;

type CapturedView = Readonly<{
  status: "available";
  view: CanonicalSourceAuthorityView;
  caseId: string;
  roomId: string;
  mappingInput: SharedRuntimeSourceMappingInput;
}>;

type CapturedViewResult =
  | CapturedView
  | Readonly<{ status: "denied" }>
  | Readonly<{ status: "changed" }>
  | Readonly<{ status: "unavailable"; reason: string }>;

type SourceContentRow = Readonly<{
  id: string;
  fixture_namespace: string;
  case_id: string;
  room_id: string | null;
  author_type: string;
  author_user_id: string | null;
  message_type: string;
  facilitator_requested: boolean;
  message_sequence: string | null;
  version: string;
  source_author_future_use_version: string | null;
  status: string;
  invalidated_at: string | null;
  invalidated_by_operation_id: string | null;
  display_content: string;
}>;

export type SharedRuntimeSourceViewLoadResult = CapturedViewResult;

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const child of value) deepFreeze(child);
  } else {
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function cloneAndFreeze<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeParseClone<T>(
  value: unknown,
  parse: (
    candidate: unknown,
  ) => { success: true; data: T } | { success: false },
): T | null {
  try {
    const cloned = structuredClone(value);
    const result = parse(cloned);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function sourceRefFromContentRow(row: SourceContentRow): SourceRef | null {
  const sequence = parsePositiveDecimal(row.message_sequence);
  const version = parsePositiveDecimal(row.version);
  const eligibilityRevision = parseNonnegativeDecimal(
    row.source_author_future_use_version,
  );
  if (
    sequence === null ||
    version === null ||
    eligibilityRevision === null ||
    row.room_id === null
  ) {
    return null;
  }
  const author =
    row.author_type === "human" && row.author_user_id !== null
      ? { kind: "human" as const, actorId: row.author_user_id }
      : row.author_type === "shared_facilitator" && row.author_user_id === null
        ? { kind: "assistant" as const, actorId: null }
        : null;
  if (author === null) return null;
  const parsed = sourceRefSchema.safeParse({
    threadId: row.room_id,
    sourceId: row.id,
    revision: version.toString(),
    seq: sequence.toString(),
    author,
    eligibilityRevision: eligibilityRevision.toString(),
  });
  return parsed.success ? parsed.data : null;
}

function parsePositiveDecimal(value: string | null): bigint | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= 9_223_372_036_854_775_807n ? parsed : null;
}

function parseNonnegativeDecimal(value: string | null): bigint | null {
  if (value === null || !/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= 9_223_372_036_854_775_807n ? parsed : null;
}

async function captureViewUsing(
  transaction: SourcePortTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    principalId: string;
    turn: TurnIdentity;
  }>,
): Promise<CapturedViewResult> {
  const claimRead = await readSharedRuntimeExecutionClaimUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    principalId: input.principalId,
    turn: input.turn,
  });
  if (claimRead.status !== "observed") {
    if (claimRead.status === "denied") return { status: "denied" };
    return {
      status: "unavailable",
      reason:
        claimRead.status === "invalid_input"
          ? "invalid_input"
          : "authority_unavailable",
    };
  }
  const claim = claimRead.claim;
  if (
    claim === null ||
    claim.state !== "active" ||
    claim.operationId !== input.turn.operationId ||
    claim.threadId !== input.turn.threadId ||
    claim.epoch !== input.turn.epoch ||
    claim.fence !== input.turn.authority.fence
  ) {
    return { status: "changed" };
  }

  const authority = await readSharedRuntimeExecutionAuthorityUsing(
    transaction,
    {
      fixtureNamespace: input.fixtureNamespace,
      roomId: input.turn.threadId,
      operationId: input.turn.operationId,
      principalId: input.principalId,
    },
  );
  if (authority.status === "denied") return { status: "denied" };
  if (authority.status === "changed") return { status: "changed" };
  if (authority.status === "unavailable") {
    return { status: "unavailable", reason: "authority_unavailable" };
  }

  const operation = authority.snapshot.operation;
  const capturedReadThrough = operation.readThroughSeq;
  if (
    capturedReadThrough === null ||
    capturedReadThrough !== BigInt(input.turn.readThroughSeq) ||
    operation.historyStartSequence <= 0n ||
    operation.relationshipId.length === 0
  ) {
    return { status: "changed" };
  }

  const metadata = await readSharedRuntimeSourceMetadataUsing(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    caseId: operation.caseId,
    roomId: operation.roomId,
    historyStartSequence: operation.historyStartSequence,
    readThroughSequence: capturedReadThrough,
  });
  if (metadata.status !== "available") {
    return { status: "unavailable", reason: "source_metadata_unavailable" };
  }
  const mappingInput: Pick<
    SharedRuntimeSourceMappingInput,
    "turn" | "authority" | "rows"
  > = {
    turn: input.turn,
    authority: {
      operation: authority.snapshot.operation,
      authority: authority.snapshot.authority,
    },
    rows: metadata.rows,
  } as const;
  const classification = classifySharedRuntimeSourceMetadata(mappingInput);
  if (classification.status !== "classified") {
    return { status: "unavailable", reason: classification.reason };
  }
  const grantCandidates = classification.entries.flatMap((entry) =>
    entry.eligibility === "grant_required"
      ? [{ row: entry.row, ref: entry.ref }]
      : [],
  );
  let grantProofs: readonly SharedRuntimeSourceGrantProof[] = [];
  if (grantCandidates.length > 0) {
    const grantProofRead = await readSharedRuntimeGrantProofUsing(transaction, {
      fixtureNamespace: input.fixtureNamespace,
      caseId: operation.caseId,
      roomId: operation.roomId,
      relationshipId: operation.relationshipId,
      participantUserIds: operation.participantUserIds,
      candidates: grantCandidates,
    });
    if (grantProofRead.status === "available") {
      grantProofs = grantProofRead.proofs;
    } else {
      return { status: "unavailable", reason: "source_metadata_unavailable" };
    }
  }
  const assistantCandidates = classification.entries.flatMap((entry) =>
    entry.eligibility === "assistant_required"
      ? [{ row: entry.row, ref: entry.ref }]
      : [],
  );
  let assistantProofs: readonly SharedRuntimeSourceAssistantProof[] = [];
  if (assistantCandidates.length > 0) {
    const assistantProofRead = await readSharedRuntimeAssistantProofUsing(
      transaction,
      {
        fixtureNamespace: input.fixtureNamespace,
        caseId: operation.caseId,
        roomId: operation.roomId,
        relationshipId: operation.relationshipId,
        epoch: operation.epoch,
        historyPolicyRevision: operation.historyPolicyRevision,
        historyStartSequence: operation.historyStartSequence,
        readThroughSequence: capturedReadThrough,
        participantUserIds: operation.participantUserIds,
        turn: input.turn,
        entries: classification.entries,
        grantProofs,
        candidates: assistantCandidates,
      },
    );
    if (assistantProofRead.status === "available") {
      assistantProofs = assistantProofRead.proofs;
    } else {
      return { status: "unavailable", reason: "source_metadata_unavailable" };
    }
  }
  let capturedMappingInput: SharedRuntimeSourceMappingInput;
  try {
    capturedMappingInput = cloneAndFreeze({
      ...mappingInput,
      grantProofs,
      assistantProofs,
    });
  } catch {
    return { status: "unavailable", reason: "source_metadata_unavailable" };
  }
  const mapped = mapSharedRuntimeSourceView(capturedMappingInput);
  if (mapped.status !== "mapped") {
    return { status: "unavailable", reason: mapped.reason };
  }
  return {
    status: "available",
    view: mapped.view,
    caseId: operation.caseId,
    roomId: operation.roomId,
    mappingInput: capturedMappingInput,
  };
}

export async function loadSharedRuntimeSourceViewUsing(
  transaction: SourcePortTransaction,
  untrustedInput: unknown,
): Promise<SharedRuntimeSourceViewLoadResult> {
  let capturedInput: unknown;
  try {
    capturedInput = structuredClone(untrustedInput);
  } catch {
    return { status: "unavailable", reason: "invalid_input" };
  }
  if (!isRecord(capturedInput)) {
    return { status: "unavailable", reason: "invalid_input" };
  }
  const fixtureNamespace = capturedInput.fixtureNamespace;
  if (
    typeof fixtureNamespace !== "string" ||
    fixtureNamespace.trim().length === 0
  ) {
    return { status: "unavailable", reason: "invalid_input" };
  }
  const parsedInput = canonicalSourceInspectInputSchema.safeParse({
    principalId: capturedInput.principalId,
    turn: capturedInput.turn,
  });
  if (!parsedInput.success) {
    return { status: "unavailable", reason: "invalid_input" };
  }
  const input = { fixtureNamespace, ...parsedInput.data };
  if (input.turn.mode !== "shared") return { status: "denied" };
  if (input.principalId !== input.turn.actorId) return { status: "denied" };
  try {
    return await captureViewUsing(transaction, input);
  } catch {
    return { status: "unavailable", reason: "authority_unavailable" };
  }
}

function sourceRowsById(view: CanonicalSourceAuthorityView) {
  return new Map(view.sources.map((source) => [source.ref.sourceId, source]));
}

function assessView(
  view: CanonicalSourceAuthorityView,
  turn: TurnIdentity,
  principalId: string,
) {
  return assessCanonicalSourceView({ principalId, turn }, view);
}

export type SharedRuntimeSourceContentsReadResult =
  | Readonly<{
      status: "read";
      items: { ref: SourceRef; content: string }[];
    }>
  | Readonly<{ status: "changed" }>;

/** Reads exact Room messages after the caller has locked and verified their authority. */
export async function readSharedRuntimeSourceContentsUsing(
  transaction: SourcePortTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    caseId: string;
    roomId: string;
    refs: readonly SourceRef[];
    batchSize: number;
  }>,
): Promise<SharedRuntimeSourceContentsReadResult> {
  if (!Number.isSafeInteger(input.batchSize) || input.batchSize <= 0) {
    return { status: "changed" };
  }
  const refsById = new Map(input.refs.map((ref) => [ref.sourceId, ref]));
  if (refsById.size !== input.refs.length) return { status: "changed" };

  const contentsById = new Map<string, string>();
  for (let offset = 0; offset < input.refs.length; offset += input.batchSize) {
    const batch = input.refs.slice(offset, offset + input.batchSize);
    const sourceIds = batch.map(({ sourceId }) => sourceId);
    const result = await transaction.execute<SourceContentRow>(sql`
      select id::text as id,
        fixture_namespace,
        case_id::text as case_id,
        room_id::text as room_id,
        author_type::text as author_type,
        author_user_id::text as author_user_id,
        message_type,
        facilitator_requested,
        message_sequence::text as message_sequence,
        version::text as version,
        source_author_future_use_version::text as source_author_future_use_version,
        status::text as status,
        invalidated_at::text as invalidated_at,
        invalidated_by_operation_id::text as invalidated_by_operation_id,
        display_content
      from room_messages
      where fixture_namespace = ${input.fixtureNamespace}
        and case_id = ${input.caseId}::uuid
        and room_id = ${input.roomId}::uuid
        and id in (${sql.join(
          sourceIds.map((sourceId) => sql`${sourceId}::uuid`),
          sql`, `,
        )})
    `);
    if (result.rows.length !== batch.length) return { status: "changed" };
    for (const row of result.rows) {
      const expected = refsById.get(row.id);
      const actual = sourceRefFromContentRow(row);
      if (
        !expected ||
        !actual ||
        !isDeepStrictEqual(expected, actual) ||
        row.fixture_namespace !== input.fixtureNamespace ||
        row.case_id !== input.caseId ||
        row.room_id !== input.roomId ||
        (row.author_type === "human" && row.message_type !== "human") ||
        (row.author_type === "shared_facilitator" &&
          (row.message_type !== "facilitator_intervention" ||
            row.facilitator_requested)) ||
        row.status !== "saved" ||
        row.invalidated_at !== null ||
        row.invalidated_by_operation_id !== null
      ) {
        return { status: "changed" };
      }
      contentsById.set(row.id, row.display_content);
    }
  }
  if (contentsById.size !== input.refs.length) return { status: "changed" };

  const items: { ref: SourceRef; content: string }[] = [];
  for (const ref of input.refs) {
    const content = contentsById.get(ref.sourceId);
    if (content === undefined) return { status: "changed" };
    items.push({ ref, content });
  }
  return { status: "read", items };
}

export function createSharedRuntimeSourceReadPort(
  options: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    sourceContentReadBatchSize: number;
  }>,
): Readonly<{
  inspect: (input: unknown) => Promise<CanonicalSourceInspectResult>;
  readContents: (input: unknown) => Promise<CanonicalSourceReadContentsResult>;
}> {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const sourceContentReadBatchSize = options.sourceContentReadBatchSize;
  const validOptions =
    typeof fixtureNamespace === "string" &&
    fixtureNamespace.trim().length > 0 &&
    Number.isSafeInteger(sourceContentReadBatchSize) &&
    sourceContentReadBatchSize > 0;

  return Object.freeze({
    async inspect(
      untrustedInput: unknown,
    ): Promise<CanonicalSourceInspectResult> {
      if (!validOptions) {
        return { status: "unavailable", reason: "invalid_input" };
      }
      const input = safeParseClone(
        untrustedInput,
        canonicalSourceInspectInputSchema.safeParse,
      );
      if (!input) return { status: "unavailable", reason: "invalid_input" };
      if (input.turn.mode !== "shared") {
        return { status: "denied" };
      }
      if (input.principalId !== input.turn.actorId) return { status: "denied" };
      try {
        return await database.transaction(async (transaction) => {
          const captured = await captureViewUsing(transaction, {
            fixtureNamespace,
            principalId: input.principalId,
            turn: input.turn,
          });
          if (captured.status === "available") {
            return { status: "available", view: captured.view };
          }
          if (captured.status === "denied") return captured;
          if (captured.status === "changed") {
            return { status: "unavailable", reason: "authority_changed" };
          }
          return { status: "unavailable", reason: captured.reason };
        });
      } catch {
        return { status: "unavailable", reason: "authority_unavailable" };
      }
    },

    async readContents(
      untrustedInput: unknown,
    ): Promise<CanonicalSourceReadContentsResult> {
      if (!validOptions) {
        return { status: "unavailable", reason: "invalid_input" };
      }
      const input = safeParseClone(
        untrustedInput,
        canonicalSourceReadContentsInputSchema.safeParse,
      );
      if (!input) return { status: "unavailable", reason: "invalid_input" };
      if (input.turn.mode !== "shared") {
        return { status: "denied" };
      }
      if (input.principalId !== input.turn.actorId) return { status: "denied" };

      try {
        return await database.transaction(async (transaction) => {
          const captured = await captureViewUsing(transaction, {
            fixtureNamespace,
            principalId: input.principalId,
            turn: input.turn,
          });
          if (captured.status === "denied") return { status: "denied" };
          if (captured.status === "changed") return { status: "changed" };
          if (captured.status === "unavailable") {
            return { status: "unavailable", reason: captured.reason };
          }

          const assessment = assessView(
            captured.view,
            input.turn,
            input.principalId,
          );
          if (assessment.status === "denied") return { status: "denied" };
          if (assessment.status === "unavailable") {
            return {
              status: "unavailable",
              reason: assessment.reason,
            };
          }
          if (assessment.viewDigest !== input.expectedViewDigest) {
            return { status: "changed" };
          }

          const sourceMetadata = sourceRowsById(captured.view);
          const refsById = new Map<string, SourceRef>();
          for (const ref of input.refs) {
            if (refsById.has(ref.sourceId)) return { status: "denied" };
            if (ref.threadId !== captured.roomId) {
              return { status: "denied" };
            }
            const metadata = sourceMetadata.get(ref.sourceId);
            if (!metadata) return { status: "denied" };
            if (!isDeepStrictEqual(metadata.ref, ref)) {
              return { status: "changed" };
            }
            if (metadata.eligibility !== "eligible") {
              return { status: "denied" };
            }
            refsById.set(ref.sourceId, ref);
          }

          const contents = await readSharedRuntimeSourceContentsUsing(
            transaction,
            {
              fixtureNamespace,
              caseId: captured.caseId,
              roomId: captured.roomId,
              refs: input.refs,
              batchSize: sourceContentReadBatchSize,
            },
          );
          if (contents.status !== "read") return { status: "changed" };

          return {
            status: "read",
            viewDigest: assessment.viewDigest,
            items: contents.items,
          };
        });
      } catch {
        return { status: "unavailable", reason: "read_failed" };
      }
    },
  });
}
