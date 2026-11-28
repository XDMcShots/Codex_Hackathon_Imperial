import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

for (const mode of ["switched", "same-actor", "controlled-403"] as const) {
  test(`[ACTIVE-082] New Room mounted actor ${mode}`, async ({
    browser,
    baseURL,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake required.");
    const database = parseTestDatabaseEnvironment({
      ...process.env,
      DEMO_FIXTURE_NAMESPACE: isolatedFixture.namespace,
    });
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const mounted = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await mounted.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const mayaId = (await (await mounted.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      await ensureLinked(mounted, daniel, `new_room_bound_${Date.now()}`);
      await page.goto("/cases/new");
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      await expect(header).toBeVisible();
      const topic = "Something we want to understand together";
      const radio = page.getByRole("radio", { name: topic });
      await radio.check();
      let focuses = 0,
        meRequests = 0,
        navigations = 0,
        posts = 0,
        actualStatus = 0,
        caseId = "";
      const observed = { expectedHeader: null as string | null };
      const extraPosts: string[] = [];
      await page.exposeFunction("recordBoundRoomFocus", () => {
        focuses++;
      });
      await page.evaluate(() =>
        window.addEventListener("focus", () =>
          (
            window as unknown as { recordBoundRoomFocus: () => void }
          ).recordBoundRoomFocus(),
        ),
      );
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path === "/api/me") meRequests++;
        if (request.isNavigationRequest()) navigations++;
        if (request.method() === "POST" && path !== "/api/cases")
          extraPosts.push(path);
      });
      await page.route("**/api/cases", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        observed.expectedHeader =
          route.request().headers()["x-emorapy-expected-principal"] ?? null;
        expect(route.request().postDataJSON()).toMatchObject({
          entryMode: "progressive_room",
          neutralTopic: topic,
        });
        if (mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: {
              error: { code: "forbidden", message: "Fictional Room denial." },
            },
          });
        const actual = await route.fetch();
        actualStatus = actual.status();
        const body = await actual.json();
        if (actualStatus === 200) caseId = body.data.id;
        return route.fulfill({ response: actual });
      });
      if (mode === "switched")
        expect(
          (
            await mounted.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/api/cases",
      );
      await page.getByRole("button", { name: "Review invitation" }).click();
      const response = await responsePromise;
      const status = response.status();
      const cases = await pool.query(
        "SELECT id,created_by_user_id FROM repair_cases WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const participants = await pool.query(
        "SELECT case_id,user_id FROM case_participants WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const preparations = await pool.query(
        "SELECT case_id,owner_user_id FROM case_private_preparations WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='relationship_room.create_draft'",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const invitations = await pool.query(
        "SELECT id FROM case_invitations WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      console.log(
        JSON.stringify({
          mode,
          status,
          actualStatus,
          expectedHeader: observed.expectedHeader,
          posts,
          meRequests,
          navigations,
          focuses,
          cases: cases.rowCount,
          participants: participants.rowCount,
          preparations: preparations.rowCount,
          receipts: receipts.rowCount,
          invitations: invitations.rowCount,
          extraPosts,
        }),
      );
      expect(status).toBe(
        mode === "switched" ? 401 : mode === "controlled-403" ? 403 : 200,
      );
      if (mode === "switched") expect(observed.expectedHeader).toBe(mayaId);
      else if (observed.expectedHeader !== null)
        expect(observed.expectedHeader).toBe(mayaId);
      expect(posts).toBe(1);
      expect(meRequests).toBe(0);
      expect(focuses).toBe(0);
      expect(extraPosts).toEqual([]);
      expect(invitations.rowCount).toBe(0);
      if (mode === "same-actor") {
        expect(cases.rows).toEqual([
          expect.objectContaining({ id: caseId, created_by_user_id: mayaId }),
        ]);
        expect(participants.rows).toEqual([
          expect.objectContaining({ case_id: caseId, user_id: mayaId }),
        ]);
        expect(preparations.rows).toEqual([
          expect.objectContaining({ case_id: caseId, owner_user_id: mayaId }),
        ]);
        expect(receipts.rows).toEqual([
          expect.objectContaining({ actor_user_id: mayaId, target_id: caseId }),
        ]);
      } else {
        expect(navigations).toBe(0);
        expect(cases.rowCount).toBe(0);
        expect(participants.rowCount).toBe(0);
        expect(preparations.rowCount).toBe(0);
        expect(receipts.rowCount).toBe(0);
        if (mode === "switched") {
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toBeVisible();
          await expect(header).toBeHidden();
          await expect(
            page.getByRole("heading", {
              name: "What would you like to talk about?",
            }),
          ).toHaveCount(0);
          await expect(
            page.locator('input[name="neutralTopic"]:checked'),
          ).toHaveValue(topic);
          await expect(
            page.locator('input[name="neutralTopic"]:checked'),
          ).toBeHidden();
          await expect(page.getByText(/unsaved.*choice.*lost/i)).toBeVisible();
          await expect(
            page.getByRole("button", { name: /reload/i }),
          ).toBeVisible();
        } else {
          await expect(page.getByText(/Fictional Room denial/)).toBeVisible();
          await expect(header).toBeVisible();
          await expect(radio).toBeChecked();
        }
      }
    } finally {
      await Promise.all([mounted.close(), daniel.close(), pool.end()]);
    }
  });
}
