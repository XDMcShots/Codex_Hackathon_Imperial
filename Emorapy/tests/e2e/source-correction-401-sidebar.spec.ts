import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["switched-real-401", "controlled-403"] as const) {
  test(`[ACTIVE-070/082] source correction ${mode} applies correct sidebar scope`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
    const identity = `source_sidebar_${mode.replaceAll("-", "_")}_${Date.now()}`;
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
      const current = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      const frame = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: current.roomVersion,
            expectedCharterVersion: current.charter.version,
          },
        },
      );
      expect(frame.status()).toBe(200);
      const beforeResponse = await observer.request.get(`/api/rooms/${roomId}`);
      expect(beforeResponse.status()).toBe(200);
      const before = (await beforeResponse.json()).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const other = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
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
      const draft = "FICTIONAL_SOURCE_CHANGE_SIDEBAR_DRAFT";
      await composer.fill(draft);
      const storageKey = `emorapy:room-draft:v1:${actor}:${roomId}`;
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
      const frameCard = await openDetailsPath(page, "Shared summary");
      await frameCard
        .getByText("See where each point came from", { exact: true })
        .click();
      const source = frameCard
        .locator("article")
        .filter({
          has: page.getByRole("button", { name: "Correct my source" }),
        })
        .first();
      await source.getByRole("button", { name: "Correct my source" }).click();
      await source
        .getByLabel("Exact corrected wording")
        .fill("Fictional revised source wording.");
      await source.getByLabel("Source label").selectOption("perspective");
      if (mode === "switched-real-401") {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          other,
        );
      } else {
        await page.route(
          `**/api/cases/${caseId}/shared-claims/*/corrections`,
          (route) =>
            route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional action control.",
                },
              },
            }),
          { times: 1 },
        );
      }
      let correctionPosts = 0;
      let generationPosts = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST") return;
        if (
          path.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
          path.endsWith("/corrections")
        )
          correctionPosts++;
        if (path === `/api/cases/${caseId}/interventions`) generationPosts++;
      });
      const response = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "POST" &&
          new URL(candidate.url()).pathname.endsWith("/corrections"),
      );
      await source
        .getByRole("button", { name: "Save exact correction" })
        .click();
      const denied = await response;
      expect(denied.status()).toBe(mode === "switched-real-401" ? 401 : 403);
      expect(denied.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      const afterResponse = await observer.request.get(`/api/rooms/${roomId}`);
      expect(afterResponse.status()).toBe(200);
      const after = (await afterResponse.json()).data as RoomReadModel;
      expect(after.roomVersion).toBe(before.roomVersion);
      expect(after.sharedFrame?.id).toBe(before.sharedFrame?.id);
      expect(correctionPosts).toBe(1);
      expect(generationPosts).toBe(0);
      await expect.poll(storedDraft).toBe(draft);
      await expect(
        page.getByRole("heading", { name: "Reload this room to continue." }),
      ).toBeVisible();
      await expect(composer).toBeHidden();
      if (mode === "switched-real-401")
        await expect.soft(metadata).toBeHidden({ timeout: 2_000 });
      else await expect(metadata).toBeVisible();
    } finally {
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
