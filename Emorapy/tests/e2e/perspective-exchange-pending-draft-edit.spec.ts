import { expect, test } from "@playwright/test";

import type {
  PerspectiveExchangeReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-070] a private exchange draft edited during a pending save is preserved", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  ) {
    throw new Error("An isolated local fake test profile is required.");
  }
  const identity = `exchange_pending_draft_${Date.now()}`;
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
    const initialResponse = await maya.request.get(`/api/cases/${caseId}/room`);
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json()).data as RoomReadModel;
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const offered = await maya.request.post(
      `/api/cases/${caseId}/modules/perspective-exchange`,
      {
        headers: { "Idempotency-Key": `${identity}_offer` },
        data: { expectedRoomVersion: initial.roomVersion },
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
    const original = "Fictional first private draft awaiting acknowledgement.";
    const later = "Fictional newer private draft typed while saving.";
    let savedStatus = 0;
    let draftPosts = 0;
    let aiPosts = 0;
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    await page.route(
      `**/api/cases/${caseId}/modules/${proposal.id}/draft`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        draftPosts += 1;
        const response = await route.fetch();
        savedStatus = response.status();
        await gate;
        await route.fulfill({ response });
      },
    );
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.startsWith(
          `/api/cases/${caseId}/interventions`,
        )
      )
        aiPosts += 1;
    });
    await textarea.fill(original);
    await page.getByRole("button", { name: "Save private draft" }).click();
    await expect.poll(() => savedStatus).toBe(200);
    const serverBefore = await maya.request.get(`/api/rooms/${initial.roomId}`);
    expect(serverBefore.status()).toBe(200);
    expect(
      ((await serverBefore.json()).data as RoomReadModel).perspectiveExchange
        ?.privateDraft,
    ).toMatchObject({ text: original, version: 1 });
    await textarea.fill(later);
    releaseSave();
    await expect(
      page.getByText(
        "Your earlier private draft was saved. Your newer edits are not saved yet.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect.soft(textarea).toHaveValue(later);
    const serverAfter = await maya.request.get(`/api/rooms/${initial.roomId}`);
    expect(serverAfter.status()).toBe(200);
    expect(
      ((await serverAfter.json()).data as RoomReadModel).perspectiveExchange
        ?.privateDraft,
    ).toMatchObject({ text: original, version: 1 });
    const partner = await daniel.request.get(`/api/rooms/${initial.roomId}`);
    expect(partner.status()).toBe(200);
    expect(
      ((await partner.json()).data as RoomReadModel).perspectiveExchange
        ?.privateDraft,
    ).toBeNull();
    expect(draftPosts).toBe(1);
    expect(aiPosts).toBe(0);
  } finally {
    releaseSave();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
