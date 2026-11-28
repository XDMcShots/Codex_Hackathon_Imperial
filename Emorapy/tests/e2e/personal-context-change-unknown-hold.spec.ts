import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const action of ["correct", "withdraw", "reactivate"] as const) {
  for (const responseMode of ["wrong-receipt", "same-200"] as const) {
    test(`[ACTIVE-096] Personal Context ${action} ${responseMode}`, async ({
      browser,
      isolatedFixture,
    }) => {
      test.setTimeout(60_000);
      const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
      const pool = new Pool({ connectionString: databaseUrl });
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();
      page.setDefaultTimeout(5_000);
      try {
        await startSession(page, "Maya");
        const actor = (await (await context.request.get("/api/me")).json()).data
          .id as string;
        const created = await context.request.post(
          "/api/private/context/items",
          {
            headers: { "Idempotency-Key": `change_setup_${Date.now()}` },
            data: { kind: "response_length", value: "concise" },
          },
        );
        expect(created.status()).toBe(200);
        const item = (await created.json()).data;
        if (action === "reactivate") {
          const stopped = await context.request.patch(
            `/api/private/context/items/${item.id}`,
            {
              headers: { "Idempotency-Key": `change_stop_${Date.now()}` },
              data: { action: "withdraw", expectedVersion: 1 },
            },
          );
          expect(stopped.status()).toBe(200);
        }
        await page.goto("/private/context");
        const card = page.locator("form").filter({
          has: page.getByRole("heading", { name: "Response length" }),
        });
        const choice = card.getByRole("combobox");
        const desired = action === "withdraw" ? "concise" : "detailed";
        if (action !== "withdraw") await choice.selectOption(desired);
        const path = `/api/private/context/items/${item.id}`;
        let writes = 0,
          actualStatus = 0;
        const extraPosts: string[] = [];
        page.on("request", (request) => {
          if (request.method() === "POST")
            extraPosts.push(new URL(request.url()).pathname);
        });
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== "PATCH") return route.continue();
          writes++;
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actor);
          expect(route.request().postDataJSON().action).toBe(action);
          const actual = await route.fetch();
          actualStatus = actual.status();
          expect(actualStatus).toBe(200);
          if (responseMode === "same-200")
            return route.fulfill({ response: actual });
          const body = await actual.json();
          body.receipt.commandType = "personal_context.create";
          return route.fulfill({ status: 200, json: body });
        });
        await card
          .getByRole("button", {
            name:
              action === "withdraw"
                ? "Stop using"
                : action === "reactivate"
                  ? "Use again"
                  : "Save change",
            exact: true,
          })
          .click();
        await expect.poll(() => actualStatus).toBe(200);
        const rows = await pool.query(
          "SELECT i.id,i.current_status,i.current_version,v.normalized_value FROM personal_context_items i JOIN personal_context_item_versions v ON v.fixture_namespace=i.fixture_namespace AND v.item_id=i.id AND v.version=i.current_version WHERE i.fixture_namespace=$1 AND i.owner_user_id=$2 AND i.id=$3",
          [namespace, actor, item.id],
        );
        const receipts = await pool.query(
          "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type=$4",
          [namespace, actor, item.id, `personal_context.${action}`],
        );
        expect(rows.rowCount).toBe(1);
        expect(rows.rows[0].current_status).toBe(
          action === "withdraw" ? "withdrawn" : "active",
        );
        expect(rows.rows[0].normalized_value).toBe(desired);
        expect(Number(rows.rows[0].current_version)).toBe(
          action === "withdraw" ? 1 : 2,
        );
        expect(receipts.rowCount).toBe(1);
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: item.id,
        });
        expect(Number(receipts.rows[0].resulting_version)).toBe(
          action === "withdraw" ? 1 : 2,
        );
        console.log(
          JSON.stringify({
            action,
            responseMode,
            actualStatus,
            writes,
            status: rows.rows[0].current_status,
            version: Number(rows.rows[0].current_version),
            receiptCount: receipts.rowCount,
            extraPosts,
          }),
        );
        if (responseMode === "same-200") {
          await expect(
            page.getByText(
              action === "withdraw"
                ? "Response length is no longer used."
                : action === "reactivate"
                  ? "Response length is active again."
                  : "Response length was changed.",
            ),
          ).toBeVisible();
          await expect(choice).toHaveValue(desired);
        } else {
          await expect(card.getByText(/could not be confirmed/i)).toBeVisible();
          await expect(choice).toHaveValue(desired);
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
            card.getByRole("button", {
              name: /save change|stop using|use again/i,
            }),
          ).toHaveCount(0);
        }
        expect(writes).toBe(1);
        expect(extraPosts).toEqual([]);
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
}
