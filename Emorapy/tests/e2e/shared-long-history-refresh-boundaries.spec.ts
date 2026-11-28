import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of [
  "held-success",
  "real-401",
  "controlled-403",
  "controlled-500",
  "freshness-change",
] as const) {
  test(`[ACTIVE-079] explicit history refresh ${mode} preserves authority boundaries`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake environment required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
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
      await page.route(
        `**${path}`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          actorHeader = route.request().headers()[
            "x-emorapy-expected-principal"
          ];
          if (mode === "controlled-403" || mode === "controlled-500") {
            captured = mode === "controlled-403" ? 403 : 500;
            await route.fulfill({
              status: captured,
              json: {
                error: {
                  code:
                    mode === "controlled-403"
                      ? "forbidden"
                      : "internal_failure",
                },
              },
            });
            return;
          }
          const response = await route.fetch(
            mode === "real-401"
              ? { headers: { ...route.request().headers(), cookie: "" } }
              : {},
          );
          captured = response.status();
          if (mode === "held-success" || mode === "freshness-change")
            await gate;
          await route.fulfill({ response }).catch(() => undefined);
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
      await expect
        .poll(() => captured)
        .toBe(
          mode === "real-401"
            ? 401
            : mode === "controlled-403"
              ? 403
              : mode === "controlled-500"
                ? 500
                : 200,
        );
      expect(actorHeader).toBe(actor);
      if (mode === "held-success" || mode === "freshness-change") {
        await expect(
          panel.getByText("Status: pending", { exact: false }),
        ).toHaveCount(0);
        await expect(
          panel.getByRole("button", { name: "Approve exact proposal" }),
        ).toHaveCount(0);
        await expect.poll(stored).toBe(draft);
        if (mode === "freshness-change") {
          await page.evaluate(() =>
            document.documentElement.setAttribute(
              "data-authenticated-page-stale",
              "true",
            ),
          );
          await expect(page.locator("html")).toHaveAttribute(
            "data-authenticated-page-stale",
            "true",
          );
        }
        release();
      }
      expect((await delivered).status()).toBe(captured);
      if (mode === "freshness-change")
        await page.evaluate(() =>
          document.documentElement.removeAttribute(
            "data-authenticated-page-stale",
          ),
        );
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
      } else if (mode === "held-success") {
        await expect(
          panel.getByText("Status: pending", { exact: false }),
        ).toBeVisible();
        await expect(
          panel.getByRole("button", { name: "Approve exact proposal" }),
        ).toBeVisible();
        await expect(composer).toHaveValue(draft);
      } else {
        await expect(
          panel.getByText(
            "Reload this Room to check the current long-history authority.",
            { exact: false },
          ),
        ).toBeVisible();
        await expect(
          panel.getByRole("button", { name: "Approve exact proposal" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
        await expect(composer).toHaveValue(draft);
      }
      await expect.poll(stored).toBe(draft);
      expect(writes).toBe(0);
      const decisions = await pool.query(
        "select id from room_shared_long_history_charter_decisions where charter_id=$1",
        [charter.id],
      );
      expect(decisions.rows).toHaveLength(0);
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
