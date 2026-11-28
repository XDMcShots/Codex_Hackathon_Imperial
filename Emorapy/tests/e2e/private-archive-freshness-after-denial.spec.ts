import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["focus-after-denial", "inflight-401"] as const) {
  test(`[ACTIVE-082] Private freshness stops after archive denial ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let releaseArchive = () => {};
    let releaseMe = () => {};
    const archiveGate = new Promise<void>((resolve) => {
      releaseArchive = resolve;
    });
    const meGate = new Promise<void>((resolve) => {
      releaseMe = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const identity = `private_guard_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      const threadResponse = await maya.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `${identity}_thread` },
      });
      expect(threadResponse.status()).toBe(200);
      const thread = (await threadResponse.json()).data;
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.getByLabel("Message your companion");
      const draft = "FICTIONAL_PRIVATE_DRAFT";
      await composer.fill(draft);
      await composer.evaluate((element) => {
        (
          window as unknown as { savedPrivateComposer: Element }
        ).savedPrivateComposer = element;
      });
      const sidebar = page.getByRole("navigation", {
        name: "Conversation history",
      });
      const row = sidebar
        .locator("li")
        .filter({ has: page.locator(`a[href="/rooms/${room.roomId}"]`) });
      await row.getByText("More", { exact: true }).click({ timeout: 5000 });
      const archive = row.getByRole("button", { name: "Archive for me" });
      await expect(archive).toBeVisible();
      const roomDraftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      let removals = 0;
      let reloadAttempts = 0;
      let meStatus = 0;
      let meRequests = 0;
      let archiveStatus = 0;
      page.on("console", (message) => {
        if (message.text() === "TEST_ROOM_DRAFT_REMOVED") removals++;
      });
      await page.evaluate((key) => {
        sessionStorage.setItem(
          key,
          JSON.stringify({ text: "FICTIONAL_ROOM_DRAFT" }),
        );
        const original = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function (value) {
          if (value === key) console.log("TEST_ROOM_DRAFT_REMOVED");
          return original.call(this, value);
        };
      }, roomDraftKey);
      await page.route("**/private?*", async (route) => {
        if (!route.request().isNavigationRequest()) return route.continue();
        reloadAttempts++;
        return route.abort();
      });
      const archivePath = `/api/rooms/${room.roomId}/preferences`;
      await page.route(`**${archivePath}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        const actual = await route.fetch();
        archiveStatus = actual.status();
        if (mode === "inflight-401") await archiveGate;
        return route.fulfill({ response: actual });
      });
      await page.route("**/api/me", async (route) => {
        meRequests++;
        const actual = await route.fetch();
        meStatus = actual.status();
        if (mode === "inflight-401") await meGate;
        return route.fulfill({ response: actual }).catch(() => undefined);
      });
      await maya.clearCookies();
      const archiveResponse = page.waitForResponse(
        (r) =>
          r.request().method() === "PATCH" &&
          new URL(r.url()).pathname === archivePath,
      );
      await archive.click();
      await expect.poll(() => archiveStatus).toBe(401);
      if (mode === "inflight-401") {
        await page.evaluate(() => {
          Object.defineProperty(document, "hasFocus", {
            configurable: true,
            value: () => true,
          });
          window.dispatchEvent(new Event("focus"));
        });
        await expect.poll(() => meStatus).toBe(401);
        releaseArchive();
      }
      expect((await archiveResponse).status()).toBe(401);
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toBeVisible();
      await expect(composer).toBeHidden();
      expect(
        await composer.evaluate(
          (node) =>
            node ===
            (window as unknown as { savedPrivateComposer: Element })
              .savedPrivateComposer,
        ),
      ).toBe(true);
      await expect(composer).toHaveValue(draft);
      const preferences = await pool.query(
        "SELECT user_id FROM relationship_room_preferences WHERE fixture_namespace = $1 AND room_id = $2",
        [db.DEMO_FIXTURE_NAMESPACE, room.roomId],
      );
      expect(preferences.rowCount).toBe(0);
      if (mode === "inflight-401") releaseMe();
      else
        await page.evaluate(() => {
          Object.defineProperty(document, "hasFocus", {
            configurable: true,
            value: () => true,
          });
          window.dispatchEvent(new Event("focus"));
        });
      await new Promise((resolve) => setTimeout(resolve, 400));
      console.log(
        JSON.stringify({
          mode,
          archiveStatus,
          meStatus,
          meRequests,
          reloadAttempts,
          roomDraftRemoveCalls: removals,
        }),
      );
      expect(removals).toBe(0);
      expect(reloadAttempts).toBe(0);
      expect(meRequests).toBe(mode === "inflight-401" ? 1 : 0);
      expect(
        await page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          roomDraftKey,
        ),
      ).toBe("FICTIONAL_ROOM_DRAFT");
      await expect(composer).toHaveValue(draft);
    } finally {
      releaseArchive();
      releaseMe();
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
