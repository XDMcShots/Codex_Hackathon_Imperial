import { createHash } from "node:crypto";

import { and, asc, eq, inArray } from "drizzle-orm";

import {
  selectBoundedConversationWindow,
  type ConversationWindowItem,
} from "@/server/ai/context/conversation-window";
import type { EmorapyDatabase } from "@/server/data/database";
import { privateMessages } from "@/server/data/schema";
import { privateConversationContextLimits } from "@/server/domain/memory/private-conversation-memory-compiler";
import {
  loadPrivateContextAuthorityUsing,
  type PrivateContextAuthorityDatabase,
  type PrivateContextAuthorityReadInput,
} from "@/server/domain/private/private-context-authority-read-model";
import { reconcilePrivateContextAuthority } from "@/server/domain/private/private-context-authority";
import { ApplicationError } from "@/shared/contracts/application-error";

export const privateConversationExactSourceAuthorityContractVersion =
  "private_conversation_exact_source_authority.v1" as const;
export const privateConversationCurrentSegmentOnlyExactSourceAuthorityContractVersion =
  "private_conversation_exact_source_authority.v2" as const;

type AuthorityModel = Awaited<
  ReturnType<typeof loadPrivateContextAuthorityUsing>
>;
type AuthorityMessage = AuthorityModel["messages"][number];

type PrivateConversationExactSourceFenceFields = Readonly<{
  fixtureNamespace: string;
  ownerUserId: string;
  threadId: string;
  currentMessageId: string;
  threadVersion: number;
  currentContextSegmentId: string;
  currentContextSegmentDigest: string;
  continuityEpoch: number;
  eligibilityEpoch: number;
  authorityVersion: number;
  lifecycleVersion: number;
  correctionVersion: number;
  safetyVersion: number;
  sources: readonly Readonly<{
    messageId: string;
    messageVersion: number;
    threadSequence: number;
    contextSegmentId: string;
    continuityEpoch: number;
    futureModelUseVersion: number;
    contentHash: string;
  }>[];
  digest: string;
}>;

export type PrivateConversationExactSourceFence = Readonly<
  PrivateConversationExactSourceFenceFields &
    (
      | Readonly<{
          contractVersion: typeof privateConversationExactSourceAuthorityContractVersion;
          contextMode?: undefined;
          contextModeVersion?: undefined;
        }>
      | Readonly<{
          contractVersion: typeof privateConversationCurrentSegmentOnlyExactSourceAuthorityContractVersion;
          contextMode: "current_segment_only";
          contextModeVersion: number;
        }>
    )
>;

export type PrivateConversationExactSourceSelection = Readonly<{
  selectedTranscript: readonly ConversationWindowItem[];
  currentSource: Readonly<{
    id: string;
    version: number;
    threadSequence: number;
    contextSegmentId: string;
    continuityEpoch: number;
    triggerOrdinal: number;
  }>;
  fence: PrivateConversationExactSourceFence;
}>;

export type PrivateConversationExactSourceReauthorization = Readonly<{
  status: "current" | "authority_changed" | "context_revoked";
}>;

type ContentRow = Readonly<{
  id: string;
  content: string;
  version: number;
  createdAt: Date;
}>;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function compareAuthorityMessages(
  left: Pick<AuthorityMessage, "id" | "threadSequence">,
  right: Pick<AuthorityMessage, "id" | "threadSequence">,
) {
  return (
    left.threadSequence - right.threadSequence ||
    left.id.localeCompare(right.id)
  );
}

export function selectPrivateConversationExactSourceAuthorityCandidates(
  model: AuthorityModel,
  currentMessageId: string,
) {
  const current = model.messages.find(
    (message) => message.id === currentMessageId,
  );
  if (!current) throw new ApplicationError("not_found");
  if (
    model.thread.status !== "active" ||
    current.authorType !== "human" ||
    current.status !== "committed" ||
    current.triggerOrdinal === null ||
    !current.effectiveFutureUse.eligible
  ) {
    throw new ApplicationError("forbidden");
  }

  const candidates = model.messages
    .filter(
      (message) =>
        message.authorType === "human" &&
        message.status === "committed" &&
        message.effectiveFutureUse.eligible &&
        compareAuthorityMessages(message, current) <= 0,
    )
    .sort(compareAuthorityMessages)
    .slice(-privateConversationContextLimits.transcriptMessages);
  if (!candidates.some((message) => message.id === currentMessageId)) {
    throw new ApplicationError("forbidden");
  }
  return { current, candidates };
}

export function materializePrivateConversationExactSourceWindow(
  candidates: readonly AuthorityMessage[],
  contentRows: readonly ContentRow[],
  currentMessageId: string,
) {
  const contentById = assertCandidateContent(candidates, contentRows);
  return selectBoundedConversationWindow(
    candidates.map((message) => ({
      messageId: message.id,
      messageVersion: message.version,
      content: contentById.get(message.id)!.content,
      order: message.threadSequence,
      createdAt: contentById.get(message.id)!.createdAt,
    })),
    currentMessageId,
    {
      maxMessages: privateConversationContextLimits.transcriptMessages,
      maxCharacters: privateConversationContextLimits.transcriptCharacters,
    },
  );
}

async function loadCandidateContentUsing(
  database: PrivateContextAuthorityDatabase,
  input: PrivateContextAuthorityReadInput,
  candidates: readonly AuthorityMessage[],
) {
  if (candidates.length === 0) throw new ApplicationError("forbidden");
  return database
    .select({
      id: privateMessages.id,
      content: privateMessages.content,
      version: privateMessages.version,
      createdAt: privateMessages.createdAt,
    })
    .from(privateMessages)
    .where(
      and(
        eq(privateMessages.threadId, input.threadId),
        eq(privateMessages.ownerUserId, input.ownerUserId),
        eq(privateMessages.fixtureNamespace, input.fixtureNamespace),
        inArray(
          privateMessages.id,
          candidates.map((message) => message.id),
        ),
      ),
    )
    .orderBy(asc(privateMessages.threadSequence), asc(privateMessages.id));
}

function assertCandidateContent(
  candidates: readonly AuthorityMessage[],
  contentRows: readonly ContentRow[],
) {
  const contentById = new Map(contentRows.map((row) => [row.id, row]));
  if (contentById.size !== candidates.length) {
    throw new ApplicationError("forbidden");
  }
  for (const candidate of candidates) {
    const content = contentById.get(candidate.id);
    if (!content || content.version !== candidate.version) {
      throw new ApplicationError("stale_version");
    }
  }
  return contentById;
}

function fenceDigest(
  fence: Omit<PrivateConversationExactSourceFence, "digest">,
) {
  return sha256(JSON.stringify(fence));
}

export async function loadPrivateConversationExactSourceSelectionUsing(
  database: PrivateContextAuthorityDatabase,
  input: PrivateContextAuthorityReadInput &
    Readonly<{ currentMessageId: string }>,
): Promise<PrivateConversationExactSourceSelection> {
  const model = await loadPrivateContextAuthorityUsing(database, input);
  reconcilePrivateContextAuthority(model);
  const { current, candidates } =
    selectPrivateConversationExactSourceAuthorityCandidates(
      model,
      input.currentMessageId,
    );
  const contentRows = await loadCandidateContentUsing(
    database,
    input,
    candidates,
  );
  const selectedTranscript = materializePrivateConversationExactSourceWindow(
    candidates,
    contentRows,
    input.currentMessageId,
  );
  const authorityById = new Map(
    candidates.map((message) => [message.id, message]),
  );
  const commonFenceFields = {
    fixtureNamespace: input.fixtureNamespace,
    ownerUserId: input.ownerUserId,
    threadId: input.threadId,
    currentMessageId: input.currentMessageId,
    threadVersion: model.thread.version,
    currentContextSegmentId: model.authority.currentContextSegmentId,
    currentContextSegmentDigest: model.currentSegment.contextSegmentDigest,
    continuityEpoch: model.authority.continuityEpoch,
    eligibilityEpoch: model.authority.eligibilityEpoch,
    authorityVersion: model.authority.authorityVersion,
    lifecycleVersion: model.authority.lifecycleVersion,
    correctionVersion: model.authority.correctionVersion,
    safetyVersion: model.authority.safetyVersion,
    sources: selectedTranscript.map((selected) => {
      const authority = authorityById.get(selected.messageId)!;
      return {
        messageId: selected.messageId,
        messageVersion: selected.messageVersion,
        threadSequence: selected.order,
        contextSegmentId: authority.contextSegmentId,
        continuityEpoch: authority.continuityEpoch,
        futureModelUseVersion: authority.futureModelUseVersion,
        contentHash: selected.contentHash,
      };
    }),
  } as const;
  const fenceWithoutDigest =
    model.authority.contextMode === "current_segment_only"
      ? ({
          contractVersion:
            privateConversationCurrentSegmentOnlyExactSourceAuthorityContractVersion,
          ...commonFenceFields,
          contextMode: "current_segment_only",
          contextModeVersion: model.authority.contextModeVersion,
        } as const)
      : ({
          contractVersion:
            privateConversationExactSourceAuthorityContractVersion,
          ...commonFenceFields,
        } as const);
  const fence = {
    ...fenceWithoutDigest,
    digest: fenceDigest(fenceWithoutDigest),
  };
  return deepFreeze({
    selectedTranscript,
    currentSource: {
      id: current.id,
      version: current.version,
      threadSequence: current.threadSequence,
      contextSegmentId: current.contextSegmentId,
      continuityEpoch: current.continuityEpoch,
      triggerOrdinal: current.triggerOrdinal!,
    },
    fence,
  });
}

export async function readPrivateConversationExactSourceSelectionUsing(
  database: EmorapyDatabase,
  input: PrivateContextAuthorityReadInput &
    Readonly<{ currentMessageId: string }>,
) {
  return database.transaction(
    (transaction) =>
      loadPrivateConversationExactSourceSelectionUsing(transaction, input),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

function fenceIdentityIsValid(fence: PrivateConversationExactSourceFence) {
  const { digest, ...unsigned } = fence;
  const modeContractIsValid =
    fence.contractVersion ===
    privateConversationCurrentSegmentOnlyExactSourceAuthorityContractVersion
      ? fence.contextMode === "current_segment_only" &&
        Number.isInteger(fence.contextModeVersion) &&
        fence.contextModeVersion > 0
      : fence.contextMode === undefined &&
        fence.contextModeVersion === undefined;
  return (
    modeContractIsValid &&
    digest === fenceDigest(unsigned) &&
    fence.sources.length > 0 &&
    fence.sources.some((source) => source.messageId === fence.currentMessageId)
  );
}

export async function loadPrivateConversationExactSourceReauthorizationUsing(
  database: PrivateContextAuthorityDatabase,
  fence: PrivateConversationExactSourceFence,
): Promise<PrivateConversationExactSourceReauthorization> {
  if (!fenceIdentityIsValid(fence)) return { status: "context_revoked" };
  let model: AuthorityModel;
  try {
    model = await loadPrivateContextAuthorityUsing(database, fence);
    reconcilePrivateContextAuthority(model);
  } catch {
    return { status: "context_revoked" };
  }
  if (model.thread.status !== "active") return { status: "context_revoked" };
  if (
    model.thread.version !== fence.threadVersion ||
    model.authority.currentContextSegmentId !== fence.currentContextSegmentId ||
    model.currentSegment.contextSegmentDigest !==
      fence.currentContextSegmentDigest ||
    model.authority.continuityEpoch !== fence.continuityEpoch ||
    model.authority.eligibilityEpoch !== fence.eligibilityEpoch ||
    model.authority.authorityVersion !== fence.authorityVersion ||
    model.authority.lifecycleVersion !== fence.lifecycleVersion ||
    model.authority.correctionVersion !== fence.correctionVersion ||
    model.authority.safetyVersion !== fence.safetyVersion ||
    (fence.contractVersion ===
      privateConversationCurrentSegmentOnlyExactSourceAuthorityContractVersion &&
      (model.authority.contextMode !== fence.contextMode ||
        model.authority.contextModeVersion !== fence.contextModeVersion))
  ) {
    return { status: "authority_changed" };
  }

  const authorityById = new Map(
    model.messages.map((message) => [message.id, message]),
  );
  for (const source of fence.sources) {
    const current = authorityById.get(source.messageId);
    if (
      !current ||
      current.authorType !== "human" ||
      current.status !== "committed" ||
      !current.effectiveFutureUse.eligible
    ) {
      return { status: "context_revoked" };
    }
    if (
      current.version !== source.messageVersion ||
      current.threadSequence !== source.threadSequence ||
      current.contextSegmentId !== source.contextSegmentId ||
      current.continuityEpoch !== source.continuityEpoch ||
      current.futureModelUseVersion !== source.futureModelUseVersion
    ) {
      return { status: "authority_changed" };
    }
  }

  const contentRows = await loadCandidateContentUsing(
    database,
    fence,
    fence.sources.map((source) => authorityById.get(source.messageId)!),
  );
  const contentById = new Map(contentRows.map((row) => [row.id, row]));
  if (contentById.size !== fence.sources.length) {
    return { status: "context_revoked" };
  }
  if (
    fence.sources.some((source) => {
      const row = contentById.get(source.messageId);
      return (
        !row ||
        row.version !== source.messageVersion ||
        sha256(row.content) !== source.contentHash
      );
    })
  ) {
    return { status: "authority_changed" };
  }
  return { status: "current" };
}

export async function reauthorizePrivateConversationExactSourcesUsing(
  database: EmorapyDatabase,
  fence: PrivateConversationExactSourceFence,
) {
  return database.transaction(
    (transaction) =>
      loadPrivateConversationExactSourceReauthorizationUsing(
        transaction,
        fence,
      ),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
