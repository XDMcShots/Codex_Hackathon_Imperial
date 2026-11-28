import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  conversationRuntimeNodeRegistrationReceiptSchema,
  type ConversationRuntimeNodeRegistrationReceipt,
} from "@/server/ai/conversation-runtime/contracts/node-registration";
import {
  conversationRuntimeOperationPurposeSchema,
  conversationRuntimeInputProfileId,
  conversationRuntimeTaskId,
  type ConversationRuntimeOperationPurpose,
  conversationRuntimeAuthorizationSchema,
  conversationRuntimeRunPolicySchema,
  conversationRuntimeWorstCaseSchema,
  parseConversationRuntimeOperationRegistrationSerializable,
  type ConversationRuntimeOperationRegistrationInput,
  type ConversationRuntimeOperationRegistrationSerializable,
  type ConversationRuntimeRunPolicy,
} from "@/server/ai/conversation-runtime/contracts/operation-registration";
import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import {
  bindConversationRuntimeRequest,
  conversationRuntimeRequestBindingSchema,
  frozenConversationRuntimeProviderProfileSchema,
  freezeConversationRuntimeProviderProfile,
  type ConversationRuntimeRequestBinding,
  type ConversationRuntimeRequestKind,
  type FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerBudgetReservations,
  providerOperationAuthorizationFences,
  providerOperationGraphs,
  providerOperationNodes,
} from "@/server/data/schema/provider-operation";
import {
  providerRuntimeGraphBindings,
  providerRuntimeNodeBindings,
} from "@/server/data/schema/provider-runtime";

type Transaction = Parameters<Parameters<EmorapyDatabase["transaction"]>[0]>[0];

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const reservationReceiptSchema = z
  .object({
    reservationId: z.uuid(),
    inputTokens: z.number().int().nonnegative().refine(Number.isSafeInteger),
    outputTokens: z.number().int().nonnegative().refine(Number.isSafeInteger),
    nanoUsd: z.number().int().positive().refine(Number.isSafeInteger),
  })
  .strict();
const registrationReceiptSchema = z
  .object({
    operationId: z.uuid(),
    graphId: z.uuid(),
    scopeKeyDigest: digestSchema,
    runtimeRevision: identifierSchema,
    registrationDigest: digestSchema,
    authorization: conversationRuntimeAuthorizationSchema,
    runPolicy: conversationRuntimeRunPolicySchema,
    reservation: reservationReceiptSchema,
    firstNode: z
      .object({
        nodeId: z.uuid(),
        logicalNodeKey: identifierSchema.max(128),
        ordinal: z.literal(1),
        snapshotId: identifierSchema,
        purpose: conversationRuntimeOperationPurposeSchema,
        profile: frozenConversationRuntimeProviderProfileSchema,
        binding: conversationRuntimeRequestBindingSchema,
        worstCase: conversationRuntimeWorstCaseSchema,
      })
      .strict(),
  })
  .strict();

export type ConversationRuntimeRegistrationReceipt = z.infer<
  typeof registrationReceiptSchema
>;

export type ConversationRuntimeOperationRegistrationResult =
  | Readonly<{
      status: "registered" | "replayed";
      receipt: ConversationRuntimeRegistrationReceipt;
    }>
  | Readonly<{ status: "invalid_input" | "conflict" | "unavailable" }>;

export type ConversationRuntimeOperationReadResult =
  | Readonly<{
      status: "found";
      receipt: ConversationRuntimeRegistrationReceipt;
    }>
  | Readonly<{ status: "not_found" | "invalid_input" | "unavailable" }>;

type RegistrationMetadata = Readonly<{
  operationId: string;
  scopeKeyDigest: string;
  runtimeRevision: string;
  authorization: ConversationRuntimeOperationRegistrationSerializable["authorization"];
  runPolicy: ConversationRuntimeRunPolicy;
  reservation: ConversationRuntimeOperationRegistrationSerializable["reservation"];
  firstNode: Readonly<{
    logicalNodeKey: string;
    snapshotId: string;
    purpose: ConversationRuntimeOperationPurpose;
    profile: FrozenConversationRuntimeProviderProfile;
    binding: ConversationRuntimeRequestBinding;
    worstCase: ConversationRuntimeOperationRegistrationSerializable["firstNode"]["worstCase"];
  }>;
}>;

function requestKindForPurpose(
  purpose: ConversationRuntimeOperationPurpose,
): ConversationRuntimeRequestKind {
  switch (purpose) {
    case "reply":
      return "conversation";
    case "compaction":
      return "summary";
    case "case_maintenance":
      return "case_maintenance";
  }
}

function nodePurposeForOperationPurpose(
  purpose: ConversationRuntimeOperationPurpose,
): "generation" | "compaction" {
  return purpose === "compaction" ? "compaction" : "generation";
}

type CapturedRegistration = Readonly<{
  metadata: RegistrationMetadata;
  registrationDigest: string;
}>;

type CapturedInput = Readonly<{
  serializable: unknown;
  boundary: ConversationRuntimeOperationRegistrationInput["firstNode"]["boundary"];
}>;

export type RegistrationLookup =
  | Readonly<{ status: "not_found" }>
  | Readonly<{ status: "foreign_lane" }>
  | Readonly<{ status: "unavailable" }>
  | Readonly<{
      status: "found";
      receipt: ConversationRuntimeRegistrationReceipt;
    }>;

export type ConversationRuntimeNodeLookup =
  | Readonly<{ status: "not_found" | "unavailable" }>
  | Readonly<{
      status: "found";
      node: ConversationRuntimeNodeRegistrationReceipt;
    }>;

const registrationTopLevelKeys = [
  "operationId",
  "scopeKeyDigest",
  "runtimeRevision",
  "authorization",
  "runPolicy",
  "reservation",
  "firstNode",
] as const;
const firstNodeKeys = [
  "logicalNodeKey",
  "snapshotId",
  "purpose",
  "profile",
  "requestKind",
  "preview",
  "boundary",
  "worstCase",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => expected.includes(key))
  );
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function toJsonRecord(value: unknown): Record<string, unknown> {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("json_encode_failed");
  const parsed: unknown = JSON.parse(encoded);
  if (!isRecord(parsed)) throw new Error("json_object_required");
  return parsed;
}

function registrationDigest(metadata: RegistrationMetadata): string {
  return contentFreeCanonicalDigest("emorapy.ecr_runtime_registration.v1", {
    taskId: conversationRuntimeTaskId,
    inputProfileId: conversationRuntimeInputProfileId,
    ...metadata,
  });
}

function makeReceipt(
  metadata: RegistrationMetadata,
  digest: string,
  ids: Readonly<{ graphId: string; reservationId: string; nodeId: string }>,
): ConversationRuntimeRegistrationReceipt {
  const parsed = registrationReceiptSchema.parse({
    operationId: metadata.operationId,
    graphId: ids.graphId,
    scopeKeyDigest: metadata.scopeKeyDigest,
    runtimeRevision: metadata.runtimeRevision,
    registrationDigest: digest,
    authorization: metadata.authorization,
    runPolicy: metadata.runPolicy,
    reservation: {
      reservationId: ids.reservationId,
      ...metadata.reservation,
    },
    firstNode: {
      nodeId: ids.nodeId,
      logicalNodeKey: metadata.firstNode.logicalNodeKey,
      ordinal: 1,
      snapshotId: metadata.firstNode.snapshotId,
      purpose: metadata.firstNode.purpose,
      profile: metadata.firstNode.profile,
      binding: metadata.firstNode.binding,
      worstCase: metadata.firstNode.worstCase,
    },
  });
  return deepFreeze(parsed);
}

export async function loadRegistrationUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  operationId: string,
  options?: Readonly<{ readOnlySnapshot?: true }>,
): Promise<RegistrationLookup> {
  const graphQuery = transaction
    .select()
    .from(providerOperationGraphs)
    .where(
      and(
        eq(providerOperationGraphs.fixtureNamespace, fixtureNamespace),
        eq(providerOperationGraphs.operationId, operationId),
      ),
    )
    .limit(1);
  const [graph] = options?.readOnlySnapshot
    ? await graphQuery
    : await graphQuery.for("update");
  if (!graph) return { status: "not_found" };
  if (
    graph.taskId !== conversationRuntimeTaskId ||
    graph.inputProfileId !== conversationRuntimeInputProfileId
  ) {
    return { status: "foreign_lane" };
  }

  const [graphBinding] = await transaction
    .select()
    .from(providerRuntimeGraphBindings)
    .where(
      and(
        eq(providerRuntimeGraphBindings.fixtureNamespace, fixtureNamespace),
        eq(providerRuntimeGraphBindings.graphId, graph.graphId),
      ),
    )
    .limit(1);
  const [reservationRow] = await transaction
    .select({
      reservationId: providerBudgetReservations.reservationId,
      graphId: providerBudgetReservations.graphId,
      reservedInputTokens: providerBudgetReservations.reservedInputTokens,
      reservedOutputTokens: providerBudgetReservations.reservedOutputTokens,
      reservedNanoUsd: providerBudgetReservations.reservedNanoUsd,
    })
    .from(providerBudgetReservations)
    .where(
      and(
        eq(providerBudgetReservations.fixtureNamespace, fixtureNamespace),
        eq(providerBudgetReservations.graphId, graph.graphId),
      ),
    )
    .limit(1);
  const [authorizationFence] = await transaction
    .select({ graphId: providerOperationAuthorizationFences.graphId })
    .from(providerOperationAuthorizationFences)
    .where(
      and(
        eq(
          providerOperationAuthorizationFences.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(providerOperationAuthorizationFences.graphId, graph.graphId),
      ),
    )
    .limit(1);
  const [nodeBinding] = await transaction
    .select()
    .from(providerRuntimeNodeBindings)
    .where(
      and(
        eq(providerRuntimeNodeBindings.fixtureNamespace, fixtureNamespace),
        eq(providerRuntimeNodeBindings.graphId, graph.graphId),
        eq(providerRuntimeNodeBindings.ordinal, 1),
      ),
    )
    .limit(1);

  if (!graphBinding || !reservationRow || !authorizationFence || !nodeBinding) {
    return { status: "unavailable" };
  }

  const [node] = await transaction
    .select()
    .from(providerOperationNodes)
    .where(
      and(
        eq(providerOperationNodes.fixtureNamespace, fixtureNamespace),
        eq(providerOperationNodes.graphId, graph.graphId),
        eq(providerOperationNodes.nodeId, nodeBinding.nodeId),
      ),
    )
    .limit(1);
  if (!node) return { status: "unavailable" };

  const profileResult =
    frozenConversationRuntimeProviderProfileSchema.safeParse(
      nodeBinding.profile,
    );
  const bindingResult = conversationRuntimeRequestBindingSchema.safeParse(
    nodeBinding.requestBinding,
  );
  const policyResult = conversationRuntimeRunPolicySchema.safeParse(
    graphBinding.runPolicy,
  );
  const authorizationResult = conversationRuntimeAuthorizationSchema.safeParse({
    state: graph.authorizationState,
    revision: graph.authorizationRevision,
    decisionDigest: graph.authorizationDecisionDigest,
  });
  const worstCaseResult = conversationRuntimeWorstCaseSchema.safeParse({
    inputTokens: node.worstCaseInputTokens,
    outputTokens: node.worstCaseOutputTokens,
    nanoUsd: node.worstCaseNanoUsd,
  });
  const reservationResult = reservationReceiptSchema.safeParse({
    reservationId: reservationRow.reservationId,
    inputTokens: reservationRow.reservedInputTokens,
    outputTokens: reservationRow.reservedOutputTokens,
    nanoUsd: reservationRow.reservedNanoUsd,
  });
  const purposeResult = conversationRuntimeOperationPurposeSchema.safeParse(
    nodeBinding.purpose,
  );

  if (
    graph.authorizationState !== "authorized" ||
    !identifierSchema.safeParse(graphBinding.runtimeRevision).success ||
    !digestSchema.safeParse(graphBinding.registrationDigest).success ||
    !profileResult.success ||
    !bindingResult.success ||
    !policyResult.success ||
    !authorizationResult.success ||
    !worstCaseResult.success ||
    !reservationResult.success ||
    !purposeResult.success ||
    node.endpointClass !== "responses" ||
    node.purpose !== nodePurposeForOperationPurpose(purposeResult.data) ||
    node.predecessorNodeId !== null ||
    node.allowedPredecessorOutcome !== null ||
    node.branchGroupKey !== null ||
    nodeBinding.ordinal !== 1
  ) {
    return { status: "unavailable" };
  }

  const profile = profileResult.data;
  const binding = bindingResult.data;
  const policy = policyResult.data;
  const authorization = authorizationResult.data;
  const worstCase = worstCaseResult.data;
  const reservation = reservationResult.data;
  const purpose = purposeResult.data;
  const requestKind = requestKindForPurpose(purpose);
  const profileOutputCeiling = profile.profile.modelProfile.maxOutputTokens;
  const outputWithinProfileCeiling =
    requestKind === "summary"
      ? binding.maxOutputTokens <= profileOutputCeiling
      : binding.maxOutputTokens === profileOutputCeiling;

  let canonicalProfile: FrozenConversationRuntimeProviderProfile;
  try {
    canonicalProfile = freezeConversationRuntimeProviderProfile(
      profile.profile,
    );
  } catch {
    return { status: "unavailable" };
  }

  if (
    graph.operationId !== operationId ||
    !digestSchema.safeParse(graph.scopeKeyDigest).success ||
    canonicalProfile.digest !== profile.digest ||
    binding.profileDigest !== profile.digest ||
    binding.requestKind !== requestKind ||
    (purpose === "case_maintenance" &&
      (profile.profile.modelProfile.responseFormat !==
        sharedCaseBriefMaintenanceResponseFormatName ||
        policy.maxProviderAttempts !== 1)) ||
    !outputWithinProfileCeiling ||
    binding.requestDigest !== node.projectionHash ||
    binding.maxOutputTokens !== worstCase.outputTokens ||
    worstCase.inputTokens > reservation.inputTokens ||
    worstCase.outputTokens > reservation.outputTokens ||
    worstCase.nanoUsd > reservation.nanoUsd ||
    !policy.approvedProfileDigests.includes(profile.digest)
  ) {
    return { status: "unavailable" };
  }

  const metadata: RegistrationMetadata = {
    operationId: graph.operationId,
    scopeKeyDigest: graph.scopeKeyDigest,
    runtimeRevision: graphBinding.runtimeRevision,
    authorization,
    runPolicy: policy,
    reservation: {
      inputTokens: reservation.inputTokens,
      outputTokens: reservation.outputTokens,
      nanoUsd: reservation.nanoUsd,
    },
    firstNode: {
      logicalNodeKey: node.logicalNodeKey,
      snapshotId: nodeBinding.snapshotId,
      purpose,
      profile,
      binding,
      worstCase,
    },
  };

  let digest: string;
  try {
    digest = registrationDigest(metadata);
  } catch {
    return { status: "unavailable" };
  }
  if (digest !== graphBinding.registrationDigest) {
    return { status: "unavailable" };
  }

  const receipt = registrationReceiptSchema.safeParse({
    operationId: graph.operationId,
    graphId: graph.graphId,
    scopeKeyDigest: graph.scopeKeyDigest,
    runtimeRevision: graphBinding.runtimeRevision,
    registrationDigest: graphBinding.registrationDigest,
    authorization,
    runPolicy: policy,
    reservation,
    firstNode: {
      nodeId: node.nodeId,
      logicalNodeKey: node.logicalNodeKey,
      ordinal: 1,
      snapshotId: nodeBinding.snapshotId,
      purpose,
      profile,
      binding,
      worstCase,
    },
  });
  if (!receipt.success) return { status: "unavailable" };

  return { status: "found", receipt: deepFreeze(receipt.data) };
}

export async function loadConversationRuntimeNodeUsing(
  transaction: Transaction,
  fixtureNamespace: string,
  registration: ConversationRuntimeRegistrationReceipt,
  nodeId: string,
): Promise<ConversationRuntimeNodeLookup> {
  if (nodeId === registration.firstNode.nodeId) {
    const node = conversationRuntimeNodeRegistrationReceiptSchema.safeParse({
      ...registration.firstNode,
      predecessorNodeId: null,
      allowedPredecessorOutcome: null,
    });
    return node.success
      ? { status: "found", node: deepFreeze(node.data) }
      : { status: "unavailable" };
  }

  const [node] = await transaction
    .select()
    .from(providerOperationNodes)
    .where(
      and(
        eq(providerOperationNodes.fixtureNamespace, fixtureNamespace),
        eq(providerOperationNodes.graphId, registration.graphId),
        eq(providerOperationNodes.nodeId, nodeId),
      ),
    )
    .limit(1);
  if (!node) return { status: "not_found" };
  const [bindingRow] = await transaction
    .select()
    .from(providerRuntimeNodeBindings)
    .where(
      and(
        eq(providerRuntimeNodeBindings.fixtureNamespace, fixtureNamespace),
        eq(providerRuntimeNodeBindings.graphId, registration.graphId),
        eq(providerRuntimeNodeBindings.nodeId, nodeId),
      ),
    )
    .limit(1);
  if (!bindingRow) return { status: "unavailable" };

  const profileResult =
    frozenConversationRuntimeProviderProfileSchema.safeParse(
      bindingRow.profile,
    );
  const bindingResult = conversationRuntimeRequestBindingSchema.safeParse(
    bindingRow.requestBinding,
  );
  const worstCaseResult = conversationRuntimeWorstCaseSchema.safeParse({
    inputTokens: node.worstCaseInputTokens,
    outputTokens: node.worstCaseOutputTokens,
    nanoUsd: node.worstCaseNanoUsd,
  });
  if (
    !profileResult.success ||
    !bindingResult.success ||
    !worstCaseResult.success
  ) {
    return { status: "unavailable" };
  }

  const profile = profileResult.data;
  const binding = bindingResult.data;
  const worstCase = worstCaseResult.data;
  const purpose = bindingRow.purpose;
  const requestKind = purpose === "compaction" ? "summary" : "conversation";
  const profileOutputCeiling = profile.profile.modelProfile.maxOutputTokens;
  const outputWithinProfileCeiling =
    requestKind === "conversation"
      ? binding.maxOutputTokens === profileOutputCeiling
      : binding.maxOutputTokens <= profileOutputCeiling;
  const expectedNodePurpose =
    purpose === "compaction" ? "compaction" : "generation";
  const ordinal = bindingRow.ordinal;
  const [predecessorNode] = node.predecessorNodeId
    ? await transaction
        .select()
        .from(providerOperationNodes)
        .where(
          and(
            eq(providerOperationNodes.fixtureNamespace, fixtureNamespace),
            eq(providerOperationNodes.graphId, registration.graphId),
            eq(providerOperationNodes.nodeId, node.predecessorNodeId),
          ),
        )
        .limit(1)
    : [undefined];
  const [predecessorBinding] = predecessorNode
    ? await transaction
        .select()
        .from(providerRuntimeNodeBindings)
        .where(
          and(
            eq(providerRuntimeNodeBindings.fixtureNamespace, fixtureNamespace),
            eq(providerRuntimeNodeBindings.graphId, registration.graphId),
            eq(providerRuntimeNodeBindings.nodeId, predecessorNode.nodeId),
          ),
        )
        .limit(1)
    : [undefined];
  const parsed = conversationRuntimeNodeRegistrationReceiptSchema.safeParse({
    nodeId: node.nodeId,
    logicalNodeKey: node.logicalNodeKey,
    ordinal,
    snapshotId: bindingRow.snapshotId,
    purpose,
    profile,
    binding,
    worstCase,
    predecessorNodeId: node.predecessorNodeId,
    allowedPredecessorOutcome: node.allowedPredecessorOutcome,
  });
  const profileFrozen = (() => {
    try {
      return (
        freezeConversationRuntimeProviderProfile(profile.profile).digest ===
        profile.digest
      );
    } catch {
      return false;
    }
  })();
  if (
    !parsed.success ||
    ordinal <= 1 ||
    ordinal > registration.runPolicy.maxProviderAttempts ||
    node.endpointClass !== "responses" ||
    node.purpose !== expectedNodePurpose ||
    node.branchGroupKey !== null ||
    !profileFrozen ||
    !registration.runPolicy.approvedProfileDigests.includes(profile.digest) ||
    binding.profileDigest !== profile.digest ||
    binding.requestKind !== requestKind ||
    !outputWithinProfileCeiling ||
    binding.requestDigest !== node.projectionHash ||
    binding.maxOutputTokens !== worstCase.outputTokens ||
    worstCase.inputTokens > registration.reservation.inputTokens ||
    worstCase.outputTokens > registration.reservation.outputTokens ||
    worstCase.nanoUsd > registration.reservation.nanoUsd ||
    node.predecessorNodeId === null ||
    !predecessorNode ||
    !predecessorBinding ||
    predecessorNode.endpointClass !== "responses" ||
    predecessorNode.branchGroupKey !== null ||
    predecessorNode.purpose !==
      (predecessorBinding.purpose === "compaction"
        ? "compaction"
        : "generation") ||
    predecessorBinding.ordinal + 1 !== ordinal ||
    !["ecr_summary", "ecr_tool_continuation"].includes(
      node.allowedPredecessorOutcome ?? "",
    ) ||
    (node.allowedPredecessorOutcome === "ecr_summary" &&
      (predecessorBinding?.purpose !== "compaction" ||
        !["reply", "compaction", "tool_continuation"].includes(purpose))) ||
    (node.allowedPredecessorOutcome === "ecr_tool_continuation" &&
      (!predecessorBinding ||
        !["reply", "tool_continuation"].includes(predecessorBinding.purpose) ||
        !["tool_continuation", "compaction"].includes(purpose)))
  ) {
    return { status: "unavailable" };
  }
  return { status: "found", node: deepFreeze(parsed.data) };
}

function captureInput(
  input: ConversationRuntimeOperationRegistrationInput,
): CapturedRegistration | null {
  const captured = (() => {
    let boundary: CapturedInput["boundary"];
    let serializable: unknown;
    try {
      const rawValue: unknown = input;
      if (
        !isRecord(rawValue) ||
        !hasOnlyKeys(rawValue, registrationTopLevelKeys)
      )
        return null;
      const rawNode = rawValue.firstNode;
      if (!isRecord(rawNode) || !hasOnlyKeys(rawNode, firstNodeKeys))
        return null;
      boundary = rawNode.boundary as CapturedInput["boundary"];
      serializable = structuredClone({
        operationId: rawValue.operationId,
        scopeKeyDigest: rawValue.scopeKeyDigest,
        runtimeRevision: rawValue.runtimeRevision,
        authorization: rawValue.authorization,
        runPolicy: rawValue.runPolicy,
        reservation: rawValue.reservation,
        firstNode: {
          logicalNodeKey: rawNode.logicalNodeKey,
          snapshotId: rawNode.snapshotId,
          purpose: rawNode.purpose,
          profile: rawNode.profile,
          requestKind: rawNode.requestKind,
          preview: rawNode.preview,
          worstCase: rawNode.worstCase,
        },
      });
    } catch {
      return null;
    }
    return { boundary, serializable };
  })();
  if (!captured) return null;

  const parsed = parseConversationRuntimeOperationRegistrationSerializable(
    captured.serializable,
  );
  if (!parsed) return null;

  let profile: FrozenConversationRuntimeProviderProfile;
  try {
    profile = freezeConversationRuntimeProviderProfile(
      parsed.firstNode.profile.profile,
    );
  } catch {
    return null;
  }
  if (profile.digest !== parsed.firstNode.profile.digest) return null;

  const expectedRequestKind = requestKindForPurpose(parsed.firstNode.purpose);
  if (
    parsed.firstNode.requestKind !== expectedRequestKind ||
    (parsed.firstNode.purpose === "case_maintenance" &&
      (profile.profile.modelProfile.responseFormat !==
        sharedCaseBriefMaintenanceResponseFormatName ||
        parsed.runPolicy.maxProviderAttempts !== 1)) ||
    !parsed.runPolicy.approvedProfileDigests.includes(profile.digest)
  ) {
    return null;
  }

  let binding: ConversationRuntimeRequestBinding;
  try {
    binding = bindConversationRuntimeRequest({
      profile,
      requestKind: parsed.firstNode.requestKind,
      preview: parsed.firstNode.preview as Parameters<
        typeof bindConversationRuntimeRequest
      >[0]["preview"],
      boundary: captured.boundary,
    });
  } catch {
    return null;
  }

  const worstCase = parsed.firstNode.worstCase;
  if (
    worstCase.outputTokens !== binding.maxOutputTokens ||
    worstCase.inputTokens > parsed.reservation.inputTokens ||
    worstCase.outputTokens > parsed.reservation.outputTokens ||
    worstCase.nanoUsd > parsed.reservation.nanoUsd
  ) {
    return null;
  }

  const metadata: RegistrationMetadata = deepFreeze({
    operationId: parsed.operationId,
    scopeKeyDigest: parsed.scopeKeyDigest,
    runtimeRevision: parsed.runtimeRevision,
    authorization: parsed.authorization,
    runPolicy: parsed.runPolicy,
    reservation: parsed.reservation,
    firstNode: {
      logicalNodeKey: parsed.firstNode.logicalNodeKey,
      snapshotId: parsed.firstNode.snapshotId,
      purpose: parsed.firstNode.purpose,
      profile,
      binding,
      worstCase,
    },
  });

  try {
    return deepFreeze({
      metadata,
      registrationDigest: registrationDigest(metadata),
    });
  } catch {
    return null;
  }
}

type ServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  createId?: () => string;
}>;

export function createConversationRuntimeOperationService(
  options: ServiceOptions,
) {
  const createId = options.createId ?? randomUUID;

  async function readRegistration(
    operationId: string,
  ): Promise<ConversationRuntimeOperationReadResult> {
    try {
      const lookup = await options.database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
        );
        return loadRegistrationUsing(
          transaction,
          options.fixtureNamespace,
          operationId,
        );
      });
      if (lookup.status === "found") return lookup;
      if (lookup.status === "not_found") return { status: "not_found" };
      return { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    }
  }

  return Object.freeze({
    async register(
      input: ConversationRuntimeOperationRegistrationInput,
    ): Promise<ConversationRuntimeOperationRegistrationResult> {
      const captured = captureInput(input);
      if (!captured) return { status: "invalid_input" };

      let graphId: string;
      let reservationId: string;
      let nodeId: string;
      try {
        graphId = createId();
        reservationId = createId();
        nodeId = createId();
      } catch {
        return { status: "unavailable" };
      }
      if (
        !z.uuid().safeParse(graphId).success ||
        !z.uuid().safeParse(reservationId).success ||
        !z.uuid().safeParse(nodeId).success
      ) {
        return { status: "unavailable" };
      }

      const { metadata } = captured;
      try {
        return await options.database.transaction(async (transaction) => {
          const [created] = await transaction
            .insert(providerOperationGraphs)
            .values({
              graphId,
              operationId: metadata.operationId,
              taskId: conversationRuntimeTaskId,
              inputProfileId: conversationRuntimeInputProfileId,
              scopeKeyDigest: metadata.scopeKeyDigest,
              authorizationState: metadata.authorization.state,
              authorizationRevision: metadata.authorization.revision,
              authorizationDecisionDigest:
                metadata.authorization.decisionDigest,
              fixtureNamespace: options.fixtureNamespace,
            })
            .onConflictDoNothing()
            .returning({ graphId: providerOperationGraphs.graphId });

          if (!created) {
            const existing = await loadRegistrationUsing(
              transaction,
              options.fixtureNamespace,
              metadata.operationId,
            );
            if (existing.status === "foreign_lane")
              return { status: "conflict" } as const;
            if (existing.status !== "found")
              return { status: "unavailable" } as const;
            if (
              existing.receipt.registrationDigest !==
              captured.registrationDigest
            ) {
              return { status: "conflict" } as const;
            }
            return { status: "replayed", receipt: existing.receipt } as const;
          }

          await transaction.insert(providerBudgetReservations).values({
            reservationId,
            graphId,
            state: "reserved",
            revision: 1,
            reservedInputTokens: metadata.reservation.inputTokens,
            reservedOutputTokens: metadata.reservation.outputTokens,
            reservedNanoUsd: metadata.reservation.nanoUsd,
            fixtureNamespace: options.fixtureNamespace,
          });

          await transaction
            .insert(providerOperationAuthorizationFences)
            .values({
              graphId,
              state: metadata.authorization.state,
              revision: metadata.authorization.revision,
              decisionDigest: metadata.authorization.decisionDigest,
              fixtureNamespace: options.fixtureNamespace,
            });

          await transaction.insert(providerOperationNodes).values({
            nodeId,
            graphId,
            logicalNodeKey: metadata.firstNode.logicalNodeKey,
            endpointClass: "responses",
            purpose: nodePurposeForOperationPurpose(metadata.firstNode.purpose),
            projectionHash: metadata.firstNode.binding.requestDigest,
            worstCaseInputTokens: metadata.firstNode.worstCase.inputTokens,
            worstCaseOutputTokens: metadata.firstNode.worstCase.outputTokens,
            worstCaseNanoUsd: metadata.firstNode.worstCase.nanoUsd,
            predecessorNodeId: null,
            allowedPredecessorOutcome: null,
            branchGroupKey: null,
            fixtureNamespace: options.fixtureNamespace,
          });

          await transaction.insert(providerRuntimeGraphBindings).values({
            fixtureNamespace: options.fixtureNamespace,
            graphId,
            registrationDigest: captured.registrationDigest,
            runtimeRevision: metadata.runtimeRevision,
            runPolicy: toJsonRecord(metadata.runPolicy),
          });

          await transaction.insert(providerRuntimeNodeBindings).values({
            fixtureNamespace: options.fixtureNamespace,
            graphId,
            nodeId,
            ordinal: 1,
            snapshotId: metadata.firstNode.snapshotId,
            purpose: metadata.firstNode.purpose,
            profile: toJsonRecord(metadata.firstNode.profile),
            requestBinding: toJsonRecord(metadata.firstNode.binding),
          });

          return {
            status: "registered",
            receipt: makeReceipt(metadata, captured.registrationDigest, {
              graphId,
              reservationId,
              nodeId,
            }),
          } as const;
        });
      } catch {
        return { status: "unavailable" };
      }
    },

    async read(
      input: Readonly<{ operationId: string }>,
    ): Promise<ConversationRuntimeOperationReadResult> {
      let operationId: unknown;
      try {
        operationId = input.operationId;
      } catch {
        return { status: "invalid_input" };
      }
      const parsedOperationId = z.uuid().safeParse(operationId);
      if (!parsedOperationId.success) return { status: "invalid_input" };
      return readRegistration(parsedOperationId.data);
    },
  });
}
