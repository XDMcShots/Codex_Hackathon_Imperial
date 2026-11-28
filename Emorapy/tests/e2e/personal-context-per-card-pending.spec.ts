import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const mode of [
  "parallel-success",
  "single-double-submit",
  "other-403",
] as const) {
  test(`[ACTIVE-096] Personal Context per-card pending ${mode}`, async ({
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
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    let releaseA = () => {},
      releaseB = () => {};
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      await page.goto("/private/context");
      const cardA = page.locator("form").filter({
        has: page.getByRole("heading", { name: "Response length" }),
      });
      const cardB = page
        .locator("form")
        .filter({ has: page.getByRole("heading", { name: "Directness" }) });
      const selectA = cardA.getByRole("combobox");
      const selectB = cardB.getByRole("combobox");
      await selectA.selectOption("concise");
      await selectB.selectOption("gentle");
      let postsA = 0,
        postsB = 0,
        committedA = 0,
        committedB = 0,
        releasedA = false,
        releasedB = false;
      const extraPosts: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "POST") {
          const path = new URL(request.url()).pathname;
          if (path !== "/api/private/context/items") extraPosts.push(path);
        }
      });
      await page.route("**/api/private/context/items", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        const body = route.request().postDataJSON();
        if (body.kind === "response_length") postsA++;
        else if (body.kind === "directness") postsB++;
        else throw new Error("Unexpected preference kind");
        if (body.kind === "directness" && mode === "other-403")
          return route.fulfill({
            status: 403,
            json: {
              error: {
                code: "forbidden",
                message: "Fictional second-card denial.",
              },
            },
          });
        const response = await route.fetch();
        if (response.status() !== 200) return route.fulfill({ response });
        if (body.kind === "response_length") {
          committedA++;
          await gateA;
          releasedA = true;
        } else {
          committedB++;
          await gateB;
          releasedB = true;
        }
        return route.fulfill({ response });
      });
      if (mode === "single-double-submit")
        await cardA.evaluate((form) => {
          const element = form as HTMLFormElement;
          element.requestSubmit();
          element.requestSubmit();
        });
      else await cardA.getByRole("button", { name: "Save preference" }).click();
      await expect.poll(() => committedA).toBe(1);
      await expect(selectA).toBeDisabled();
      if (mode === "single-double-submit") {
        await page.waitForTimeout(300);
        expect(postsA).toBe(1);
      } else {
        await cardB.getByRole("button", { name: "Save preference" }).click();
        if (mode === "parallel-success") {
          await expect.poll(() => committedB).toBe(1);
          await expect(selectA).toBeDisabled();
          await expect(selectB).toBeDisabled();
          releaseA();
          await expect.poll(() => releasedA).toBe(true);
          await expect(
            page.getByText("Response length was saved."),
          ).toBeVisible();
          await expect(selectB).toBeDisabled();
          expect(releasedB).toBe(false);
          releaseB();
          await expect.poll(() => releasedB).toBe(true);
          await expect(page.getByText("Directness was saved.")).toBeVisible();
        } else {
          await expect(
            page.getByText("Fictional second-card denial."),
          ).toBeVisible();
          await expect(selectA).toBeDisabled();
          await expect(selectB).toBeEnabled();
        }
      }
      if (!releasedA) {
        releaseA();
        await expect.poll(() => releasedA).toBe(true);
      }
      await expect(selectA).toHaveValue("concise");
      const rows = await pool.query(
        "SELECT i.id,i.owner_user_id,i.kind,v.normalized_value FROM personal_context_items i JOIN personal_context_item_versions v ON v.fixture_namespace=i.fixture_namespace AND v.item_id=i.id AND v.version=i.current_version WHERE i.fixture_namespace=$1 AND i.owner_user_id=$2 ORDER BY i.kind",
        [database.DEMO_FIXTURE_NAMESPACE, actor],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='personal_context.create'",
        [database.DEMO_FIXTURE_NAMESPACE, actor],
      );
      expect(rows.rowCount).toBe(mode === "parallel-success" ? 2 : 1);
      expect(receipts.rowCount).toBe(mode === "parallel-success" ? 2 : 1);
      for (const row of rows.rows)
        expect(receipts.rows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              actor_user_id: actor,
              target_id: row.id,
            }),
          ]),
        );
      expect(
        rows.rows.find((row) => row.kind === "response_length")
          .normalized_value,
      ).toBe("concise");
      if (mode === "parallel-success")
        expect(
          rows.rows.find((row) => row.kind === "directness").normalized_value,
        ).toBe("gentle");
      expect(postsA).toBe(1);
      expect(postsB).toBe(mode === "single-double-submit" ? 0 : 1);
      expect(extraPosts).toEqual([]);
      console.log(
        JSON.stringify({
          mode,
          postsA,
          postsB,
          committedA,
          committedB,
          releasedA,
          releasedB,
          rows: rows.rowCount,
          receipts: receipts.rowCount,
          extraPosts,
        }),
      );
    } finally {
      releaseA();
      releaseB();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
