import { createHash } from "node:crypto";

import { z } from "zod";

import type { PrivateConversationMemoryDependency } from "@/server/domain/memory/private-conversation-memory-compiler";

import {
  privatePersonalProjectionSelectionPolicyVersion,
  privatePersonalProjectionUnavailableReasons,
  type PrivatePersonalProjectionCompileResult,
} from "./private-personal-projection-compiler";

export const privatePersonalProjectionShadowEventVersion =
  "private_personal_projection_shadow_event.v1" as const;

export const privatePersonalProjectionShadowComparisonClasses = [
  "equivalent",
  "expanded",
  "divergent",
  "unavailable",
  "not_compared_current_segment",
  "not_compared_stale_operation",
  "shadow_internal_error",
] as const;

export const privatePersonalProjectionShadowReasonClasses = [
  ...privatePersonalProjectionUnavailableReasons,
  "living_context_added",
  "legacy_memory_omitted",
  "budget_omission",
  "current_segment_only",
  "stale_operation",
  "shadow_internal_error",
] as const;

const comparisonClassSchema = z.enum(
  privatePersonalProjectionShadowComparisonClasses,
);
const reasonClassSchema = z.enum(privatePersonalProjectionShadowReasonClasses);
const countSchema = z.number().int().min(0).max(8);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const privatePersonalProjectionShadowEventSchema = z
  .object({
    eventVersion: z.literal(privatePersonalProjectionShadowEventVersion),
    selectionPolicyVersion: z.literal(
      privatePersonalProjectionSelectionPolicyVersion,
    ),
    comparisonClass: comparisonClassSchema,
    legacySelectedCount: countSchema,
    shadowSelectedCount: countSchema,
    shadowLivingCount: countSchema,
    shadowLegacyMemoryCount: countSchema,
    shadowOmittedCount: countSchema,
    reasonClasses: z.array(reasonClassSchema).max(8).readonly(),
    correlationDigest: sha256Schema,
    payloadDigest: sha256Schema,
  })
  .strict()
  .readonly();

export type PrivatePersonalProjectionShadowEvent = z.infer<
  typeof privatePersonalProjectionShadowEventSchema
>;

export type PrivatePersonalProjectionShadowPlan =
  | Readonly<{
      kind: "evaluated";
      result: PrivatePersonalProjectionCompileResult;
    }>
  | Readonly<{ kind: "not_compared_current_segment" }>
  | Readonly<{ kind: "shadow_internal_error" }>;

function digest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

export function buildPrivatePersonalProjectionShadowEvent(
  input: Readonly<{
    namespace: string;
    operationId: string;
    legacyMemory: readonly PrivateConversationMemoryDependency[];
    plan: PrivatePersonalProjectionShadowPlan;
    stillCurrent: boolean;
  }>,
): PrivatePersonalProjectionShadowEvent {
  let comparisonClass: z.infer<typeof comparisonClassSchema>;
  const reasonClasses: z.infer<typeof reasonClassSchema>[] = [];
  let shadowSelectedCount = 0;
  let shadowLivingCount = 0;
  let shadowLegacyMemoryCount = 0;
  let shadowOmittedCount = 0;

  if (!input.stillCurrent) {
    comparisonClass = "not_compared_stale_operation";
    reasonClasses.push("stale_operation");
  } else if (input.plan.kind === "not_compared_current_segment") {
    comparisonClass = "not_compared_current_segment";
    reasonClasses.push("current_segment_only");
  } else if (input.plan.kind === "shadow_internal_error") {
    comparisonClass = "shadow_internal_error";
    reasonClasses.push("shadow_internal_error");
  } else if (input.plan.result.kind === "unavailable") {
    comparisonClass = "unavailable";
    reasonClasses.push(input.plan.result.reason);
  } else {
    const compilation = input.plan.result.compilation;
    shadowSelectedCount = compilation.entries.length;
    shadowLivingCount = compilation.entries.filter(
      (entry) => entry.sourceAuthority === "living_memory",
    ).length;
    shadowLegacyMemoryCount = compilation.entries.filter(
      (entry) => entry.sourceAuthority === "legacy_private_memory",
    ).length;
    const selectedLegacy = new Set(
      compilation.entries
        .filter((entry) => entry.sourceAuthority === "legacy_private_memory")
        .map((entry) => `${entry.sourceId}:${entry.sourceVersion}`),
    );
    shadowOmittedCount = input.legacyMemory.filter(
      (entry) => !selectedLegacy.has(`${entry.id}:${entry.version}`),
    ).length;
    if (shadowLivingCount > 0) reasonClasses.push("living_context_added");
    if (shadowOmittedCount > 0) reasonClasses.push("legacy_memory_omitted");
    if (compilation.omittedByBudgetCount > 0) {
      reasonClasses.push("budget_omission");
    }
    comparisonClass =
      shadowOmittedCount > 0
        ? "divergent"
        : shadowLivingCount > 0
          ? "expanded"
          : "equivalent";
  }

  const normalizedReasons = [...new Set(reasonClasses)].sort();
  const payload = {
    eventVersion: privatePersonalProjectionShadowEventVersion,
    selectionPolicyVersion: privatePersonalProjectionSelectionPolicyVersion,
    comparisonClass,
    legacySelectedCount: input.legacyMemory.length,
    shadowSelectedCount,
    shadowLivingCount,
    shadowLegacyMemoryCount,
    shadowOmittedCount,
    reasonClasses: normalizedReasons,
  };
  return privatePersonalProjectionShadowEventSchema.parse({
    ...payload,
    correlationDigest: digest({
      domain: "emorapy.private_personal_projection_shadow_identity.v1",
      namespace: input.namespace,
      operationId: input.operationId,
    }),
    payloadDigest: digest({
      domain: "emorapy.private_personal_projection_shadow_payload.v1",
      ...payload,
    }),
  });
}

export type PrivatePersonalProjectionShadowSink = (
  event: PrivatePersonalProjectionShadowEvent,
) => void | Promise<void>;

export function createPrivatePersonalProjectionShadowObserver(
  input: Readonly<{
    maxRetainedIdentities: number;
    sink: PrivatePersonalProjectionShadowSink;
  }>,
) {
  const maxRetainedIdentities = z
    .number()
    .int()
    .min(1)
    .max(4_096)
    .parse(input.maxRetainedIdentities);
  const retainedPayloadByIdentity = new Map<string, string>();

  function observe(candidate: unknown) {
    const parsed =
      privatePersonalProjectionShadowEventSchema.safeParse(candidate);
    if (!parsed.success) return { status: "invalid_event" as const };
    const event = parsed.data;
    const retained = retainedPayloadByIdentity.get(event.correlationDigest);
    if (retained === event.payloadDigest) {
      return { status: "duplicate_collapsed" as const };
    }
    if (retained !== undefined)
      return { status: "integrity_conflict" as const };
    if (retainedPayloadByIdentity.size >= maxRetainedIdentities) {
      const oldest = retainedPayloadByIdentity.keys().next().value;
      if (oldest !== undefined) retainedPayloadByIdentity.delete(oldest);
    }
    retainedPayloadByIdentity.set(event.correlationDigest, event.payloadDigest);
    try {
      const delivered = input.sink(event);
      if (delivered && typeof delivered === "object" && "then" in delivered) {
        void Promise.resolve(delivered).catch(() => undefined);
      }
      return { status: "attempted" as const };
    } catch {
      return { status: "delivery_unknown" as const };
    }
  }

  return { observe };
}
