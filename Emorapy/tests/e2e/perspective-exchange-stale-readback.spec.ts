import { expect, test } from "@playwright/test";

import type {
  PerspectiveExchangeReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-080 diagnostic] old Agreement readback and newer private draft", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(30_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated local fake test profile is required.");
  }
  const identity = `exchange_stale_read_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let releaseSave = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await enableMention(maya, daniel, caseId, identity);
    const initialResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json()).data as RoomReadModel;
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: initial.roomVersion,
        expectedCharterVersion: initial.charter.version,
      },
    });
    expect(frame.status()).toBe(200);
    const framedResponse = await maya.request.get(
      `/api/rooms/${initial.roomId}`,
    );
    const framed = (await framedResponse.json()).data as RoomReadModel;
    if (!framed.sharedFrame) throw new Error("Missing fictional frame");
    const proposedAgreement = await maya.request.post(
      `/api/cases/${caseId}/agreements`,
      {
        headers: { "Idempotency-Key": `${identity}_agreement` },
        data: {
          expectedRoomVersion: framed.roomVersion,
          expectedLatestAgreementVersion: 0,
          expectedPendingAgreementVersion: null,
          expectedActiveAgreementVersion: null,
          exactText: "Fictional agreement",
          purpose: "Fictional purpose",
          responsibilityKind: "both",
          responsibleUserId: null,
          responsibilities: ["Both act"],
          expectedAction: "Update",
          trigger: "Plans change",
          exceptions: [],
          fallback: "Update later",
          reviewCondition: "Review later",
          unresolvedItems: [],
          sourceFrameId: framed.sharedFrame.id,
          sourceFrameVersion: framed.sharedFrame.version,
          sourceManifestHash: framed.sharedFrame.manifestHash,
          aiRunId: null,
        },
      },
    );
    expect(proposedAgreement.status()).toBe(200);
    const afterAgreement = (
      await (await maya.request.get(`/api/rooms/${initial.roomId}`)).json()
    ).data as RoomReadModel;
    const offered = await maya.request.post(
      `/api/cases/${caseId}/modules/perspective-exchange`,
      {
        headers: { "Idempotency-Key": `${identity}_offer` },
        data: { expectedRoomVersion: afterAgreement.roomVersion },
      },
    );
    expect(offered.status()).toBe(200);
    const proposal = (await offered.json())
      .data as PerspectiveExchangeReadModel;
    const decisions = `/api/cases/${caseId}/modules/${proposal.id}/decisions`;
    for (const [context, suffix] of [
      [maya, "maya"],
      [daniel, "daniel"],
    ] as const) {
      const result = await context.request.post(decisions, {
        headers: { "Idempotency-Key": `${identity}_accept_${suffix}` },
        data: {
          decision: "accept",
          expectedProposalVersion: proposal.proposalVersion,
          expectedStateVersion: proposal.stateVersion,
        },
      });
      expect(result.status()).toBe(200);
    }
    const activeResponse = await maya.request.get(
      `/api/rooms/${initial.roomId}`,
    );
    expect(activeResponse.status()).toBe(200);
    const active = (await activeResponse.json()).data as RoomReadModel;
    expect(active.perspectiveExchange).toMatchObject({
      status: "active",
      currentTurnUserId: mayaId,
      currentStep: "first_perspective",
    });

    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          queueMicrotask(() => {
            if (this.readyState === 2) return;
            this.readyState = 1;
            this.onopen?.(new Event("open"));
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await page.goto(`/rooms/${initial.roomId}`);
    await openDetailsPath(
      page,
      "Perspective Exchange",
      "Represent before responding",
    );
    const textarea = page.getByLabel("Draft your perspective");
    const original = "FICTIONAL_OLD_PRIVATE_DRAFT_A";
    const later = "FICTIONAL_NEW_PRIVATE_DRAFT_B";
    await textarea.fill(original);
    await page.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      page.getByText("Private draft saved. It was not published to the room."),
    ).toBeVisible();
    const agreement = await openDetailsPath(
      page,
      "Agreement",
      "Proposal · version 1",
    );
    let heldRoom: RoomReadModel | null = null;
    let arm = false;
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    await page.route(`**/api/rooms/${initial.roomId}`, async (route) => {
      if (route.request().method() !== "GET" || !arm) return route.continue();
      arm = false;
      const response = await route.fetch();
      heldRoom = (await response.json()).data as RoomReadModel;
      await gate;
      await route.fulfill({ response });
    });
    arm = true;
    await agreement.getByRole("button", { name: "Accept exact v1" }).click();
    await expect.poll(() => Boolean(heldRoom)).toBe(true);
    expect(heldRoom!.perspectiveExchange?.privateDraft?.text).toBe(original);
    await openDetailsPath(
      page,
      "Perspective Exchange",
      "Represent before responding",
    );
    await textarea.fill(later);
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/draft"),
    );
    await page.getByRole("button", { name: "Save private draft" }).click();
    expect((await saved).status()).toBe(200);
    await expect(
      page.getByText("Private draft saved. It was not published to the room."),
    ).toBeVisible();
    await expect(textarea).toHaveValue(later);
    const fresh = await maya.request.get(`/api/rooms/${initial.roomId}`);
    const freshRoom = (await fresh.json()).data as RoomReadModel;
    expect(freshRoom.perspectiveExchange?.privateDraft?.text).toBe(later);
    expect(freshRoom.roomVersion).toBe(heldRoom!.roomVersion);
    expect(freshRoom.perspectiveExchange?.privateDraft?.version).toBe(2);
    releaseSave();
    await expect(
      page.getByText("Your acceptance is saved privately."),
    ).toHaveCount(1);
    console.log(
      JSON.stringify({
        heldDraft: heldRoom!.perspectiveExchange?.privateDraft?.text,
        heldVersion: heldRoom!.perspectiveExchange?.privateDraft?.version,
        freshDraft: freshRoom.perspectiveExchange?.privateDraft?.text,
        freshVersion: freshRoom.perspectiveExchange?.privateDraft?.version,
        roomVersion: freshRoom.roomVersion,
        displayed: await textarea.inputValue(),
      }),
    );
    await expect(textarea).toHaveValue(later);
  } finally {
    releaseSave();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
