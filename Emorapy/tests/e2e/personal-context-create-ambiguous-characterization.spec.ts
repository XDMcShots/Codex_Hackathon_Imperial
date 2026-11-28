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
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-096] characterize Personal Context create ${mode}`, async ({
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
      const other = page.locator("form").filter({
        has: page.getByRole("heading", { name: "Directness" }),
      });
      const choice = card.getByRole("combobox");
      await choice.selectOption("concise");
      const path = "/api/private/context/items";
      const keys: string[] = [],
        requestBodies: string[] = [],
        extraPosts: string[] = [];
      let trueStatus = 0;
      let otherWrites = 0;
      page.on("request", (request) => {
        if (request.method() === "POST") {
          const pathname = new URL(request.url()).pathname;
          if (pathname !== path) extraPosts.push(pathname);
        }
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (route.request().postDataJSON().kind === "directness") {
          otherWrites++;
          return route.fulfill({ response: await route.fetch() });
        }
        keys.push(route.request().headers()["idempotency-key"] ?? "");
        requestBodies.push(route.request().postData() ?? "");
        if (
          keys.length === 1 &&
          (mode === "no-forward-500" || mode === "controlled-403")
        )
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
        if (keys.length === 1) trueStatus = actual.status();
        if (keys.length === 1 && mode === "committed-abort")
          return route.abort();
        if (keys.length === 1 && mode === "committed-500")
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional lost preference response.",
              },
            },
          });
        return route.fulfill({ response: actual });
      });
      await card.getByRole("button", { name: "Save preference" }).click();
      await expect.poll(() => keys.length).toBe(1);
      const committed =
        mode === "committed-500" ||
        mode === "committed-abort" ||
        mode === "same-200";
      if (committed) await expect.poll(() => trueStatus).toBe(200);
      if (mode === "same-200")
        await expect(
          page.getByText("Response length was saved."),
        ).toBeVisible();
      else if (mode === "controlled-403") {
        await expect(page.locator('p[class*="error"]')).toBeVisible();
        await expect(
          card.getByRole("button", { name: "Save preference" }),
        ).toBeEnabled();
      } else {
        await expect(card.getByText(/could not be confirmed/i)).toBeVisible();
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
      }
      await expect(choice).toHaveValue("concise");
      const snapshot = async () => {
        const items = await pool.query(
          "SELECT i.id,i.owner_user_id,i.current_version,v.normalized_value FROM personal_context_items i JOIN personal_context_item_versions v ON v.fixture_namespace=i.fixture_namespace AND v.item_id=i.id AND v.version=i.current_version WHERE i.fixture_namespace=$1 AND i.owner_user_id=$2 AND i.kind='response_length'",
          [database.DEMO_FIXTURE_NAMESPACE, actor],
        );
        const receipts = await pool.query(
          "SELECT r.actor_user_id,r.target_id,r.resulting_version,r.idempotency_key FROM operation_receipts r JOIN personal_context_items i ON i.fixture_namespace=r.fixture_namespace AND i.id=r.target_id WHERE r.fixture_namespace=$1 AND r.actor_user_id=$2 AND r.command_type='personal_context.create' AND i.kind='response_length'",
          [database.DEMO_FIXTURE_NAMESPACE, actor],
        );
        return { items: items.rows, receipts: receipts.rows };
      };
      const first = await snapshot();
      expect(first.items).toHaveLength(committed ? 1 : 0);
      expect(first.receipts).toHaveLength(committed ? 1 : 0);
      if (mode === "committed-500") {
        await other.getByRole("combobox").selectOption("gentle");
        await other.getByRole("button", { name: "Save preference" }).click();
        await expect(page.getByText("Directness was saved.")).toBeVisible();
        expect(otherWrites).toBe(1);
        await expect(card.getByText(/could not be confirmed/i)).toBeVisible();
        await expect(choice).toBeDisabled();
      }
      const final = await snapshot();
      expect(final.items).toHaveLength(committed ? 1 : 0);
      expect(final.receipts).toHaveLength(committed ? 1 : 0);
      if (committed) {
        expect(final.items[0]).toMatchObject({
          owner_user_id: actor,
          normalized_value: "concise",
        });
        expect(Number(final.items[0].current_version)).toBe(1);
        expect(final.receipts[0]).toMatchObject({
          actor_user_id: actor,
          target_id: final.items[0].id,
        });
        expect(Number(final.receipts[0].resulting_version)).toBe(1);
        expect(final.receipts[0].idempotency_key).toBe(keys[0]);
      }
      expect(keys).toHaveLength(1);
      expect(requestBodies).toHaveLength(1);
      expect(extraPosts).toEqual([]);
      console.log(
        JSON.stringify({
          mode,
          trueStatus,
          firstItemCount: first.items.length,
          firstReceiptCount: first.receipts.length,
          otherWrites,
          finalItemCount: final.items.length,
          finalReceiptCount: final.receipts.length,
          version: final.items[0]
            ? Number(final.items[0].current_version)
            : null,
          choice: await choice.inputValue(),
          extraPosts,
        }),
      );
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
