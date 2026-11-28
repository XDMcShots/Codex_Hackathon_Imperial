import { z } from "zod";

import { sharedCaseBriefMaintenanceResponseFormatName } from "@/server/ai/conversation-runtime/contracts/context";
import { conversationRuntimeWorstCaseSchema } from "@/server/ai/conversation-runtime/contracts/operation-registration";
import {
  conversationRuntimeRequestBindingSchema,
  frozenConversationRuntimeProviderProfileSchema,
} from "@/server/ai/conversation-runtime/provider-request-binding";

const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);

export const conversationRuntimeNodePurposeSchema = z.enum([
  "reply",
  "tool_continuation",
  "compaction",
]);

export const conversationRuntimeNodeRegistrationReceiptSchema = z
  .object({
    nodeId: z.uuid(),
    logicalNodeKey: identifierSchema.max(128),
    ordinal: z.number().int().positive().refine(Number.isSafeInteger),
    snapshotId: identifierSchema,
    purpose: conversationRuntimeNodePurposeSchema.or(
      z.literal("case_maintenance"),
    ),
    profile: frozenConversationRuntimeProviderProfileSchema,
    binding: conversationRuntimeRequestBindingSchema,
    worstCase: conversationRuntimeWorstCaseSchema,
    predecessorNodeId: z.uuid().nullable(),
    allowedPredecessorOutcome: z
      .enum(["ecr_summary", "ecr_tool_continuation"])
      .nullable(),
  })
  .strict()
  .superRefine((node, context) => {
    if (
      (node.ordinal === 1 &&
        (node.predecessorNodeId !== null ||
          node.allowedPredecessorOutcome !== null)) ||
      (node.ordinal > 1 &&
        (node.predecessorNodeId === null ||
          node.allowedPredecessorOutcome === null))
    ) {
      context.addIssue({
        code: "custom",
        path: ["predecessorNodeId"],
        message: "Node ordinal and predecessor identity must agree.",
      });
    }
    if (node.profile.digest !== node.binding.profileDigest) {
      context.addIssue({
        code: "custom",
        path: ["binding", "profileDigest"],
        message: "Node binding must use the frozen profile digest.",
      });
    }
    if (
      (node.purpose === "case_maintenance" &&
        (node.ordinal !== 1 ||
          node.binding.requestKind !== "case_maintenance" ||
          node.profile.profile.modelProfile.responseFormat !==
            sharedCaseBriefMaintenanceResponseFormatName)) ||
      (node.binding.requestKind === "case_maintenance" &&
        node.purpose !== "case_maintenance")
    ) {
      context.addIssue({
        code: "custom",
        path: ["purpose"],
        message:
          "Case maintenance is limited to its matching first-node profile and binding.",
      });
    }
  });

export type ConversationRuntimeNodePurpose = z.infer<
  typeof conversationRuntimeNodePurposeSchema
>;
export type ConversationRuntimeNodeRegistrationReceipt = z.infer<
  typeof conversationRuntimeNodeRegistrationReceiptSchema
>;

export function parseConversationRuntimeNodeRegistrationReceipt(
  value: unknown,
): ConversationRuntimeNodeRegistrationReceipt | null {
  const parsed =
    conversationRuntimeNodeRegistrationReceiptSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
