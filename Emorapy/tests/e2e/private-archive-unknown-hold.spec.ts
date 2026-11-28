import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const mode of [
  "committed-500",
  "committed-abort",
  "committed-missing-receipt",
  "committed-wrong-target",
  "committed-wrong-version",
  "committed-replay-newer-archived",
  "committed-replay-active",
  "committed-replay-matching",
  "committed-404",
  "committed-409",
  "no-forward-500",
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-093] Private archive ${mode} handles acknowledgement`, async ({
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
      const created = await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `archive-hold-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      await page.goto(`/private?thread=${thread.id}`);
      const draft = `Fictional unsent archive hold ${mode}`;
      await page.locator("#private-message").fill(draft);
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      await drawer
        .getByRole("button", { name: "Archive conversation", exact: true })
        .click();
      const group = page.getByRole("group", {
        name: "Archive this conversation?",
      });
      const path = `/api/private/threads/${thread.id}/archive`;
      let writes = 0,
        actualStatus = 0,
        messagePosts = 0,
        runPosts = 0;
      page.on("request", (request) => {
        if (request.method() !== "POST") return;
        const pathname = new URL(request.url()).pathname;
        if (/\/messages$/.test(pathname)) messagePosts++;
        if (/\/runs$/.test(pathname)) runPosts++;
      });
      await page.route(
        `**/api/private/threads/${thread.id}/runs`,
        async (route) =>
          route.fulfill({
            status: 503,
            json: { error: { code: "model_unavailable" } },
          }),
      );
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        writes++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (mode === "no-forward-500" || mode === "controlled-403")
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional archive refusal.",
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
        if (mode === "committed-404" || mode === "committed-409")
          return route.fulfill({
            status: mode === "committed-404" ? 404 : 409,
            json: {
              error: {
                code: mode === "committed-404" ? "not_found" : "conflict",
                message: "Fictional post-commit read failure.",
              },
            },
          });
        if (
          mode === "committed-missing-receipt" ||
          mode === "committed-wrong-target" ||
          mode === "committed-wrong-version" ||
          mode === "committed-replay-newer-archived" ||
          mode === "committed-replay-active" ||
          mode === "committed-replay-matching"
        ) {
          const payload = await actual.json();
          if (mode === "committed-missing-receipt") delete payload.receipt;
          else if (mode === "committed-wrong-target")
            payload.receipt.targetId = "00000000-0000-4000-8000-000000000001";
          else if (mode === "committed-wrong-version")
            payload.receipt.resultingVersion += 1;
          else {
            payload.receipt.idempotencyStatus = "replayed";
            if (mode === "committed-replay-newer-archived")
              payload.data.version += 1;
            if (mode === "committed-replay-active") {
              payload.data.version += 1;
              payload.data.status = "active";
            }
          }
          return route.fulfill({ status: 200, json: payload });
        }
        return route.fulfill({ response: actual });
      });
      await group
        .getByRole("button", { name: "Archive conversation", exact: true })
        .click();
      await expect.poll(() => writes).toBe(1);
      const committed = mode.startsWith("committed-") || mode === "same-200";
      if (committed) await expect.poll(() => actualStatus).toBe(200);
      const row = await pool.query(
        "SELECT status,version FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 AND id=$3",
        [database.DEMO_FIXTURE_NAMESPACE, actor, thread.id],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='private_thread.archive'",
        [database.DEMO_FIXTURE_NAMESPACE, actor],
      );
      expect(row.rows[0].status).toBe(committed ? "archived" : "active");
      expect(receipts.rowCount).toBe(committed ? 1 : 0);
      if (committed)
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: thread.id,
        });
      console.log(
        JSON.stringify({
          mode,
          actualStatus,
          writes,
          dbStatus: row.rows[0].status,
          receiptCount: receipts.rowCount,
          messagePosts,
          runPosts,
        }),
      );
      if (mode === "same-200" || mode === "committed-replay-matching") {
        await expect(page.locator("#private-message")).toHaveCount(0);
      } else if (mode === "controlled-403") {
        await expect(drawer.getByRole("alert")).toHaveText(
          "Fictional archive refusal.",
        );
        await expect(
          group.getByRole("button", { name: "Cancel" }),
        ).toBeEnabled();
        await expect(page.locator("#private-message")).toHaveValue(draft);
      } else {
        const heading = page.getByRole("heading", {
          name: "Archive could not be confirmed",
        });
        await expect(heading).toBeVisible();
        await expect(heading).toBeFocused();
        const draftField = page.getByLabel("Unsent private draft");
        await expect(draftField).toHaveValue(draft);
        await expect(draftField).toHaveAttribute("readonly", "");
        await expect(
          page.getByText(/unsaved private text will be lost when you reload/i),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Reload", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", {
            name: "Archive conversation",
            exact: true,
          }),
        ).toHaveCount(0);
        expect(writes).toBe(1);
      }
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
