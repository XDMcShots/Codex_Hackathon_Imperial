import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["switched-real-401", "controlled-423"] as const) {
  test(`[ACTIVE-074/082] charter ${mode} keeps session and lifecycle boundaries separate`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
    const identity = `charter_sidebar_${mode.replaceAll("-", "_")}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const beforeResponse = await observer.request.get(`/api/rooms/${roomId}`);
      expect(beforeResponse.status()).toBe(200);
      const before = (await beforeResponse.json()).data as RoomReadModel;
      const mayaId = (await (await observer.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const storageKey = `emorapy:room-draft:v1:${mayaId}:${roomId}`;
      const privateThread = await maya.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `${identity}_thread` },
      });
      expect(privateThread.status()).toBe(200);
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
      await page.goto(`/rooms/${roomId}`);
      const composer = page.getByLabel("Message the room");
      const draft = "FICTIONAL_CHARTER_SIDEBAR_DRAFT";
      await composer.fill(draft);
      const storedDraft = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          storageKey,
        );
      await expect.poll(storedDraft).toBe(draft);
      const metadata = page
        .getByRole("navigation", { name: "Conversation history" })
        .locator("[data-thread-id]")
        .first();
      await expect(metadata).toBeVisible();
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Emorapy in this Room",
      );
      const ledger = page.getByRole("region", {
        name: "What Emorapy can do here",
      });
      await ledger.getByLabel("Setting").selectOption("listen");
      const submit = ledger.getByRole("button", {
        name: "Propose this change",
      });
      await expect(submit).toBeEnabled();
      if (mode === "switched-real-401") {
        const switched = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
      } else {
        await page.route(
          `**/api/rooms/${roomId}/charters`,
          (route) =>
            route.fulfill({
              status: 423,
              json: {
                error: {
                  code: "relationship_paused",
                  message: "Fictional relationship pause control.",
                },
              },
            }),
          { times: 1 },
        );
      }
      let posts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname === `/api/rooms/${roomId}/charters`
        )
          posts++;
      });
      const response = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "POST" &&
          new URL(candidate.url()).pathname === `/api/rooms/${roomId}/charters`,
      );
      await submit.click();
      const result = await response;
      expect(result.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      expect(result.status()).toBe(mode === "switched-real-401" ? 401 : 423);
      const afterResponse = await observer.request.get(`/api/rooms/${roomId}`);
      expect(afterResponse.status()).toBe(200);
      const after = (await afterResponse.json()).data as RoomReadModel;
      expect(after.roomVersion).toBe(before.roomVersion);
      expect(after.charter.mode).toBe("mention");
      expect(posts).toBe(1);
      await expect.poll(storedDraft).toBe(draft);
      if (mode === "switched-real-401") {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect.soft(metadata).toBeHidden({ timeout: 2_000 });
        await expect.soft(composer).toBeHidden({ timeout: 2_000 });
      } else {
        await expect(
          page.getByText("Fictional relationship pause control."),
        ).toBeVisible();
        await expect(metadata).toBeVisible();
        await expect(composer).toHaveValue(draft);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
