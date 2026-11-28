import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

for (const mode of ["switched", "same-actor", "controlled-403"] as const) {
  test(`[ACTIVE-082] characterize New Room ${mode}`, async ({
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
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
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
      await ensureLinked(mounted, daniel, `new_room_actor_${Date.now()}`);
      await page.goto("/cases/new");
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      await expect(header).toBeVisible();
      const topic = "Something we want to understand together";
      await page.getByRole("radio", { name: topic }).check();
      let focuses = 0,
        meRequests = 0,
        navigations = 0,
        posts = 0,
        actualStatus = 0,
        expectedHeader: string | null = null,
        caseId = "";
      const extraPosts: string[] = [];
      await page.exposeFunction("recordNewRoomFocus", () => {
        focuses++;
      });
      await page.evaluate(() =>
        window.addEventListener("focus", () =>
          (
            window as unknown as { recordNewRoomFocus: () => void }
          ).recordNewRoomFocus(),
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
        expectedHeader =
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
        if (actualStatus === 200) caseId = (await actual.json()).data.id;
        await gate;
        return route.fulfill({ response: actual });
      });
      if (mode === "switched") {
        const switched = await mounted.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
      }
      await page.getByRole("button", { name: "Review invitation" }).click();
      await expect.poll(() => posts).toBe(1);
      if (mode !== "controlled-403")
        await expect
          .poll(() => actualStatus)
          .toBe(mode === "switched" ? 401 : 200);
      else await expect(page.getByText(/Fictional Room denial/)).toBeVisible();
      expect(meRequests).toBe(0);
      expect(navigations).toBe(0);
      expect(focuses).toBe(0);
      await expect(header).toBeVisible();
      const cases = await pool.query(
        "SELECT id,created_by_user_id,neutral_topic,status FROM repair_cases WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const participants = await pool.query(
        "SELECT case_id,user_id,status FROM case_participants WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const preparations = await pool.query(
        "SELECT case_id,owner_user_id FROM case_private_preparations WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='relationship_room.create_draft'",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const invitations = await pool.query(
        "SELECT id FROM case_invitations WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      expect(invitations.rowCount).toBe(0);
      expect(extraPosts).toEqual([]);
      expect(expectedHeader).toBe(mayaId);
      if (mode === "controlled-403" || mode === "switched") {
        expect(cases.rowCount).toBe(0);
        expect(participants.rowCount).toBe(0);
        expect(preparations.rowCount).toBe(0);
        expect(receipts.rowCount).toBe(0);
        await expect(page.getByRole("radio", { name: topic })).toBeChecked();
      } else {
        const owner = mayaId;
        expect(cases.rowCount).toBe(1);
        expect(cases.rows[0]).toMatchObject({
          id: caseId,
          created_by_user_id: owner,
          neutral_topic: topic,
          status: "private_draft",
        });
        expect(participants.rows).toEqual([
          expect.objectContaining({
            case_id: caseId,
            user_id: owner,
            status: "joined",
          }),
        ]);
        expect(preparations.rows).toEqual([
          expect.objectContaining({ case_id: caseId, owner_user_id: owner }),
        ]);
        expect(receipts.rows).toEqual([
          expect.objectContaining({ actor_user_id: owner, target_id: caseId }),
        ]);
      }
      console.log(
        JSON.stringify({
          mode,
          actualStatus,
          posts,
          expectedHeader,
          meRequests,
          navigations,
          focuses,
          mayaHeaderVisible: await header.isVisible(),
          caseCount: cases.rowCount,
          createdBy:
            cases.rows[0]?.created_by_user_id === mayaId
              ? "Maya"
              : cases.rows[0]?.created_by_user_id === danielId
                ? "Daniel"
                : null,
          participantCount: participants.rowCount,
          preparationCount: preparations.rowCount,
          receiptCount: receipts.rowCount,
          invitationCount: invitations.rowCount,
          extraPosts,
        }),
      );
      release();
      if (mode === "switched") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(header).toBeHidden();
        await expect(
          page.locator('input[name="neutralTopic"]:checked'),
        ).toHaveValue(topic);
        await expect(
          page.locator('input[name="neutralTopic"]:checked'),
        ).toBeHidden();
      }
    } finally {
      release();
      await Promise.all([mounted.close(), daniel.close(), pool.end()]);
    }
  });
}
