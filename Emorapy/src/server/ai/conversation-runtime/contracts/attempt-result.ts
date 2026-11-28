import { z } from "zod";

import {
  attemptObservationV2Schema,
  providerFailureReasonSchema,
} from "@/server/ai/conversation-runtime/contracts/outcome";

const uuidSchema = z.uuid();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const safeSequenceSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);

const resultIdentityFieldsSchema = z.object({
  schemaVersion: z.literal("ecr_runtime_result/1"),
  operationId: uuidSchema,
  graphId: uuidSchema,
  nodeId: uuidSchema,
  attemptId: uuidSchema,
  admissionEventDigest: digestSchema,
  resultDigest: digestSchema,
});

const providerResultPayloadSchema = resultIdentityFieldsSchema
  .extend({
    source: z.literal("provider"),
    outcomeKind: z.enum([
      "reply",
      "tool_continuation",
      "summary",
      "safety_signal",
      "case_maintenance_proposal",
      "case_maintenance_no_change",
      "failed_known",
      "outcome_unknown",
      "not_sent",
    ]),
    observation: attemptObservationV2Schema,
    reason: providerFailureReasonSchema.nullable(),
  })
  .strict()
  .superRefine((payload, context) => {
    const observation = payload.observation;
    if (
      observation.operationId !== payload.operationId ||
      observation.attemptId !== payload.attemptId
    ) {
      context.addIssue({
        code: "custom",
        path: ["observation"],
        message: "Provider observation must bind the result identity.",
      });
    }

    const successfulKind = [
      "reply",
      "tool_continuation",
      "summary",
      "safety_signal",
      "case_maintenance_proposal",
      "case_maintenance_no_change",
    ].includes(payload.outcomeKind);
    if (successfulKind) {
      if (
        observation.sendState !== "sent" ||
        observation.outcome !== "completed" ||
        payload.reason !== null
      ) {
        context.addIssue({
          code: "custom",
          path: ["observation"],
          message: "Successful provider results must be completed and sent.",
        });
      }
      if (
        (payload.outcomeKind === "case_maintenance_proposal" ||
          payload.outcomeKind === "case_maintenance_no_change") &&
        observation.purpose !== "case_maintenance"
      ) {
        context.addIssue({
          code: "custom",
          path: ["observation", "purpose"],
          message: "Maintenance results require maintenance purpose.",
        });
      }
      if (
        payload.outcomeKind === "safety_signal" &&
        observation.purpose !== "reply" &&
        observation.purpose !== "tool_continuation"
      ) {
        context.addIssue({
          code: "custom",
          path: ["observation", "purpose"],
          message: "Safety signal results are conversation-only.",
        });
      }
      return;
    }

    if (payload.reason === null) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Provider failures must retain their native reason.",
      });
    }
    if (payload.outcomeKind === "failed_known") {
      if (
        observation.sendState !== "sent" ||
        observation.outcome !== "failed_known"
      ) {
        context.addIssue({
          code: "custom",
          path: ["observation"],
          message: "Known provider failures must retain sent state.",
        });
      }
    } else if (payload.outcomeKind === "not_sent") {
      if (
        observation.sendState !== "not_sent" ||
        observation.outcome !== "failed_known" ||
        !["invalid_contract", "pre_aborted", "provider_configuration"].includes(
          payload.reason ?? "",
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["observation"],
          message:
            "Not-sent results must retain their producer classification.",
        });
      }
    } else if (
      observation.outcome !== "outcome_unknown" ||
      !["sent", "unknown"].includes(observation.sendState)
    ) {
      context.addIssue({
        code: "custom",
        path: ["observation"],
        message: "Unknown provider results must retain unknown state.",
      });
    }
  });

const recoveryResultPayloadSchema = resultIdentityFieldsSchema
  .extend({
    source: z.literal("recovery"),
    reason: z.literal("recovery_without_result"),
  })
  .strict();

export const conversationRuntimeAttemptResultPayloadSchema =
  z.discriminatedUnion("source", [
    providerResultPayloadSchema,
    recoveryResultPayloadSchema,
  ]);

export const conversationRuntimeNativeAttemptStateSchema = z
  .object({
    providerOutcome: z.enum([
      "dispatched",
      "runtime_known",
      "delivery_unknown",
    ]),
    validationOutcome: z.enum(["pending", "validated", "rejected"]),
    publicationOutcome: z.enum(["withheld", "published"]),
  })
  .strict()
  .superRefine((state, context) => {
    const valid =
      (state.providerOutcome === "dispatched" &&
        state.validationOutcome === "pending") ||
      (state.providerOutcome === "runtime_known" &&
        ["validated", "rejected"].includes(state.validationOutcome)) ||
      (state.providerOutcome === "delivery_unknown" &&
        state.validationOutcome === "rejected");
    if (!valid) {
      context.addIssue({
        code: "custom",
        path: ["validationOutcome"],
        message: "Runtime state must match the persisted result class.",
      });
    }
  });

export const conversationRuntimePublicationBindingSchema = z
  .object({
    publicationKind: z.enum(["personal_reply", "shared_reply"]),
    publicationReceiptId: uuidSchema,
    resultEventDigest: digestSchema,
    createdAt: z
      .string()
      .datetime({ offset: false })
      .refine((value) => value.endsWith("Z")),
  })
  .strict();

export type ConversationRuntimePublicationBinding = z.infer<
  typeof conversationRuntimePublicationBindingSchema
>;

export const conversationRuntimeFirstTerminalSchema = z
  .object({
    sequence: z.literal(1),
    kind: z.literal("result"),
    eventDigest: digestSchema,
    payload: conversationRuntimeAttemptResultPayloadSchema,
  })
  .strict();

export const conversationRuntimeAttemptResultEventSchema = z
  .object({
    fixtureNamespace: z.string().min(1).max(128),
    attemptId: uuidSchema,
    sequence: safeSequenceSchema,
    kind: z.enum(["result", "observation"]),
    payload: conversationRuntimeAttemptResultPayloadSchema,
    eventDigest: digestSchema,
  })
  .strict()
  .superRefine((event, context) => {
    if (
      (event.sequence === 1 && event.kind !== "result") ||
      (event.sequence >= 2 && event.kind !== "observation") ||
      event.payload.attemptId !== event.attemptId
    ) {
      context.addIssue({
        code: "custom",
        path: ["sequence"],
        message: "Runtime result event sequence and kind must agree.",
      });
    }
  });

export type ConversationRuntimeAttemptResultPayload = z.infer<
  typeof conversationRuntimeAttemptResultPayloadSchema
>;
export type ConversationRuntimeNativeAttemptState = z.infer<
  typeof conversationRuntimeNativeAttemptStateSchema
>;
export type ConversationRuntimeFirstTerminal = z.infer<
  typeof conversationRuntimeFirstTerminalSchema
>;
export type ConversationRuntimeAttemptResultEvent = z.infer<
  typeof conversationRuntimeAttemptResultEventSchema
>;
