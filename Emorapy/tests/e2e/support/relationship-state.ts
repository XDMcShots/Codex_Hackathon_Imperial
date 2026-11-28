import { expect, type BrowserContext } from "@playwright/test";

type Envelope<T> = Readonly<{ data: T }>;
type Proposal = Readonly<{ id: string; version: number }>;
type Lifecycle = Readonly<{
  id: string;
  status: "linked" | "paused" | "unlinked";
  version: number;
}>;

export async function relationshipOverview(context: BrowserContext) {
  const response = await context.request.get("/api/relationships");
  expect(response.status()).toBe(200);
  return (
    (await response.json()) as Envelope<{
      proposal: Proposal | null;
      candidate: { id: string } | null;
      lifecycle: Lifecycle | null;
    }>
  ).data;
}

export async function decideOpenProposal(
  context: BrowserContext,
  decision: "accept" | "decline",
) {
  const { proposal } = await relationshipOverview(context);
  const response = await context.request.post(
    `/api/relationships/${proposal!.id}/decisions`,
    {
      data: {
        proposalVersion: proposal!.version,
        expectedVersion: proposal!.version,
        decision,
      },
    },
  );
  expect(response.status()).toBe(200);
}

export async function proposeRelationship(
  maya: BrowserContext,
  identity: string,
) {
  const { candidate } = await relationshipOverview(maya);
  const created = await maya.request.post("/api/relationships", {
    headers: { "Idempotency-Key": `${identity}_relationship` },
    data: {
      inviteeUserId: candidate!.id,
      neutralLabel: "Working through things together",
      expiresAt: "2099-08-01T23:59:59.000Z",
    },
  });
  expect(created.status()).toBe(200);
}

// The browser suite shares one fixture namespace, so earlier specs may leave
// Maya and Daniel linked or with an open request. Specs that depend on the
// relationship state start and end unlinked.
export async function resetToUnlinked(
  maya: BrowserContext,
  daniel: BrowserContext,
  identity: string,
) {
  const { lifecycle } = await relationshipOverview(maya);
  if (lifecycle?.status === "linked" || lifecycle?.status === "paused") {
    const response = await maya.request.post(
      `/api/relationships/${lifecycle.id}/unlink`,
      {
        headers: { "Idempotency-Key": `${identity}_unlink_${Date.now()}` },
        data: { expectedVersion: lifecycle.version },
      },
    );
    expect(response.status()).toBe(200);
  }
  if ((await relationshipOverview(daniel)).proposal) {
    await decideOpenProposal(daniel, "decline");
  }
}
