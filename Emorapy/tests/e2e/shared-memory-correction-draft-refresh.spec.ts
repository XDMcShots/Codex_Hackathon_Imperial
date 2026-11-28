import { expect, test, type Page } from "@playwright/test";

import type {
  SharedMemoryActorReadModel,
  SharedMemoryItemReadModel,
} from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";

import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

async function showMemory(page: Page) {
  await openDetailsPath(page, "Context & AI settings");
  const panel = page.getByTestId("shared-memory-panel");
  if ((await panel.count()) === 0) return panel;
  const outer = panel.locator("xpath=..");
  if ((await outer.getAttribute("open")) === null) {
    await outer.locator(":scope > summary").click();
  }
  if ((await panel.getAttribute("open")) === null) {
    await panel.locator(":scope > summary").click();
  }
  return panel;
}

for (const readOutcome of ["failure", "held"] as const) {
  test(`[EMO-ACTIVE-071] a source correction draft survives a ${readOutcome} memory read without authorizing the stale item`, async ({
    baseURL,
    browser,
  }) => {
    test.fixme(
      true,
      "ACTIVE-071 lacks projection and editor recovery compatible with the ACTIVE-068 session boundary.",
    );
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `memory_editor_${readOutcome}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const viewer = await maya.newPage();
    const other = await daniel.newPage();
    let releaseMemory = () => {};
    try {
      await Promise.all([
        startSession(viewer, "Maya"),
        startSession(other, "Daniel"),
      ]);
      const caseId = await openNoPlanOutcome(maya, daniel, identity);
      await viewer.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(viewer, "FICTIONAL_MEMORY_PRIVATE_CANARY");
      await viewer
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await viewer
        .getByRole("button", { name: "Review exact shared effect" })
        .click();
      const wording = "I need a clear update when a shared plan changes.";
      await viewer
        .getByLabel("Exact wording under private review")
        .fill(wording);
      await viewer.getByRole("button", { name: "Save shared wording" }).click();
      await expect(
        viewer.getByText(
          "The exact wording was saved as a new private, unapproved version.",
          { exact: true },
        ),
      ).toBeVisible();
      await viewer
        .getByRole("button", { name: "Approve exact shared effect" })
        .click();
      await expect(
        viewer.getByText("Current proposal status: active.", { exact: false }),
      ).toBeVisible();

      const initialMemory = await maya.request.get(
        `/api/cases/${caseId}/shared-memory`,
      );
      expect(initialMemory.status()).toBe(200);
      const firstMemory = (await initialMemory.json())
        .data as SharedMemoryActorReadModel;
      const item = firstMemory.shared.items.find(
        (candidate) =>
          candidate.exactText === wording && candidate.status === "active",
      );
      if (!item) throw new Error("Expected Maya's active shared-memory item.");
      expect(item.availableActions).toContain("withdraw");
      const roomRead = await maya.request.get(`/api/cases/${caseId}/room`);
      expect(roomRead.status()).toBe(200);
      const baseline = (await roomRead.json()).data as RoomReadModel;

      // The test intentionally withholds events so the authorized manual Room
      // read, rather than SSE, triggers the child memory refresh.
      await viewer.addInitScript(() => {
        class HeldEventSource extends EventTarget {
          onopen = null;
          onerror = null;
          constructor() {
            super();
            (
              window as unknown as { heldRoomSource: EventTarget }
            ).heldRoomSource = this;
          }
          close() {}
        }
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
      });
      const initialViewerMemory = viewer.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === `/api/cases/${caseId}/shared-memory`
        );
      });
      await viewer.goto(`/rooms/${baseline.roomId}`);
      expect((await initialViewerMemory).status()).toBe(200);
      await expect
        .poll(() =>
          viewer.evaluate(() =>
            Boolean(
              (window as unknown as { heldRoomSource?: EventTarget })
                .heldRoomSource,
            ),
          ),
        )
        .toBe(true);
      const panel = await showMemory(viewer);
      const active = panel
        .locator('article[data-status="active"]')
        .filter({ hasText: wording });
      await expect(active).toBeVisible();
      await expect(
        active.getByRole("button", { name: "Withdraw future use" }),
      ).toBeEnabled();
      await active.getByRole("button", { name: "Propose correction" }).click();
      const correctionDraft = "A fictional unsent correction kept for review.";
      await viewer.getByLabel("Corrected exact wording").fill(correctionDraft);
      await expect(
        viewer.getByRole("button", { name: "Start correction" }),
      ).toBeEnabled();
      await viewer.getByRole("button", { name: "Close Room tools" }).click();
      const draft = "A fictional unsent human draft during memory refresh.";
      await viewer.getByLabel("Message the room").fill(draft);

      let memoryReads = 0;
      let heldMemory: SharedMemoryActorReadModel | null = null;
      let memoryWrites = 0;
      let aiWrites = 0;
      viewer.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (path.startsWith(`/api/cases/${caseId}/shared-memory`))
          memoryWrites += 1;
        if (
          path.startsWith(`/api/cases/${caseId}/interventions`) ||
          path === `/api/cases/${caseId}/frames/runs`
        )
          aiWrites += 1;
      });
      const gate = new Promise<void>((resolve) => {
        releaseMemory = resolve;
      });
      await viewer.route(
        (url) => url.pathname === `/api/cases/${caseId}/shared-memory`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          memoryReads += 1;
          if (readOutcome === "failure") {
            return route.fulfill({
              status: 503,
              json: { error: { code: "internal_failure" } },
            });
          }
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          heldMemory = (await response.json())
            .data as SharedMemoryActorReadModel;
          await gate;
          await route.fulfill({ response });
        },
      );

      const withdrawal = await daniel.request.post(
        `/api/cases/${caseId}/shared-memory/items/${item.id}/withdraw`,
        {
          headers: { "Idempotency-Key": `${identity}_withdraw` },
          data: { expectedItemVersion: item.version },
        },
      );
      expect(withdrawal.status()).toBe(200);
      const currentMemory = await maya.request.get(
        `/api/cases/${caseId}/shared-memory`,
      );
      expect(currentMemory.status()).toBe(200);
      const authoritative = (await currentMemory.json())
        .data as SharedMemoryActorReadModel;
      const withdrawn = authoritative.shared.items.find(
        (candidate) => candidate.id === item.id,
      );
      expect(withdrawn).toMatchObject({
        id: item.id,
        version: item.version + 1,
        status: "withdrawn",
      });
      const currentRoom = await maya.request.get(
        `/api/rooms/${baseline.roomId}`,
      );
      expect(currentRoom.status()).toBe(200);
      const updated = (await currentRoom.json()).data as RoomReadModel;
      expect(updated.roomVersion).toBeGreaterThan(baseline.roomVersion);

      await openDetailsPath(viewer, "Room settings");
      const failedMemoryRead =
        readOutcome === "failure"
          ? viewer.waitForResponse((response) => {
              const url = new URL(response.url());
              return (
                response.request().method() === "GET" &&
                url.pathname === `/api/cases/${caseId}/shared-memory`
              );
            })
          : null;
      const head = viewer.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === `/api/rooms/${baseline.roomId}` &&
          !url.searchParams.has("cursor")
        );
      });
      await viewer.getByRole("button", { name: "Refresh messages" }).click();
      const refreshed = await head;
      expect(refreshed.status()).toBe(200);
      expect(((await refreshed.json()).data as RoomReadModel).roomVersion).toBe(
        updated.roomVersion,
      );
      await expect.poll(() => memoryReads).toBeGreaterThanOrEqual(1);
      if (failedMemoryRead) expect((await failedMemoryRead).status()).toBe(503);
      if (readOutcome === "held") {
        await expect.poll(() => heldMemory).not.toBeNull();
        expect(
          (heldMemory as SharedMemoryActorReadModel | null)?.shared.items.find(
            (candidate: SharedMemoryItemReadModel) => candidate.id === item.id,
          ),
        ).toMatchObject({ version: item.version + 1, status: "withdrawn" });
      }

      await showMemory(viewer);
      // Keep the unsent correction as an editable draft without presenting the
      // old item or its mutation controls as authorized current state.
      await expect(
        panel.getByText("Active", { exact: true }),
      ).not.toBeVisible();
      await expect(
        panel.locator("blockquote").filter({ hasText: wording }),
      ).not.toBeVisible();
      await expect(
        panel.getByRole("button", { name: "Withdraw future use" }),
      ).not.toBeVisible();
      const editor = viewer.getByLabel("Corrected exact wording");
      await expect(editor).toBeVisible();
      await expect(editor).toHaveValue(correctionDraft);
      await expect(
        viewer.getByRole("button", { name: "Start correction" }),
      ).toBeDisabled();
      await expect(viewer.getByLabel("Message the room")).toHaveValue(draft);
      await expect(
        viewer.getByRole("button", { name: "Safety & leave" }),
      ).toBeVisible();
      expect(memoryWrites).toBe(0);
      expect(aiWrites).toBe(0);

      if (readOutcome === "held") {
        const freshRead = viewer.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            response.request().method() === "GET" &&
            url.pathname === `/api/cases/${caseId}/shared-memory`
          );
        });
        releaseMemory();
        expect((await freshRead).status()).toBe(200);
        await expect(
          panel.getByText("Withdrawn", { exact: true }),
        ).toBeVisible();
        await expect(editor).toBeVisible();
        await expect(editor).toHaveValue(correctionDraft);
        await expect(
          viewer.getByRole("button", { name: "Start correction" }),
        ).toBeDisabled();
        expect(memoryWrites).toBe(0);
        expect(aiWrites).toBe(0);
      }
    } finally {
      releaseMemory();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
