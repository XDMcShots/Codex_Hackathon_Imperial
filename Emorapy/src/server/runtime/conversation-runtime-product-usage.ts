import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  readConversationRuntimeAttemptWithEventsInSnapshotUsing,
  readConversationRuntimeAttemptWithEventsForUpdateUsing,
  readConversationRuntimeOperationAttemptManifestInSnapshotUsing,
  readConversationRuntimeOperationAttemptManifestForUpdateUsing,
  type ConversationRuntimeAttemptResultEventRecord,
} from "@/server/runtime/conversation-runtime-attempt-service";
import type { ConversationRuntimeAttemptAdmissionReceipt } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import {
  readConversationRuntimeUsageEvidence,
  selectConversationRuntimeUsageObservation,
  type ConversationRuntimeUsageObservationSelection,
  type ConversationRuntimeUsageSourceEventIdentity,
  type ConversationRuntimeUsageEvidence,
} from "@/server/runtime/conversation-runtime-usage";
import { id } from "@/server/usage-metering/observation";
import { privateRuntimePublications } from "@/server/data/schema/private-runtime";
import { sharedRuntimePublications } from "@/server/data/schema/shared-runtime";

export type ConversationRuntimeProductUsageScope = Readonly<{
  fixtureNamespace: string;
  operationId: string;
  nodeId: string;
}>;

export type ConversationRuntimeProductUsagePublication = Readonly<{
  kind: "personal_reply" | "shared_reply";
  receiptId: string;
  resultEventDigest: string;
  publishedAt: string;
}>;

export type ConversationRuntimeProductUsageResult =
  | Readonly<{
      status: "verified";
      operationId: string;
      nodeId: string;
      attemptId: string;
      purpose: ConversationRuntimeAttemptAdmissionReceipt["admission"]["purpose"];
      publication: ConversationRuntimeProductUsagePublication | null;
      usage: readonly Exclude<
        ConversationRuntimeUsageEvidence,
        { status: "invalid_scope" }
      >[];
    }>
  | Readonly<{
      status: "invalid_input" | "not_found" | "unavailable";
    }>;

export type ConversationRuntimeOperationUsageScope = Readonly<{
  fixtureNamespace: string;
  operationId: string;
}>;

export type ConversationRuntimeOperationUsageResult =
  | Readonly<{
      status: "verified";
      operationId: string;
      graphId: string;
      attempts: readonly (Readonly<{ ordinal: number }> &
        Extract<
          ConversationRuntimeProductUsageResult,
          {
            status: "verified";
          }
        >)[];
      publication: ConversationRuntimeProductUsagePublication | null;
    }>
  | Readonly<{
      status: "invalid_input" | "not_found" | "unavailable";
    }>;

export type ConversationRuntimeOperationUsageObservationBinding = Readonly<{
  attemptId: string;
  classification: string;
  rateVersion: string | null;
  toolCounts?: Readonly<Record<string, number>>;
}>;

export type ConversationRuntimeOperationUsageObservationOutcome =
  | Readonly<{
      status: "prepared";
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
      command: Readonly<{
        type: "observe";
        eventId: string;
        observation: Extract<
          ConversationRuntimeUsageObservationSelection,
          { status: "ready"; kind: "usage" }
        >["observation"];
      }>;
    }>
  | Readonly<{
      status: "not_sent";
      sourceEvent: ConversationRuntimeUsageSourceEventIdentity;
      reason: string;
    }>
  | Readonly<{ status: "pending"; reason: string }>
  | Readonly<{ status: "conflict" }>;

export type ConversationRuntimeOperationUsageObservationsResult =
  | Readonly<{
      status: "verified";
      operationId: string;
      graphId: string;
      publication: ConversationRuntimeProductUsagePublication | null;
      attempts: readonly Readonly<{
        ordinal: number;
        attemptId: string;
        outcome: ConversationRuntimeOperationUsageObservationOutcome;
      }>[];
    }>
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>;

const operationUsageScopeSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    operationId: z.uuid(),
  })
  .strict();

const operationUsageObservationBindingSchema = z
  .object({
    attemptId: z.uuid(),
    classification: id,
    rateVersion: id.nullable(),
    toolCounts: z
      .record(id, z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER))
      .optional(),
  })
  .strict();

const operationUsageObservationBindingsSchema = z.array(
  operationUsageObservationBindingSchema,
);

type VerifiedProductUsageSnapshot = Extract<
  ConversationRuntimeProductUsageResult,
  { status: "verified" }
> &
  Readonly<{
    receipt: ConversationRuntimeAttemptAdmissionReceipt;
    resultEvents: readonly ConversationRuntimeAttemptResultEventRecord[];
  }>;

type PrivateVerifiedOperationUsageSnapshot = Readonly<{
  status: "verified";
  operationId: string;
  graphId: string;
  attempts: readonly (Readonly<{ ordinal: number }> &
    VerifiedProductUsageSnapshot)[];
  publication: ConversationRuntimeProductUsagePublication | null;
}>;

function sameValidTimestamp(value: Date, expected: string): boolean {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime()) &&
    value.toISOString() === expected
  );
}

async function readBoundPublicationUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    operationId: string;
    nodeId: string;
    receipt: ConversationRuntimeAttemptAdmissionReceipt;
  }>,
  lock: "none" | "update" = "none",
): Promise<ConversationRuntimeProductUsagePublication | null> {
  const binding = input.receipt.publicationBinding;
  const firstTerminal = input.receipt.firstTerminal;
  if (
    !binding ||
    !firstTerminal ||
    firstTerminal.eventDigest !== binding.resultEventDigest
  ) {
    return null;
  }

  if (binding.publicationKind === "shared_reply") {
    const query = transaction
      .select({
        receiptId: sharedRuntimePublications.receiptId,
        operationId: sharedRuntimePublications.operationId,
        graphId: sharedRuntimePublications.graphId,
        nodeId: sharedRuntimePublications.nodeId,
        attemptId: sharedRuntimePublications.attemptId,
        admissionEventDigest: sharedRuntimePublications.admissionEventDigest,
        resultEventDigest: sharedRuntimePublications.resultEventDigest,
        createdAt: sharedRuntimePublications.createdAt,
      })
      .from(sharedRuntimePublications)
      .where(
        and(
          eq(
            sharedRuntimePublications.fixtureNamespace,
            input.fixtureNamespace,
          ),
          eq(sharedRuntimePublications.operationId, input.operationId),
          eq(sharedRuntimePublications.receiptId, binding.publicationReceiptId),
        ),
      )
      .limit(1);
    const [row] = lock === "update" ? await query.for("update") : await query;
    if (
      !row ||
      row.operationId !== input.operationId ||
      row.graphId !== input.receipt.graphId ||
      row.nodeId !== input.nodeId ||
      row.attemptId !== input.receipt.attemptId ||
      row.admissionEventDigest !== input.receipt.eventDigest ||
      row.resultEventDigest !== binding.resultEventDigest ||
      !sameValidTimestamp(row.createdAt, binding.createdAt)
    ) {
      return null;
    }
    return {
      kind: "shared_reply",
      receiptId: row.receiptId,
      resultEventDigest: row.resultEventDigest,
      publishedAt: row.createdAt.toISOString(),
    };
  }

  const query = transaction
    .select({
      receiptId: privateRuntimePublications.receiptId,
      runId: privateRuntimePublications.runId,
      state: privateRuntimePublications.state,
      createdAt: privateRuntimePublications.createdAt,
    })
    .from(privateRuntimePublications)
    .where(
      and(
        eq(privateRuntimePublications.fixtureNamespace, input.fixtureNamespace),
        eq(privateRuntimePublications.runId, input.operationId),
        eq(privateRuntimePublications.receiptId, binding.publicationReceiptId),
      ),
    )
    .limit(1);
  const [row] = lock === "update" ? await query.for("update") : await query;
  if (
    !row ||
    row.runId !== input.operationId ||
    !["published", "revoked"].includes(row.state) ||
    !sameValidTimestamp(row.createdAt, binding.createdAt)
  ) {
    return null;
  }
  return {
    kind: "personal_reply",
    receiptId: row.receiptId,
    resultEventDigest: binding.resultEventDigest,
    publishedAt: row.createdAt.toISOString(),
  };
}

async function readBoundPublicationForUpdateUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    operationId: string;
    nodeId: string;
    receipt: ConversationRuntimeAttemptAdmissionReceipt;
  }>,
): Promise<ConversationRuntimeProductUsagePublication | null> {
  return readBoundPublicationUsing(transaction, input, "update");
}

export async function readConversationRuntimeProductUsageUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeProductUsageScope,
): Promise<ConversationRuntimeProductUsageResult> {
  let scopeSnapshot: ConversationRuntimeProductUsageScope;
  try {
    scopeSnapshot = structuredClone(scope);
  } catch {
    return { status: "invalid_input" };
  }

  const snapshot = await readVerifiedProductUsageSnapshotUsing(
    transaction,
    scopeSnapshot,
  );
  return snapshot.status === "verified"
    ? publicProductUsageFromSnapshot(snapshot)
    : snapshot;
}

async function readVerifiedProductUsageSnapshotUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeProductUsageScope,
): Promise<
  | VerifiedProductUsageSnapshot
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>
> {
  const attempt = await readConversationRuntimeAttemptWithEventsInSnapshotUsing(
    transaction,
    scope,
  );
  return readVerifiedProductUsageSnapshotFromAttemptUsing(
    transaction,
    scope,
    attempt,
    readBoundPublicationUsing,
  );
}

type BoundPublicationReader = (
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    fixtureNamespace: string;
    operationId: string;
    nodeId: string;
    receipt: ConversationRuntimeAttemptAdmissionReceipt;
  }>,
) => Promise<ConversationRuntimeProductUsagePublication | null>;

async function readVerifiedProductUsageSnapshotFromAttemptUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeProductUsageScope,
  attempt: Awaited<
    ReturnType<typeof readConversationRuntimeAttemptWithEventsInSnapshotUsing>
  >,
  readPublication: BoundPublicationReader,
): Promise<
  | VerifiedProductUsageSnapshot
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>
> {
  if (attempt.status !== "found") return attempt;

  const usage: Exclude<
    ConversationRuntimeUsageEvidence,
    { status: "invalid_scope" }
  >[] = [];
  for (const resultEvent of attempt.resultEvents) {
    const evidence = readConversationRuntimeUsageEvidence({
      fixtureNamespace: scope.fixtureNamespace,
      receipt: attempt.receipt,
      resultEvent,
    });
    if (evidence.status === "invalid_scope") {
      return { status: "unavailable" };
    }
    usage.push(evidence);
  }

  let publication: ConversationRuntimeProductUsagePublication | null = null;
  if (attempt.receipt.publicationBinding !== null) {
    try {
      publication = await readPublication(transaction, {
        fixtureNamespace: scope.fixtureNamespace,
        operationId: scope.operationId,
        nodeId: scope.nodeId,
        receipt: attempt.receipt,
      });
    } catch {
      return { status: "unavailable" };
    }
    if (publication === null) return { status: "unavailable" };
  }

  return {
    status: "verified",
    operationId: attempt.receipt.operationId,
    nodeId: attempt.receipt.nodeId,
    attemptId: attempt.receipt.attemptId,
    purpose: attempt.receipt.admission.purpose,
    publication,
    usage,
    receipt: attempt.receipt,
    resultEvents: attempt.resultEvents,
  };
}

function publicProductUsageFromSnapshot(
  snapshot: VerifiedProductUsageSnapshot,
): Extract<ConversationRuntimeProductUsageResult, { status: "verified" }> {
  return {
    status: "verified",
    operationId: snapshot.operationId,
    nodeId: snapshot.nodeId,
    attemptId: snapshot.attemptId,
    purpose: snapshot.purpose,
    publication: snapshot.publication,
    usage: snapshot.usage,
  };
}

async function readVerifiedOperationUsageSnapshotUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeOperationUsageScope,
): Promise<
  | PrivateVerifiedOperationUsageSnapshot
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>
> {
  const manifest =
    await readConversationRuntimeOperationAttemptManifestInSnapshotUsing(
      transaction,
      scope,
    );
  return readVerifiedOperationUsageSnapshotFromManifestUsing(
    transaction,
    scope,
    manifest,
    readConversationRuntimeAttemptWithEventsInSnapshotUsing,
    readBoundPublicationUsing,
  );
}

async function readVerifiedOperationUsageSnapshotForUpdateUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeOperationUsageScope,
): Promise<
  | PrivateVerifiedOperationUsageSnapshot
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>
> {
  const manifest =
    await readConversationRuntimeOperationAttemptManifestForUpdateUsing(
      transaction,
      scope,
    );
  return readVerifiedOperationUsageSnapshotFromManifestUsing(
    transaction,
    scope,
    manifest,
    readConversationRuntimeAttemptWithEventsForUpdateUsing,
    readBoundPublicationForUpdateUsing,
  );
}

type AttemptWithEventsReader = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeProductUsageScope,
) => Promise<
  Awaited<
    ReturnType<typeof readConversationRuntimeAttemptWithEventsInSnapshotUsing>
  >
>;

async function readVerifiedOperationUsageSnapshotFromManifestUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeOperationUsageScope,
  manifest: Awaited<
    ReturnType<
      typeof readConversationRuntimeOperationAttemptManifestInSnapshotUsing
    >
  >,
  readAttempt: AttemptWithEventsReader,
  readPublication: BoundPublicationReader,
): Promise<
  | PrivateVerifiedOperationUsageSnapshot
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>
> {
  if (manifest.status !== "found") return manifest;

  const attempts: Array<
    Readonly<{ ordinal: number }> & VerifiedProductUsageSnapshot
  > = [];
  let publication: ConversationRuntimeProductUsagePublication | null = null;
  for (const physicalAttempt of manifest.attempts) {
    const attemptUsage = await readVerifiedProductUsageSnapshotFromAttemptUsing(
      transaction,
      { ...scope, nodeId: physicalAttempt.nodeId },
      await readAttempt(transaction, {
        ...scope,
        nodeId: physicalAttempt.nodeId,
      }),
      readPublication,
    );
    if (
      attemptUsage.status !== "verified" ||
      attemptUsage.operationId !== manifest.operationId ||
      attemptUsage.nodeId !== physicalAttempt.nodeId ||
      attemptUsage.attemptId !== physicalAttempt.attemptId
    ) {
      return { status: "unavailable" };
    }
    if (attemptUsage.publication !== null) {
      if (publication !== null) return { status: "unavailable" };
      publication = attemptUsage.publication;
    }
    attempts.push({ ordinal: physicalAttempt.ordinal, ...attemptUsage });
  }

  return {
    status: "verified",
    operationId: manifest.operationId,
    graphId: manifest.graphId,
    attempts,
    publication,
  };
}

export async function readConversationRuntimeOperationUsageUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeOperationUsageScope,
): Promise<ConversationRuntimeOperationUsageResult> {
  let parsedScope: ReturnType<typeof operationUsageScopeSchema.safeParse>;
  try {
    parsedScope = operationUsageScopeSchema.safeParse(structuredClone(scope));
  } catch {
    return { status: "invalid_input" };
  }
  if (!parsedScope.success) return { status: "invalid_input" };
  const scopeSnapshot = parsedScope.data;

  const snapshot = await readVerifiedOperationUsageSnapshotUsing(
    transaction,
    scopeSnapshot,
  );
  if (snapshot.status !== "verified") return snapshot;

  return {
    status: "verified",
    operationId: snapshot.operationId,
    graphId: snapshot.graphId,
    attempts: snapshot.attempts.map(({ ordinal, ...attempt }) => ({
      ordinal,
      ...publicProductUsageFromSnapshot(attempt),
    })),
    publication: snapshot.publication,
  };
}

export async function prepareConversationRuntimeOperationUsageObservationsUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeOperationUsageScope,
  untrustedBindings: readonly ConversationRuntimeOperationUsageObservationBinding[],
): Promise<ConversationRuntimeOperationUsageObservationsResult> {
  return prepareConversationRuntimeOperationUsageObservationsWithReaderUsing(
    transaction,
    scope,
    untrustedBindings,
    readVerifiedOperationUsageSnapshotUsing,
  );
}

export async function prepareConversationRuntimeOperationUsageObservationsForUpdateUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeOperationUsageScope,
  untrustedBindings: readonly ConversationRuntimeOperationUsageObservationBinding[],
): Promise<ConversationRuntimeOperationUsageObservationsResult> {
  return prepareConversationRuntimeOperationUsageObservationsWithReaderUsing(
    transaction,
    scope,
    untrustedBindings,
    readVerifiedOperationUsageSnapshotForUpdateUsing,
  );
}

type VerifiedOperationUsageSnapshotReader = (
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeOperationUsageScope,
) => Promise<
  | PrivateVerifiedOperationUsageSnapshot
  | Readonly<{ status: "invalid_input" | "not_found" | "unavailable" }>
>;

async function prepareConversationRuntimeOperationUsageObservationsWithReaderUsing(
  transaction: ConversationRuntimeTransaction,
  scope: ConversationRuntimeOperationUsageScope,
  untrustedBindings: readonly ConversationRuntimeOperationUsageObservationBinding[],
  readSnapshot: VerifiedOperationUsageSnapshotReader,
): Promise<ConversationRuntimeOperationUsageObservationsResult> {
  let parsedScope: ReturnType<typeof operationUsageScopeSchema.safeParse>;
  let parsedBindings: ReturnType<
    typeof operationUsageObservationBindingsSchema.safeParse
  >;
  try {
    parsedScope = operationUsageScopeSchema.safeParse(structuredClone(scope));
    parsedBindings = operationUsageObservationBindingsSchema.safeParse(
      structuredClone(untrustedBindings),
    );
  } catch {
    return { status: "invalid_input" };
  }
  if (!parsedScope.success || !parsedBindings.success) {
    return { status: "invalid_input" };
  }

  const bindings = new Map<string, (typeof parsedBindings.data)[number]>();
  for (const binding of parsedBindings.data) {
    if (bindings.has(binding.attemptId)) return { status: "invalid_input" };
    bindings.set(binding.attemptId, binding);
  }

  let snapshot:
    | PrivateVerifiedOperationUsageSnapshot
    | Readonly<{
        status: "invalid_input" | "not_found" | "unavailable";
      }>;
  try {
    snapshot = await readSnapshot(transaction, parsedScope.data);
  } catch {
    return { status: "unavailable" };
  }
  if (snapshot.status !== "verified") return snapshot;

  const manifestAttemptIds = new Set(
    snapshot.attempts.map(({ attemptId }) => attemptId),
  );
  if (
    [...bindings.keys()].some((attemptId) => !manifestAttemptIds.has(attemptId))
  ) {
    return { status: "invalid_input" };
  }

  const attempts: Array<{
    ordinal: number;
    attemptId: string;
    outcome: ConversationRuntimeOperationUsageObservationOutcome;
  }> = [];
  for (const attempt of snapshot.attempts) {
    const binding = bindings.get(attempt.attemptId);
    const selected = selectConversationRuntimeUsageObservation({
      fixtureNamespace: parsedScope.data.fixtureNamespace,
      receipt: attempt.receipt,
      resultEvents: attempt.resultEvents,
      ...(binding
        ? {
            binding: {
              classification: binding.classification,
              rateVersion: binding.rateVersion,
              toolCounts: binding.toolCounts,
            },
          }
        : {}),
    });
    let outcome: ConversationRuntimeOperationUsageObservationOutcome;
    if (selected.status === "conflict") {
      outcome = { status: "conflict" };
    } else if (selected.status === "pending") {
      outcome = { status: "pending", reason: selected.reason };
    } else if (selected.kind === "not_sent") {
      outcome = {
        status: "not_sent",
        sourceEvent: selected.sourceEvent,
        reason: selected.reason,
      };
    } else {
      outcome = {
        status: "prepared",
        sourceEvent: selected.sourceEvent,
        command: {
          type: "observe",
          eventId: contentFreeCanonicalDigest(
            "emorapy.wp13_usage_observe_event.v1",
            {
              fixtureNamespace: parsedScope.data.fixtureNamespace,
              operationId: snapshot.operationId,
              graphId: snapshot.graphId,
              nodeId: attempt.nodeId,
              attemptId: attempt.attemptId,
              admissionEventDigest: attempt.receipt.eventDigest,
              sequence: selected.sourceEvent.sequence,
              eventDigest: selected.sourceEvent.eventDigest,
            },
          ),
          observation: selected.observation,
        },
      };
    }
    attempts.push({
      ordinal: attempt.ordinal,
      attemptId: attempt.attemptId,
      outcome,
    });
  }

  return {
    status: "verified",
    operationId: snapshot.operationId,
    graphId: snapshot.graphId,
    publication: snapshot.publication,
    attempts,
  };
}
