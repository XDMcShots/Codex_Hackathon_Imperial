import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import { relationshipOverview } from "./support/relationship-state";

for (const mode of ["real-late-pause", "controlled-forbidden"] as const) {
  test(`[ACTIVE-079 diagnostic] ${mode}`, async ({ browser, baseURL }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake required");
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    let start = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispatchGate = new Promise<void>((resolve) => {
      start = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `long_history_late_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const key = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      const { lifecycle } = await relationshipOverview(maya);
      if (!lifecycle) throw new Error("Expected fictional relationship");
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
      await page.goto(`/rooms/${room.roomId}`);
      const draft = "FICTIONAL_LATE_LONG_HISTORY_DRAFT";
      await page.getByLabel("Message the room").fill(draft);
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          key,
        );
      await expect.poll(stored).toBe(draft);
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Shared long history",
      );
      await expect(
        page.getByRole("button", { name: "Propose future shared history" }),
      ).toBeVisible();
      let received = 0;
      let code = "";
      let intercepted = false;
      let delivered = false;
      await page.route(
        `**/api/rooms/${room.roomId}/long-history-charters`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          intercepted = true;
          await dispatchGate;
          if (mode === "real-late-pause") {
            const response = await route.fetch();
            received = response.status();
            code = (await response.json()).error?.code ?? "";
            await gate;
            await route.fulfill({ response });
          } else {
            received = 403;
            code = "forbidden";
            await gate;
            await route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "This action is unavailable.",
                },
              },
            });
          }
          delivered = true;
        },
      );
      await page
        .getByRole("button", { name: "Propose future shared history" })
        .click();
      await expect.poll(() => intercepted).toBe(true);
      if (mode === "real-late-pause") {
        const paused = await daniel.request.post(
          `/api/relationships/${lifecycle.id}/pause`,
          {
            headers: { "Idempotency-Key": `${identity}_pause` },
            data: { expectedVersion: lifecycle.version },
          },
        );
        expect(paused.status()).toBe(200);
      }
      start();
      await expect.poll(() => received).not.toBe(0);
      if (mode === "real-late-pause") {
        expect(received).toBe(423);
        expect(code).toBe("relationship_paused");
        await page.evaluate(() => window.dispatchEvent(new Event("offline")));
        await expect(
          page.getByText(/offline\. your draft stays on this device/i),
        ).toBeVisible();
      } else {
        expect(received).toBe(403);
        expect(code).toBe("forbidden");
      }
      release();
      await expect.poll(() => delivered).toBe(true);
      if (mode === "real-late-pause") {
        await expect
          .soft(
            page.getByRole("heading", {
              name: "Reload this room to continue.",
            }),
          )
          .toBeVisible({ timeout: 3000 });
        await expect.soft(page.getByLabel("Message the room")).toHaveCount(0);
      } else {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      }
      await expect.poll(stored).toBe(draft);
      console.log(
        JSON.stringify({
          mode,
          received,
          code,
          draftPreserved: (await stored()) === draft,
        }),
      );
    } finally {
      start();
      release();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
