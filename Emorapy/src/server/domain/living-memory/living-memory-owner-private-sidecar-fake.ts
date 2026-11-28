import type {
  LivingMemoryOwnerPrivateSidecarAdvisor,
  LivingMemoryOwnerPrivateSidecarRequest,
} from "./living-memory-owner-private-sidecar-contract";
import { livingMemoryOwnerPrivateSidecarContractVersion } from "./living-memory-owner-private-sidecar-contract";

export function validLivingMemoryOwnerPrivateSidecarFixture(
  request: LivingMemoryOwnerPrivateSidecarRequest,
) {
  void request;
  return Object.freeze({
    contractVersion: livingMemoryOwnerPrivateSidecarContractVersion,
    outputType: "owner_private_shared_sidecar" as const,
    acknowledgement:
      "It makes sense to pause and notice what this exchange brought up for you.",
    reflection:
      "Stay with your own experience and needs without deciding what the other person intended.",
    questions: Object.freeze([
      "What feels most important for you to understand before the conversation continues?",
    ]),
  });
}

export function createLivingMemoryOwnerPrivateSidecarFake(): LivingMemoryOwnerPrivateSidecarAdvisor {
  return Object.freeze({
    advise: async (request) =>
      validLivingMemoryOwnerPrivateSidecarFixture(request),
  });
}
