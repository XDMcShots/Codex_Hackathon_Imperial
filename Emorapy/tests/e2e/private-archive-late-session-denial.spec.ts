import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-082] late Room archive 401 cannot replace a newer page", async ({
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
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `private_archive_late_${Date.now()}`;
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
    const sidebar = page.getByRole("navigation", {
      name: "Conversation history",
    });
    const row = sidebar
      .locator("li")
      .filter({ has: page.locator(`a[href="/rooms/${room.roomId}"]`) });
    await row.getByText("More", { exact: true }).click();
    const button = row.getByRole("button", { name: "Archive for me" });
    await expect(button).toBeVisible();
    await page.evaluate(() => {
      (
        window as unknown as { archiveDocumentMarker: string }
      ).archiveDocumentMarker = "same-document";
    });
    const path = `/api/rooms/${room.roomId}/preferences`;
    let obtained401 = false;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(401);
      obtained401 = true;
      await gate;
      await route.fulfill({ response });
    });
    await maya.clearCookies();
    await button.click();
    await expect.poll(() => obtained401).toBe(true);
    const restored = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "maya" },
    });
    expect(restored.status()).toBe(200);
    await page.getByRole("link", { name: "Home", exact: true }).first().click();
    await expect(page).toHaveURL(/\/home$/);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { archiveDocumentMarker?: string })
            .archiveDocumentMarker,
      ),
    ).toBe("same-document");
    const late = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === path,
    );
    release();
    expect((await late).status()).toBe(401);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toHaveCount(0);
    await expect(page.locator("main")).toBeVisible();
    await expect(page).toHaveURL(/\/home$/);
    const preferences = await pool.query(
      "SELECT user_id FROM relationship_room_preferences WHERE fixture_namespace = $1 AND room_id = $2",
      [db.DEMO_FIXTURE_NAMESPACE, room.roomId],
    );
    expect(preferences.rowCount).toBe(0);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
