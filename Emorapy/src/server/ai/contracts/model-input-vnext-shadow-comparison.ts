import { z } from "zod";

import {
  canonicalDigest,
  sha256Schema,
} from "@/server/ai/contracts/model-input-vnext-primitives";
import { modelInputVNextContractVersion } from "@/server/ai/contracts/model-input-vnext-task-profiles";

export const modelInputShadowComparisonEventVersion =
  "model_input_shadow_comparison_event.v4" as const;
export const privateConversationShadowComparisonVersion =
  "private_conversation_shadow_comparison.v1" as const;
export const privateConversationShadowComparisonMaxSelectedSources = 32;

export const privateConversationShadowComparisonClasses = [
  "equivalent",
  "vnext_stricter_expected",
  "divergent",
  "rejected",
  "shadow_internal_error",
  "not_compared_stale_operation",
] as const;

export const privateConversationShadowComparisonReasonClasses = [
  "budget_usage_mismatch",
  "causal_order_mismatch",
  "current_source_missing",
  "expected_dependency_omission",
  "expected_future_use_omission",
  "expected_historical_ai_omission",
  "expected_optional_budget_omission",
  "protected_state_mismatch",
  "provider_wire_order_delta",
  "shadow_contract_rejected",
  "shadow_internal_error",
  "source_content_mismatch",
  "source_identity_mismatch",
  "source_version_mismatch",
  "stale_operation",
  "unexpected_vnext_source",
] as const;

const comparisonClassSchema = z.enum(
  privateConversationShadowComparisonClasses,
);
const reasonClassSchema = z.enum(
  privateConversationShadowComparisonReasonClasses,
);
const selectedCountSchema = z
  .number()
  .int()
  .min(0)
  .max(privateConversationShadowComparisonMaxSelectedSources);
const legacySelectedCountSchema = selectedCountSchema.refine(
  (value) => value > 0,
  "legacy selection must retain the current human source",
);
const namespaceSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

const expectedOmissionReasonClasses =
  new Set<PrivateConversationShadowComparisonReasonClass>([
    "expected_dependency_omission",
    "expected_future_use_omission",
    "expected_historical_ai_omission",
    "expected_optional_budget_omission",
  ]);

const divergentReasonClasses =
  new Set<PrivateConversationShadowComparisonReasonClass>([
    "budget_usage_mismatch",
    "causal_order_mismatch",
    "current_source_missing",
    "protected_state_mismatch",
    "provider_wire_order_delta",
    "source_content_mismatch",
    "source_identity_mismatch",
    "source_version_mismatch",
    "unexpected_vnext_source",
  ]);

function normalizedReasonClasses(
  values: readonly PrivateConversationShadowComparisonReasonClass[],
): readonly PrivateConversationShadowComparisonReasonClass[] {
  return [...new Set(values)].sort();
}

function reasonsAreSortedAndUnique(values: readonly string[]) {
  return values.every(
    (value, index) => index === 0 || values[index - 1]! < value,
  );
}

function addComparisonInvariantIssues(
  value: Readonly<{
    comparisonClass: PrivateConversationShadowComparisonClass;
    legacySelectedCount: number;
    shadowSelectedCount: number;
    shadowOmittedCount: number;
    reasonClasses: readonly PrivateConversationShadowComparisonReasonClass[];
  }>,
  context: z.RefinementCtx,
) {
  if (value.shadowOmittedCount > value.legacySelectedCount) {
    context.addIssue({
      code: "custom",
      path: ["shadowOmittedCount"],
      message: "shadow omissions cannot exceed the legacy selection",
    });
  }

  switch (value.comparisonClass) {
    case "equivalent":
      if (
        value.legacySelectedCount !== value.shadowSelectedCount ||
        value.shadowOmittedCount !== 0 ||
        value.reasonClasses.length !== 0
      ) {
        context.addIssue({
          code: "custom",
          message: "equivalent comparisons require equal counts and no reasons",
        });
      }
      break;
    case "vnext_stricter_expected":
      if (
        value.shadowOmittedCount === 0 ||
        value.legacySelectedCount !==
          value.shadowSelectedCount + value.shadowOmittedCount ||
        value.reasonClasses.length === 0 ||
        !value.reasonClasses.every((reason) =>
          expectedOmissionReasonClasses.has(reason),
        )
      ) {
        context.addIssue({
          code: "custom",
          message:
            "expected stricter comparisons require only registered fail-closed omissions",
        });
      }
      break;
    case "divergent":
      if (
        value.reasonClasses.length === 0 ||
        !value.reasonClasses.some((reason) =>
          divergentReasonClasses.has(reason),
        )
      ) {
        context.addIssue({
          code: "custom",
          message:
            "divergent comparisons require a registered divergence reason",
        });
      }
      break;
    case "rejected":
      if (
        value.shadowSelectedCount !== 0 ||
        value.shadowOmittedCount !== 0 ||
        value.reasonClasses.length !== 1 ||
        value.reasonClasses[0] !== "shadow_contract_rejected"
      ) {
        context.addIssue({
          code: "custom",
          message: "rejected comparisons require the closed rejection shape",
        });
      }
      break;
    case "shadow_internal_error":
      if (
        value.shadowSelectedCount !== 0 ||
        value.shadowOmittedCount !== 0 ||
        value.reasonClasses.length !== 1 ||
        value.reasonClasses[0] !== "shadow_internal_error"
      ) {
        context.addIssue({
          code: "custom",
          message: "internal-error comparisons require the closed error shape",
        });
      }
      break;
    case "not_compared_stale_operation":
      if (
        value.shadowSelectedCount !== 0 ||
        value.shadowOmittedCount !== 0 ||
        value.reasonClasses.length !== 1 ||
        value.reasonClasses[0] !== "stale_operation"
      ) {
        context.addIssue({
          code: "custom",
          message: "stale comparisons require the closed stale-operation shape",
        });
      }
      break;
  }
}

const eventShape = {
  eventVersion: z.literal(modelInputShadowComparisonEventVersion),
  inputContractVersion: z.literal(modelInputVNextContractVersion),
  taskId: z.literal("AI-PRI-CONVERSE-001"),
  inputProfileId: z.literal("private_conversation_v3"),
  comparisonVersion: z.literal(privateConversationShadowComparisonVersion),
  comparisonClass: comparisonClassSchema,
  legacySelectedCount: legacySelectedCountSchema,
  shadowSelectedCount: selectedCountSchema,
  shadowOmittedCount: selectedCountSchema,
  reasonClasses: z.array(reasonClassSchema).max(16).readonly(),
} as const;

function payloadPreimage(
  value: Readonly<{
    comparisonClass: PrivateConversationShadowComparisonClass;
    legacySelectedCount: number;
    shadowSelectedCount: number;
    shadowOmittedCount: number;
    reasonClasses: readonly PrivateConversationShadowComparisonReasonClass[];
  }>,
) {
  return {
    domain: "emorapy.model_input_shadow_event_payload.v1",
    eventVersion: modelInputShadowComparisonEventVersion,
    inputContractVersion: modelInputVNextContractVersion,
    taskId: "AI-PRI-CONVERSE-001" as const,
    inputProfileId: "private_conversation_v3" as const,
    comparisonVersion: privateConversationShadowComparisonVersion,
    comparisonClass: value.comparisonClass,
    legacySelectedCount: value.legacySelectedCount,
    shadowSelectedCount: value.shadowSelectedCount,
    shadowOmittedCount: value.shadowOmittedCount,
    reasonClasses: value.reasonClasses,
  };
}

export const privateConversationShadowComparisonEventSchema = z
  .object({
    ...eventShape,
    correlationDigest: sha256Schema,
    payloadDigest: sha256Schema,
  })
  .strict()
  .superRefine((value, context) => {
    if (!reasonsAreSortedAndUnique(value.reasonClasses)) {
      context.addIssue({
        code: "custom",
        path: ["reasonClasses"],
        message: "reason classes must be sorted and unique",
      });
    }
    addComparisonInvariantIssues(value, context);
    if (value.payloadDigest !== canonicalDigest(payloadPreimage(value))) {
      context.addIssue({
        code: "custom",
        path: ["payloadDigest"],
        message: "payload digest does not match the closed payload preimage",
      });
    }
  })
  .readonly();

const privateConversationShadowComparisonBuildInputSchema = z
  .object({
    namespace: namespaceSchema,
    operationId: z.uuid(),
    comparisonClass: comparisonClassSchema,
    legacySelectedCount: legacySelectedCountSchema,
    shadowSelectedCount: selectedCountSchema,
    shadowOmittedCount: selectedCountSchema,
    reasonClasses: z.array(reasonClassSchema).max(32),
  })
  .strict();

export type PrivateConversationShadowComparisonClass =
  (typeof privateConversationShadowComparisonClasses)[number];
export type PrivateConversationShadowComparisonReasonClass =
  (typeof privateConversationShadowComparisonReasonClasses)[number];
export type PrivateConversationShadowComparisonEvent = z.infer<
  typeof privateConversationShadowComparisonEventSchema
>;
export type PrivateConversationShadowComparisonBuildInput = z.input<
  typeof privateConversationShadowComparisonBuildInputSchema
>;

export function buildPrivateConversationShadowComparisonEvent(
  input: PrivateConversationShadowComparisonBuildInput,
): PrivateConversationShadowComparisonEvent {
  const parsed =
    privateConversationShadowComparisonBuildInputSchema.parse(input);
  const reasonClasses = normalizedReasonClasses(parsed.reasonClasses);
  const comparison = {
    comparisonClass: parsed.comparisonClass,
    legacySelectedCount: parsed.legacySelectedCount,
    shadowSelectedCount: parsed.shadowSelectedCount,
    shadowOmittedCount: parsed.shadowOmittedCount,
    reasonClasses,
  };
  const correlationDigest = canonicalDigest({
    domain: "emorapy.model_input_shadow_event_correlation.v1",
    namespace: parsed.namespace,
    operationId: parsed.operationId,
    taskId: "AI-PRI-CONVERSE-001",
    inputProfileId: "private_conversation_v3",
    comparisonVersion: privateConversationShadowComparisonVersion,
  });
  const payloadDigest = canonicalDigest(payloadPreimage(comparison));

  return privateConversationShadowComparisonEventSchema.parse({
    eventVersion: modelInputShadowComparisonEventVersion,
    inputContractVersion: modelInputVNextContractVersion,
    taskId: "AI-PRI-CONVERSE-001",
    inputProfileId: "private_conversation_v3",
    comparisonVersion: privateConversationShadowComparisonVersion,
    comparisonClass: comparison.comparisonClass,
    legacySelectedCount: comparison.legacySelectedCount,
    shadowSelectedCount: comparison.shadowSelectedCount,
    shadowOmittedCount: comparison.shadowOmittedCount,
    reasonClasses: comparison.reasonClasses,
    correlationDigest,
    payloadDigest,
  });
}
