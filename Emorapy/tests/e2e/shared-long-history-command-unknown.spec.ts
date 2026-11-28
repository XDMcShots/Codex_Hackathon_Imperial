import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import type { SharedLongHistoryCharterReadModel } from "@/shared/contracts/shared-long-history";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const mode of ["server_error", "connection_abort"] as const) {
  test(`[ACTIVE-070] committed long-history proposal with ${mode} is unconfirmed`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL || process.env.MODEL_PROVIDER !== "fake") {
      throw new Error("An isolated fictional environment is required.");
    }
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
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
      const { caseId } = await createActiveRoom(
        maya,
        daniel,
        `history_unknown_${mode}_${Date.now()}`,
      );
      const roomResponse = await observer.request.get(
        `/api/cases/${caseId}/room`,
      );
      expect(roomResponse.status()).toBe(200);
      const room = (await roomResponse.json()).data as RoomReadModel;
      const path = `/api/rooms/${room.roomId}/long-history-charters`;
      const before = await observer.request.get(path);
      expect(before.status()).toBe(200);
      expect(
        ((await before.json()).data as SharedLongHistoryCharterReadModel)
          .currentCharter,
      ).toBeNull();

      await page.addInitScript(() => {
        class OpenEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            window.setTimeout(() => {
              if (this.readyState !== 0) return;
              this.readyState = OpenEventSource.OPEN;
              this.onopen?.(new Event("open"));
            }, 0);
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
      await page
        .getByLabel("Message the room")
        .fill("FICTIONAL_HUMAN_DRAFT_SURVIVES_UNKNOWN_HISTORY");
      await openDetailsPath(
        page,
        "Context & AI settings",
        "Shared long history",
      );
      const panel = page.getByLabel("Shared long-history authority");
      const propose = panel.getByRole("button", {
        name: "Propose future shared history",
      });
      await expect(propose).toBeVisible();
      let posts = 0;
      let aiPosts = 0;
      let committedOperationId = "";
      page.on("request", (request) => {
        const pathname = new URL(request.url()).pathname;
        if (request.method() === "POST" && pathname === path) posts++;
        if (
          request.method() === "POST" &&
          pathname.startsWith(`/api/cases/${caseId}/interventions`)
        )
          aiPosts++;
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const body = await response.json();
        committedOperationId = body.receipt.operationId;
        if (mode === "server_error") {
          await route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "The request could not be completed.",
              },
            },
          });
        } else {
          await route.abort("failed");
        }
      });
      await propose.click();
      await expect.poll(() => committedOperationId).not.toBe("");
      const readback = await observer.request.get(path);
      expect(readback.status()).toBe(200);
      const after = (await readback.json())
        .data as SharedLongHistoryCharterReadModel;
      expect(after.currentCharter?.status).toBe("pending");
      const receipt = await pool.query(
        "select id from operation_receipts where fixture_namespace = $1 and id = $2 and command_type = 'room.shared_long_history_charter.propose'",
        [database.DEMO_FIXTURE_NAMESPACE, committedOperationId],
      );
      expect(receipt.rowCount).toBe(1);
      expect(posts).toBe(1);
      expect(aiPosts).toBe(0);
      await expect(
        page.getByText(/long-history change was not saved/i),
      ).toHaveCount(0);
      await expect(
        page.getByText(/no long-history authority exists/i),
      ).toHaveCount(0);
      await expect(
        page
          .getByText(
            /could not be confirmed|may have been saved|reload.*check/i,
          )
          .first(),
      ).toBeVisible();
      await expect
        .poll(async () => {
          const button = page.getByRole("button", {
            name: "Propose future shared history",
          });
          return (await button.count()) === 0 || !(await button.isEnabled());
        })
        .toBe(true);
      expect(posts).toBe(1);
      expect(aiPosts).toBe(0);
      await expect(page.getByLabel("Message the room")).toHaveValue(
        "FICTIONAL_HUMAN_DRAFT_SURVIVES_UNKNOWN_HISTORY",
      );
    } finally {
      await Promise.all([
        maya.close(),
        daniel.close(),
        observer.close(),
        pool.end(),
      ]);
    }
  });
}
