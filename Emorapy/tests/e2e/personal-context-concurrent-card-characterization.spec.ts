import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const mode of ["single-pending", "two-pending"] as const) {
  test(`[ACTIVE-096] characterize Personal Context ${mode}`, async ({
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
      let posts = 0,
        aCommitted = 0,
        bCommitted = 0,
        aReleased = false,
        bReleased = false,
        unexpectedPosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname !== "/api/private/context/items"
        )
          unexpectedPosts++;
      });
      await page.route("**/api/private/context/items", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        const body = route.request().postDataJSON();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        if (body.kind === "response_length") {
          aCommitted++;
          await gateA;
          aReleased = true;
        } else if (body.kind === "directness") {
          bCommitted++;
          await gateB;
          bReleased = true;
        } else throw new Error("Unexpected preference kind");
        await route.fulfill({ response });
      });
      await cardA.getByRole("button", { name: "Save preference" }).click();
      await expect.poll(() => aCommitted).toBe(1);
      await expect(selectA).toBeDisabled();
      await expect(
        cardA.getByRole("button", { name: "Saving…" }),
      ).toBeDisabled();
      if (mode === "two-pending") {
        await cardB.getByRole("button", { name: "Save preference" }).click();
        await expect.poll(() => bCommitted).toBe(1);
        await expect(selectB).toBeDisabled();
        await expect(selectA).toBeDisabled();
        await expect(selectA).toHaveValue("concise");
        expect(aReleased).toBe(false);
        expect(bReleased).toBe(false);
        releaseB();
        await expect.poll(() => bReleased).toBe(true);
        await expect(page.getByText("Directness was saved.")).toBeVisible();
        await expect(selectA).toBeDisabled();
        await expect(selectA).toHaveValue("concise");
      }
      const rows = await pool.query(
        "SELECT i.id,i.owner_user_id,i.kind,v.normalized_value FROM personal_context_items i JOIN personal_context_item_versions v ON v.fixture_namespace=i.fixture_namespace AND v.item_id=i.id AND v.version=i.current_version WHERE i.fixture_namespace=$1 AND i.owner_user_id=$2 ORDER BY i.kind",
        [database.DEMO_FIXTURE_NAMESPACE, actor],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='personal_context.create'",
        [database.DEMO_FIXTURE_NAMESPACE, actor],
      );
      expect(rows.rowCount).toBe(mode === "two-pending" ? 2 : 1);
      expect(receipts.rowCount).toBe(mode === "two-pending" ? 2 : 1);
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
      if (mode === "two-pending")
        expect(
          rows.rows.find((row) => row.kind === "directness").normalized_value,
        ).toBe("gentle");
      releaseA();
      await expect.poll(() => aReleased).toBe(true);
      await expect(page.getByText("Response length was saved.")).toBeVisible();
      await expect(selectA).toHaveValue("concise");
      await expect(selectA).toBeEnabled();
      await selectA.selectOption("detailed");
      await expect(selectA).toHaveValue("detailed");
      expect(posts).toBe(mode === "two-pending" ? 2 : 1);
      expect(unexpectedPosts).toBe(0);
      console.log(
        JSON.stringify({
          mode,
          aCommitted,
          bCommitted,
          aReleased,
          bReleased,
          posts,
          unexpectedPosts,
          savedKinds: rows.rows.map((row) => row.kind),
          finalA: await selectA.inputValue(),
          editedAAfterCompletion: "detailed",
        }),
      );
    } finally {
      releaseA();
      releaseB();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
