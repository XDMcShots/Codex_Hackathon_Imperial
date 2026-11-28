import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["switched", "same-actor", "controlled-403"] as const) {
  test(`[ACTIVE-088] standalone Safety session boundary ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const identity = `safety_standalone_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      await page.goto(`/cases/${caseId}/safety`);
      await expect(
        page.getByText("Private to Maya", { exact: true }),
      ).toBeVisible();
      const key = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      const draft = "FICTIONAL_UNSENT_ROOM_DRAFT";
      await page.evaluate(
        ({ key, draft }) =>
          sessionStorage.setItem(key, JSON.stringify({ text: draft })),
        { key, draft },
      );
      await page
        .getByText("Private support and shared safety", { exact: true })
        .click();
      const button = page.getByRole("button", { name: "Open private check" });
      await expect(button).toBeVisible();
      const path = `/api/cases/${caseId}/safety/checks`;
      if (mode === "controlled-403") {
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          return route.fulfill({
            status: 403,
            json: {
              error: { code: "forbidden", message: "Fictional action denied." },
            },
          });
        });
      }
      if (mode === "switched") {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
      }
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      await button.click();
      const response = await responsePromise;
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      const stored = await page.evaluate(
        (storageKey) =>
          JSON.parse(sessionStorage.getItem(storageKey) ?? "null")?.text,
        key,
      );
      expect(stored).toBe(draft);
      const checks = await pool.query(
        "SELECT owner_user_id, current_status FROM safety_holds WHERE fixture_namespace = $1 AND case_id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      const caseState = await pool.query(
        "SELECT status FROM repair_cases WHERE fixture_namespace = $1 AND id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(caseState.rows[0].status).not.toBe("safety_hold");
      if (mode === "switched") {
        expect(response.status()).toBe(401);
        expect(checks.rowCount).toBe(0);
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Reload and sign in" }),
        ).toBeVisible();
        await expect(
          page.getByText("Private to Maya", { exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("heading", {
            name: "Review shared availability privately.",
          }),
        ).toHaveCount(0);
      } else if (mode === "controlled-403") {
        expect(response.status()).toBe(403);
        expect(checks.rowCount).toBe(0);
        await expect(page.getByText("Fictional action denied.")).toBeVisible();
        await expect(
          page.getByText("Private to Maya", { exact: true }),
        ).toBeVisible();
        await expect(button).toBeEnabled();
      } else {
        expect(response.status()).toBe(200);
        expect(checks.rowCount).toBe(1);
        expect(checks.rows[0]).toMatchObject({
          owner_user_id: actor,
          current_status: "private_check",
        });
        await expect(
          page.getByRole("heading", { name: "Before you decide" }),
        ).toBeVisible();
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
