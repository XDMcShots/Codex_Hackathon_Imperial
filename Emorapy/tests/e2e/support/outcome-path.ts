import { expect, type BrowserContext, type Page } from "@playwright/test";

import { createActiveRoom } from "./active-room";

type Envelope<T> = Readonly<{ data: T }>;

export async function openNoPlanOutcome(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  identity: string,
) {
  const { caseId } = await createActiveRoom(
    mayaContext,
    danielContext,
    identity,
  );
  const roomResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
  }>;
  const proposedResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/charters`,
    {
      headers: { "Idempotency-Key": `${identity}_mention` },
      data: {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: room.data.roomVersion,
        expectedEffectiveCharterVersion: room.data.charter.version,
        expectedPendingCharterVersion: null,
      },
    },
  );
  expect(proposedResponse.status()).toBe(200);
  const proposed = (await proposedResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
    pendingCharter: { version: number };
  }>;
  const approvedResponse = await danielContext.request.post(
    `/api/cases/${caseId}/charters/${proposed.data.pendingCharter.version}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_mention_approve` },
      data: {
        decision: "approve",
        expectedRoomVersion: proposed.data.roomVersion,
        expectedEffectiveCharterVersion: proposed.data.charter.version,
        expectedPendingCharterVersion: proposed.data.pendingCharter.version,
      },
    },
  );
  expect(approvedResponse.status()).toBe(200);
  const approved = (await approvedResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
  }>;
  const frameResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/frames/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: approved.data.roomVersion,
        expectedCharterVersion: approved.data.charter.version,
      },
    },
  );
  expect(frameResponse.status()).toBe(200);
  const framedResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  const framed = (await framedResponse.json()) as Envelope<{
    roomVersion: number;
    sharedFrame: { id: string; version: number; manifestHash: string };
  }>;
  const agreementResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/agreements/actions`,
    {
      headers: { "Idempotency-Key": `${identity}_skip_agreement` },
      data: {
        action: "skip",
        expectedRoomVersion: framed.data.roomVersion,
        expectedLatestAgreementVersion: 0,
        sourceFrameId: framed.data.sharedFrame.id,
        sourceFrameVersion: framed.data.sharedFrame.version,
        sourceManifestHash: framed.data.sharedFrame.manifestHash,
      },
    },
  );
  expect(agreementResponse.status()).toBe(200);
  const resolvedResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  const resolved = (await resolvedResponse.json()) as Envelope<{
    roomVersion: number;
    agreement: { latestVersion: number; latestUnresolved: { id: string } };
  }>;
  const activityResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/activity-candidates`,
    {
      headers: { "Idempotency-Key": `${identity}_start_activity` },
      data: {
        expectedRoomVersion: resolved.data.roomVersion,
        expectedCatalogVersion: "activity_catalog_v1",
        expectedLatestAgreementVersion: resolved.data.agreement.latestVersion,
        expectedActiveAgreementVersion: null,
        expectedUnresolvedId: resolved.data.agreement.latestUnresolved.id,
      },
    },
  );
  expect(activityResponse.status()).toBe(200);
  for (const [context, key] of [
    [mayaContext, `${identity}_maya_no_option`],
    [danielContext, `${identity}_daniel_no_option`],
  ] as const) {
    const response = await context.request.post(
      `/api/cases/${caseId}/activity-preferences`,
      {
        headers: { "Idempotency-Key": key },
        data: {
          expectedRoundVersion: 1,
          expectedCatalogVersion: "activity_catalog_v1",
          preference: "decline",
          candidateId: null,
        },
      },
    );
    expect(response.status()).toBe(200);
  }
  return caseId;
}

export async function submitEligibleOutcome(page: Page, insight: string) {
  await page.getByLabel("Did you feel heard?").selectOption("yes");
  await page
    .getByLabel("Was your experience represented accurately enough?")
    .selectOption("yes");
  await page
    .getByLabel("Did the agreement feel realistic?")
    .selectOption("yes");
  await page
    .getByLabel("What effect did the activity or no-plan path have?")
    .selectOption("helped");
  await page
    .getByLabel("Did the agreed communication behavior occur?")
    .selectOption("yes");
  await page.getByLabel("Possible insight · still private").fill(insight);
  const [submitted] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /^\/api\/cases\/[^/]+\/outcomes$/.test(
          new URL(response.url()).pathname,
        ),
    ),
    page.getByRole("button", { name: "Submit privately" }).click(),
  ]);
  expect(submitted.status()).toBe(200);
}
