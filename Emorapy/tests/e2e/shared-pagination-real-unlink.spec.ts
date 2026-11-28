import { expect, test } from "@playwright/test";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["real-unlink", "normal", "controlled-500"] as const) {
  test(`[ACTIVE-068] older Room page after ${mode}`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const identity = `page_unlink_${mode.replaceAll("-", "_")}_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
      expect(roomResponse.status()).toBe(200);
      const room = (await roomResponse.json()).data as RoomReadModel;
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const draft = `Fictional unsent Room draft ${mode}`;
      const latest = `Fictional latest Room text ${mode}`;
      const oldest = `Fictional oldest Room text ${mode}`;
      let version = room.roomVersion;
      for (let index = 0; index < 51; index++) {
        const response = await maya.request.post(
          `/api/rooms/${room.roomId}/messages`,
          {
            headers: {
              "Idempotency-Key": `${identity}_message_${index}`,
              "X-Emorapy-Expected-Principal": mayaId,
            },
            data: {
              text:
                index === 0
                  ? oldest
                  : index === 50
                    ? latest
                    : `Fictional Room history ${index}`,
              clientMessageId: crypto.randomUUID(),
              expectedRoomVersion: version,
              facilitatorRequested: false,
            },
          },
        );
        expect(response.status()).toBe(200);
        version = ((await response.json()).data as RoomReadModel).roomVersion;
      }
      await page.addInitScript(() => {
        class HeldEventSource extends EventTarget {
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            queueMicrotask(() => {
              if (this.readyState !== 2) {
                this.readyState = 1;
                this.onopen?.(new Event("open"));
              }
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
      });
      await page.goto(`/rooms/${room.roomId}`);
      await expect(page.getByText(latest, { exact: true })).toBeVisible();
      await page.getByLabel("Message the room").fill(draft);
      const key = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
      const stored = () =>
        page.evaluate((storageKey) => {
          const value = sessionStorage.getItem(storageKey);
          return value ? JSON.parse(value).text : null;
        }, key);
      await expect.poll(stored).toBe(draft);
      const older = page.getByRole("button", { name: "Load older messages" });
      await expect(older).toBeVisible();
      let messagePosts = 0,
        aiPosts = 0;
      const allPosts: string[] = [];
      page.on("request", (request) => {
        if (request.method() !== "POST") return;
        const path = new URL(request.url()).pathname;
        allPosts.push(path);
        if (/\/messages$/.test(path)) messagePosts++;
        if (/\/(runs|mentions|interventions)$/.test(path)) aiPosts++;
      });
      if (mode === "real-unlink") {
        const lifecycle = await daniel.request.get(
          `/api/relationships/${room.relationshipId}/lifecycle`,
        );
        expect(lifecycle.status()).toBe(200);
        const before = (await lifecycle.json()).data;
        expect(before.status).toBe("linked");
        const unlink = await daniel.request.post(
          `/api/relationships/${room.relationshipId}/unlink`,
          {
            headers: { "Idempotency-Key": `${identity}_unlink` },
            data: { expectedVersion: before.version },
          },
        );
        expect(unlink.status()).toBe(200);
        expect((await unlink.json()).data.status).toBe("unlinked");
        await expect(page.getByText(latest, { exact: true })).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      }
      if (mode === "controlled-500")
        await page.route(
          (url) =>
            url.pathname === `/api/rooms/${room.roomId}` &&
            url.searchParams.has("cursor"),
          (route) =>
            route.fulfill({
              status: 500,
              json: { error: { code: "internal_failure" } },
            }),
        );
      const responsePromise = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === `/api/rooms/${room.roomId}` &&
          url.searchParams.has("cursor")
        );
      });
      await older.click();
      const response = await responsePromise;
      const body = await response.json();
      console.log(
        JSON.stringify({
          mode,
          status: response.status(),
          code: body.error?.code ?? null,
          messagePosts,
          aiPosts,
        }),
      );
      if (mode === "real-unlink") {
        expect(response.status()).toBe(410);
        expect(body.error?.code).toBe("relationship_unlinked");
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(page.getByText(latest, { exact: true })).toHaveCount(0);
        await expect(page.getByLabel("Message the room")).toHaveCount(0);
        await expect(page.getByLabel("Preserved unsent draft")).toHaveCount(0);
      } else if (mode === "controlled-500") {
        expect(response.status()).toBe(500);
        await expect(
          page.getByText("The room could not refresh."),
        ).toBeVisible();
        await expect(older).toBeEnabled();
        await expect(page.getByText(latest, { exact: true })).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      } else {
        expect(response.status()).toBe(200);
        await expect(page.getByText(oldest, { exact: true })).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      }
      expect(await stored()).toBe(draft);
      expect(messagePosts).toBe(0);
      expect(aiPosts).toBe(0);
      expect(allPosts).toEqual([]);
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
