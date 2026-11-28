import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[ACTIVE-067] saved Frame readback recovery is reachable in mobile Room tools", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("fictional fake profile required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL });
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
    const identity = `frame_saved_dialog_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    await page.addInitScript(() => {
      class QuietEventSource extends EventTarget {
        static OPEN = 1;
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
      Object.defineProperty(window, "EventSource", { value: QuietEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    const draft = "Fictional unsent Room draft for mobile Frame recovery.";
    await page.getByLabel("Message the room").fill(draft);
    let posts = 0;
    let saved = false;
    let failedReads = 0;
    let operationId = "";
    let frameId = "";
    await page.route(`**/api/cases/${caseId}/frames/runs`, async (route) => {
      posts++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const result = await response.json();
      expect(result.receipt).toMatchObject({
        commandType: "shared_frame.generate",
        targetId: caseId,
        idempotencyStatus: "created",
      });
      operationId = result.receipt.operationId;
      frameId = result.data.frame.id;
      saved = true;
      await route.fulfill({ response, json: result });
    });
    await page.route(
      (url) =>
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor"),
      async (route) => {
        if (!saved) return route.continue();
        failedReads++;
        return route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      },
    );
    await openDetailsPath(
      page,
      "Context & AI settings",
      "Emorapy in this Room",
      "What a shared summary uses",
    );
    const dialog = page.getByRole("dialog", { name: "Room tools" });
    await page
      .getByRole("button", { name: "Prepare a shared summary", exact: true })
      .click();
    await expect.poll(() => failedReads).toBe(1);
    const rows = await db.query(
      "select r.id, r.actor_user_id, r.status, f.id as frame_id from shared_frame_runs r join shared_frames f on f.run_id=r.id and f.fixture_namespace=r.fixture_namespace where r.fixture_namespace=$1 and r.case_id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, caseId],
    );
    expect(rows.rows).toEqual([
      {
        id: operationId,
        actor_user_id: actor,
        status: "validated",
        frame_id: frameId,
      },
    ]);
    expect(posts).toBe(1);
    await expect(
      dialog.getByText(
        "The shared summary was saved. Refresh messages in Room settings to see the latest conversation.",
      ),
    ).toBeVisible();
    await expect(
      dialog.getByText(/unsaved.*Room tools.*may be lost/i),
    ).toBeVisible();
    const reload = dialog.getByRole("link", { name: "Reload Room" });
    await expect(reload).toBeVisible();
    await expect(reload).toHaveAttribute("href", `/rooms/${roomId}`);
    await dialog.getByRole("button", { name: "Close Room tools" }).focus();
    let keyboardReached = false;
    for (let i = 0; i < 35; i++) {
      await page.keyboard.press("Tab");
      if (
        await reload.evaluate((element) => document.activeElement === element)
      ) {
        keyboardReached = true;
        break;
      }
    }
    expect(keyboardReached).toBe(true);
    saved = false;
    await reload.click();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    const verified = await maya.request.get(`/api/rooms/${roomId}`);
    expect(verified.status()).toBe(200);
    expect((await verified.json()).data.sharedFrame.id).toBe(frameId);
    expect(posts).toBe(1);
  } finally {
    await Promise.all([maya.close(), daniel.close(), db.end()]);
  }
});
