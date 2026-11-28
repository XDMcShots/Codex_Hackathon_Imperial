import { createHmac, timingSafeEqual } from "node:crypto";

import type { SharedMemoryTarget } from "@/shared/contracts/memory";

export type SharedMemoryDecisionTokenScope = Readonly<{
  environment: string;
  fixtureNamespace: string;
  relationshipId: string;
  originCaseId: string;
  caseId: string;
  proposalId: string;
  actorId: string;
  version: number;
  status: string;
  target: SharedMemoryTarget;
}>;

export function createSharedMemoryDecisionToken(
  secret: string,
  scope: SharedMemoryDecisionTokenScope,
): string {
  const derived = createHmac("sha256", secret)
    .update("emorapy.shared-memory.decision-key.v1")
    .digest();
  const body = JSON.stringify([
    "shared_memory.decision.v1",
    scope.environment,
    scope.fixtureNamespace,
    scope.relationshipId.toLowerCase(),
    scope.originCaseId.toLowerCase(),
    scope.caseId.toLowerCase(),
    scope.proposalId.toLowerCase(),
    scope.actorId.toLowerCase(),
    scope.version,
    scope.status,
    scope.target,
  ]);
  return `sm1.${createHmac("sha256", derived).update(body).digest("base64url")}`;
}

export function matchesSharedMemoryDecisionToken(
  secret: string,
  scope: SharedMemoryDecisionTokenScope,
  candidate: string,
): boolean {
  if (!/^sm1\.[A-Za-z0-9_-]{43}$/.test(candidate)) return false;
  const expected = Buffer.from(createSharedMemoryDecisionToken(secret, scope));
  const provided = Buffer.from(candidate);
  return (
    expected.length === provided.length && timingSafeEqual(expected, provided)
  );
}
