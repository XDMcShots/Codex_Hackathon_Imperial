import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-071] historical correction is labelled and malformed projections are held", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated local base URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await daniel.newPage();
  try {
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(page, "Daniel"),
    ]);
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    expect(mayaId).not.toBe(danielId);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `memory_own_submission_${Date.now()}`,
    );
    const roomResponse = await daniel.request.get(`/api/cases/${caseId}/room`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    await page.addInitScript(() => {
      class ControlledEventSource extends EventTarget {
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
        value: ControlledEventSource,
      });
    });

    const submittedText = "FICTIONAL_OWN_SUBMITTED_CORRECTION";
    let mode: "valid" | "action" | "source" | "status" | "item" | "marker" =
      "valid";
    await page.route(`**/api/cases/${caseId}/shared-memory`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const payload = await response.json();
      payload.data.shared.proposals = [
        {
          id: "fictional-proposal",
          ...(mode === "marker"
            ? {}
            : { projection: "own_submitted_correction" }),
          status: mode === "status" ? "active" : "correction_pending",
          decisionExpired: false,
          target: "durable_shared_fact",
          sourceUserId: mode === "source" ? danielId : mayaId,
          sourceDisplayName: "Maya",
          exactText: submittedText,
          claimType: "fact",
          effect: {
            audience: "relationship_participants",
            purpose: "future_relationship_support",
            scope: "current_relationship",
            duration: "90_days",
            expectedEffect: "Fictional historical submission.",
            reviewAt: null,
            expiresAt: "2099-01-01T00:00:00.000Z",
          },
          requiredDecision: "accept_or_decline",
          activeItem:
            mode === "item" ? null : { id: "fictional-item", version: 2 },
          availableActions: mode === "action" ? ["accept"] : [],
          ...(mode === "action" && { decisionToken: `sm1.${"a".repeat(43)}` }),
        },
      ];
      payload.data.shared.items = [];
      await route.fulfill({ response, json: payload });
    });

    await page.goto(`/rooms/${room.roomId}`);
    await openDetailsPath(page, "Context & AI settings");
    const panel = page.getByTestId("shared-memory-panel");
    const outer = panel.locator("xpath=..");
    if ((await outer.getAttribute("open")) === null)
      await outer.locator(":scope > summary").click();
    if ((await panel.getAttribute("open")) === null)
      await panel.locator(":scope > summary").click();
    const card = panel.locator("article").filter({ hasText: submittedText });
    await expect(card).toBeVisible();
    await expect(card).toContainText(
      "Your submitted correction · awaiting source review",
    );
    await expect(card.getByRole("button")).toHaveCount(0);
    await expect(card.getByText("Decision", { exact: true })).toHaveCount(0);

    for (mode of ["action", "source", "status", "item", "marker"] as const) {
      await page.goto(`/rooms/${room.roomId}`);
      await expect(
        page
          .getByText(/shared memory.*unavailable|shared memory.*reload/i)
          .first(),
      ).toBeVisible();
      await expect(page.getByText(submittedText, { exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByLabel("Message the room")).toBeVisible();
    }
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
