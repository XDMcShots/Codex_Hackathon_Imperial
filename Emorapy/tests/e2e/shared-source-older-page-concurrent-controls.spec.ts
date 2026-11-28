import { expect, test } from "@playwright/test";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

for (const mode of ["older", "equal"] as const) {
  test(`[EMO-ACTIVE-070] concurrent head rejects ${mode} older-page response without a connection hold`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !process.env.DATABASE_URL
    ) {
      throw new Error("isolated fake required");
    }
    await attestTestDatabaseTarget(
      parseTestDatabaseEnvironment(process.env).DATABASE_URL,
    );
    const identity = `source_older_concurrent_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await daniel.newPage();
    let releaseOlder = () => {};
    try {
      await Promise.all([
        startSession(await maya.newPage(), "Maya"),
        startSession(page, "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      let current = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      for (let index = 0; index < 51; index += 1) {
        const response = await maya.request.post(
          `/api/rooms/${roomId}/messages`,
          {
            headers: {
              "Idempotency-Key": `${identity}_history_${index}`,
              "X-Emorapy-Expected-Principal": mayaId,
            },
            data: {
              text: `Fictional older message ${index}.`,
              clientMessageId: crypto.randomUUID(),
              expectedRoomVersion: current.roomVersion,
              facilitatorRequested: false,
            },
          },
        );
        expect(response.status()).toBe(200);
        current = (await response.json()).data as RoomReadModel;
      }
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
      const baselineResponse = await daniel.request.get(`/api/rooms/${roomId}`);
      expect(baselineResponse.status()).toBe(200);
      const baseline = (await baselineResponse.json()).data as RoomReadModel;
      expect(baseline.olderCursor).toBeTruthy();
      expect(baseline.sharedFrame).not.toBeNull();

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
      const frameNotice = page
        .getByLabel("Room messages", { exact: true })
        .getByText("A shared summary is ready.", { exact: true });
      await expect(frameNotice).toBeVisible();
      const olderGate = new Promise<void>((resolve) => {
        releaseOlder = resolve;
      });
      let olderStarted = false;
      let olderFetched = false;
      let olderVersion = 0;
      let olderMessages: RoomReadModel["messages"] = [];
      let sourcePosts = 0;
      let aiPosts = 0;
      let messagePosts = 0;
      await page.route(
        (url) =>
          url.pathname.includes("/shared-claims/") &&
          url.pathname.endsWith("/corrections"),
        async (route) => {
          sourcePosts += 1;
          await route.continue();
        },
      );
      await page.route(
        (url) =>
          url.pathname.endsWith("/frames/runs") ||
          url.pathname.endsWith("/interventions/guide"),
        async (route) => {
          aiPosts += 1;
          await route.continue();
        },
      );
      await page.route(
        (url) => url.pathname === `/api/rooms/${roomId}/messages`,
        async (route) => {
          if (route.request().method() === "POST") messagePosts += 1;
          await route.continue();
        },
      );
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${roomId}` &&
          url.searchParams.has("cursor"),
        async (route) => {
          olderStarted = true;
          if (mode === "equal") await olderGate;
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const older = (await response.json()).data as RoomReadModel;
          olderVersion = older.roomVersion;
          olderMessages = older.messages;
          olderFetched = true;
          if (mode === "older") await olderGate;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      await page.getByRole("button", { name: "Load older messages" }).click();
      await expect.poll(() => olderStarted).toBe(true);
      if (mode === "older") await expect.poll(() => olderFetched).toBe(true);

      const composer = page.getByLabel("Message the room");
      const humanText = `Fictional human message advances the head for ${mode}.`;
      await composer.fill(humanText);
      const sent = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
      );
      await page.getByRole("button", { name: "Send message" }).click();
      const sentResponse = await sent;
      expect(sentResponse.status()).toBe(200);
      const sentRoom = (await sentResponse.json()).data as RoomReadModel;
      expect(sentRoom.roomVersion).toBe(baseline.roomVersion + 1);
      await expect(page.getByText(humanText, { exact: true })).toBeVisible();
      const draft = "Fictional unsent human draft remains available.";
      await composer.fill(draft);

      releaseOlder();
      await expect.poll(() => olderFetched).toBe(true);
      expect(olderVersion).toBe(
        mode === "older" ? baseline.roomVersion : sentRoom.roomVersion,
      );
      const currentIds = new Set(
        sentRoom.messages.map((message) => message.id),
      );
      const olderOnly = olderMessages.find(
        (message) => !currentIds.has(message.id),
      );
      if (!olderOnly) throw new Error("Expected an older-page-only message");
      await expect(
        page.getByText("Room changed. Load older messages again.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.locator(`[data-message-id="${olderOnly.id}"]`),
      ).toHaveCount(0);
      await expect(
        page.locator("[data-connection-reconciliation='pending']"),
      ).toHaveCount(0);
      await expect(frameNotice).toBeVisible();
      await expect(page.getByText(humanText, { exact: true })).toBeVisible();
      await expect(composer).toHaveValue(draft);
      expect(messagePosts).toBe(1);
      expect(sourcePosts).toBe(0);
      expect(aiPosts).toBe(0);
    } finally {
      releaseOlder();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
