import { expect, test } from "@playwright/test";

import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import type { RoomReadModel } from "@/shared/contracts/room";
import { startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const switched of [true, false]) {
  test(`[ACTIVE-071] ${switched ? "hidden identity switch" : "same-actor visible"} fences initial Memory read`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL)
      throw new Error("An isolated fictional environment is required.");
    const identity = `memory_initial_visibility_${switched}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const other = await daniel.newPage();
    let releaseMemory = () => {};
    let releaseGuard = () => {};
    const memoryGate = new Promise<void>((resolve) => {
      releaseMemory = resolve;
    });
    const guardGate = new Promise<void>((resolve) => {
      releaseGuard = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(other, "Daniel"),
      ]);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const caseId = await openNoPlanOutcome(maya, daniel, identity);
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(page, "FICTIONAL_VISIBILITY_PRIVATE_SOURCE");
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await page
        .getByRole("button", { name: "Review exact shared effect" })
        .click();
      await page
        .getByRole("button", { name: "Approve exact shared effect" })
        .click();
      await expect(
        page.getByText("Current proposal status: active.", { exact: false }),
      ).toBeVisible();
      const path = `/api/cases/${caseId}/shared-memory`;
      const before = (await (await maya.request.get(path)).json())
        .data as SharedMemoryActorReadModel;
      const item = before.shared.items.find(
        (entry) => entry.status === "active",
      );
      if (!item) throw new Error("Expected an active source-owned item.");
      const privateCorrection =
        "FICTIONAL_MAYA_UNAPPROVED_CORRECTION_VISIBILITY";
      const correction = await maya.request.post(
        `/api/cases/${caseId}/shared-memory/items/${item.id}/corrections`,
        {
          headers: { "Idempotency-Key": `${identity}_correct` },
          data: {
            expectedItemVersion: item.version,
            exactText: privateCorrection,
          },
        },
      );
      expect(correction.status()).toBe(200);
      const partnerMemory = await daniel.request.get(path);
      expect(partnerMemory.status()).toBe(200);
      expect(JSON.stringify(await partnerMemory.json())).not.toContain(
        privateCorrection,
      );
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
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
      let memoryHeld = false;
      let guardHeld = false;
      let guardStatus = 0;
      let guardActor = "";
      let writes = 0;
      let trackWrites = false;
      page.on("request", (request) => {
        if (!trackWrites || request.method() !== "POST") return;
        const pathname = new URL(request.url()).pathname;
        if (
          pathname.startsWith(`/api/cases/${caseId}/shared-memory`) ||
          pathname.startsWith(`/api/cases/${caseId}/interventions`) ||
          pathname === `/api/cases/${caseId}/frames/runs`
        )
          writes++;
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = (await response.json())
          .data as SharedMemoryActorReadModel;
        expect(JSON.stringify(payload)).toContain(privateCorrection);
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          mayaId,
        );
        memoryHeld = true;
        await memoryGate;
        await route.fulfill({ response }).catch(() => undefined);
      });
      await page.goto(`/rooms/${room.roomId}`);
      await expect.poll(() => memoryHeld).toBe(true);
      const panel = page.getByTestId("shared-memory-panel");
      await openDetailsPath(page, "Context & AI settings");
      const outer = panel.locator("xpath=..");
      if ((await outer.getAttribute("open")) === null)
        await outer.locator(":scope > summary").click();
      if ((await panel.getAttribute("open")) === null)
        await panel.locator(":scope > summary").click();
      await expect(
        panel.getByText(privateCorrection, { exact: true }),
      ).toHaveCount(0);
      trackWrites = true;
      if (switched) {
        await page.route("**/api/me", async (route) => {
          const response = await route.fetch();
          guardStatus = response.status();
          guardActor = (await response.json()).data.id;
          guardHeld = true;
          await guardGate;
          await route.fulfill({ response }).catch(() => undefined);
        });
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
          Object.defineProperty(document, "hasFocus", {
            configurable: true,
            value: () => true,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        const switchResult = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switchResult.status()).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "visible",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await expect.poll(() => guardHeld).toBe(true);
        expect(guardStatus).toBe(200);
        expect(guardActor).toBe(danielId);
      }
      const delivered = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === path,
      );
      releaseMemory();
      expect((await delivered).status()).toBe(200);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      expect(writes).toBe(0);
      if (switched) {
        await expect(
          panel.getByText(privateCorrection, { exact: true }),
        ).toHaveCount(0);
        await expect(page.getByLabel("Corrected exact wording")).toHaveCount(0);
      } else {
        await expect(
          panel.getByText(privateCorrection, { exact: true }),
        ).toBeVisible();
      }
    } finally {
      releaseMemory();
      releaseGuard();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
