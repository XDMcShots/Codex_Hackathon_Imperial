import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { type ConversationRuntimeNodeRegistrationReceipt } from "@/server/ai/conversation-runtime/contracts/node-registration";
import type { CaseDelta } from "@/server/ai/conversation-runtime/contracts/case";
import {
  conversationRuntimeAttemptAdmissionEventSchema,
  conversationRuntimeAttemptAdmissionPayloadSchema,
  conversationRuntimeAttemptAdmissionReceiptSchema,
  conversationRuntimeAttemptFinishResultSchema,
  conversationRuntimeAuthorityProofSchema,
  conversationRuntimeCountEvidenceSchema,
  type ConversationRuntimeAttemptAdmissionPayload,
  type ConversationRuntimeAttemptAdmissionReceipt,
  type ConversationRuntimeAttemptFinishResult,
  type ConversationRuntimeAuthorizeIdentity,
  type ConversationRuntimeCostEvidence,
} from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type {
  ConversationRuntimeBeginDispatchInput,
  ConversationRuntimeTransaction,
} from "@/server/runtime/conversation-runtime-authority-port";
import {
  conversationRuntimeAttemptResultEventSchema,
  conversationRuntimeAttemptResultPayloadSchema,
  conversationRuntimeNativeAttemptStateSchema,
  conversationRuntimePublicationBindingSchema,
  type ConversationRuntimeAttemptResultEvent,
  type ConversationRuntimeAttemptResultPayload,
  type ConversationRuntimeFirstTerminal,
  type ConversationRuntimeNativeAttemptState,
  type ConversationRuntimePublicationBinding,
} from "@/server/ai/conversation-runtime/contracts/attempt-result";
import {
  attemptObservationV2Schema,
  caseMaintenanceProviderOutcomeSchema,
  conversationProviderOutcomeSchema,
  summaryProviderOutcomeSchema,
  type ConversationRuntimeProviderOutcome,
} from "@/server/ai/conversation-runtime/contracts/outcome";
import { conversationRuntimeWorstCaseSchema } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import {
  createConversationRuntimeAttemptBoundary,
  type ConversationRuntimeAttemptBoundary,
} from "@/server/ai/conversation-runtime/attempt-boundary";
import {
  bindConversationRuntimeRequest,
  conversationRuntimeModelMappingDigest,
  conversationRuntimeRequestBindingSchema,
  freezeConversationRuntimeProviderProfile,
  frozenConversationRuntimeProviderProfileSchema,
  type ConversationRuntimeRequestKind,
  type ConversationRuntimeRequestBinding,
  type FrozenConversationRuntimeProviderProfile,
} from "@/server/ai/conversation-runtime/provider-request-binding";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import { isPrivateProductOutputFormat } from "@/server/ai/conversation-runtime/private-product-output";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerAvailabilityGates,
  providerBudgetReservations,
  providerExposureAttempts,
  providerOperationAuthorizationFences,
  providerOperationAvailabilityBindings,
  providerOperationGraphs,
  providerOperationSemanticBindings,
  providerSemanticBreakers,
} from "@/server/data/schema/provider-operation";
import {
  providerRuntimeAttemptEvents,
  providerRuntimeNodeBindings,
  providerRuntimePublicationBindings,
} from "@/server/data/schema/provider-runtime";
import {
  runtimeModelBudgetAttemptBindings,
  runtimeModelBudgetDecisions,
} from "@/server/data/schema/runtime-budget";
import {
  loadConversationRuntimeNodeUsing,
  loadRegistrationUsing,
  type ConversationRuntimeRegistrationReceipt,
  type RegistrationLookup,
} from "@/server/runtime/conversation-runtime-operation-service";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const idSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const contentSafeCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);
const uuidSchema = z.uuid();
const modelBudgetReservationBindingSchema = z
  .object({
    decisionId: uuidSchema,
    spendScopeHash: digestSchema,
  })
  .strict();
const decisionSchema = z
  .object({ reasonCode: contentSafeCodeSchema, decisionDigest: digestSchema })
  .strict();
const beginSerializableSchema = z
  .object({
    operationId: uuidSchema,
    nodeId: uuidSchema,
    snapshotId: idSchema,
    profile: frozenConversationRuntimeProviderProfileSchema,
    requestKind: conversationRuntimeRequestBindingSchema.shape.requestKind,
    preview: z.unknown(),
    expectedAuthorizationRevision: positiveSafeIntegerSchema,
    expectedBudgetRevision: positiveSafeIntegerSchema,
    availability: z
      .object({ gateId: uuidSchema, revision: positiveSafeIntegerSchema })
      .strict(),
    semantic: z
      .object({ breakerId: uuidSchema, revision: positiveSafeIntegerSchema })
      .strict(),
    costEvidence: z
      .object({
        countEvidence: conversationRuntimeCountEvidenceSchema,
        costPolicyRef:
          frozenConversationRuntimeProviderProfileSchema.shape.profile.shape
            .costPolicyRef,
        worstCase: conversationRuntimeWorstCaseSchema,
      })
      .strict(),
  })
  .strict();

const readUsingInputSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    operationId: uuidSchema,
    nodeId: uuidSchema,
  })
  .strict();
export type ConversationRuntimeAttemptResultEventRecord = Readonly<{
  event: ConversationRuntimeAttemptResultEvent;
  createdAt: string;
}>;

type StoredConversationRuntimeAttemptResultEventRecord = Readonly<{
  event: ConversationRuntimeAttemptResultEvent;
  createdAt: Date | null;
}>;

type Transaction = ConversationRuntimeTransaction;
type BeginSerializable = z.infer<typeof beginSerializableSchema>;
type CapturedBeginDispatch = Readonly<{
  serializable: BeginSerializable;
  boundary: ConversationRuntimeBeginDispatchInput["boundary"];
  authorizeWithin: ConversationRuntimeBeginDispatchInput["authorizeWithin"];
  applyCaseMaintenanceProposalWithin?: NonNullable<
    ConversationRuntimeBeginDispatchInput["applyCaseMaintenanceProposalWithin"]
  >;
}>;

type BuiltProviderResultPayload = Readonly<{
  payload: ConversationRuntimeAttemptResultPayload;
  caseMaintenanceDelta: CaseDelta | null;
}>;

type ServiceOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  createId?: () => string;
}>;

type AbortResult = Readonly<{
  status: "invalid_input" | "not_found" | "conflict" | "denied" | "unavailable";
}>;

class AbortAttemptTransaction extends Error {
  readonly result: AbortResult;

  constructor(result: AbortResult) {
    super(result.status);
    this.name = "AbortAttemptTransaction";
    this.result = result;
  }
}

function abortTransaction(status: AbortResult["status"]): never {
  throw new AbortAttemptTransaction({ status });
}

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

function captureBeginDispatch(input: unknown): CapturedBeginDispatch | null {
  try {
    if (!isRecord(input)) return null;
    const hasMaintenanceEffect = Object.hasOwn(
      input,
      "applyCaseMaintenanceProposalWithin",
    );
    const applyCaseMaintenanceProposalWithin = hasMaintenanceEffect
      ? input.applyCaseMaintenanceProposalWithin
      : undefined;
    const expectedKeys = [
      "operationId",
      "nodeId",
      "snapshotId",
      "profile",
      "requestKind",
      "preview",
      "expectedAuthorizationRevision",
      "expectedBudgetRevision",
      "availability",
      "semantic",
      "costEvidence",
      "boundary",
      "authorizeWithin",
      ...(hasMaintenanceEffect ? ["applyCaseMaintenanceProposalWithin"] : []),
    ];
    if (
      !hasOnlyKeys(input, expectedKeys) ||
      (hasMaintenanceEffect &&
        typeof applyCaseMaintenanceProposalWithin !== "function")
    ) {
      return null;
    }
    const boundary = input.boundary as CapturedBeginDispatch["boundary"];
    const authorizeWithin =
      input.authorizeWithin as CapturedBeginDispatch["authorizeWithin"];
    if (
      !boundary ||
      typeof boundary !== "object" ||
      typeof authorizeWithin !== "function"
    ) {
      return null;
    }
    const serializable = structuredClone({
      operationId: input.operationId,
      nodeId: input.nodeId,
      snapshotId: input.snapshotId,
      profile: input.profile,
      requestKind: input.requestKind,
      preview: input.preview,
      expectedAuthorizationRevision: input.expectedAuthorizationRevision,
      expectedBudgetRevision: input.expectedBudgetRevision,
      availability: input.availability,
      semantic: input.semantic,
      costEvidence: input.costEvidence,
    });
    const parsed = beginSerializableSchema.safeParse(serializable);
    if (
      !parsed.success ||
      (hasMaintenanceEffect && parsed.data.requestKind !== "case_maintenance")
    ) {
      return null;
    }
    return {
      serializable: deepFreeze(parsed.data),
      boundary,
      authorizeWithin,
      ...(hasMaintenanceEffect
        ? {
            applyCaseMaintenanceProposalWithin:
              applyCaseMaintenanceProposalWithin as NonNullable<
                CapturedBeginDispatch["applyCaseMaintenanceProposalWithin"]
              >,
          }
        : {}),
    };
  } catch {
    return null;
  }
}

function eventDigest(
  payload: ConversationRuntimeAttemptAdmissionPayload,
): string {
  return contentFreeCanonicalDigest("emorapy.ecr_runtime_attempt_event.v1", {
    kind: "admission",
    payload,
  });
}

function runtimeResultEventDigest(
  payload: ConversationRuntimeAttemptResultPayload,
): string {
  return contentFreeCanonicalDigest("emorapy.ecr_runtime_attempt_event.v1", {
    kind: "result",
    payload,
  });
}

function costBoundDigest(
  costEvidence: ConversationRuntimeCostEvidence,
): string {
  return contentFreeCanonicalDigest("emorapy.ecr_cost_bound.v1", {
    countEvidence: costEvidence.countEvidence,
    costPolicyRef: costEvidence.costPolicyRef,
    worstCase: costEvidence.worstCase,
  });
}

function makeReceipt(
  payload: ConversationRuntimeAttemptAdmissionPayload,
  digest: string,
  nativeState: ConversationRuntimeNativeAttemptState = {
    providerOutcome: "dispatched",
    validationOutcome: "pending",
    publicationOutcome: "withheld",
  },
  firstTerminal: ConversationRuntimeFirstTerminal | null = null,
  publicationBinding: ConversationRuntimePublicationBinding | null = null,
): ConversationRuntimeAttemptAdmissionReceipt {
  return deepFreeze(
    conversationRuntimeAttemptAdmissionReceiptSchema.parse({
      schemaVersion: "ecr_runtime_attempt_receipt/3",
      operationId: payload.operationId,
      graphId: payload.graphId,
      nodeId: payload.nodeId,
      attemptId: payload.attemptId,
      clientRequestId: payload.clientRequestId,
      registrationDigest: payload.registrationDigest,
      eventDigest: digest,
      admission: payload,
      nativeState,
      firstTerminal,
      publicationBinding,
    }),
  );
}

async function readResultEventRecords(
  transaction: Transaction,
  fixtureNamespace: string,
  attemptId: string,
): Promise<
  readonly StoredConversationRuntimeAttemptResultEventRecord[] | null
> {
  const rows = await transaction
    .select()
    .from(providerRuntimeAttemptEvents)
    .where(
      and(
        eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
        eq(providerRuntimeAttemptEvents.attemptId, attemptId),
        sql`${providerRuntimeAttemptEvents.sequence} >= 1`,
      ),
    )
    .orderBy(asc(providerRuntimeAttemptEvents.sequence));
  const events: StoredConversationRuntimeAttemptResultEventRecord[] = [];
  for (const row of rows) {
    const parsed = conversationRuntimeAttemptResultEventSchema.safeParse({
      fixtureNamespace: row.fixtureNamespace,
      attemptId: row.attemptId,
      sequence: row.sequence,
      kind: row.kind,
      payload: row.payload,
      eventDigest: row.eventDigest,
    });
    if (
      !parsed.success ||
      parsed.data.sequence !== events.length + 1 ||
      parsed.data.payload.attemptId !== attemptId ||
      runtimeResultEventDigest(parsed.data.payload) !== row.eventDigest
    ) {
      return null;
    }
    events.push({
      event: parsed.data,
      createdAt: row.createdAt instanceof Date ? row.createdAt : null,
    });
  }
  return events;
}

async function readResultEvents(
  transaction: Transaction,
  fixtureNamespace: string,
  attemptId: string,
): Promise<readonly ConversationRuntimeAttemptResultEvent[] | null> {
  const records = await readResultEventRecords(
    transaction,
    fixtureNamespace,
    attemptId,
  );
  return records?.map(({ event }) => event) ?? null;
}

async function readPublicationBinding(
  transaction: Transaction,
  fixtureNamespace: string,
  attemptId: string,
): Promise<ConversationRuntimePublicationBinding | null | undefined> {
  const [row] = await transaction
    .select()
    .from(providerRuntimePublicationBindings)
    .where(
      and(
        eq(
          providerRuntimePublicationBindings.fixtureNamespace,
          fixtureNamespace,
        ),
        eq(providerRuntimePublicationBindings.attemptId, attemptId),
      ),
    )
    .limit(1);
  if (!row) return null;
  if (!(row.createdAt instanceof Date)) return undefined;
  const parsed = conversationRuntimePublicationBindingSchema.safeParse({
    publicationKind: row.publicationKind,
    publicationReceiptId: row.publicationReceiptId,
    resultEventDigest: row.resultEventDigest,
    createdAt: row.createdAt.toISOString(),
  });
  return parsed.success ? parsed.data : undefined;
}

function firstTerminalFromEvents(
  events: readonly ConversationRuntimeAttemptResultEvent[],
): ConversationRuntimeFirstTerminal | null {
  const firstTerminal = events[0];
  if (!firstTerminal || firstTerminal.sequence !== 1) return null;
  return {
    sequence: 1,
    kind: "result",
    eventDigest: firstTerminal.eventDigest,
    payload: firstTerminal.payload,
  };
}

function nativeStateFromAttempt(attempt: {
  providerOutcome: string;
  validationOutcome: string;
  publicationOutcome: string;
}): ConversationRuntimeNativeAttemptState | null {
  const parsed = conversationRuntimeNativeAttemptStateSchema.safeParse({
    providerOutcome: attempt.providerOutcome,
    validationOutcome: attempt.validationOutcome,
    publicationOutcome: attempt.publicationOutcome,
  });
  return parsed.success ? parsed.data : null;
}

type NativeTerminalValues = Readonly<{
  nativeState: ConversationRuntimeNativeAttemptState;
  validationOutcomeCode: string;
  failureClass: string | null;
  providerRequestId: string | null;
  providerHttpStatus: number | null;
}>;

function nativeTerminalValues(
  payload: ConversationRuntimeAttemptResultPayload,
): NativeTerminalValues {
  if (payload.source === "recovery") {
    return {
      nativeState: {
        providerOutcome: "delivery_unknown",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
      },
      validationOutcomeCode: "runtime_delivery_unknown",
      failureClass: "recovery_without_result",
      providerRequestId: null,
      providerHttpStatus: null,
    };
  }

  const observation = payload.observation;
  if (
    payload.outcomeKind === "reply" ||
    payload.outcomeKind === "tool_continuation" ||
    payload.outcomeKind === "summary" ||
    payload.outcomeKind === "safety_signal" ||
    payload.outcomeKind === "case_maintenance_proposal" ||
    payload.outcomeKind === "case_maintenance_no_change"
  ) {
    return {
      nativeState: {
        providerOutcome: "runtime_known",
        validationOutcome: "validated",
        publicationOutcome: "withheld",
      },
      validationOutcomeCode: "runtime_contract_validated",
      failureClass: null,
      providerRequestId: observation.providerRequestId,
      providerHttpStatus: observation.httpStatus,
    };
  }
  if (payload.outcomeKind === "failed_known") {
    return {
      nativeState: {
        providerOutcome: "runtime_known",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
      },
      validationOutcomeCode: "runtime_provider_failed",
      failureClass: payload.reason,
      providerRequestId: observation.providerRequestId,
      providerHttpStatus: observation.httpStatus,
    };
  }
  if (payload.outcomeKind === "not_sent") {
    return {
      nativeState: {
        providerOutcome: "runtime_known",
        validationOutcome: "rejected",
        publicationOutcome: "withheld",
      },
      validationOutcomeCode: "runtime_not_sent",
      failureClass: payload.reason,
      providerRequestId: observation.providerRequestId,
      providerHttpStatus: observation.httpStatus,
    };
  }
  return {
    nativeState: {
      providerOutcome: "delivery_unknown",
      validationOutcome: "rejected",
      publicationOutcome: "withheld",
    },
    validationOutcomeCode: "runtime_delivery_unknown",
    failureClass: payload.reason,
    providerRequestId: observation.providerRequestId,
    providerHttpStatus: observation.httpStatus,
  };
}

function resultPayloadMatchesAdmission(
  payload: ConversationRuntimeAttemptResultPayload,
  admission: ConversationRuntimeAttemptAdmissionPayload,
  admissionEventDigest: string,
  profile: FrozenConversationRuntimeProviderProfile,
): boolean {
  if (
    payload.operationId !== admission.operationId ||
    payload.graphId !== admission.graphId ||
    payload.nodeId !== admission.nodeId ||
    payload.attemptId !== admission.attemptId ||
    payload.admissionEventDigest !== admissionEventDigest
  ) {
    return false;
  }
  if (payload.source === "recovery") {
    const expectedDigest = contentFreeCanonicalDigest(
      "emorapy.ecr_runtime_result.v1",
      {
        operationId: payload.operationId,
        graphId: payload.graphId,
        nodeId: payload.nodeId,
        attemptId: payload.attemptId,
        admissionEventDigest: payload.admissionEventDigest,
        reason: "recovery_without_result",
      },
    );
    return payload.resultDigest === expectedDigest;
  }

  const observation = payload.observation;
  const expectedProfileRevision = profile.profile.modelProfile.revision;
  const expectedPurpose = admission.purpose;
  const observationPurpose =
    admission.purpose === "tool_continuation"
      ? "tool_continuation"
      : expectedPurpose;
  const resultKindMatchesPurpose =
    ((expectedPurpose === "reply" || expectedPurpose === "tool_continuation") &&
      payload.outcomeKind !== "summary" &&
      payload.outcomeKind !== "case_maintenance_proposal" &&
      payload.outcomeKind !== "case_maintenance_no_change") ||
    (expectedPurpose === "compaction" &&
      (payload.outcomeKind === "summary" ||
        payload.outcomeKind === "failed_known" ||
        payload.outcomeKind === "outcome_unknown" ||
        payload.outcomeKind === "not_sent")) ||
    (expectedPurpose === "case_maintenance" &&
      (payload.outcomeKind === "case_maintenance_proposal" ||
        payload.outcomeKind === "case_maintenance_no_change" ||
        payload.outcomeKind === "failed_known" ||
        payload.outcomeKind === "outcome_unknown" ||
        payload.outcomeKind === "not_sent"));
  const successfulKind = [
    "reply",
    "tool_continuation",
    "summary",
    "safety_signal",
    "case_maintenance_proposal",
    "case_maintenance_no_change",
  ].includes(payload.outcomeKind);

  return (
    observation.operationId === admission.operationId &&
    observation.attemptId === admission.attemptId &&
    observation.ordinal === admission.ordinal &&
    observation.snapshotId === admission.snapshotId &&
    observation.provider === "openai" &&
    observation.modelProfileRevision === expectedProfileRevision &&
    observation.purpose === observationPurpose &&
    resultKindMatchesPurpose &&
    (payload.outcomeKind !== "safety_signal" ||
      isPrivateProductOutputFormat(
        profile.profile.modelProfile.responseFormat,
      ) ||
      profile.profile.modelProfile.responseFormat ===
        "emorapy_shared_result_v1") &&
    (!successfulKind ||
      (observation.returnedModel !== null &&
        profile.profile.allowedReturnedModels.includes(
          observation.returnedModel,
        )))
  );
}

function buildProviderResultPayload(
  rawOutcome: unknown,
  admission: ConversationRuntimeAttemptAdmissionPayload,
  admissionEventDigest: string,
  profile: FrozenConversationRuntimeProviderProfile,
): BuiltProviderResultPayload | null {
  try {
    const captured = structuredClone(rawOutcome);
    const conversationOutcome =
      conversationProviderOutcomeSchema.safeParse(captured);
    const summaryOutcome = conversationOutcome.success
      ? null
      : summaryProviderOutcomeSchema.safeParse(captured);
    const parsedMaintenanceOutcome =
      conversationOutcome.success || summaryOutcome?.success
        ? null
        : caseMaintenanceProviderOutcomeSchema.safeParse(captured);
    const parsedOutcome = conversationOutcome.success
      ? conversationOutcome.data
      : summaryOutcome?.success
        ? summaryOutcome.data
        : parsedMaintenanceOutcome?.success
          ? parsedMaintenanceOutcome.data
          : null;
    if (parsedOutcome === null) return null;
    const parsedObservation = attemptObservationV2Schema.safeParse(
      parsedOutcome.observation,
    );
    if (!parsedObservation.success) return null;
    if (
      parsedOutcome.kind === "reply" &&
      (parsedOutcome.reply.operationId !== admission.operationId ||
        parsedOutcome.reply.attemptId !== admission.attemptId ||
        parsedOutcome.reply.snapshotId !== admission.snapshotId)
    ) {
      return null;
    }
    if (
      parsedOutcome.kind === "tool_continuation" &&
      parsedOutcome.calls.some(
        (call) =>
          call.operationId !== admission.operationId ||
          call.attemptId !== admission.attemptId,
      )
    ) {
      return null;
    }
    const reason = "reason" in parsedOutcome ? parsedOutcome.reason : null;
    const resultDigest = contentFreeCanonicalDigest(
      "emorapy.ecr_runtime_result.v1",
      parsedOutcome,
    );
    const parsedPayload =
      conversationRuntimeAttemptResultPayloadSchema.safeParse({
        schemaVersion: "ecr_runtime_result/1",
        source: "provider",
        operationId: admission.operationId,
        graphId: admission.graphId,
        nodeId: admission.nodeId,
        attemptId: admission.attemptId,
        admissionEventDigest,
        resultDigest,
        outcomeKind:
          parsedOutcome.kind === "proposal"
            ? "case_maintenance_proposal"
            : parsedOutcome.kind === "no_change"
              ? "case_maintenance_no_change"
              : parsedOutcome.kind,
        observation: parsedObservation.data,
        reason,
      });
    if (
      !parsedPayload.success ||
      !resultPayloadMatchesAdmission(
        parsedPayload.data,
        admission,
        admissionEventDigest,
        profile,
      )
    ) {
      return null;
    }
    const caseMaintenanceDelta =
      parsedMaintenanceOutcome?.success &&
      parsedMaintenanceOutcome.data.kind === "proposal"
        ? deepFreeze(parsedMaintenanceOutcome.data.delta)
        : null;
    return {
      payload: parsedPayload.data,
      caseMaintenanceDelta,
    };
  } catch {
    return null;
  }
}

export function conversationRuntimeOutcomeMatchesFirstTerminal(
  rawOutcome: unknown,
  receipt: ConversationRuntimeAttemptAdmissionReceipt,
  profile: FrozenConversationRuntimeProviderProfile,
): boolean {
  if (receipt.firstTerminal === null) return false;
  const payload = buildProviderResultPayload(
    rawOutcome,
    receipt.admission,
    receipt.eventDigest,
    profile,
  );
  return (
    payload !== null &&
    isDeepStrictEqual(payload.payload, receipt.firstTerminal.payload)
  );
}

function buildRecoveryResultPayload(
  admission: ConversationRuntimeAttemptAdmissionPayload,
  admissionEventDigest: string,
): ConversationRuntimeAttemptResultPayload {
  const resultDigest = contentFreeCanonicalDigest(
    "emorapy.ecr_runtime_result.v1",
    {
      operationId: admission.operationId,
      graphId: admission.graphId,
      nodeId: admission.nodeId,
      attemptId: admission.attemptId,
      admissionEventDigest,
      reason: "recovery_without_result",
    },
  );
  return conversationRuntimeAttemptResultPayloadSchema.parse({
    schemaVersion: "ecr_runtime_result/1",
    source: "recovery",
    operationId: admission.operationId,
    graphId: admission.graphId,
    nodeId: admission.nodeId,
    attemptId: admission.attemptId,
    admissionEventDigest,
    resultDigest,
    reason: "recovery_without_result",
  });
}

function attemptMatchesTerminal(
  attempt: typeof providerExposureAttempts.$inferSelect,
  payload: ConversationRuntimeAttemptResultPayload,
  firstTerminal: ConversationRuntimeAttemptResultEvent,
  publicationBinding: ConversationRuntimePublicationBinding | null,
): boolean {
  const expected = nativeTerminalValues(payload);
  const published = attempt.publicationOutcome === "published";
  const publicationMatches = published
    ? payload.source === "provider" &&
      payload.outcomeKind === "reply" &&
      publicationBinding !== null &&
      publicationBinding.resultEventDigest === firstTerminal.eventDigest &&
      attempt.publishedAt instanceof Date &&
      publicationBinding.createdAt === attempt.publishedAt.toISOString()
    : attempt.publicationOutcome === "withheld" &&
      publicationBinding === null &&
      attempt.publishedAt === null;
  return (
    attempt.providerOutcome === expected.nativeState.providerOutcome &&
    attempt.validationOutcome === expected.nativeState.validationOutcome &&
    attempt.validationOutcomeCode === expected.validationOutcomeCode &&
    publicationMatches &&
    attempt.failureClass === expected.failureClass &&
    attempt.providerRequestId === expected.providerRequestId &&
    attempt.providerHttpStatus === expected.providerHttpStatus &&
    attempt.providerTerminalAt !== null &&
    attempt.validatedAt !== null &&
    attempt.actualInputTokens === null &&
    attempt.actualOutputTokens === null &&
    attempt.actualNanoUsd === null
  );
}

function attemptMatchesInitialPosture(
  attempt: typeof providerExposureAttempts.$inferSelect,
): boolean {
  return (
    attempt.providerOutcome === "dispatched" &&
    attempt.validationOutcome === "pending" &&
    attempt.validationOutcomeCode === null &&
    attempt.publicationOutcome === "withheld" &&
    attempt.providerRequestId === null &&
    attempt.providerTerminalAt === null &&
    attempt.failureClass === null &&
    attempt.providerHttpStatus === null &&
    attempt.validatedAt === null &&
    attempt.publishedAt === null &&
    attempt.actualInputTokens === null &&
    attempt.actualOutputTokens === null &&
    attempt.actualNanoUsd === null
  );
}

function resultHistoryMatchesAdmission(
  attempt: typeof providerExposureAttempts.$inferSelect,
  events: readonly ConversationRuntimeAttemptResultEvent[],
  admission: ConversationRuntimeAttemptAdmissionPayload,
  admissionEventDigest: string,
  profile: FrozenConversationRuntimeProviderProfile,
  publicationBinding: ConversationRuntimePublicationBinding | null | undefined,
): Readonly<{
  nativeState: ConversationRuntimeNativeAttemptState;
  firstTerminal: ConversationRuntimeFirstTerminal | null;
  publicationBinding: ConversationRuntimePublicationBinding | null;
}> | null {
  if (publicationBinding === undefined) return null;
  for (const event of events) {
    if (
      !resultPayloadMatchesAdmission(
        event.payload,
        admission,
        admissionEventDigest,
        profile,
      ) ||
      (event.sequence >= 2 && event.payload.source !== "provider")
    ) {
      return null;
    }
  }

  const nativeState = nativeStateFromAttempt(attempt);
  if (nativeState === null) return null;
  if (events.length === 0) {
    return attemptMatchesInitialPosture(attempt) && publicationBinding === null
      ? { nativeState, firstTerminal: null, publicationBinding: null }
      : null;
  }

  const firstEvent = events[0];
  if (
    !firstEvent ||
    firstEvent.sequence !== 1 ||
    !attemptMatchesTerminal(
      attempt,
      firstEvent.payload,
      firstEvent,
      publicationBinding,
    )
  ) {
    return null;
  }
  return {
    nativeState,
    firstTerminal: firstTerminalFromEvents(events),
    publicationBinding,
  };
}

function isExactRegistration(
  registration: ConversationRuntimeRegistrationReceipt,
  node: ConversationRuntimeNodeRegistrationReceipt,
  input: BeginSerializable,
  binding: ConversationRuntimeRequestBinding,
): boolean {
  const expectedRequestKind: ConversationRuntimeRequestKind =
    node.purpose === "compaction"
      ? "summary"
      : node.purpose === "case_maintenance"
        ? "case_maintenance"
        : "conversation";
  return (
    node.nodeId === input.nodeId &&
    node.snapshotId === input.snapshotId &&
    expectedRequestKind === input.requestKind &&
    registration.authorization.revision ===
      input.expectedAuthorizationRevision &&
    node.profile.digest === input.profile.digest &&
    isDeepStrictEqual(node.profile, input.profile) &&
    isDeepStrictEqual(node.binding, binding) &&
    isDeepStrictEqual(node.worstCase, input.costEvidence.worstCase) &&
    isDeepStrictEqual(
      input.costEvidence.costPolicyRef,
      input.profile.profile.costPolicyRef,
    ) &&
    input.costEvidence.countEvidence.requestDigest === binding.requestDigest &&
    input.costEvidence.countEvidence.projectionDigest ===
      binding.projectionDigest &&
    input.costEvidence.countEvidence.inputTokens <= node.worstCase.inputTokens
  );
}

function registrationFromLookup(lookup: RegistrationLookup):
  | Readonly<{
      status: "found";
      receipt: ConversationRuntimeRegistrationReceipt;
    }>
  | AbortAttemptTransaction {
  if (lookup.status === "found") return lookup;
  if (lookup.status === "not_found")
    return new AbortAttemptTransaction({ status: "not_found" });
  if (lookup.status === "foreign_lane")
    return new AbortAttemptTransaction({ status: "conflict" });
  return new AbortAttemptTransaction({ status: "unavailable" });
}

async function readAdmissionEvent(
  transaction: Transaction,
  fixtureNamespace: string,
  attemptId: string,
): Promise<Readonly<{
  payload: ConversationRuntimeAttemptAdmissionPayload;
  eventDigest: string;
}> | null> {
  const [row] = await transaction
    .select()
    .from(providerRuntimeAttemptEvents)
    .where(
      and(
        eq(providerRuntimeAttemptEvents.fixtureNamespace, fixtureNamespace),
        eq(providerRuntimeAttemptEvents.attemptId, attemptId),
        eq(providerRuntimeAttemptEvents.sequence, 0),
        eq(providerRuntimeAttemptEvents.kind, "admission"),
      ),
    )
    .limit(1);
  if (!row) return null;
  const parsedPayload =
    conversationRuntimeAttemptAdmissionPayloadSchema.safeParse(row.payload);
  if (!parsedPayload.success) return null;
  const parsedEvent = conversationRuntimeAttemptAdmissionEventSchema.safeParse({
    fixtureNamespace: row.fixtureNamespace,
    attemptId: row.attemptId,
    sequence: row.sequence,
    kind: row.kind,
    payload: parsedPayload.data,
    eventDigest: row.eventDigest,
  });
  if (
    !parsedEvent.success ||
    eventDigest(parsedPayload.data) !== row.eventDigest
  ) {
    return null;
  }
  return { payload: parsedPayload.data, eventDigest: row.eventDigest };
}

async function findExistingAttempt(
  transaction: Transaction,
  fixtureNamespace: string,
  graphId: string,
  nodeId: string,
  options?: Readonly<{ readOnlySnapshot?: true }>,
) {
  const attemptQuery = transaction
    .select()
    .from(providerExposureAttempts)
    .where(
      and(
        eq(providerExposureAttempts.fixtureNamespace, fixtureNamespace),
        eq(providerExposureAttempts.graphId, graphId),
        eq(providerExposureAttempts.nodeId, nodeId),
      ),
    )
    .limit(1);
  const [attempt] = options?.readOnlySnapshot
    ? await attemptQuery
    : await attemptQuery.for("update");
  return attempt ?? null;
}

function admissionMatchesRegistration(
  payload: ConversationRuntimeAttemptAdmissionPayload,
  registration: ConversationRuntimeRegistrationReceipt,
  node: ConversationRuntimeNodeRegistrationReceipt,
): boolean {
  const costEvidence: ConversationRuntimeCostEvidence = {
    countEvidence: payload.countEvidence,
    costPolicyRef: payload.costPolicyRef,
    worstCase: node.worstCase,
  };
  return (
    (payload.schemaVersion === "ecr_runtime_admission/1"
      ? node.ordinal === 1 && payload.ordinal === 1
      : node.ordinal >= 2 && payload.ordinal === node.ordinal) &&
    payload.operationId === registration.operationId &&
    payload.graphId === registration.graphId &&
    payload.nodeId === node.nodeId &&
    payload.registrationDigest === registration.registrationDigest &&
    payload.snapshotId === node.snapshotId &&
    payload.ordinal === node.ordinal &&
    payload.purpose === node.purpose &&
    payload.profileDigest === node.profile.digest &&
    payload.requestDigest === node.binding.requestDigest &&
    payload.projectionDigest === node.binding.projectionDigest &&
    payload.authorizationRevision === registration.authorization.revision &&
    payload.authorityProof.operationId === registration.operationId &&
    payload.authorityProof.scopeKeyDigest === registration.scopeKeyDigest &&
    payload.authorityProof.snapshotId === node.snapshotId &&
    payload.authorityProof.requestDigest === node.binding.requestDigest &&
    payload.attemptId !== payload.clientRequestId &&
    payload.countEvidence.requestDigest === node.binding.requestDigest &&
    payload.countEvidence.projectionDigest === node.binding.projectionDigest &&
    payload.countEvidence.inputTokens <= node.worstCase.inputTokens &&
    isDeepStrictEqual(
      payload.costPolicyRef,
      node.profile.profile.costPolicyRef,
    ) &&
    payload.costBoundDigest === costBoundDigest(costEvidence)
  );
}

type ConversationRuntimeAttemptReadFailure = Readonly<{
  status: "invalid_input" | "not_found" | "unavailable";
}>;

type ConversationRuntimeAttemptReadSnapshot =
  | Readonly<{
      status: "found";
      receipt: ConversationRuntimeAttemptAdmissionReceipt;
      nativeState: ConversationRuntimeNativeAttemptState;
      resultEvents: readonly StoredConversationRuntimeAttemptResultEventRecord[];
      rateSelectionBasis: Readonly<{
        dispatchedAt: Date | null;
        projectKeyDigest: string;
        modelProfileRevision: string;
      }>;
    }>
  | ConversationRuntimeAttemptReadFailure;

async function readConversationRuntimeAttemptSnapshotUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
  options?: Readonly<{ readOnlySnapshot?: true }>,
): Promise<ConversationRuntimeAttemptReadSnapshot> {
  let parsed: ReturnType<typeof readUsingInputSchema.safeParse>;
  try {
    parsed = readUsingInputSchema.safeParse(structuredClone(untrustedInput));
  } catch {
    return { status: "invalid_input" };
  }
  if (!parsed.success) return { status: "invalid_input" };

  try {
    const lookup = await loadRegistrationUsing(
      transaction,
      parsed.data.fixtureNamespace,
      parsed.data.operationId,
      options,
    );
    if (lookup.status === "not_found") return { status: "not_found" };
    if (lookup.status !== "found") return { status: "unavailable" };
    const registration = lookup.receipt;
    const nodeLookup = await loadConversationRuntimeNodeUsing(
      transaction,
      parsed.data.fixtureNamespace,
      registration,
      parsed.data.nodeId,
    );
    if (nodeLookup.status !== "found") {
      return {
        status: nodeLookup.status === "not_found" ? "not_found" : "unavailable",
      };
    }
    const node = nodeLookup.node;
    const attempt = await findExistingAttempt(
      transaction,
      parsed.data.fixtureNamespace,
      registration.graphId,
      parsed.data.nodeId,
      options,
    );
    if (!attempt) return { status: "not_found" };
    const event = await readAdmissionEvent(
      transaction,
      parsed.data.fixtureNamespace,
      attempt.attemptId,
    );
    if (
      event === null ||
      event.payload.attemptId !== attempt.attemptId ||
      event.payload.clientRequestId !== attempt.clientRequestId ||
      event.payload.profileDigest !== attempt.providerExecutionProfileDigest ||
      event.payload.availability.gateId !== attempt.availabilityGateId ||
      event.payload.availability.revision !== attempt.availabilityRevision ||
      event.payload.semantic.breakerId !== attempt.semanticBreakerId ||
      event.payload.semantic.revision !== attempt.semanticBreakerRevision ||
      !admissionMatchesRegistration(event.payload, registration, node)
    ) {
      return { status: "unavailable" };
    }
    const resultEventRecords = await readResultEventRecords(
      transaction,
      parsed.data.fixtureNamespace,
      attempt.attemptId,
    );
    if (resultEventRecords === null) return { status: "unavailable" };
    const publicationBinding = await readPublicationBinding(
      transaction,
      parsed.data.fixtureNamespace,
      attempt.attemptId,
    );
    const history = resultHistoryMatchesAdmission(
      attempt,
      resultEventRecords.map(({ event }) => event),
      event.payload,
      event.eventDigest,
      node.profile,
      publicationBinding,
    );
    if (history === null) return { status: "unavailable" };
    const receipt = makeReceipt(
      event.payload,
      event.eventDigest,
      history.nativeState,
      history.firstTerminal,
      history.publicationBinding,
    );
    return {
      status: "found",
      receipt,
      nativeState: receipt.nativeState,
      resultEvents: resultEventRecords,
      rateSelectionBasis: {
        dispatchedAt:
          attempt.dispatchedAt instanceof Date ? attempt.dispatchedAt : null,
        projectKeyDigest: node.profile.profile.projectKeyDigest,
        modelProfileRevision: node.profile.profile.modelProfile.revision,
      },
    };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readConversationRuntimeAttemptUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
): Promise<
  | Readonly<{
      status: "found";
      receipt: ConversationRuntimeAttemptAdmissionReceipt;
      nativeState: ConversationRuntimeNativeAttemptState;
    }>
  | ConversationRuntimeAttemptReadFailure
> {
  const result = await readConversationRuntimeAttemptSnapshotUsing(
    transaction,
    untrustedInput,
  );
  if (result.status !== "found") return result;
  return {
    status: "found",
    receipt: result.receipt,
    nativeState: result.nativeState,
  };
}

export async function hasConversationRuntimePhysicalAttemptUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{ fixtureNamespace: string; operationId: string }>,
): Promise<boolean> {
  const attempts = await transaction
    .select({ attemptId: providerExposureAttempts.attemptId })
    .from(providerExposureAttempts)
    .innerJoin(
      providerOperationGraphs,
      and(
        eq(
          providerOperationGraphs.fixtureNamespace,
          providerExposureAttempts.fixtureNamespace,
        ),
        eq(providerOperationGraphs.graphId, providerExposureAttempts.graphId),
      ),
    )
    .where(
      and(
        eq(providerOperationGraphs.fixtureNamespace, input.fixtureNamespace),
        eq(providerOperationGraphs.operationId, input.operationId),
      ),
    )
    .limit(1);
  return attempts.length > 0;
}

type ConversationRuntimeAttemptWithEventsReadResult =
  | Readonly<{
      status: "found";
      receipt: ConversationRuntimeAttemptAdmissionReceipt;
      nativeState: ConversationRuntimeNativeAttemptState;
      resultEvents: readonly ConversationRuntimeAttemptResultEventRecord[];
      rateSelectionBasis: Readonly<{
        dispatchedAt: string;
        projectKeyDigest: string;
        modelProfileRevision: string;
      }>;
    }>
  | ConversationRuntimeAttemptReadFailure;

async function readConversationRuntimeAttemptWithEventsSnapshotUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
  options?: Readonly<{ readOnlySnapshot?: true }>,
): Promise<ConversationRuntimeAttemptWithEventsReadResult> {
  const result = await readConversationRuntimeAttemptSnapshotUsing(
    transaction,
    untrustedInput,
    options,
  );
  if (result.status !== "found") return result;
  if (
    !(result.rateSelectionBasis.dispatchedAt instanceof Date) ||
    !Number.isFinite(result.rateSelectionBasis.dispatchedAt.getTime())
  ) {
    return { status: "unavailable" };
  }
  const resultEvents: ConversationRuntimeAttemptResultEventRecord[] = [];
  for (const record of result.resultEvents) {
    if (
      record.createdAt === null ||
      !Number.isFinite(record.createdAt.getTime())
    ) {
      return { status: "unavailable" };
    }
    // PostgreSQL's JS Date mapping preserves milliseconds, not sub-millisecond
    // timestamp digits; expose the same precision used by existing native reads.
    resultEvents.push({
      event: record.event,
      createdAt: record.createdAt.toISOString(),
    });
  }
  return {
    status: "found",
    receipt: result.receipt,
    nativeState: result.nativeState,
    resultEvents,
    rateSelectionBasis: {
      dispatchedAt: result.rateSelectionBasis.dispatchedAt.toISOString(),
      projectKeyDigest: result.rateSelectionBasis.projectKeyDigest,
      modelProfileRevision: result.rateSelectionBasis.modelProfileRevision,
    },
  };
}

async function hasTransactionModeUsing(
  transaction: ConversationRuntimeTransaction,
  expected: Readonly<{
    isolationLevel: string;
    readOnly: string;
  }>,
): Promise<boolean> {
  try {
    const transactionState = await transaction.execute<{
      transaction_isolation: string;
      transaction_read_only: string;
    }>(sql`
      select current_setting('transaction_isolation') as transaction_isolation,
             current_setting('transaction_read_only') as transaction_read_only
    `);
    const state = transactionState.rows[0];
    return (
      state?.transaction_isolation === expected.isolationLevel &&
      state.transaction_read_only === expected.readOnly
    );
  } catch {
    return false;
  }
}

async function isRepeatableReadOnlySnapshotUsing(
  transaction: ConversationRuntimeTransaction,
): Promise<boolean> {
  return hasTransactionModeUsing(transaction, {
    isolationLevel: "repeatable read",
    readOnly: "on",
  });
}

export async function isReadCommittedReadWriteTransactionUsing(
  transaction: ConversationRuntimeTransaction,
): Promise<boolean> {
  return hasTransactionModeUsing(transaction, {
    isolationLevel: "read committed",
    readOnly: "off",
  });
}

export async function readConversationRuntimeAttemptWithEventsUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
): Promise<ConversationRuntimeAttemptWithEventsReadResult> {
  return readConversationRuntimeAttemptWithEventsSnapshotUsing(
    transaction,
    untrustedInput,
  );
}

export async function readConversationRuntimeAttemptWithEventsInSnapshotUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
): Promise<ConversationRuntimeAttemptWithEventsReadResult> {
  if (!(await isRepeatableReadOnlySnapshotUsing(transaction))) {
    return { status: "unavailable" };
  }
  try {
    return await readConversationRuntimeAttemptWithEventsSnapshotUsing(
      transaction,
      untrustedInput,
      { readOnlySnapshot: true },
    );
  } catch {
    return { status: "unavailable" };
  }
}

export async function readConversationRuntimeAttemptWithEventsForUpdateUsing(
  transaction: ConversationRuntimeTransaction,
  untrustedInput: unknown,
): Promise<ConversationRuntimeAttemptWithEventsReadResult> {
  if (!(await isReadCommittedReadWriteTransactionUsing(transaction))) {
    return { status: "unavailable" };
  }
  try {
    return await readConversationRuntimeAttemptWithEventsSnapshotUsing(
      transaction,
      untrustedInput,
    );
  } catch {
    return { status: "unavailable" };
  }
}

export type ConversationRuntimeOperationAttemptManifestInput = Readonly<{
  fixtureNamespace: string;
  operationId: string;
}>;

export type ConversationRuntimeOperationAttemptManifestResult =
  | Readonly<{
      status: "found";
      operationId: string;
      graphId: string;
      attempts: readonly Readonly<{
        ordinal: number;
        nodeId: string;
        attemptId: string;
      }>[];
    }>
  | ConversationRuntimeAttemptReadFailure;

async function readConversationRuntimeOperationAttemptManifestUsing(
  transaction: ConversationRuntimeTransaction,
  input: ConversationRuntimeOperationAttemptManifestInput,
  options?: Readonly<{ readOnlySnapshot?: true }>,
): Promise<ConversationRuntimeOperationAttemptManifestResult> {
  try {
    const registrationLookup = await loadRegistrationUsing(
      transaction,
      input.fixtureNamespace,
      input.operationId,
      options,
    );
    if (registrationLookup.status === "not_found") {
      return { status: "not_found" };
    }
    if (registrationLookup.status !== "found") {
      return { status: "unavailable" };
    }

    const registration = registrationLookup.receipt;
    const physicalAttempts = await transaction
      .select({
        attemptId: providerExposureAttempts.attemptId,
        nodeId: providerExposureAttempts.nodeId,
        ordinal: providerRuntimeNodeBindings.ordinal,
      })
      .from(providerExposureAttempts)
      .leftJoin(
        providerRuntimeNodeBindings,
        and(
          eq(
            providerRuntimeNodeBindings.fixtureNamespace,
            providerExposureAttempts.fixtureNamespace,
          ),
          eq(
            providerRuntimeNodeBindings.graphId,
            providerExposureAttempts.graphId,
          ),
          eq(
            providerRuntimeNodeBindings.nodeId,
            providerExposureAttempts.nodeId,
          ),
        ),
      )
      .where(
        and(
          eq(providerExposureAttempts.fixtureNamespace, input.fixtureNamespace),
          eq(providerExposureAttempts.graphId, registration.graphId),
        ),
      )
      .orderBy(asc(providerRuntimeNodeBindings.ordinal));

    const maxProviderAttempts = registration.runPolicy.maxProviderAttempts;
    if (physicalAttempts.length > maxProviderAttempts) {
      return { status: "unavailable" };
    }

    const attempts: Array<{
      ordinal: number;
      nodeId: string;
      attemptId: string;
    }> = [];
    for (const [index, attempt] of physicalAttempts.entries()) {
      const expectedOrdinal = index + 1;
      if (attempt.ordinal !== expectedOrdinal) {
        return { status: "unavailable" };
      }
      attempts.push({
        ordinal: attempt.ordinal,
        nodeId: attempt.nodeId,
        attemptId: attempt.attemptId,
      });
    }

    return {
      status: "found",
      operationId: registration.operationId,
      graphId: registration.graphId,
      attempts,
    };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readConversationRuntimeOperationAttemptManifestInSnapshotUsing(
  transaction: ConversationRuntimeTransaction,
  input: ConversationRuntimeOperationAttemptManifestInput,
): Promise<ConversationRuntimeOperationAttemptManifestResult> {
  if (!(await isRepeatableReadOnlySnapshotUsing(transaction))) {
    return { status: "unavailable" };
  }
  return readConversationRuntimeOperationAttemptManifestUsing(
    transaction,
    input,
    { readOnlySnapshot: true },
  );
}

export async function readConversationRuntimeOperationAttemptManifestForUpdateUsing(
  transaction: ConversationRuntimeTransaction,
  input: ConversationRuntimeOperationAttemptManifestInput,
): Promise<ConversationRuntimeOperationAttemptManifestResult> {
  if (!(await isReadCommittedReadWriteTransactionUsing(transaction))) {
    return { status: "unavailable" };
  }
  return readConversationRuntimeOperationAttemptManifestUsing(
    transaction,
    input,
  );
}

export function createConversationRuntimeAttemptService(
  options: ServiceOptions,
) {
  const createId = options.createId ?? randomUUID;

  async function registerProfileGate(input: unknown) {
    let profile: FrozenConversationRuntimeProviderProfile;
    let decision: z.infer<typeof decisionSchema>;
    try {
      if (!isRecord(input) || !hasOnlyKeys(input, ["profile", "decision"])) {
        return { status: "invalid_input" as const };
      }
      const parsedProfile =
        frozenConversationRuntimeProviderProfileSchema.parse(
          structuredClone(input.profile),
        );
      profile = freezeConversationRuntimeProviderProfile(parsedProfile.profile);
      decision = decisionSchema.parse(structuredClone(input.decision));
      if (profile.digest !== parsedProfile.digest) {
        return { status: "invalid_input" as const };
      }
    } catch {
      return { status: "invalid_input" as const };
    }

    let breakerId: string;
    try {
      breakerId = createId();
    } catch {
      return { status: "unavailable" as const };
    }
    if (!uuidSchema.safeParse(breakerId).success) {
      return { status: "unavailable" as const };
    }

    const mappingDigest = conversationRuntimeModelMappingDigest(profile);
    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL SERIALIZABLE`,
        );
        const existingRows = await transaction
          .select()
          .from(providerSemanticBreakers)
          .where(
            and(
              eq(
                providerSemanticBreakers.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerSemanticBreakers.credentialProfileKey,
                profile.profile.credentialProfileKey,
              ),
              eq(
                providerSemanticBreakers.projectKeyDigest,
                profile.profile.projectKeyDigest,
              ),
              eq(providerSemanticBreakers.endpointClass, "responses"),
              eq(providerSemanticBreakers.configFamilyKey, profile.digest),
            ),
          )
          .limit(2)
          .for("update");
        if (existingRows.length > 0) {
          if (existingRows.length !== 1) {
            return { status: "conflict" as const };
          }
          const existing = existingRows[0];
          if (!existing) return { status: "unavailable" as const };
          if (
            existing.fixtureNamespace !== options.fixtureNamespace ||
            existing.credentialProfileKey !==
              profile.profile.credentialProfileKey ||
            existing.projectKeyDigest !== profile.profile.projectKeyDigest ||
            existing.endpointClass !== "responses" ||
            existing.approvedModelMappingDigest !== mappingDigest ||
            existing.configFamilyKey !== profile.digest ||
            existing.providerExecutionProfileDigest !== profile.digest ||
            existing.breakerClass !== "base_transport" ||
            existing.qualificationEpochId !== null ||
            existing.publicQualificationId !== null ||
            existing.continuityProfileDigest !== null
          ) {
            return { status: "conflict" as const };
          }
          return {
            status: "existing" as const,
            breakerId: existing.breakerId,
            profileDigest: profile.digest,
            state: existing.state as "closed" | "open",
            revision: existing.revision,
          };
        }

        const [created] = await transaction
          .insert(providerSemanticBreakers)
          .values({
            breakerId,
            qualificationEpochId: null,
            publicQualificationId: null,
            credentialProfileKey: profile.profile.credentialProfileKey,
            projectKeyDigest: profile.profile.projectKeyDigest,
            endpointClass: "responses",
            approvedModelMappingDigest: mappingDigest,
            configFamilyKey: profile.digest,
            providerExecutionProfileDigest: profile.digest,
            breakerClass: "base_transport",
            continuityProfileDigest: null,
            state: "closed",
            revision: 1,
            reasonCode: decision.reasonCode,
            decisionDigest: decision.decisionDigest,
            fixtureNamespace: options.fixtureNamespace,
          })
          .returning();
        if (!created) return { status: "unavailable" as const };
        return {
          status: "registered" as const,
          breakerId: created.breakerId,
          profileDigest: profile.digest,
          state: "closed" as const,
          revision: 1,
        };
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function beginDispatch(rawInput: unknown) {
    const captured = captureBeginDispatch(rawInput);
    if (captured === null) return { status: "invalid_input" as const };
    const input = captured.serializable;

    let binding: ConversationRuntimeRequestBinding;
    try {
      binding = bindConversationRuntimeRequest({
        profile: input.profile,
        requestKind: input.requestKind,
        preview: input.preview as Parameters<
          typeof bindConversationRuntimeRequest
        >[0]["preview"],
        boundary: captured.boundary,
      });
    } catch {
      return { status: "invalid_input" as const };
    }

    const costEvidence = input.costEvidence as ConversationRuntimeCostEvidence;
    if (
      costEvidence.countEvidence.requestDigest !== binding.requestDigest ||
      costEvidence.countEvidence.projectionDigest !==
        binding.projectionDigest ||
      costEvidence.countEvidence.inputTokens >
        costEvidence.worstCase.inputTokens ||
      !isDeepStrictEqual(
        costEvidence.costPolicyRef,
        input.profile.profile.costPolicyRef,
      ) ||
      costEvidence.worstCase.outputTokens !== binding.maxOutputTokens
    ) {
      return { status: "invalid_input" as const };
    }

    let attemptId: string;
    let clientRequestId: string;
    let prepared: ConversationRuntimeAttemptBoundary;
    try {
      attemptId = createId();
      clientRequestId = createId();
      if (
        !uuidSchema.safeParse(attemptId).success ||
        !uuidSchema.safeParse(clientRequestId).success
      ) {
        return { status: "unavailable" as const };
      }
      prepared = createConversationRuntimeAttemptBoundary({
        boundary: captured.boundary,
        profile: input.profile,
        requestKind: input.requestKind,
        preview: input.preview as Parameters<
          typeof bindConversationRuntimeRequest
        >[0]["preview"],
        binding,
        attemptId,
        clientRequestId,
      });
    } catch {
      return { status: "invalid_input" as const };
    }

    let transactionResult:
      | Readonly<{
          status: "issued";
          receipt: ConversationRuntimeAttemptAdmissionReceipt;
        }>
      | Readonly<{
          status: "replayed";
          receipt: ConversationRuntimeAttemptAdmissionReceipt;
        }>;

    try {
      transactionResult = await options.database.transaction(
        async (transaction) => {
          await transaction.execute(
            sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`,
          );
          const lookup = await loadRegistrationUsing(
            transaction,
            options.fixtureNamespace,
            input.operationId,
          );
          const registration = registrationFromLookup(lookup);
          if (registration instanceof AbortAttemptTransaction)
            throw registration;
          const nodeLookup = await loadConversationRuntimeNodeUsing(
            transaction,
            options.fixtureNamespace,
            registration.receipt,
            input.nodeId,
          );
          if (nodeLookup.status !== "found") {
            abortTransaction(
              nodeLookup.status === "not_found" ? "not_found" : "unavailable",
            );
          }
          const node = nodeLookup.node;
          if (
            !isExactRegistration(registration.receipt, node, input, binding)
          ) {
            abortTransaction("conflict");
          }

          const currentAttempt = await findExistingAttempt(
            transaction,
            options.fixtureNamespace,
            registration.receipt.graphId,
            input.nodeId,
          );
          if (currentAttempt) {
            const existingEvent = await readAdmissionEvent(
              transaction,
              options.fixtureNamespace,
              currentAttempt.attemptId,
            );
            if (existingEvent === null) abortTransaction("unavailable");
            const payload = existingEvent.payload;
            if (
              !admissionMatchesRegistration(
                payload,
                registration.receipt,
                node,
              ) ||
              payload.attemptId !== currentAttempt.attemptId ||
              payload.clientRequestId !== currentAttempt.clientRequestId ||
              payload.profileDigest !==
                currentAttempt.providerExecutionProfileDigest ||
              payload.availability.gateId !==
                currentAttempt.availabilityGateId ||
              payload.availability.revision !==
                currentAttempt.availabilityRevision ||
              payload.semantic.breakerId !== currentAttempt.semanticBreakerId ||
              payload.semantic.revision !==
                currentAttempt.semanticBreakerRevision ||
              payload.availability.gateId !== input.availability.gateId ||
              payload.semantic.breakerId !== input.semantic.breakerId ||
              !isDeepStrictEqual(
                payload.countEvidence,
                costEvidence.countEvidence,
              ) ||
              !isDeepStrictEqual(
                payload.costPolicyRef,
                costEvidence.costPolicyRef,
              ) ||
              payload.costBoundDigest !== costBoundDigest(costEvidence)
            ) {
              abortTransaction("conflict");
            }
            const resultEvents = await readResultEvents(
              transaction,
              options.fixtureNamespace,
              currentAttempt.attemptId,
            );
            if (resultEvents === null) abortTransaction("unavailable");
            const publicationBinding = await readPublicationBinding(
              transaction,
              options.fixtureNamespace,
              currentAttempt.attemptId,
            );
            const history = resultHistoryMatchesAdmission(
              currentAttempt,
              resultEvents,
              payload,
              existingEvent.eventDigest,
              node.profile,
              publicationBinding,
            );
            if (history === null) abortTransaction("unavailable");
            return {
              status: "replayed" as const,
              receipt: makeReceipt(
                payload,
                existingEvent.eventDigest,
                history.nativeState,
                history.firstTerminal,
                history.publicationBinding,
              ),
            };
          }

          const identity: ConversationRuntimeAuthorizeIdentity = deepFreeze({
            operationId: registration.receipt.operationId,
            graphId: registration.receipt.graphId,
            nodeId: node.nodeId,
            scopeKeyDigest: registration.receipt.scopeKeyDigest,
            snapshotId: node.snapshotId,
            requestDigest: node.binding.requestDigest,
            profileDigest: node.profile.digest,
            expectedAuthorizationRevision: input.expectedAuthorizationRevision,
          });
          let callbackResult: unknown;
          try {
            callbackResult = await captured.authorizeWithin(
              transaction,
              identity,
            );
          } catch {
            abortTransaction("unavailable");
          }
          let callbackStatus: unknown;
          let rawProof: unknown;
          let rawModelBudgetReservation: unknown;
          try {
            if (!isRecord(callbackResult)) abortTransaction("unavailable");
            callbackStatus = callbackResult.status;
            rawProof = callbackResult.proof;
            rawModelBudgetReservation = callbackResult.modelBudgetReservation;
          } catch {
            abortTransaction("unavailable");
          }
          if (callbackStatus === "denied") abortTransaction("denied");
          if (callbackStatus === "unavailable") abortTransaction("unavailable");
          if (callbackStatus !== "authorized") abortTransaction("unavailable");
          const parsedProof =
            conversationRuntimeAuthorityProofSchema.safeParse(rawProof);
          if (!parsedProof.success) abortTransaction("unavailable");
          const proof = parsedProof.data;
          if (
            proof.operationId !== identity.operationId ||
            proof.scopeKeyDigest !== identity.scopeKeyDigest ||
            proof.snapshotId !== identity.snapshotId ||
            proof.requestDigest !== identity.requestDigest
          ) {
            abortTransaction("denied");
          }
          let modelBudgetReservationBinding: z.infer<
            typeof modelBudgetReservationBindingSchema
          > | null = null;
          if (rawModelBudgetReservation !== undefined) {
            const parsedModelBudgetReservation =
              modelBudgetReservationBindingSchema.safeParse(
                rawModelBudgetReservation,
              );
            if (!parsedModelBudgetReservation.success) {
              abortTransaction("denied");
            }
            const [budgetDecision] = await transaction
              .select({
                decisionId: runtimeModelBudgetDecisions.decisionId,
                operationId: runtimeModelBudgetDecisions.operationId,
                attemptNumber: runtimeModelBudgetDecisions.attemptNumber,
                scopeHash: runtimeModelBudgetDecisions.scopeHash,
                state: runtimeModelBudgetDecisions.state,
                reservedNanoUsd: runtimeModelBudgetDecisions.reservedNanoUsd,
              })
              .from(runtimeModelBudgetDecisions)
              .where(
                eq(
                  runtimeModelBudgetDecisions.decisionId,
                  parsedModelBudgetReservation.data.decisionId,
                ),
              )
              .limit(1)
              .for("update");
            if (
              !budgetDecision ||
              budgetDecision.operationId !== identity.operationId ||
              budgetDecision.attemptNumber !== node.ordinal ||
              budgetDecision.state !== "reserved" ||
              !digestSchema.safeParse(budgetDecision.scopeHash).success ||
              budgetDecision.reservedNanoUsd <= 0
            ) {
              abortTransaction("denied");
            }
            modelBudgetReservationBinding = parsedModelBudgetReservation.data;
          }
          const [callbackLease] = await transaction
            .select({
              current: sql<boolean>`clock_timestamp() < ${proof.leaseExpiresAt}::timestamptz`,
            })
            .from(providerOperationGraphs)
            .where(
              and(
                eq(
                  providerOperationGraphs.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerOperationGraphs.graphId,
                  registration.receipt.graphId,
                ),
              ),
            )
            .limit(1);
          if (!callbackLease?.current) abortTransaction("denied");

          const [graph] = await transaction
            .select()
            .from(providerOperationGraphs)
            .where(
              and(
                eq(
                  providerOperationGraphs.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerOperationGraphs.graphId,
                  registration.receipt.graphId,
                ),
              ),
            )
            .limit(1);
          const [fence] = await transaction
            .select()
            .from(providerOperationAuthorizationFences)
            .where(
              and(
                eq(
                  providerOperationAuthorizationFences.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerOperationAuthorizationFences.graphId,
                  registration.receipt.graphId,
                ),
              ),
            )
            .limit(1)
            .for("update");
          if (!graph || !fence) abortTransaction("unavailable");
          if (
            graph.authorizationState !== "authorized" ||
            graph.authorizationRevision !==
              input.expectedAuthorizationRevision ||
            fence.state !== "authorized" ||
            fence.revision !== input.expectedAuthorizationRevision
          ) {
            abortTransaction("denied");
          }

          const [availabilityGate] = await transaction
            .select()
            .from(providerAvailabilityGates)
            .where(
              and(
                eq(
                  providerAvailabilityGates.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerAvailabilityGates.gateId, input.availability.gateId),
              ),
            )
            .limit(1)
            .for("update");
          if (!availabilityGate) abortTransaction("denied");
          const [availabilityClock] = await transaction
            .select({
              ready: sql<boolean>`${providerAvailabilityGates.notBefore} is null or ${providerAvailabilityGates.notBefore} <= clock_timestamp()`,
            })
            .from(providerAvailabilityGates)
            .where(
              and(
                eq(
                  providerAvailabilityGates.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerAvailabilityGates.gateId, input.availability.gateId),
              ),
            )
            .limit(1);
          if (
            availabilityGate.state !== "available" ||
            availabilityGate.revision !== input.availability.revision ||
            availabilityGate.endpointClass !== "responses" ||
            availabilityGate.credentialProfileKey !==
              input.profile.profile.credentialProfileKey ||
            availabilityGate.projectKeyDigest !==
              input.profile.profile.projectKeyDigest ||
            availabilityClock?.ready !== true
          ) {
            abortTransaction("denied");
          }

          const [semanticBreaker] = await transaction
            .select()
            .from(providerSemanticBreakers)
            .where(
              and(
                eq(
                  providerSemanticBreakers.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerSemanticBreakers.breakerId,
                  input.semantic.breakerId,
                ),
              ),
            )
            .limit(1)
            .for("update");
          if (!semanticBreaker) abortTransaction("denied");
          if (
            semanticBreaker.state !== "closed" ||
            semanticBreaker.revision !== input.semantic.revision ||
            semanticBreaker.breakerClass !== "base_transport" ||
            semanticBreaker.endpointClass !== "responses" ||
            semanticBreaker.credentialProfileKey !==
              input.profile.profile.credentialProfileKey ||
            semanticBreaker.projectKeyDigest !==
              input.profile.profile.projectKeyDigest ||
            semanticBreaker.approvedModelMappingDigest !==
              conversationRuntimeModelMappingDigest(input.profile) ||
            semanticBreaker.providerExecutionProfileDigest !==
              input.profile.digest ||
            semanticBreaker.configFamilyKey !== input.profile.digest ||
            semanticBreaker.qualificationEpochId !== null ||
            semanticBreaker.publicQualificationId !== null ||
            semanticBreaker.continuityProfileDigest !== null
          ) {
            abortTransaction("denied");
          }

          const [reservation] = await transaction
            .select()
            .from(providerBudgetReservations)
            .where(
              and(
                eq(
                  providerBudgetReservations.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerBudgetReservations.graphId,
                  registration.receipt.graphId,
                ),
              ),
            )
            .limit(1)
            .for("update");
          if (!reservation) abortTransaction("unavailable");
          if (
            reservation.state !== "reserved" ||
            reservation.revision !== input.expectedBudgetRevision
          ) {
            abortTransaction("conflict");
          }

          const nodeWorstCase = node.worstCase;
          const committedInput =
            reservation.committedInputTokens + nodeWorstCase.inputTokens;
          const committedOutput =
            reservation.committedOutputTokens + nodeWorstCase.outputTokens;
          const committedNanoUsd =
            reservation.committedNanoUsd + nodeWorstCase.nanoUsd;
          const budgetRevisionAfter = reservation.revision + 1;
          if (
            !Number.isSafeInteger(committedInput) ||
            !Number.isSafeInteger(committedOutput) ||
            !Number.isSafeInteger(committedNanoUsd) ||
            !Number.isSafeInteger(budgetRevisionAfter)
          ) {
            abortTransaction("denied");
          }
          if (
            committedInput > reservation.reservedInputTokens ||
            committedOutput > reservation.reservedOutputTokens ||
            committedNanoUsd > reservation.reservedNanoUsd
          ) {
            abortTransaction("denied");
          }

          const [attemptCountRow] = await transaction
            .select({ value: count() })
            .from(providerExposureAttempts)
            .where(
              and(
                eq(
                  providerExposureAttempts.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerExposureAttempts.graphId,
                  registration.receipt.graphId,
                ),
              ),
            );
          if (
            (attemptCountRow?.value ?? 0) >=
            registration.receipt.runPolicy.maxProviderAttempts
          ) {
            abortTransaction("denied");
          }

          if (node.ordinal > 1) {
            const [tail] = await transaction
              .select({ nodeId: providerRuntimeNodeBindings.nodeId })
              .from(providerRuntimeNodeBindings)
              .where(
                and(
                  eq(
                    providerRuntimeNodeBindings.fixtureNamespace,
                    options.fixtureNamespace,
                  ),
                  eq(
                    providerRuntimeNodeBindings.graphId,
                    registration.receipt.graphId,
                  ),
                ),
              )
              .orderBy(desc(providerRuntimeNodeBindings.ordinal))
              .limit(1);
            const predecessorAttempt =
              await readConversationRuntimeAttemptUsing(transaction, {
                fixtureNamespace: options.fixtureNamespace,
                operationId: registration.receipt.operationId,
                nodeId: node.predecessorNodeId!,
              });
            const firstTerminal =
              predecessorAttempt.status === "found"
                ? predecessorAttempt.receipt.firstTerminal
                : null;
            const predecessorOutcome =
              firstTerminal?.payload.source === "provider"
                ? firstTerminal.payload.outcomeKind
                : null;
            const expectedOutcome =
              predecessorOutcome === "summary"
                ? "ecr_summary"
                : predecessorOutcome === "tool_continuation"
                  ? "ecr_tool_continuation"
                  : null;
            if (
              tail?.nodeId !== node.nodeId ||
              predecessorAttempt.status !== "found" ||
              firstTerminal === null ||
              firstTerminal.sequence !== 1 ||
              firstTerminal.kind !== "result" ||
              predecessorAttempt.nativeState.providerOutcome !==
                "runtime_known" ||
              predecessorAttempt.nativeState.validationOutcome !==
                "validated" ||
              predecessorAttempt.nativeState.publicationOutcome !==
                "withheld" ||
              expectedOutcome !== node.allowedPredecessorOutcome
            ) {
              abortTransaction("denied");
            }
          }

          const [existingAvailabilityBinding] = await transaction
            .select()
            .from(providerOperationAvailabilityBindings)
            .where(
              and(
                eq(
                  providerOperationAvailabilityBindings.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerOperationAvailabilityBindings.graphId,
                  registration.receipt.graphId,
                ),
                eq(providerOperationAvailabilityBindings.nodeId, input.nodeId),
              ),
            )
            .limit(1);
          if (existingAvailabilityBinding) {
            if (
              existingAvailabilityBinding.gateId !==
                input.availability.gateId ||
              existingAvailabilityBinding.observedRevision !==
                input.availability.revision
            ) {
              abortTransaction("conflict");
            }
          } else {
            await transaction
              .insert(providerOperationAvailabilityBindings)
              .values({
                fixtureNamespace: options.fixtureNamespace,
                graphId: registration.receipt.graphId,
                nodeId: input.nodeId,
                gateId: input.availability.gateId,
                observedRevision: input.availability.revision,
              });
          }

          const [existingSemanticBinding] = await transaction
            .select()
            .from(providerOperationSemanticBindings)
            .where(
              and(
                eq(
                  providerOperationSemanticBindings.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerOperationSemanticBindings.graphId,
                  registration.receipt.graphId,
                ),
                eq(providerOperationSemanticBindings.nodeId, input.nodeId),
              ),
            )
            .limit(1);
          if (existingSemanticBinding) {
            if (
              existingSemanticBinding.breakerId !== input.semantic.breakerId ||
              existingSemanticBinding.observedRevision !==
                input.semantic.revision ||
              existingSemanticBinding.providerExecutionProfileDigest !==
                input.profile.digest
            ) {
              abortTransaction("conflict");
            }
          } else {
            await transaction.insert(providerOperationSemanticBindings).values({
              fixtureNamespace: options.fixtureNamespace,
              graphId: registration.receipt.graphId,
              nodeId: input.nodeId,
              breakerId: input.semantic.breakerId,
              observedRevision: input.semantic.revision,
              providerExecutionProfileDigest: input.profile.digest,
            });
          }

          const [updatedReservation] = await transaction
            .update(providerBudgetReservations)
            .set({
              committedInputTokens: committedInput,
              committedOutputTokens: committedOutput,
              committedNanoUsd,
              revision: budgetRevisionAfter,
              updatedAt: sql`clock_timestamp()`,
            })
            .where(
              and(
                eq(
                  providerBudgetReservations.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerBudgetReservations.graphId,
                  registration.receipt.graphId,
                ),
                eq(
                  providerBudgetReservations.revision,
                  input.expectedBudgetRevision,
                ),
                eq(providerBudgetReservations.state, "reserved"),
              ),
            )
            .returning({ revision: providerBudgetReservations.revision });
          if (!updatedReservation) abortTransaction("conflict");

          const payload =
            conversationRuntimeAttemptAdmissionPayloadSchema.parse({
              schemaVersion:
                node.ordinal === 1
                  ? "ecr_runtime_admission/1"
                  : "ecr_runtime_admission/2",
              operationId: registration.receipt.operationId,
              graphId: registration.receipt.graphId,
              nodeId: node.nodeId,
              attemptId,
              clientRequestId,
              registrationDigest: registration.receipt.registrationDigest,
              snapshotId: node.snapshotId,
              ordinal: node.ordinal,
              purpose: node.purpose,
              profileDigest: node.profile.digest,
              requestDigest: node.binding.requestDigest,
              projectionDigest: node.binding.projectionDigest,
              authorizationRevision:
                registration.receipt.authorization.revision,
              budgetRevisionBefore: reservation.revision,
              budgetRevisionAfter,
              availability: {
                gateId: availabilityGate.gateId,
                revision: availabilityGate.revision,
              },
              semantic: {
                breakerId: semanticBreaker.breakerId,
                revision: semanticBreaker.revision,
              },
              authorityProof: proof,
              countEvidence: costEvidence.countEvidence,
              costPolicyRef: costEvidence.costPolicyRef,
              costBoundDigest: costBoundDigest(costEvidence),
            });
          const digest = eventDigest(payload);

          await transaction.insert(providerExposureAttempts).values({
            attemptId,
            qualificationEpochId: null,
            graphId: registration.receipt.graphId,
            nodeId: node.nodeId,
            clientRequestId,
            availabilityGateId: availabilityGate.gateId,
            availabilityRevision: availabilityGate.revision,
            semanticBreakerId: semanticBreaker.breakerId,
            semanticBreakerRevision: semanticBreaker.revision,
            providerExecutionProfileDigest: node.profile.digest,
            continuityBreakerId: null,
            continuityBreakerRevision: null,
            continuityProfileDigest: null,
            providerFilesLifecycleProfileDigest: null,
            providerBatchReconciliationProfileDigest: null,
            countReconciliationBreakerId: null,
            countReconciliationBreakerRevision: null,
            countedGenerationBundleDigest: null,
            providerRequestId: null,
            providerOutcome: "dispatched",
            validationOutcome: "pending",
            validationOutcomeCode: null,
            publicationOutcome: "withheld",
            failureClass: null,
            actualInputTokens: null,
            actualOutputTokens: null,
            actualNanoUsd: null,
            providerHttpStatus: null,
            retryAfterMs: null,
            rateLimitLimitRequests: null,
            rateLimitRemainingRequests: null,
            rateLimitLimitTokens: null,
            rateLimitRemainingTokens: null,
            rateLimitResetRequestsMs: null,
            rateLimitResetTokensMs: null,
            rateLimitLimitProjectTokens: null,
            rateLimitRemainingProjectTokens: null,
            rateLimitResetProjectTokensMs: null,
            providerTerminalAt: null,
            validatedAt: null,
            publishedAt: null,
            fixtureNamespace: options.fixtureNamespace,
          });

          await transaction.insert(providerRuntimeAttemptEvents).values({
            fixtureNamespace: options.fixtureNamespace,
            attemptId,
            sequence: 0,
            kind: "admission",
            payload,
            eventDigest: digest,
          });

          if (modelBudgetReservationBinding !== null) {
            await transaction.insert(runtimeModelBudgetAttemptBindings).values({
              attemptId,
              decisionId: modelBudgetReservationBinding.decisionId,
              spendScopeHash: modelBudgetReservationBinding.spendScopeHash,
            });
          }

          const [stillValid] = await transaction
            .select({
              deadlineCurrent: sql<boolean>`clock_timestamp() < ${registration.receipt.runPolicy.deadlineAt}::timestamptz`,
              leaseCurrent: sql<boolean>`clock_timestamp() < ${proof.leaseExpiresAt}::timestamptz`,
            })
            .from(providerOperationGraphs)
            .where(
              and(
                eq(
                  providerOperationGraphs.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(
                  providerOperationGraphs.graphId,
                  registration.receipt.graphId,
                ),
              ),
            )
            .limit(1);
          if (!stillValid?.deadlineCurrent || !stillValid.leaseCurrent) {
            abortTransaction("denied");
          }

          return {
            status: "issued" as const,
            receipt: makeReceipt(payload, digest),
          };
        },
      );
    } catch (error) {
      if (error instanceof AbortAttemptTransaction) return error.result;
      return { status: "unavailable" as const };
    }

    if (transactionResult.status === "replayed") {
      return {
        status: "replayed" as const,
        receipt: transactionResult.receipt,
        sendAuthorized: false as const,
      };
    }
    return {
      status: "issued" as const,
      receipt: transactionResult.receipt,
      sendAuthorized: true as const,
      boundary: prepared.boundary,
      readState: prepared.readState,
      finish: (rawOutcome: ConversationRuntimeProviderOutcome) => {
        const boundaryState = prepared.readState();
        prepared.seal();
        const builtResult = buildProviderResultPayload(
          rawOutcome,
          transactionResult.receipt.admission,
          transactionResult.receipt.eventDigest,
          input.profile,
        );
        if (builtResult === null) {
          return Promise.resolve({ status: "invalid_input" as const });
        }
        return recordResultEvent(
          {
            operationId: transactionResult.receipt.operationId,
            nodeId: transactionResult.receipt.nodeId,
            attemptId: transactionResult.receipt.attemptId,
            admissionEventDigest: transactionResult.receipt.eventDigest,
          },
          {
            source: "provider",
            payload: builtResult.payload,
            caseMaintenanceDelta: builtResult.caseMaintenanceDelta,
            rawBoundaryReturned:
              boundaryState.rawInvoked && boundaryState.state === "returned",
            ...(captured.applyCaseMaintenanceProposalWithin
              ? {
                  applyCaseMaintenanceProposalWithin:
                    captured.applyCaseMaintenanceProposalWithin,
                }
              : {}),
          },
        );
      },
    };
  }

  async function recordResultEvent(
    rawIdentity: unknown,
    proposal:
      | Readonly<{
          source: "provider";
          payload: ConversationRuntimeAttemptResultPayload;
          caseMaintenanceDelta: CaseDelta | null;
          rawBoundaryReturned: boolean;
          applyCaseMaintenanceProposalWithin?: NonNullable<
            ConversationRuntimeBeginDispatchInput["applyCaseMaintenanceProposalWithin"]
          >;
        }>
      | Readonly<{ source: "recovery" }>,
  ): Promise<ConversationRuntimeAttemptFinishResult> {
    let identity: Readonly<{
      operationId: string;
      nodeId: string;
      attemptId: string;
      admissionEventDigest: string;
    }>;
    try {
      const captured = structuredClone(rawIdentity);
      const parsed = z
        .object({
          operationId: uuidSchema,
          nodeId: uuidSchema,
          attemptId: uuidSchema,
          admissionEventDigest: digestSchema,
        })
        .strict()
        .safeParse(captured);
      if (!parsed.success) {
        return { status: "invalid_input" };
      }
      identity = parsed.data;
    } catch {
      return { status: "invalid_input" };
    }

    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`,
        );
        const lookup = await loadRegistrationUsing(
          transaction,
          options.fixtureNamespace,
          identity.operationId,
        );
        const registration = registrationFromLookup(lookup);
        if (registration instanceof AbortAttemptTransaction) {
          throw registration;
        }
        const nodeLookup = await loadConversationRuntimeNodeUsing(
          transaction,
          options.fixtureNamespace,
          registration.receipt,
          identity.nodeId,
        );
        if (nodeLookup.status !== "found") {
          abortTransaction(
            nodeLookup.status === "not_found" ? "not_found" : "unavailable",
          );
        }
        const node = nodeLookup.node;
        const attempt = await findExistingAttempt(
          transaction,
          options.fixtureNamespace,
          registration.receipt.graphId,
          identity.nodeId,
        );
        if (!attempt) abortTransaction("not_found");
        if (attempt.attemptId !== identity.attemptId) {
          abortTransaction("conflict");
        }

        const admissionEvent = await readAdmissionEvent(
          transaction,
          options.fixtureNamespace,
          attempt.attemptId,
        );
        if (
          admissionEvent === null ||
          admissionEvent.eventDigest !== identity.admissionEventDigest ||
          admissionEvent.payload.attemptId !== attempt.attemptId ||
          admissionEvent.payload.clientRequestId !== attempt.clientRequestId ||
          !admissionMatchesRegistration(
            admissionEvent.payload,
            registration.receipt,
            node,
          )
        ) {
          abortTransaction("conflict");
        }

        const payload =
          proposal.source === "provider"
            ? proposal.payload
            : buildRecoveryResultPayload(
                admissionEvent.payload,
                admissionEvent.eventDigest,
              );
        if (
          !conversationRuntimeAttemptResultPayloadSchema.safeParse(payload)
            .success ||
          !resultPayloadMatchesAdmission(
            payload,
            admissionEvent.payload,
            admissionEvent.eventDigest,
            node.profile,
          )
        ) {
          abortTransaction("invalid_input");
        }

        const existingEvents = await readResultEvents(
          transaction,
          options.fixtureNamespace,
          attempt.attemptId,
        );
        if (existingEvents === null) abortTransaction("unavailable");
        const publicationBinding = await readPublicationBinding(
          transaction,
          options.fixtureNamespace,
          attempt.attemptId,
        );
        const existingHistory = resultHistoryMatchesAdmission(
          attempt,
          existingEvents,
          admissionEvent.payload,
          admissionEvent.eventDigest,
          node.profile,
          publicationBinding,
        );
        if (existingHistory === null) abortTransaction("unavailable");

        const proposedDigest = runtimeResultEventDigest(payload);
        const duplicate = existingEvents.find(
          (event) => event.eventDigest === proposedDigest,
        );
        if (duplicate) {
          return conversationRuntimeAttemptFinishResultSchema.parse({
            status: "replayed",
            disposition:
              duplicate.sequence === 1 ? "first_terminal" : "late_observation",
            receipt: makeReceipt(
              admissionEvent.payload,
              admissionEvent.eventDigest,
              existingHistory.nativeState,
              existingHistory.firstTerminal,
              existingHistory.publicationBinding,
            ),
            event: {
              sequence: duplicate.sequence,
              kind: duplicate.kind,
              eventDigest: duplicate.eventDigest,
              payload: duplicate.payload,
            },
          });
        }

        if (
          proposal.source === "recovery" &&
          existingHistory.firstTerminal !== null
        ) {
          const first = existingEvents[0];
          if (!first) abortTransaction("unavailable");
          return conversationRuntimeAttemptFinishResultSchema.parse({
            status: "replayed",
            disposition: "first_terminal",
            receipt: makeReceipt(
              admissionEvent.payload,
              admissionEvent.eventDigest,
              existingHistory.nativeState,
              existingHistory.firstTerminal,
              existingHistory.publicationBinding,
            ),
            event: {
              sequence: first.sequence,
              kind: first.kind,
              eventDigest: first.eventDigest,
              payload: first.payload,
            },
          });
        }

        const isFirstTerminal = existingHistory.firstTerminal === null;
        const previousSequence = existingEvents.at(-1)?.sequence ?? 0;
        const sequence = previousSequence + 1;
        if (!Number.isSafeInteger(sequence) || sequence < 1) {
          abortTransaction("unavailable");
        }
        const kind = isFirstTerminal ? "result" : "observation";
        const event = conversationRuntimeAttemptResultEventSchema.parse({
          fixtureNamespace: options.fixtureNamespace,
          attemptId: attempt.attemptId,
          sequence,
          kind,
          payload,
          eventDigest: proposedDigest,
        });

        await transaction.insert(providerRuntimeAttemptEvents).values({
          fixtureNamespace: options.fixtureNamespace,
          attemptId: attempt.attemptId,
          sequence,
          kind,
          payload,
          eventDigest: proposedDigest,
        });

        let finalAttempt = attempt;
        if (isFirstTerminal) {
          if (!attemptMatchesInitialPosture(attempt)) {
            abortTransaction("conflict");
          }
          const nativeValues = nativeTerminalValues(payload);
          const [updated] = await transaction
            .update(providerExposureAttempts)
            .set({
              providerOutcome: nativeValues.nativeState.providerOutcome,
              validationOutcome: nativeValues.nativeState.validationOutcome,
              validationOutcomeCode: nativeValues.validationOutcomeCode,
              publicationOutcome: "withheld",
              failureClass: nativeValues.failureClass,
              providerRequestId: nativeValues.providerRequestId,
              providerHttpStatus: nativeValues.providerHttpStatus,
              actualInputTokens: null,
              actualOutputTokens: null,
              actualNanoUsd: null,
              providerTerminalAt: sql`clock_timestamp()`,
              validatedAt: sql`clock_timestamp()`,
            })
            .where(
              and(
                eq(
                  providerExposureAttempts.fixtureNamespace,
                  options.fixtureNamespace,
                ),
                eq(providerExposureAttempts.attemptId, attempt.attemptId),
                eq(providerExposureAttempts.providerOutcome, "dispatched"),
              ),
            )
            .returning();
          if (!updated) abortTransaction("conflict");
          finalAttempt = updated;
        }

        const allEvents = [...existingEvents, event];
        const finalHistory = resultHistoryMatchesAdmission(
          finalAttempt,
          allEvents,
          admissionEvent.payload,
          admissionEvent.eventDigest,
          node.profile,
          publicationBinding,
        );
        if (finalHistory === null) abortTransaction("unavailable");
        if (
          proposal.source === "provider" &&
          proposal.payload.source === "provider" &&
          isFirstTerminal &&
          proposal.rawBoundaryReturned &&
          proposal.payload.outcomeKind === "case_maintenance_proposal" &&
          proposal.caseMaintenanceDelta !== null &&
          proposal.applyCaseMaintenanceProposalWithin !== undefined &&
          admissionEvent.payload.purpose === "case_maintenance" &&
          proposal.caseMaintenanceDelta.scopeDigest ===
            admissionEvent.payload.authorityProof.authorityDigest
        ) {
          await proposal.applyCaseMaintenanceProposalWithin(transaction, {
            delta: proposal.caseMaintenanceDelta,
            operationId: proposal.payload.operationId,
            attemptId: proposal.payload.attemptId,
            resultDigest: proposal.payload.resultDigest,
          });
        }
        return conversationRuntimeAttemptFinishResultSchema.parse({
          status: "recorded",
          disposition: isFirstTerminal ? "first_terminal" : "late_observation",
          receipt: makeReceipt(
            admissionEvent.payload,
            admissionEvent.eventDigest,
            finalHistory.nativeState,
            finalHistory.firstTerminal,
            finalHistory.publicationBinding,
          ),
          event: {
            sequence: event.sequence,
            kind: event.kind,
            eventDigest: event.eventDigest,
            payload: event.payload,
          },
        });
      });
    } catch (error) {
      if (error instanceof AbortAttemptTransaction) {
        const { status } = error.result;
        if (status === "denied") return { status: "unavailable" };
        if (
          status === "invalid_input" ||
          status === "not_found" ||
          status === "conflict" ||
          status === "unavailable"
        ) {
          return { status };
        }
      }
      return { status: "unavailable" };
    }
  }

  async function read(input: unknown) {
    let operationId: unknown;
    let nodeId: unknown;
    try {
      if (!isRecord(input) || !hasOnlyKeys(input, ["operationId", "nodeId"])) {
        return { status: "invalid_input" as const };
      }
      operationId = input.operationId;
      nodeId = input.nodeId;
    } catch {
      return { status: "invalid_input" as const };
    }
    const parsedOperationId = uuidSchema.safeParse(operationId);
    const parsedNodeId = uuidSchema.safeParse(nodeId);
    if (!parsedOperationId.success || !parsedNodeId.success) {
      return { status: "invalid_input" as const };
    }
    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
        );
        return readConversationRuntimeAttemptUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: parsedOperationId.data,
          nodeId: parsedNodeId.data,
        });
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function readLatest(input: unknown) {
    let operationId: unknown;
    try {
      if (!isRecord(input) || !hasOnlyKeys(input, ["operationId"])) {
        return { status: "invalid_input" as const };
      }
      operationId = input.operationId;
    } catch {
      return { status: "invalid_input" as const };
    }
    const parsedOperationId = uuidSchema.safeParse(operationId);
    if (!parsedOperationId.success) {
      return { status: "invalid_input" as const };
    }
    try {
      return await options.database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`,
        );
        const registration = await loadRegistrationUsing(
          transaction,
          options.fixtureNamespace,
          parsedOperationId.data,
        );
        if (registration.status === "not_found") {
          return { status: "not_found" as const };
        }
        if (registration.status !== "found") {
          return { status: "unavailable" as const };
        }
        const [latestAttempt] = await transaction
          .select({ nodeId: providerExposureAttempts.nodeId })
          .from(providerExposureAttempts)
          .innerJoin(
            providerRuntimeNodeBindings,
            and(
              eq(
                providerRuntimeNodeBindings.fixtureNamespace,
                providerExposureAttempts.fixtureNamespace,
              ),
              eq(
                providerRuntimeNodeBindings.graphId,
                providerExposureAttempts.graphId,
              ),
              eq(
                providerRuntimeNodeBindings.nodeId,
                providerExposureAttempts.nodeId,
              ),
            ),
          )
          .where(
            and(
              eq(
                providerExposureAttempts.fixtureNamespace,
                options.fixtureNamespace,
              ),
              eq(
                providerExposureAttempts.graphId,
                registration.receipt.graphId,
              ),
            ),
          )
          .orderBy(desc(providerRuntimeNodeBindings.ordinal))
          .limit(1);
        if (!latestAttempt) return { status: "not_found" as const };
        return readConversationRuntimeAttemptUsing(transaction, {
          fixtureNamespace: options.fixtureNamespace,
          operationId: parsedOperationId.data,
          nodeId: latestAttempt.nodeId,
        });
      });
    } catch {
      return { status: "unavailable" as const };
    }
  }

  async function recover(input: unknown) {
    return recordResultEvent(input, { source: "recovery" });
  }

  return Object.freeze({
    registerProfileGate,
    beginDispatch,
    read,
    readLatest,
    recover,
  });
}
