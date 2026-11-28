import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const mode of [
  "committed-500",
  "committed-abort",
  "no-forward-500",
  "missing-receipt",
  "wrong-target",
  "wrong-kind",
  "wrong-value",
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-096] Personal Context create ${mode} acknowledgement`, async ({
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
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      await page.goto("/private/context");
      const card = page.locator("form").filter({
        has: page.getByRole("heading", { name: "Response length" }),
      });
      const other = page
        .locator("form")
        .filter({ has: page.getByRole("heading", { name: "Directness" }) });
      const choice = card.getByRole("combobox");
      await choice.selectOption("concise");
      const path = "/api/private/context/items";
      let writes = 0,
        otherWrites = 0,
        actualStatus = 0;
      const extraPosts: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "POST") {
          const pathname = new URL(request.url()).pathname;
          if (pathname !== path) extraPosts.push(pathname);
        }
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const payload = route.request().postDataJSON();
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (payload.kind !== "response_length") {
          otherWrites++;
          return route.continue();
        }
        writes++;
        if (mode === "no-forward-500" || mode === "controlled-403")
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional preference refusal.",
              },
            },
          });
        const actual = await route.fetch();
        actualStatus = actual.status();
        expect(actualStatus).toBe(200);
        if (mode === "committed-abort") return route.abort();
        if (mode === "committed-500")
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional response loss.",
              },
            },
          });
        if (mode !== "same-200") {
          const body = await actual.json();
          if (mode === "missing-receipt") delete body.receipt;
          if (mode === "wrong-target")
            body.receipt.targetId = "00000000-0000-4000-8000-000000000001";
          if (mode === "wrong-kind") body.data.kind = "directness";
          if (mode === "wrong-value") body.data.value = "detailed";
          return route.fulfill({ status: 200, json: body });
        }
        return route.fulfill({ response: actual });
      });
      await card.getByRole("button", { name: "Save preference" }).click();
      await expect.poll(() => writes).toBe(1);
      const committed = mode !== "no-forward-500" && mode !== "controlled-403";
      if (committed) await expect.poll(() => actualStatus).toBe(200);
      const items = await pool.query(
        "SELECT i.id,i.owner_user_id,i.kind,i.current_version,v.normalized_value FROM personal_context_items i JOIN personal_context_item_versions v ON v.fixture_namespace=i.fixture_namespace AND v.item_id=i.id AND v.version=i.current_version WHERE i.fixture_namespace=$1 AND i.owner_user_id=$2 AND i.kind='response_length'",
        [database.DEMO_FIXTURE_NAMESPACE, actor],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='personal_context.create'",
        [database.DEMO_FIXTURE_NAMESPACE, actor],
      );
      expect(items.rowCount).toBe(committed ? 1 : 0);
      expect(receipts.rowCount).toBe(committed ? 1 : 0);
      if (committed) {
        expect(items.rows[0]).toMatchObject({
          owner_user_id: actor,
          kind: "response_length",
          normalized_value: "concise",
        });
        expect(Number(items.rows[0].current_version)).toBe(1);
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: items.rows[0].id,
        });
        expect(Number(receipts.rows[0].resulting_version)).toBe(1);
      }
      console.log(
        JSON.stringify({
          mode,
          actualStatus,
          writes,
          itemCount: items.rowCount,
          receiptCount: receipts.rowCount,
          otherWrites,
          extraPosts,
        }),
      );
      if (mode === "same-200") {
        await expect(
          page.getByText("Response length was saved."),
        ).toBeVisible();
        await expect(choice).toHaveValue("concise");
      } else if (mode === "controlled-403") {
        await expect(
          page.getByText("Fictional preference refusal."),
        ).toBeVisible();
        await expect(choice).toHaveValue("concise");
        await expect(
          card.getByRole("button", { name: "Save preference" }),
        ).toBeEnabled();
      } else {
        await expect(card.getByText(/could not be confirmed/i)).toBeVisible();
        await expect(choice).toHaveValue("concise");
        await expect(choice).toBeDisabled();
        await expect(
          card.getByText(/your companion doesn.t use this|current effect/i),
        ).toHaveCount(0);
        await expect(
          card.getByText(/unsaved .* selections may be lost/i),
        ).toBeVisible();
        await expect(card.getByText(/may still finish/i)).toBeVisible();
        await expect(
          card.getByRole("button", { name: /reload/i }),
        ).toBeVisible();
        await expect(
          card.getByRole("button", { name: "Save preference" }),
        ).toHaveCount(0);
        if (mode === "committed-500") {
          await other.getByRole("combobox").selectOption("gentle");
          await other.getByRole("button", { name: "Save preference" }).click();
          await expect(page.getByText("Directness was saved.")).toBeVisible();
          expect(otherWrites).toBe(1);
          await expect(card.getByText(/could not be confirmed/i)).toBeVisible();
          await expect(choice).toHaveValue("concise");
          await expect(choice).toBeDisabled();
          const otherItems = await pool.query(
            "SELECT id FROM personal_context_items WHERE fixture_namespace=$1 AND owner_user_id=$2 AND kind='directness'",
            [database.DEMO_FIXTURE_NAMESPACE, actor],
          );
          expect(otherItems.rowCount).toBe(1);
        }
      }
      expect(writes).toBe(1);
      expect(extraPosts).toEqual([]);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
