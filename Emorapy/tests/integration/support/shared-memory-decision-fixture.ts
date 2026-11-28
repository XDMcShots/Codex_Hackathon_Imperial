import type { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";

export const fixtureDecisionTokens = {
  decisionTokenSecret: "fictional-shared-memory-decision-token-secret",
  decisionTokenEnvironment: "test",
} as const;

export async function readPartnerDecisionToken(
  memory: ReturnType<typeof createSharedMemoryService>,
  actorId: string,
  caseId: string,
  proposalId: string,
) {
  const { shared } = await memory.getMemory(actorId, caseId);
  const token = shared.proposals.find(
    (proposal) => proposal.id === proposalId,
  )?.decisionToken;
  if (!token)
    throw new Error(
      "Expected a token in the partner's current proposal projection.",
    );
  return token;
}
