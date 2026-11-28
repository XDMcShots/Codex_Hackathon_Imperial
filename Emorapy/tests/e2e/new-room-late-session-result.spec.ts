import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

for (const mode of ["real-401", "real-200"] as const) {
  test(`[ACTIVE-097] late New Room ${mode} does not replace a newer page`, async ({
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
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      await ensureLinked(
        maya,
        daniel,
        `new_room_late_${mode.replace("-", "_")}_${Date.now()}`,
      );
      await page.goto("/cases/new");
      await page.evaluate(() => {
        (
          window as unknown as { newRoomDocumentMarker: string }
        ).newRoomDocumentMarker = "same-document";
        const original = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const response = await original(...args);
          const url =
            typeof args[0] === "string"
              ? args[0]
              : args[0] instanceof Request
                ? args[0].url
                : args[0].href;
          if (
            new URL(url, window.location.href).pathname === "/api/cases" &&
            args[1]?.method === "POST"
          ) {
            (
              window as unknown as { lateRoomResponseObserved: boolean }
            ).lateRoomResponseObserved = true;
          }
          return response;
        };
      });
      let posts = 0,
        trueStatus = 0,
        actualCaseId = "",
        otherPosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname !== "/api/cases"
        )
          otherPosts++;
      });
      await page.route("**/api/cases", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        const actual =
          mode === "real-401"
            ? await route.fetch({
                headers: { ...route.request().headers(), cookie: "" },
              })
            : await route.fetch();
        trueStatus = actual.status();
        expect(trueStatus).toBe(mode === "real-401" ? 401 : 200);
        if (trueStatus === 200) actualCaseId = (await actual.json()).data.id;
        await gate;
        return route.fulfill({ response: actual });
      });
      await page
        .getByRole("radio", {
          name: "Something we want to understand together",
        })
        .check();
      await page.getByRole("button", { name: "Review invitation" }).click();
      await expect.poll(() => trueStatus).toBe(mode === "real-401" ? 401 : 200);
      await page.getByRole("link", { name: "EMORAPY", exact: true }).click();
      await expect(page).toHaveURL(/\/home$/);
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { newRoomDocumentMarker?: string })
              .newRoomDocumentMarker,
        ),
      ).toBe("same-document");
      const late = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/api/cases",
      );
      release();
      expect((await late).status()).toBe(trueStatus);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { lateRoomResponseObserved?: boolean })
                .lateRoomResponseObserved,
          ),
        )
        .toBe(true);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect(page).toHaveURL(/\/home$/);
      await expect(
        page.getByRole("heading", { name: "Sign in to continue" }),
      ).toHaveCount(0);
      await expect(
        page.locator("header").filter({ hasText: "Maya" }).first(),
      ).toBeVisible();
      const rows = await pool.query(
        "SELECT id,created_by_user_id FROM repair_cases WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      const invitations = await pool.query(
        "SELECT id FROM case_invitations WHERE fixture_namespace=$1",
        [database.DEMO_FIXTURE_NAMESPACE],
      );
      expect(rows.rowCount).toBe(mode === "real-200" ? 1 : 0);
      if (mode === "real-200")
        expect(rows.rows[0]).toMatchObject({
          id: actualCaseId,
          created_by_user_id: actor,
        });
      expect(invitations.rowCount).toBe(0);
      expect(posts).toBe(1);
      expect(otherPosts).toBe(0);
      console.log(
        JSON.stringify({
          mode,
          trueStatus,
          posts,
          caseCount: rows.rowCount,
          invitationCount: invitations.rowCount,
          otherPosts,
          lateResponseObserved: true,
        }),
      );
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
