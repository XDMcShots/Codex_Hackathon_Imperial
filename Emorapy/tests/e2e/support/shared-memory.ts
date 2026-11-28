import { expect, type APIRequestContext } from "@playwright/test";

import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";

export async function readPartnerDecisionToken(
  partner: APIRequestContext,
  memoryPath: string,
  proposalId: string,
) {
  const response = await partner.get(memoryPath);
  expect(response.status()).toBe(200);
  const { data } = (await response.json()) as {
    data: SharedMemoryActorReadModel;
  };
  const token = data.shared.proposals.find(
    (proposal) => proposal.id === proposalId,
  )?.decisionToken;
  if (!token) throw new Error("Expected the partner's current decision token.");
  return token;
}
