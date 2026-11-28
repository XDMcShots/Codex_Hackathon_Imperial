import { expect, test } from "@playwright/test";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["real-401", "controlled-403", "controlled-500"] as const) {
  test(`[ACTIVE-082] closed Room closure GET ${mode}`, async ({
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
    await attestTestDatabaseTarget(
      parseTestDatabaseEnvironment(process.env).DATABASE_URL,
    );
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    let releaseLifecycle = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lifecycleGate = new Promise<void>((resolve) => {
      releaseLifecycle = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `closed_room_401_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const initial = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const key = `emorapy:room-draft:v1:${actor}:${initial.roomId}`;
      expect(
        (
          await maya.request.post("/api/private/threads", {
            headers: { "Idempotency-Key": `${identity}_thread` },
          })
        ).status(),
      ).toBe(200);
      const canary = "Fictional closed Room historical message.";
      const message = await maya.request.post(
        `/api/rooms/${initial.roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `${identity}_message`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: {
            text: canary,
            clientMessageId: crypto.randomUUID(),
            expectedRoomVersion: initial.roomVersion,
            facilitatorRequested: false,
          },
        },
      );
      expect(message.status()).toBe(200);
      const afterMessage = (await message.json()).data as RoomReadModel;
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
      const draft = "Fictional unsent human draft before closure.";
      await page.getByLabel("Message the room").fill(draft);
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          key,
        );
      await expect.poll(stored).toBe(draft);
      const closed = await daniel.request.post(`/api/cases/${caseId}/closure`, {
        headers: { "Idempotency-Key": `${identity}_close` },
        data: { expectedCaseVersion: afterMessage.roomVersion },
      });
      expect(closed.status()).toBe(200);
      const read = await maya.request.get(`/api/rooms/${initial.roomId}`);
      expect(read.status()).toBe(200);
      expect((await read.json()).data).toMatchObject({
        interaction: "read_only",
        readOnlyReason: "case_closed",
      });
      let observedStatus = 0;
      let requests = 0;
      const other401: string[] = [];
      page.on("response", (response) => {
        if (
          response.status() === 401 &&
          new URL(response.url()).pathname !== `/api/cases/${caseId}/closure`
        )
          other401.push(new URL(response.url()).pathname);
      });
      await page.route(
        `**/api/relationships/${initial.relationshipId}/lifecycle`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          await lifecycleGate;
          return route.abort();
        },
      );
      await page.route(`**/api/cases/${caseId}/closure`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        requests++;
        await gate;
        if (mode === "real-401") {
          const response = await route.fetch({
            headers: { ...route.request().headers(), cookie: "" },
          });
          observedStatus = response.status();
          return route.fulfill({ response });
        }
        observedStatus = mode === "controlled-403" ? 403 : 500;
        return route.fulfill({
          status: observedStatus,
          json: {
            error: {
              code:
                mode === "controlled-403" ? "forbidden" : "internal_failure",
            },
          },
        });
      });
      await page.goto(`/rooms/${initial.roomId}`);
      await expect.poll(() => requests).toBe(1);
      await expect(page.getByText(canary, { exact: true })).toBeVisible();
      await expect(page.getByLabel("Preserved unsent draft")).toHaveValue(
        draft,
      );
      const sidebar = page.getByRole("navigation", {
        name: "Conversation history",
      });
      const metadata = sidebar.locator("[data-thread-id]").first();
      await expect(metadata).toBeVisible();
      if (mode === "real-401") await maya.clearCookies();
      const delivered = page.waitForResponse(
        (r) =>
          r.request().method() === "GET" &&
          new URL(r.url()).pathname === `/api/cases/${caseId}/closure`,
      );
      release();
      expect((await delivered).status()).toBe(
        mode === "real-401" ? 401 : mode === "controlled-403" ? 403 : 500,
      );
      await expect
        .poll(() => observedStatus)
        .toBe(
          mode === "real-401" ? 401 : mode === "controlled-403" ? 403 : 500,
        );
      await expect.poll(() => requests).toBe(1);
      await expect.poll(stored).toBe(draft);
      expect(other401).toEqual([]);
      expect(requests).toBe(1);
      console.log(
        JSON.stringify({
          mode,
          status: observedStatus,
          other401,
          sidebarVisible: await metadata.isVisible(),
          messageVisible: await page
            .getByText(canary, { exact: true })
            .isVisible(),
          draft: (await stored()) === draft,
        }),
      );
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toBeVisible({ timeout: 2000 });
        await expect(metadata).toBeHidden();
        await expect(page.getByText(canary, { exact: true })).toBeHidden();
      } else {
        await expect(metadata).toBeVisible();
        await expect(page.getByText(canary, { exact: true })).toBeVisible();
        await expect(
          page.getByRole("heading", {
            name: /reload this room to continue|sign in to continue/i,
          }),
        ).toHaveCount(0);
      }
    } finally {
      release();
      releaseLifecycle();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
