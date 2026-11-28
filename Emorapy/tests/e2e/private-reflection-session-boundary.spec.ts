import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "run-real-401",
  "run-controlled-403",
  "recovery-real-401",
  "recovery-controlled-403",
] as const) {
  test(`[ACTIVE-082] Private Reflection ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(45_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    try {
      await startSession(page, "Maya");
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `reflection_session_${mode}_${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const source = `Fictional reflection source ${mode}.`;
      const saved = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          data: {
            text: source,
            clientMessageId: `reflection_source_${Date.now()}`,
            expectedThreadVersion: thread.version,
          },
        },
      );
      expect(saved.status()).toBe(200);
      const baselineRuns = await pool.query(
        "select id, task_id, status, failure_kind from private_model_runs where fixture_namespace=$1 and thread_id=$2 order by id",
        [namespace, thread.id],
      );
      expect(
        baselineRuns.rows.some((run) => run.task_id === "AI-PRI-REFLECT-001"),
      ).toBe(false);
      const runPath = `/api/private/threads/${thread.id}/runs`;
      const readPath = `/api/private/threads/${thread.id}`;
      let runPosts = 0;
      let reads = 0;
      await page.route(`**${runPath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (route.request().postDataJSON().taskId !== "AI-PRI-REFLECT-001") {
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: "model_unavailable",
                message: "Fictional run disabled.",
              },
            },
          });
        }
        runPosts++;
        if (mode === "run-real-401") return route.continue();
        return route.fulfill({
          status: mode === "run-controlled-403" ? 403 : 404,
          json: {
            error: {
              code: mode === "run-controlled-403" ? "forbidden" : "not_found",
              message: "Fictional Reflection refusal.",
            },
          },
        });
      });
      await page.goto(`/private?thread=${thread.id}`);
      const draft = "Fictional unsent reflection draft.";
      const composer = page.locator("#private-message");
      await composer.fill(draft);
      const message = page.locator("article").filter({ hasText: source });
      await message.locator('summary[aria-label="Message actions"]').click();
      const action = message.getByRole("button", {
        name: "Organize my thoughts",
      });
      if (mode === "run-real-401") await context.clearCookies();
      const responsePromise = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === runPath &&
          r.request().postDataJSON().taskId === "AI-PRI-REFLECT-001",
      );
      await action.click();
      const response = await responsePromise;
      expect(response.status()).toBe(
        mode === "run-real-401"
          ? 401
          : mode === "run-controlled-403"
            ? 403
            : 404,
      );
      if (mode !== "run-real-401") {
        await expect(message.getByRole("status")).toContainText(
          "The reflection could not be confirmed.",
        );
        await expect(action).toBeDisabled();
        await expect(composer).toHaveValue(draft);
      }
      if (mode.startsWith("recovery")) {
        await page.route(`**${readPath}`, async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          reads++;
          if (mode === "recovery-controlled-403")
            return route.fulfill({
              status: 403,
              json: {
                error: { code: "forbidden", message: "Fictional read denial." },
              },
            });
          return route.continue();
        });
        if (mode === "recovery-real-401") await context.clearCookies();
        const readResponse = page.waitForResponse(
          (r) =>
            r.request().method() === "GET" &&
            new URL(r.url()).pathname === readPath,
        );
        await message
          .getByRole("button", { name: "Check latest messages" })
          .click();
        expect((await readResponse).status()).toBe(
          mode === "recovery-real-401" ? 401 : 403,
        );
        expect(reads).toBe(1);
      }
      if (mode.endsWith("real-401")) {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(message).toBeHidden();
        await expect(composer).toBeHidden();
        await expect(composer).toHaveValue(draft);
      } else if (mode === "recovery-controlled-403") {
        await expect(
          page.getByText("This conversation is unavailable."),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      } else {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        const readResponse = page.waitForResponse(
          (r) =>
            r.request().method() === "GET" &&
            new URL(r.url()).pathname === readPath,
        );
        await message
          .getByRole("button", { name: "Check latest messages" })
          .click();
        expect((await readResponse).status()).toBe(200);
        await expect(composer).toHaveValue(draft);
        await expect(action).toBeDisabled();
      }
      expect(runPosts).toBe(1);
      const runs = await pool.query(
        "select id, task_id, status, failure_kind from private_model_runs where fixture_namespace=$1 and thread_id=$2 order by id",
        [namespace, thread.id],
      );
      expect(runs.rows).toEqual(baselineRuns.rows);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
