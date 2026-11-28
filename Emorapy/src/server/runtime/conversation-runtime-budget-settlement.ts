import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import { deriveOpenAIProjectKeyDigest } from "@/server/ai/openai/openai-provider-identity-binding";
import type { ConversationRuntimeAttemptAdmissionReceipt } from "@/server/ai/conversation-runtime/contracts/attempt-admission";
import type { EmorapyDatabase } from "@/server/data/database";
import type { ConversationRuntimeTransaction } from "@/server/runtime/conversation-runtime-authority-port";
import {
  createModelBudgetRepository,
  type ModelBudgetAttemptSettlementEvidence,
  type ModelBudgetAttemptSettlementResult,
} from "@/server/runtime-budget/model-budget-repository";
import {
  readConversationRuntimeAttemptWithEventsUsing,
  readConversationRuntimeAttemptWithEventsInSnapshotUsing,
  type ConversationRuntimeAttemptResultEventRecord,
} from "@/server/runtime/conversation-runtime-attempt-service";
import {
  conversationRuntimeUsageObservationFact,
  mapConversationRuntimeUsage,
  selectConversationRuntimeUsageSlot,
  type ConversationRuntimeUsageBinding,
  type ConversationRuntimeUsageProjection,
  type ConversationRuntimeUsageSelectionTag,
} from "@/server/runtime/conversation-runtime-usage";
import { fractionSchema } from "@/server/usage-metering/exact";
import { rateSchema, type RateCard } from "@/server/usage-metering/valuation";
import { z } from "zod";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positiveSequenceSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);
const sourceEventSchema = z
  .object({
    sequence: positiveSequenceSchema,
    eventDigest: digestSchema,
  })
  .strict();
const utcMillisecondTimestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine((value) => {
    const milliseconds = Date.parse(value);
    return (
      Number.isFinite(milliseconds) &&
      new Date(milliseconds).toISOString() === value
    );
  });
const rateCatalogEntrySchema = z
  .object({
    projectKeyDigest: digestSchema,
    costPolicyRef: z
      .object({
        revision: z
          .string()
          .min(1)
          .refine((value) => value.trim().length > 0),
        digest: digestSchema,
      })
      .strict(),
    validFrom: utcMillisecondTimestampSchema,
    validTo: utcMillisecondTimestampSchema.nullable(),
    rateCard: rateSchema,
  })
  .strict()
  .superRefine((entry, context) => {
    if (entry.validTo !== null && entry.validFrom >= entry.validTo) {
      context.addIssue({
        code: "custom",
        path: ["validTo"],
        message: "Rate validity must be a non-empty UTC interval.",
      });
    }
  });
const rateCatalogSchema = z.array(rateCatalogEntrySchema).max(256);

/** UTC validity bounds use the verified attempt reader's millisecond precision. */
export type ConversationRuntimeRateCatalogEntry = Readonly<
  z.infer<typeof rateCatalogEntrySchema>
>;

const usageSettlementEvidenceSchema = z
  .object({
    schemaVersion: z.literal("native_model_budget_settlement/1"),
    kind: z.literal("usage"),
    sourceEvent: sourceEventSchema,
    rateVersion: z.string().min(1).max(128),
    rateCardDigest: digestSchema,
    providerFactDigest: digestSchema,
    exactNanoUsd: fractionSchema,
  })
  .strict();

const notSentSettlementEvidenceSchema = z
  .object({
    schemaVersion: z.literal("native_model_budget_settlement/1"),
    kind: z.literal("not_sent"),
    sourceEvent: sourceEventSchema,
  })
  .strict();

type SettlementEvidence = ModelBudgetAttemptSettlementEvidence;
type UsageProjection = Extract<
  ConversationRuntimeUsageProjection,
  { status: "known" }
>;
type NotSentProjection = Extract<
  ConversationRuntimeUsageProjection,
  { status: "not_sent" }
>;

type SettlementCandidate = Readonly<{
  evidence: SettlementEvidence;
  actualNanoUsd: number;
  providerRequestId: string | null;
  providerFactDigest: string | null;
}>;

type SettlementSelection =
  | Readonly<{ status: "ready"; candidate: SettlementCandidate }>
  | Readonly<{ status: "pending"; reason: string }>
  | Readonly<{ status: "conflict" }>;

function ceilNanoUsd(exact: { n: string; d: string }): number | null {
  try {
    const parsed = fractionSchema.parse(exact);
    const numerator = BigInt(parsed.n);
    const denominator = BigInt(parsed.d);
    if (numerator < 0n || denominator <= 0n) return null;
    const rounded = (numerator + denominator - 1n) / denominator;
    if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(rounded);
  } catch {
    return null;
  }
}

function providerFactDigest(
  projection: UsageProjection,
  rateCard: RateCard,
): string | null {
  const fact = conversationRuntimeUsageObservationFact(projection.observation);
  if (!fact) return null;
  const rateCardDigest = contentFreeCanonicalDigest(
    "emorapy.wp13_native_rate_card.v1",
    rateCard,
  );
  return contentFreeCanonicalDigest("emorapy.wp13_native_usage_fact.v1", {
    ...fact,
    rateCardDigest,
    exactNanoUsd: projection.valuation.amount,
  });
}

function usageCandidate(
  projection: UsageProjection,
  binding: ConversationRuntimeUsageBinding,
): SettlementCandidate | null {
  const rateCard = binding.rateCard;
  if (!rateCard) return null;
  const actualNanoUsd = ceilNanoUsd(projection.valuation.amount);
  const factDigest = providerFactDigest(projection, rateCard);
  if (actualNanoUsd === null || factDigest === null) return null;
  const evidence = usageSettlementEvidenceSchema.safeParse({
    schemaVersion: "native_model_budget_settlement/1",
    kind: "usage",
    sourceEvent: {
      sequence: projection.sourceEvent.sequence,
      eventDigest: projection.sourceEvent.eventDigest,
    },
    rateVersion: binding.rateVersion,
    rateCardDigest: contentFreeCanonicalDigest(
      "emorapy.wp13_native_rate_card.v1",
      rateCard,
    ),
    providerFactDigest: factDigest,
    exactNanoUsd: projection.valuation.amount,
  });
  if (!evidence.success) return null;
  return {
    evidence: evidence.data,
    actualNanoUsd,
    providerRequestId: projection.observation.requestId,
    providerFactDigest: factDigest,
  };
}

function notSentCandidate(
  projection: NotSentProjection,
): SettlementCandidate | null {
  const evidence = notSentSettlementEvidenceSchema.safeParse({
    schemaVersion: "native_model_budget_settlement/1",
    kind: "not_sent",
    sourceEvent: {
      sequence: projection.sourceEvent.sequence,
      eventDigest: projection.sourceEvent.eventDigest,
    },
  });
  if (!evidence.success) return null;
  return {
    evidence: evidence.data,
    actualNanoUsd: 0,
    providerRequestId: null,
    providerFactDigest: null,
  };
}

function selectSettlement(
  records: readonly ConversationRuntimeAttemptResultEventRecord[],
  projections: readonly ConversationRuntimeUsageProjection[],
  bindings: readonly (ConversationRuntimeUsageBinding | undefined)[],
): SettlementSelection {
  if (
    records.length !== projections.length ||
    records.length !== bindings.length
  ) {
    return { status: "pending", reason: "event_history_unavailable" };
  }

  const candidates = new Map<number, SettlementCandidate>();
  const tags: ConversationRuntimeUsageSelectionTag[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const projection = projections[index];
    const binding = bindings[index];
    if (!projection) {
      return { status: "pending", reason: "event_history_unavailable" };
    }
    const candidate =
      projection.status === "known"
        ? binding
          ? usageCandidate(projection, binding)
          : null
        : projection.status === "not_sent"
          ? notSentCandidate(projection)
          : null;
    if (
      (projection.status === "known" || projection.status === "not_sent") &&
      candidate === null
    ) {
      return { status: "pending", reason: "usage_evidence_unavailable" };
    }
    if (candidate) {
      candidates.set(index, candidate);
      if (candidate.evidence.kind === "not_sent") {
        tags.push({ kind: "not_sent" });
        continue;
      }
      if (
        candidate.providerRequestId === null ||
        candidate.providerFactDigest === null
      ) {
        return { status: "pending", reason: "usage_evidence_unavailable" };
      }
      tags.push({
        kind: "usage",
        providerRequestId: candidate.providerRequestId,
        providerFactDigest: candidate.providerFactDigest,
      });
      continue;
    }
    if (
      projection.status === "pending" ||
      projection.status === "invalid_scope"
    ) {
      tags.push({ kind: "pending", reason: projection.reason });
      continue;
    }
    return { status: "pending", reason: "usage_evidence_unavailable" };
  }

  const selected = selectConversationRuntimeUsageSlot(records, tags);
  if (selected.status !== "ready") return selected;
  const candidate = candidates.get(selected.index);
  return candidate
    ? { status: "ready", candidate }
    : { status: "pending", reason: "usage_evidence_unavailable" };
}

export function parseConversationRuntimeRateCatalog(
  value: unknown,
): readonly ConversationRuntimeRateCatalogEntry[] | null {
  let parsed: ReturnType<typeof rateCatalogSchema.safeParse>;
  try {
    parsed = rateCatalogSchema.safeParse(structuredClone(value));
  } catch {
    return null;
  }
  if (!parsed.success) return null;

  const rateDigests = new Map<string, string>();
  for (const entry of parsed.data) {
    const card = entry.rateCard;
    const identity = JSON.stringify([
      card.provider,
      card.model,
      card.tier,
      card.version,
    ]);
    const cardDigest = contentFreeCanonicalDigest(
      "emorapy.wp13_native_rate_card.v1",
      card,
    );
    const priorDigest = rateDigests.get(identity);
    if (priorDigest !== undefined && priorDigest !== cardDigest) return null;
    rateDigests.set(identity, cardDigest);
  }
  return parsed.data;
}

function isPricedProviderEvent(
  record: ConversationRuntimeAttemptResultEventRecord,
): boolean {
  const payload = record.event.payload;
  return (
    payload.source === "provider" &&
    payload.observation.sendState === "sent" &&
    payload.outcomeKind !== "outcome_unknown" &&
    payload.outcomeKind !== "not_sent"
  );
}

function selectRateCard(
  entries: readonly ConversationRuntimeRateCatalogEntry[],
  basis: Readonly<{
    dispatchedAt: string;
    projectKeyDigest: string;
  }>,
  receipt: ConversationRuntimeAttemptAdmissionReceipt,
  record: ConversationRuntimeAttemptResultEventRecord,
): RateCard | null {
  if (
    basis.projectKeyDigest ===
    deriveOpenAIProjectKeyDigest({ organizationId: null, projectId: null })
  ) {
    return null;
  }
  const payload = record.event.payload;
  if (payload.source !== "provider") return null;
  const { provider, returnedModel, effectiveServiceTier } = payload.observation;
  if (
    provider === null ||
    returnedModel === null ||
    effectiveServiceTier === null
  ) {
    return null;
  }
  const costPolicyRef = receipt.admission.costPolicyRef;
  const matches = entries.filter((entry) => {
    const card = entry.rateCard;
    return (
      entry.projectKeyDigest === basis.projectKeyDigest &&
      entry.costPolicyRef.revision === costPolicyRef.revision &&
      entry.costPolicyRef.digest === costPolicyRef.digest &&
      entry.validFrom <= basis.dispatchedAt &&
      (entry.validTo === null || basis.dispatchedAt < entry.validTo) &&
      card.provider === provider &&
      card.model === returnedModel &&
      card.tier === effectiveServiceTier
    );
  });
  return matches.length === 1 ? (matches[0]?.rateCard ?? null) : null;
}

function bindingForCatalogRate(
  receipt: ConversationRuntimeAttemptAdmissionReceipt,
  modelProfileRevision: string,
  rateCard: RateCard | null,
): ConversationRuntimeUsageBinding {
  const binding = {
    profileDigest: receipt.admission.profileDigest,
    modelProfileRevision,
    costPolicyRef: receipt.admission.costPolicyRef,
    purpose: receipt.admission.purpose,
    classification: "provider_usage",
    rateVersion: rateCard?.version ?? "unselected",
    toolCounts: {},
  };
  return rateCard ? { ...binding, rateCard } : binding;
}

type SettlementSelectionInput = Readonly<{
  fixtureNamespace: string;
  operationId: string;
  nodeId: string;
}> &
  (
    | Readonly<{
        usageBinding: ConversationRuntimeUsageBinding;
        rateCatalog?: never;
      }>
    | Readonly<{
        usageBinding?: never;
        rateCatalog: readonly ConversationRuntimeRateCatalogEntry[];
      }>
  );

type SettlementInput = SettlementSelectionInput &
  Readonly<{
    database: EmorapyDatabase;
    modelBudgetRepository: ReturnType<typeof createModelBudgetRepository>;
  }>;

type AttemptWithEventsReadResult = Awaited<
  ReturnType<typeof readConversationRuntimeAttemptWithEventsUsing>
>;
type FoundAttemptWithEvents = Extract<
  AttemptWithEventsReadResult,
  { status: "found" }
>;
type AttemptReader = (
  transaction: ConversationRuntimeTransaction,
  input: unknown,
) => Promise<AttemptWithEventsReadResult>;

type AttemptSettlementSelection =
  | Readonly<{
      status: "ready";
      attempt: FoundAttemptWithEvents;
      candidate: SettlementCandidate;
    }>
  | Extract<SettlementSelection, { status: "pending" | "conflict" }>;

async function selectAttemptSettlementUsing(
  transaction: ConversationRuntimeTransaction,
  input: SettlementSelectionInput,
  readAttempt: AttemptReader,
): Promise<AttemptSettlementSelection> {
  const attempt = await readAttempt(transaction, {
    fixtureNamespace: input.fixtureNamespace,
    operationId: input.operationId,
    nodeId: input.nodeId,
  });
  if (attempt.status !== "found") {
    return {
      status: "pending",
      reason: `attempt_${attempt.status}`,
    };
  }

  const records = [...attempt.resultEvents].sort(
    (left, right) => left.event.sequence - right.event.sequence,
  );
  let parsedCatalog:
    readonly ConversationRuntimeRateCatalogEntry[] | null | undefined;
  const bindings = records.map((record) => {
    if (input.usageBinding !== undefined) return input.usageBinding;
    if (!isPricedProviderEvent(record)) {
      return bindingForCatalogRate(
        attempt.receipt,
        attempt.rateSelectionBasis.modelProfileRevision,
        null,
      );
    }
    if (parsedCatalog === undefined) {
      parsedCatalog = parseConversationRuntimeRateCatalog(input.rateCatalog);
    }
    const rateCard = parsedCatalog
      ? selectRateCard(
          parsedCatalog,
          attempt.rateSelectionBasis,
          attempt.receipt,
          record,
        )
      : null;
    return bindingForCatalogRate(
      attempt.receipt,
      attempt.rateSelectionBasis.modelProfileRevision,
      rateCard,
    );
  });
  const projections = records.map((record, index) => {
    const binding = bindings[index];
    return mapConversationRuntimeUsage({
      fixtureNamespace: input.fixtureNamespace,
      receipt: attempt.receipt,
      resultEvent: record,
      ...(binding === undefined ? {} : { binding }),
    });
  });
  const selected = selectSettlement(records, projections, bindings);
  if (selected.status !== "ready") return selected;
  return {
    status: "ready",
    attempt,
    candidate: selected.candidate,
  };
}

export type ConversationRuntimeModelBudgetAttemptPreviewResult =
  | Readonly<{ status: "estimable"; estimatedNanoUsd: number }>
  | Extract<SettlementSelection, { status: "pending" | "conflict" }>;

export async function previewConversationRuntimeModelBudgetAttemptUsing(
  transaction: ConversationRuntimeTransaction,
  input: SettlementSelectionInput,
): Promise<ConversationRuntimeModelBudgetAttemptPreviewResult> {
  try {
    const selected = await selectAttemptSettlementUsing(
      transaction,
      input,
      readConversationRuntimeAttemptWithEventsInSnapshotUsing,
    );
    return selected.status === "ready"
      ? {
          status: "estimable",
          estimatedNanoUsd: selected.candidate.actualNanoUsd,
        }
      : selected;
  } catch {
    return { status: "pending", reason: "settlement_unavailable" };
  }
}

export async function settleConversationRuntimeModelBudgetAttempt(
  input: SettlementInput,
): Promise<ModelBudgetAttemptSettlementResult> {
  const hasUsageBinding = input.usageBinding !== undefined;
  const hasRateCatalog = input.rateCatalog !== undefined;
  if (hasUsageBinding === hasRateCatalog) {
    return { status: "pending", reason: "usage_rate_input_invalid" };
  }
  try {
    return await input.database.transaction(async (transaction) => {
      const selected = await selectAttemptSettlementUsing(
        transaction,
        input,
        readConversationRuntimeAttemptWithEventsUsing,
      );
      if (selected.status !== "ready") return selected;

      return input.modelBudgetRepository.settleAttemptWithin(transaction, {
        attemptId: selected.attempt.receipt.attemptId,
        operationId: selected.attempt.receipt.operationId,
        attemptNumber: selected.attempt.receipt.admission.ordinal,
        actualNanoUsd: selected.candidate.actualNanoUsd,
        evidence: selected.candidate.evidence,
      });
    });
  } catch {
    return { status: "pending", reason: "settlement_unavailable" };
  }
}
