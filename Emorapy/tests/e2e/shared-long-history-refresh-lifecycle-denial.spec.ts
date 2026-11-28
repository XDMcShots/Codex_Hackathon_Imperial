import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["real-pause", "controlled-403"] as const) {
  test(`[ACTIVE-079] explicit history refresh ${mode} distinguishes lifecycle denial`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(90_000);
    const { origin: baseURL, databaseUrl } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let captured = 0;
    let actorHeader: string | undefined;
    let writes = 0;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `history_refresh_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const path = `/api/rooms/${room.roomId}/long-history-charters`;
      const proposed = await daniel.request.post(path, {
        headers: { "Idempotency-Key": `${identity}_proposal` },
        data: {
          retrospectiveGrant: null,
          expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
          reviewAt: new Date(Date.now() + 14 * 86400_000).toISOString(),
        },
      });
      expect(proposed.status()).toBe(200);
      const charter = (await proposed.json()).data.currentCharter;
      expect(charter.status).toBe("pending");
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
      const draft = "FICTIONAL_HUMAN_DRAFT_REFRESH_BOUNDARIES";
      const composer = page.getByLabel("Message the room");
      await composer.fill(draft);
      const key = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      const stored = () =>
        page.evaluate(
          (storageKey) =>
            JSON.parse(sessionStorage.getItem(storageKey) ?? "null")?.text,
          key,
        );
      await expect.poll(stored).toBe(draft);
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Shared long history",
      );
      const panel = page.getByLabel("Shared long-history authority");
      await expect(
        panel.getByText("Status: pending", { exact: false }),
      ).toBeVisible();
      await expect(
        panel.getByRole("button", { name: "Approve exact proposal" }),
      ).toBeVisible();
      page.on("request", (request) => {
        const pathname = new URL(request.url()).pathname;
        if (
          request.method() === "POST" &&
          (pathname.startsWith(`/api/rooms/${room.roomId}/`) ||
            pathname.startsWith(`/api/cases/${caseId}/`))
        )
          writes++;
      });
      let started = false;
      let errorCode: string | undefined;
      await page.route(
        `**${path}`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          actorHeader = route.request().headers()[
            "x-emorapy-expected-principal"
          ];
          started = true;
          if (mode === "controlled-403") {
            captured = 403;
            await route.fulfill({
              status: 403,
              json: { error: { code: "forbidden" } },
            });
            return;
          }
          await gate;
          const response = await route.fetch();
          captured = response.status();
          errorCode = (await response.json()).error?.code;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      const delivered = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === path,
      );
      await panel
        .getByRole("button", { name: "Refresh long-history authority" })
        .click();
      await expect.poll(() => started).toBe(true);
      if (mode === "real-pause") {
        const lifecycleResponse = await daniel.request.get(
          `/api/relationships/${room.relationshipId}/lifecycle`,
        );
        expect(lifecycleResponse.status()).toBe(200);
        const lifecycle = (await lifecycleResponse.json()).data;
        const paused = await daniel.request.post(
          `/api/relationships/${room.relationshipId}/pause`,
          {
            headers: { "Idempotency-Key": `${identity}_pause` },
            data: { expectedVersion: lifecycle.version },
          },
        );
        expect(paused.status()).toBe(200);
        expect((await paused.json()).data.status).toBe("paused");
        release();
      }
      expect((await delivered).status()).toBe(
        mode === "real-pause" ? 423 : 403,
      );
      expect(captured).toBe(mode === "real-pause" ? 423 : 403);
      expect(actorHeader).toBe(actor);
      await expect.poll(stored).toBe(draft);
      expect(writes).toBe(0);
      const decisions = await pool.query(
        "select id from room_shared_long_history_charter_decisions where charter_id=$1",
        [charter.id],
      );
      expect(decisions.rows).toHaveLength(0);
      if (mode === "real-pause") {
        expect(errorCode).toBe("relationship_paused");
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(composer).toHaveCount(0);
      } else {
        await expect(
          panel.getByText(
            "Reload this Room to check the current long-history authority.",
            { exact: false },
          ),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
        await expect(composer).toHaveValue(draft);
      }
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
