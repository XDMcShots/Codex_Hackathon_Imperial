import { expect, type BrowserContext, type Page } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

type Envelope<T> = Readonly<{ data: T }>;

export async function startSession(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
}

async function relationshipOverview(context: BrowserContext) {
  // Retry one connection reset on this fixture overview GET, never HTTP errors.
  const response = await context.request.get("/api/relationships", {
    maxRetries: 1,
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as Envelope<{
    proposal: {
      id: string;
      version: number;
      currentActorDecision: "accept" | "decline" | null;
      relationshipId: string | null;
    } | null;
    candidate: { id: string } | null;
    lifecycle: { status: "linked" | "paused" | "unlinked" } | null;
  }>;
}

export async function ensureLinked(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  identity: string,
) {
  let maya = await relationshipOverview(mayaContext);
  if (maya.data.lifecycle?.status === "linked") return;
  if (!maya.data.proposal) {
    const candidateId = maya.data.candidate?.id;
    if (!candidateId) throw new Error("Expected a relationship candidate.");
    const response = await mayaContext.request.post("/api/relationships", {
      headers: { "Idempotency-Key": `${identity}_relationship` },
      data: {
        inviteeUserId: candidateId,
        neutralLabel: "Guided exchange test partners",
        expiresAt: "2099-08-01T23:59:59.000Z",
      },
    });
    expect(response.status()).toBe(200);
    maya = await relationshipOverview(mayaContext);
  }
  if (!maya.data.proposal?.currentActorDecision) {
    const response = await mayaContext.request.post(
      `/api/relationships/${maya.data.proposal!.id}/decisions`,
      {
        data: {
          proposalVersion: maya.data.proposal!.version,
          expectedVersion: maya.data.proposal!.version,
          decision: "accept",
        },
      },
    );
    expect(response.status()).toBe(200);
  }
  const daniel = await relationshipOverview(danielContext);
  if (
    !daniel.data.proposal?.relationshipId &&
    !daniel.data.proposal?.currentActorDecision
  ) {
    const response = await danielContext.request.post(
      `/api/relationships/${daniel.data.proposal!.id}/decisions`,
      {
        data: {
          proposalVersion: daniel.data.proposal!.version,
          expectedVersion: daniel.data.proposal!.version,
          decision: "accept",
        },
      },
    );
    expect(response.status()).toBe(200);
  }
}

async function prepareApprovedCapsule(
  context: BrowserContext,
  caseId: string,
  preparationVersion: number,
  identity: string,
) {
  const generated = await context.request.post(
    `/api/cases/${caseId}/structure/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_structure` },
      data: { expectedCaseVersion: preparationVersion },
    },
  );
  expect(generated.status()).toBe(200);
  const review = (await generated.json()) as Envelope<{
    items: readonly { id: string; version: number; itemType: string }[];
  }>;
  const observation = review.data.items.find(
    (item) => item.itemType === "observation",
  );
  if (!observation) throw new Error("Expected an observation.");
  const confirmed = await context.request.patch(
    `/api/cases/${caseId}/structure/items/${observation.id}`,
    {
      headers: { "Idempotency-Key": `${identity}_confirm` },
      data: { expectedVersion: observation.version, action: "confirm" },
    },
  );
  expect(confirmed.status()).toBe(200);
  const drafted = await context.request.post(
    `/api/cases/${caseId}/capsules/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_capsule` },
      data: {
        expectedCaseVersion: preparationVersion,
        sourceItemIds: [observation.id],
      },
    },
  );
  expect(drafted.status()).toBe(200);
  const capsules = (await drafted.json()) as Envelope<{
    capsules: readonly { id: string; version: number }[];
  }>;
  const capsule = capsules.data.capsules[0];
  if (!capsule) throw new Error("Expected a capsule.");
  const approved = await context.request.post(
    `/api/cases/${caseId}/capsules/${capsule.id}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_approve` },
      data: { expectedVersion: capsule.version, action: "approve" },
    },
  );
  expect(approved.status()).toBe(200);
}

export async function createActiveRoom(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  identity: string,
  options: Readonly<{ neutralTopic?: string }> = {},
) {
  await ensureLinked(mayaContext, danielContext, identity);
  const createdResponse = await mayaContext.request.post("/api/cases", {
    headers: { "Idempotency-Key": `${identity}_case` },
    data: {
      privateTitle: "Maya private guided exchange path",
      neutralTopic: options.neutralTopic ?? "A plan that changed",
      incidentPrompt: "MAYA_PRIVATE_V5A_SETUP_CANARY",
      desiredOutcome: "Open a bounded human room.",
      readiness: "ready_for_structure",
    },
  });
  expect(createdResponse.status()).toBe(200);
  const created = (await createdResponse.json()) as Envelope<{
    id: string;
    version: number;
  }>;
  const caseId = created.data.id;
  const sentResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/invitations`,
    {
      headers: { "Idempotency-Key": `${identity}_invite` },
      data: {
        expectedCaseVersion: created.data.version,
        expiresAt: new Date(
          Date.now() + 6 * 24 * 60 * 60 * 1_000,
        ).toISOString(),
      },
    },
  );
  expect(sentResponse.status()).toBe(200);
  const sent = (await sentResponse.json()) as Envelope<{
    id: string;
    version: number;
  }>;
  const joined = await danielContext.request.post(
    `/api/invitations/${sent.data.id}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_join` },
      data: { invitationVersion: sent.data.version, decision: "join" },
    },
  );
  expect(joined.status()).toBe(200);
  const prepared = await danielContext.request.patch(
    `/api/cases/${caseId}/preparation`,
    {
      data: {
        expectedVersion: 1,
        privateTitle: "Daniel private guided exchange path",
        incidentPrompt: "DANIEL_PRIVATE_V5A_SETUP_CANARY",
        desiredOutcome: "Open a bounded human room.",
        readiness: "ready_for_structure",
      },
    },
  );
  expect(prepared.status()).toBe(200);
  await prepareApprovedCapsule(
    mayaContext,
    caseId,
    created.data.version,
    `${identity}_maya`,
  );
  await prepareApprovedCapsule(danielContext, caseId, 2, `${identity}_daniel`);
  const mayaReady = await mayaContext.request.post(
    `/api/cases/${caseId}/readiness`,
    {
      headers: { "Idempotency-Key": `${identity}_ready_maya` },
      data: {
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: created.data.version,
      },
    },
  );
  expect(mayaReady.status()).toBe(200);
  const danielReady = await danielContext.request.post(
    `/api/cases/${caseId}/readiness`,
    {
      headers: { "Idempotency-Key": `${identity}_ready_daniel` },
      data: {
        action: "mark_ready",
        expectedReadinessVersion: 0,
        expectedPreparationVersion: 2,
      },
    },
  );
  expect(danielReady.status()).toBe(200);
  const readinessResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/readiness`,
  );
  expect(readinessResponse.status()).toBe(200);
  const readiness = (await readinessResponse.json()) as Envelope<{
    self: { readinessVersion: number };
    handoff: { state: "room_ready" } | null;
  }>;
  if (!readiness.data.handoff) throw new Error("Expected room handoff.");
  const activated = await mayaContext.request.post(
    `/api/cases/${caseId}/room`,
    {
      headers: { "Idempotency-Key": `${identity}_activate` },
      data: {
        expectedSelfReadinessVersion: readiness.data.self.readinessVersion,
      },
    },
  );
  expect(activated.status()).toBe(200);
  return { caseId };
}

export async function enableMention(
  maya: BrowserContext,
  daniel: BrowserContext,
  caseId: string,
  identity: string,
) {
  const response = await maya.request.get(`/api/cases/${caseId}/room`);
  expect(response.status()).toBe(200);
  const initial = ((await response.json()) as Envelope<RoomReadModel>).data;
  const proposed = await maya.request.post(
    `/api/rooms/${initial.roomId}/charters`,
    {
      headers: { "Idempotency-Key": `${identity}_charter` },
      data: {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: initial.roomVersion,
        expectedEffectiveCharterVersion: initial.charter.version,
        expectedPendingCharterVersion: null,
      },
    },
  );
  expect(proposed.status()).toBe(200);
  const pending = ((await proposed.json()) as Envelope<RoomReadModel>).data;
  const approved = await daniel.request.post(
    `/api/rooms/${initial.roomId}/charters/${pending.pendingCharter!.version}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_approve` },
      data: {
        decision: "approve",
        expectedRoomVersion: pending.roomVersion,
        expectedEffectiveCharterVersion: initial.charter.version,
        expectedPendingCharterVersion: pending.pendingCharter!.version,
      },
    },
  );
  expect(approved.status()).toBe(200);
  return initial.roomId;
}
