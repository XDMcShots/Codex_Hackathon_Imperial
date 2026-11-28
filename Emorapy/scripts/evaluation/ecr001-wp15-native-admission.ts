import { and, eq } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  providerExposureAttempts,
  providerOperationGraphs,
} from "@/server/data/schema/provider-operation";
import { readConversationRuntimeAttemptUsing } from "@/server/runtime/conversation-runtime-attempt-service";
import type { FrozenConversationRuntimeProviderProfile } from "@/server/ai/conversation-runtime/provider-request-binding";
import {
  ecr001Wp15BudgetSlots,
  type Ecr001Wp15BudgetVerifiedAdmissionEvidence,
} from "./ecr001-wp15-budget";

type EcrNativeSlotId =
  | "personal_ecr_1"
  | "personal_ecr_2"
  | "shared_ecr_1"
  | "shared_ecr_2"
  | "shared_long_history_1"
  | "shared_long_history_2"
  | "shared_long_history_3"
  | "shared_long_history_4";

type EcrNativePurpose = "compaction" | "reply" | "tool_continuation";

const slotContracts = Object.freeze({
  personal_ecr_1: { lane: "personal_ecr", purpose: "reply", ordinal: 1 },
  personal_ecr_2: { lane: "personal_ecr", purpose: "reply", ordinal: 1 },
  shared_ecr_1: { lane: "shared_ecr", purpose: "reply", ordinal: 1 },
  shared_ecr_2: { lane: "shared_ecr", purpose: "reply", ordinal: 1 },
  shared_long_history_1: {
    lane: "shared_long_history",
    purpose: "compaction",
    ordinal: 1,
  },
  shared_long_history_2: {
    lane: "shared_long_history",
    purpose: "reply",
    ordinal: 2,
  },
  shared_long_history_3: {
    lane: "shared_long_history",
    purpose: "tool_continuation",
    ordinal: 3,
  },
  shared_long_history_4: {
    lane: "shared_long_history",
    purpose: "tool_continuation",
    ordinal: 4,
  },
} as const);

export type Ecr001Wp15NativeAdmissionInput = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  operationId: string;
  clientRequestId: string;
  countId: string;
  slotId: EcrNativeSlotId;
  profile: FrozenConversationRuntimeProviderProfile;
  purpose: EcrNativePurpose;
  ordinal: number;
  requestDigest: string;
  projectionDigest: string;
  model: string;
  outputTokenLimit: number;
}>;

export type Ecr001Wp15NativeAdmission = Readonly<{
  operationId: string;
  graphId: string;
  nodeId: string;
  attemptId: string;
  clientRequestId: string;
  evidence: Ecr001Wp15BudgetVerifiedAdmissionEvidence;
}>;

export async function readEcr001Wp15NativeAdmission(
  input: Ecr001Wp15NativeAdmissionInput,
): Promise<Ecr001Wp15NativeAdmission | null> {
  const expected = slotContracts[input.slotId];
  if (
    !expected ||
    input.fixtureNamespace.trim().length === 0 ||
    input.operationId.trim().length === 0 ||
    input.clientRequestId.trim().length === 0 ||
    input.countId.trim().length === 0 ||
    !Number.isSafeInteger(input.ordinal) ||
    input.ordinal !== expected.ordinal ||
    input.purpose !== expected.purpose ||
    input.profile.digest.length === 0 ||
    input.profile.profile.modelProfile.requestedModel !== input.model ||
    input.profile.profile.modelProfile.maxOutputTokens !==
      input.outputTokenLimit
  ) {
    return null;
  }

  const slot = ecr001Wp15BudgetSlots.find(
    (candidate) => candidate.id === input.slotId,
  );
  if (!slot || slot.lane !== expected.lane || slot.model !== input.model) {
    return null;
  }

  return input.database.transaction(
    async (transaction) => {
      const attempts = await transaction
        .select({
          operationId: providerOperationGraphs.operationId,
          graphId: providerExposureAttempts.graphId,
          nodeId: providerExposureAttempts.nodeId,
          attemptId: providerExposureAttempts.attemptId,
          clientRequestId: providerExposureAttempts.clientRequestId,
          providerOutcome: providerExposureAttempts.providerOutcome,
        })
        .from(providerExposureAttempts)
        .innerJoin(
          providerOperationGraphs,
          and(
            eq(
              providerOperationGraphs.fixtureNamespace,
              providerExposureAttempts.fixtureNamespace,
            ),
            eq(
              providerOperationGraphs.graphId,
              providerExposureAttempts.graphId,
            ),
          ),
        )
        .where(
          and(
            eq(providerExposureAttempts.fixtureNamespace, input.fixtureNamespace),
            eq(providerOperationGraphs.fixtureNamespace, input.fixtureNamespace),
            eq(providerOperationGraphs.operationId, input.operationId),
            eq(providerExposureAttempts.clientRequestId, input.clientRequestId),
          ),
        )
        .limit(2);
      if (attempts.length !== 1) return null;
      const attempt = attempts[0];
      if (
        !attempt ||
        attempt.operationId !== input.operationId ||
        attempt.clientRequestId !== input.clientRequestId ||
        attempt.providerOutcome !== "dispatched"
      ) {
        return null;
      }

      const read = await readConversationRuntimeAttemptUsing(transaction, {
        fixtureNamespace: input.fixtureNamespace,
        operationId: input.operationId,
        nodeId: attempt.nodeId,
      });
      if (read.status !== "found") return null;

      const { receipt } = read;
      const { admission } = receipt;
      if (
        receipt.operationId !== input.operationId ||
        receipt.graphId !== attempt.graphId ||
        receipt.nodeId !== attempt.nodeId ||
        receipt.attemptId !== attempt.attemptId ||
        receipt.clientRequestId !== input.clientRequestId ||
        receipt.firstTerminal !== null ||
        receipt.nativeState.providerOutcome !== "dispatched" ||
        admission.operationId !== input.operationId ||
        admission.graphId !== attempt.graphId ||
        admission.nodeId !== attempt.nodeId ||
        admission.attemptId !== attempt.attemptId ||
        admission.clientRequestId !== input.clientRequestId ||
        admission.ordinal !== input.ordinal ||
        admission.purpose !== input.purpose ||
        admission.profileDigest !== input.profile.digest ||
        admission.requestDigest !== input.requestDigest ||
        admission.projectionDigest !== input.projectionDigest ||
        admission.countEvidence.method !== "provider_input_tokens" ||
        admission.countEvidence.requestDigest !== input.requestDigest ||
        admission.countEvidence.projectionDigest !== input.projectionDigest
      ) {
        return null;
      }

      const evidence: Ecr001Wp15BudgetVerifiedAdmissionEvidence =
        Object.freeze({
          schemaVersion: "ecr001_wp15_native_admission_evidence/1",
          countId: input.countId,
          lane: slot.lane,
          slotId: input.slotId,
          model: slot.model,
          operationId: input.operationId,
          requestDigest: admission.requestDigest,
          projectionDigest: admission.projectionDigest,
          inputTokens: admission.countEvidence.inputTokens,
          outputTokenLimit: input.outputTokenLimit,
        });

      return Object.freeze({
        operationId: input.operationId,
        graphId: attempt.graphId,
        nodeId: attempt.nodeId,
        attemptId: attempt.attemptId,
        clientRequestId: input.clientRequestId,
        evidence,
      });
    },
    { isolationLevel: "repeatable read" },
  );
}
