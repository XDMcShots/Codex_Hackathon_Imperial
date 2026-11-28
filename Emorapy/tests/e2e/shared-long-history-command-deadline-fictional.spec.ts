import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import type { SharedLongHistoryCharterReadModel } from "@/shared/contracts/shared-long-history";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const scenario of ["committed", "unforwarded"] as const) {
  test(`[ACTIVE-079] fictional long-history proposal ${scenario} deadline`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fictional fake profile required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const db = new Pool({ connectionString: env.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const { caseId } = await createActiveRoom(
        maya,
        daniel,
        `history_deadline_${scenario}_${Date.now()}`,
      );
      const room = (
        await (await observer.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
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
      const draft = "FICTIONAL_HUMAN_DRAFT_HISTORY_DEADLINE";
      await page.getByLabel("Message the room").fill(draft);
      const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      const stored = () =>
        page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        );
      await expect.poll(stored).toBe(draft);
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
      await page.clock.install();
      let posts = 0,
        aiPosts = 0,
        actualStatus = 0,
        actorHeader = "",
        key = "",
        operationId = "",
        charterId = "";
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
        actorHeader =
          route.request().headers()["x-emorapy-expected-principal"] ?? "";
        key = route.request().headers()["idempotency-key"] ?? "";
        expect(route.request().postDataJSON().retrospectiveGrant).toBeNull();
        if (scenario === "unforwarded") {
          await held;
          await route.abort().catch(() => undefined);
          return;
        }
        const response = await route.fetch();
        const payload = await response.json();
        actualStatus = response.status();
        expect(actualStatus).toBe(200);
        expect(payload.data.currentCharter.status).toBe("pending");
        expect(payload.receipt).toMatchObject({
          commandType: "room.shared_long_history_charter.propose",
          targetId: payload.data.currentCharter.id,
          resultingVersion: payload.data.currentCharter.version,
          idempotencyStatus: "created",
        });
        operationId = payload.receipt.operationId;
        charterId = payload.data.currentCharter.id;
        await held;
        await route.fulfill({ response, json: payload }).catch(() => undefined);
      });
      await propose.click();
      await expect.poll(() => posts).toBe(1);
      if (scenario === "committed")
        await expect.poll(() => operationId).not.toBe("");
      expect(actorHeader).toBe(actor);
      expect(key).toBeTruthy();
      const after = await observer.request.get(path);
      expect(after.status()).toBe(200);
      const current = (await after.json())
        .data as SharedLongHistoryCharterReadModel;
      const rows = await db.query(
        `select c.id,c.status,c.created_by_user_id,r.id as receipt_id,r.actor_user_id,r.target_id,r.resulting_version::int as resulting_version
         from room_shared_long_history_charters c join operation_receipts r on r.target_id=c.id
         where c.fixture_namespace=$1 and c.room_id=$2 and r.command_type='room.shared_long_history_charter.propose'`,
        [env.DEMO_FIXTURE_NAMESPACE, room.roomId],
      );
      if (scenario === "committed") {
        expect(actualStatus).toBe(200);
        expect(current.currentCharter).toMatchObject({
          id: charterId,
          status: "pending",
        });
        expect(rows.rows).toEqual([
          {
            id: charterId,
            status: "pending",
            created_by_user_id: actor,
            receipt_id: operationId,
            actor_user_id: actor,
            target_id: charterId,
            resulting_version: current.currentCharter?.version,
          },
        ]);
      } else {
        expect(current.currentCharter).toBeNull();
        expect(rows.rows).toEqual([]);
      }
      await page.clock.fastForward(10_001);
      await expect(
        panel.getByText(/long-history change may have been saved/i),
      ).toBeVisible();
      await expect(
        panel.getByRole("link", { name: "Reload Room" }),
      ).toBeVisible();
      await expect(propose).toHaveCount(0);
      await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      await expect.poll(stored).toBe(draft);
      await page.clock.fastForward(60_000);
      expect(posts).toBe(1);
      expect(aiPosts).toBe(0);
      if (scenario === "committed") {
        release();
        await page.clock.runFor(100);
        await expect(
          panel.getByText(/long-history change may have been saved/i),
        ).toBeVisible();
        expect(posts).toBe(1);
      }
    } finally {
      release();
      await Promise.all([
        maya.close(),
        daniel.close(),
        observer.close(),
        db.end(),
      ]);
    }
  });
}
