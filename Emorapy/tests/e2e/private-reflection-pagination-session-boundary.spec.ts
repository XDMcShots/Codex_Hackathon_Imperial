import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const mode of ["real-401", "controlled-403"] as const) {
  test(`[ACTIVE-082] Reflection older-page ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL });
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    try {
      await startSession(page, "Maya");
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `reflection_pagination_${mode}_${Date.now()}`,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      let version = thread.version;
      let sourceId = "";
      const sourceText = `Fictional Reflection pagination ${mode} source 00.`;
      for (let index = 0; index < 51; index++) {
        const response = await context.request.post(
          `/api/private/threads/${thread.id}/messages`,
          {
            data: {
              text: `Fictional Reflection pagination ${mode} source ${String(index).padStart(2, "0")}.`,
              clientMessageId: `reflection_pagination_${Date.now()}_${index}`,
              expectedThreadVersion: version,
            },
          },
        );
        expect(response.status()).toBe(200);
        const result = (await response.json()).data;
        version = result.thread.version;
        if (index === 0) sourceId = result.messageId;
      }
      const headResponse = await context.request.get(
        `/api/private/threads/${thread.id}`,
      );
      expect(headResponse.status()).toBe(200);
      const head = (await headResponse.json()).data;
      expect(
        head.messages.some((item: { id: string }) => item.id === sourceId),
      ).toBe(false);
      const baseline = await pool.query(
        "select id,task_id,status,failure_kind from private_model_runs where fixture_namespace=$1 and thread_id=$2 order by id",
        [db.DEMO_FIXTURE_NAMESPACE, thread.id],
      );
      const runPath = `/api/private/threads/${thread.id}/runs`;
      let posts = 0;
      await page.route(`**${runPath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (route.request().postDataJSON().taskId !== "AI-PRI-REFLECT-001")
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: "model_unavailable",
                message: "Fictional run disabled.",
              },
            },
          });
        posts++;
        expect(route.request().postDataJSON().sourceMessageId).toBe(sourceId);
        const id = "11111111-1111-4111-8111-111111111111";
        const outcome = {
          id,
          sourceMessageId: sourceId,
          taskId: "AI-PRI-REFLECT-001",
          status: "withheld",
          failureKind: "context_revoked",
          retryable: false,
        };
        if (mode === "real-401") await context.clearCookies();
        return route.fulfill({
          status: 200,
          json: {
            data: { ...head, latestRun: outcome, operationOutcome: outcome },
            receipt: {
              operationId: id,
              commandType: "private_reflection.run",
              targetId: thread.id,
              idempotencyStatus: "created",
            },
          },
        });
      });
      await page.goto(`/private?thread=${thread.id}`);
      await page.getByRole("button", { name: "Load older messages" }).click();
      const old = page.locator("article").filter({ hasText: sourceText });
      await expect(old).toBeVisible();
      const composer = page.locator("#private-message");
      const draft = "Fictional unsent pagination draft.";
      await composer.fill(draft);
      const olderRoute = new RegExp(
        `/api/private/threads/${thread.id}\\?cursor=`,
      );
      let reads = 0;
      await page.route(olderRoute, async (route) => {
        reads++;
        if (mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: {
              error: {
                code: "forbidden",
                message: "Fictional pagination denial.",
              },
            },
          });
        return route.continue();
      });
      await old.locator('summary[aria-label="Message actions"]').click();
      const readPromise = page.waitForResponse(
        (r) =>
          r.request().method() === "GET" &&
          new URL(r.url()).pathname === `/api/private/threads/${thread.id}` &&
          new URL(r.url()).searchParams.has("cursor"),
      );
      await old.getByRole("button", { name: "Organize my thoughts" }).click();
      const response = await readPromise;
      expect(response.status()).toBe(mode === "real-401" ? 401 : 403);
      if (mode === "real-401") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(old).toBeHidden();
        await expect(composer).toBeHidden();
        await expect(composer).toHaveValue(draft);
      } else {
        await expect(
          page.getByText("This conversation is unavailable."),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      }
      expect(posts).toBe(1);
      expect(reads).toBe(1);
      const after = await pool.query(
        "select id,task_id,status,failure_kind from private_model_runs where fixture_namespace=$1 and thread_id=$2 order by id",
        [db.DEMO_FIXTURE_NAMESPACE, thread.id],
      );
      expect(after.rows).toEqual(baseline.rows);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
