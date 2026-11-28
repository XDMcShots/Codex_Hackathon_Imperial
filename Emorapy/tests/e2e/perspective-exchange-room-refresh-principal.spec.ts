import { expect, test } from "@playwright/test";

import type {
  PerspectiveExchangeReadModel,
  RoomReadModel,
} from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const switched of [true, false]) {
  test(`[ACTIVE-070] Room refresh ${switched ? "switched" : "same"} principal protects exchange draft`, async ({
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
    const identity = `exchange_refresh_${Date.now()}_${switched}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const partnerPage = await daniel.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(partnerPage, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const initialResponse = await daniel.request.get(
        `/api/cases/${caseId}/room`,
      );
      expect(initialResponse.status()).toBe(200);
      const initial = (await initialResponse.json()).data as RoomReadModel;
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const offered = await daniel.request.post(
        `/api/cases/${caseId}/modules/perspective-exchange`,
        {
          headers: { "Idempotency-Key": `${identity}_offer` },
          data: { expectedRoomVersion: initial.roomVersion },
        },
      );
      expect(offered.status()).toBe(200);
      const proposal = (await offered.json())
        .data as PerspectiveExchangeReadModel;
      const decisionPath = `/api/cases/${caseId}/modules/${proposal.id}/decisions`;
      for (const [context, suffix] of [
        [maya, "maya"],
        [daniel, "daniel"],
      ] as const) {
        const decision = await context.request.post(decisionPath, {
          headers: { "Idempotency-Key": `${identity}_accept_${suffix}` },
          data: {
            decision: "accept",
            expectedProposalVersion: proposal.proposalVersion,
            expectedStateVersion: proposal.stateVersion,
          },
        });
        expect(decision.status()).toBe(200);
      }
      const activeResponse = await daniel.request.get(
        `/api/rooms/${initial.roomId}`,
      );
      expect(activeResponse.status()).toBe(200);
      const active = (await activeResponse.json()).data as RoomReadModel;
      const exchange = active.perspectiveExchange;
      expect(exchange).toMatchObject({
        status: "active",
        currentTurnUserId: danielId,
        currentStep: "first_perspective",
      });
      if (!exchange?.currentStep)
        throw new Error("Expected the fictional Daniel turn.");
      const canary = "FICTIONAL_DANIEL_PRIVATE_EXCHANGE_DRAFT";
      const saved = await daniel.request.post(
        `/api/cases/${caseId}/modules/${proposal.id}/draft`,
        {
          headers: { "Idempotency-Key": `${identity}_private_draft` },
          data: {
            step: exchange.currentStep,
            exactText: canary,
            expectedDraftVersion: 0,
            expectedProposalVersion: exchange.proposalVersion,
            expectedStateVersion: exchange.stateVersion,
          },
        },
      );
      expect(saved.status()).toBe(200);
      const danielRead = await daniel.request.get(
        `/api/rooms/${initial.roomId}`,
      );
      expect(danielRead.status()).toBe(200);
      const danielRoom = (await danielRead.json()).data as RoomReadModel;
      expect(danielRoom.perspectiveExchange?.privateDraft?.text).toBe(canary);
      const mayaRead = await maya.request.get(`/api/rooms/${initial.roomId}`);
      expect(mayaRead.status()).toBe(200);
      const mayaRoom = (await mayaRead.json()).data as RoomReadModel;
      expect(mayaRoom.perspectiveExchange?.privateDraft).toBeNull();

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
        Object.defineProperty(window, "EventSource", {
          value: OpenEventSource,
        });
      });
      await page.goto(`/rooms/${initial.roomId}`);
      await expect(page.getByLabel("Message the room")).toBeEnabled();
      await expect(page.locator("body")).not.toContainText(canary);
      await openDetailsPath(page, "Room settings");
      const refresh = page.getByRole("button", {
        name: "Refresh messages",
        exact: true,
      });
      await expect(refresh).toBeEnabled();

      let observedStatus = 0;
      let observedText = "";
      let observedExpectedPrincipal: string | undefined;
      let requests = 0;
      await page.route(`**/api/rooms/${initial.roomId}`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        requests += 1;
        observedExpectedPrincipal = route.request().headers()[
          "x-emorapy-expected-principal"
        ];
        const response = await route.fetch();
        observedStatus = response.status();
        observedText = await response.text();
        await route.fulfill({ response });
      });
      if (switched) {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
      }
      await refresh.click();
      await expect.poll(() => requests).toBe(1);
      await expect.poll(() => observedStatus).not.toBe(0);
      expect.soft(observedExpectedPrincipal).toBe(mayaId);
      if (switched) {
        expect.soft(observedStatus).toBe(401);
        expect.soft(observedText.includes(canary)).toBe(false);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(page.locator("body")).not.toContainText(canary);
      } else {
        expect.soft(observedStatus).toBe(200);
        expect.soft(observedText.includes(canary)).toBe(false);
        await expect(page.getByLabel("Message the room")).toBeVisible();
      }
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
