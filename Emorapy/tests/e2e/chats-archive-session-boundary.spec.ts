import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-082] Chats host Room archive 401 denies whole workspace", async ({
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
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const identity = `chats_archive_401_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    const threadResponse = await maya.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `${identity}_thread` },
    });
    expect(threadResponse.status()).toBe(200);
    const thread = (await threadResponse.json()).data;
    await page.goto("/chats");
    const sidebar = page.getByRole("navigation", {
      name: "Conversation history",
    });
    const metadata = sidebar.locator(`[data-thread-id="${thread.id}"]`);
    await expect(metadata).toBeVisible();
    const row = sidebar
      .locator("li")
      .filter({ has: page.locator(`a[href="/rooms/${room.roomId}"]`) });
    await row.getByText("More", { exact: true }).click();
    const button = row.getByRole("button", { name: "Archive for me" });
    await expect(button).toBeVisible();
    const path = `/api/rooms/${room.roomId}/preferences`;
    const other401: string[] = [];
    page.on("response", (response) => {
      if (
        response.status() === 401 &&
        new URL(response.url()).pathname !== path
      )
        other401.push(new URL(response.url()).pathname);
    });
    await maya.clearCookies();
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === path,
    );
    await button.click();
    const response = await responsePromise;
    expect(response.status()).toBe(401);
    expect(other401).toEqual([]);
    const preferences = await pool.query(
      "SELECT user_id FROM relationship_room_preferences WHERE fixture_namespace = $1 AND room_id = $2",
      [db.DEMO_FIXTURE_NAMESPACE, room.roomId],
    );
    expect(preferences.rowCount).toBe(0);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Reload and sign in" }),
    ).toBeVisible();
    await expect(metadata).toBeHidden();
  } finally {
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
