import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of [
  "real-401",
  "controlled-403",
  "controlled-500",
  "same-actor-200",
] as const) {
  test(`[ACTIVE-082] Private host Room archive ${mode}`, async ({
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
      const identity = `private_archive_${mode}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const threadResponse = await maya.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `${identity}_thread` },
      });
      expect(threadResponse.status()).toBe(200);
      const thread = (await threadResponse.json()).data;
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.getByLabel("Message your companion");
      const draft = "FICTIONAL_PRIVATE_UNSENT_DRAFT";
      await composer.fill(draft);
      await composer.evaluate((element) => {
        (
          window as unknown as { originalPrivateComposer: Element }
        ).originalPrivateComposer = element;
      });
      const sidebar = page.locator('nav[aria-label="Conversation history"]');
      const metadata = sidebar.locator(`[data-thread-id="${thread.id}"]`);
      await expect(metadata).toBeVisible();
      const row = sidebar
        .locator("li")
        .filter({ has: page.locator(`a[href="/rooms/${room.roomId}"]`) });
      await row.getByText("More", { exact: true }).click();
      const button = row.getByRole("button", { name: "Archive for me" });
      await expect(button).toBeVisible();
      const path = `/api/rooms/${room.roomId}/preferences`;
      let writes = 0;
      const other401: string[] = [];
      page.on("response", (response) => {
        if (
          response.status() === 401 &&
          new URL(response.url()).pathname !== path
        )
          other401.push(new URL(response.url()).pathname);
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        writes++;
        if (mode === "controlled-403" || mode === "controlled-500")
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional archive error.",
              },
            },
          });
        return route.continue();
      });
      if (mode === "real-401") await maya.clearCookies();
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname === path,
      );
      await button.click();
      const response = await responsePromise;
      expect(response.status()).toBe(
        mode === "real-401"
          ? 401
          : mode === "controlled-403"
            ? 403
            : mode === "controlled-500"
              ? 500
              : 200,
      );
      expect(writes).toBe(1);
      expect(other401).toEqual([]);
      const preferences = await pool.query(
        "SELECT user_id, archived_at, version FROM relationship_room_preferences WHERE fixture_namespace = $1 AND room_id = $2",
        [db.DEMO_FIXTURE_NAMESPACE, room.roomId],
      );
      expect(preferences.rowCount).toBe(mode === "same-actor-200" ? 1 : 0);
      if (mode === "same-actor-200") {
        expect(preferences.rows[0].user_id).toBe(actor);
        expect(Number(preferences.rows[0].version)).toBe(1);
        expect(preferences.rows[0].archived_at).toBeTruthy();
      }
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(
          page.getByText(/unsaved.*private.*(?:lost|unavailable)/i),
        ).toBeVisible();
        await expect(metadata).toBeHidden();
        await expect(composer).toBeHidden();
        await expect(header).toBeHidden();
        expect(
          await composer.evaluate(
            (element) =>
              element ===
              (window as unknown as { originalPrivateComposer: Element })
                .originalPrivateComposer,
          ),
        ).toBe(true);
        await expect(composer).toHaveValue(draft);
        for (const element of [composer, metadata, header])
          expect(
            await element.evaluate((node) => Boolean(node.closest("[inert]"))),
          ).toBe(true);
      } else {
        await expect(composer).toBeVisible();
        await expect(composer).toHaveValue(draft);
        await expect(header).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        if (mode === "controlled-500") {
          await expect(metadata).toBeVisible();
          await expect(row.getByText(/could not be confirmed/i)).toBeVisible();
          await expect(button).toBeDisabled();
          await expect(
            row.getByText(/unsaved private text will be lost/i),
          ).toBeVisible();
        } else if (mode !== "same-actor-200") {
          await expect(metadata).toBeVisible();
          await expect(
            page.getByText("The Room list changed. Refresh and try again."),
          ).toBeVisible();
        }
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
