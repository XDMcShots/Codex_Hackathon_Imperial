import {
  livingMemorySupportEnvelopeAdvisorContractVersion,
  livingMemorySupportEnvelopeAdvisorOutputSchema,
  type LivingMemorySupportEnvelopeAdvisorOutput,
  type LivingMemorySupportEnvelopeAdvisorTaskId,
} from "@/server/domain/living-memory/living-memory-support-envelope-advisor-contract";
import { livingMemorySupportEnvelopePolicyVersion } from "@/shared/contracts/living-memory-shared-personalization";

export function validLivingMemorySupportEnvelopeAdvisorFixture(
  taskId: LivingMemorySupportEnvelopeAdvisorTaskId,
): LivingMemorySupportEnvelopeAdvisorOutput {
  return livingMemorySupportEnvelopeAdvisorOutputSchema.parse({
    contractVersion: livingMemorySupportEnvelopeAdvisorContractVersion,
    outputType: "living_memory_support_envelope",
    policyVersion: livingMemorySupportEnvelopePolicyVersion,
    role: "non_evidence_support_envelope",
    pacing:
      taskId === "participant_support_envelope_advisor"
        ? "one_step"
        : "standard",
    acknowledgementOrder: "impact_before_explanation",
    questionLoad: "at_most_one",
    resolutionPressure: "no_immediate_resolution",
    wordingDirectness:
      taskId === "participant_support_envelope_advisor" ? "gentle" : "balanced",
  });
}
