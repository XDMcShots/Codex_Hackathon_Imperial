import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";
for (const stage of ["conversation", "reflection"] as const)
  for (const mode of [
    "switched",
    "same-synthetic200",
    "controlled403",
  ] as const) {
    test(`[ACTIVE-092] Private run ${stage} ${mode}`, async ({
      browser,
      baseURL,
    }) => {
      test.setTimeout(60_000);
      if (
        !baseURL ||
        process.env.APP_ENV !== "test" ||
        process.env.MODEL_PROVIDER !== "fake"
      )
        throw new Error("isolated fake required");
      const db = parseTestDatabaseEnvironment(process.env);
      await attestTestDatabaseTarget(db.DATABASE_URL);
      const pool = new Pool({ connectionString: db.DATABASE_URL });
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();
      try {
        await startSession(page, "Maya");
        const mayaId = (await (await context.request.get("/api/me")).json())
          .data.id;
        const created = await context.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `run-switch-${Date.now()}` },
        });
        expect(created.status()).toBe(200);
        const thread = (await created.json()).data;
        const source = `Fictional run source ${stage} ${mode}`;
        const saved = await context.request.post(
          `/api/private/threads/${thread.id}/messages`,
          {
            data: {
              text: source,
              clientMessageId: `run-source-${Date.now()}`,
              expectedThreadVersion: thread.version,
            },
          },
        );
        expect(saved.status()).toBe(200);
        const data = (await saved.json()).data;
        const sourceId = data.messageId;
        const head = data.thread;
        const baselineRuns = await pool.query(
          "SELECT id,owner_user_id,task_id,status,failure_kind,started_at FROM private_model_runs WHERE fixture_namespace=$1 AND thread_id=$2 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE, thread.id],
        );
        const baselineMessages = await pool.query(
          "SELECT id,owner_user_id,author_type,content FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE, thread.id],
        );
        const baselineReceipts = await pool.query(
          "SELECT id FROM operation_receipts WHERE fixture_namespace=$1 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE],
        );
        await page.goto(`/private?thread=${thread.id}`);
        const composer = page.getByLabel("Message your companion");
        const draft = `Fictional unsent ${stage} ${mode}`;
        await composer.fill(draft);
        await expect(page.getByText(source)).toBeVisible();
        const path = `/api/private/threads/${thread.id}/runs`;
        let posts = 0,
          actualStatus: number | null = null;
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          posts++;
          const body = route.request().postDataJSON();
          expect(body.taskId).toBe(
            stage === "conversation"
              ? "AI-PRI-CONVERSE-001"
              : "AI-PRI-REFLECT-001",
          );
          expect(body.sourceMessageId).toBe(sourceId);
          if (mode === "controlled403")
            return route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional scoped denial.",
                },
              },
            });
          if (mode === "switched") {
            const actual = await route.fetch();
            actualStatus = actual.status();
            return route.fulfill({ response: actual });
          }
          const id = "11111111-1111-4111-8111-111111111111";
          const outcome = {
            id,
            sourceMessageId: sourceId,
            taskId: "AI-PRI-REFLECT-001",
            status: "withheld",
            failureKind: "context_revoked",
            retryable: false,
          };
          return route.fulfill({
            status: 200,
            json: {
              data:
                stage === "reflection"
                  ? { ...head, latestRun: outcome, operationOutcome: outcome }
                  : head,
              receipt: {
                operationId: id,
                commandType:
                  stage === "reflection"
                    ? "private_reflection.run"
                    : "private_conversation.run",
                targetId: thread.id,
                idempotencyStatus: "created",
                resultingVersion: head.version,
                committedAt: new Date().toISOString(),
              },
            },
          });
        });
        if (mode === "switched")
          expect(
            (
              await context.request.post("/api/demo/session", {
                data: { fictionalPrincipalKey: "daniel" },
              })
            ).status(),
          ).toBe(200);
        const responsePromise = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            new URL(r.url()).pathname === path,
        );
        if (stage === "conversation")
          await page.getByRole("button", { name: "Retry response" }).click();
        else {
          const article = page.locator("article").filter({ hasText: source });
          await article
            .locator('summary[aria-label="Message actions"]')
            .click();
          await article
            .getByRole("button", { name: "Organize my thoughts" })
            .click();
        }
        const response = await responsePromise;
        expect(response.status()).toBe(
          mode === "switched" ? 401 : mode === "controlled403" ? 403 : 200,
        );
        if (mode === "switched") expect(actualStatus).toBe(401);
        expect(
          response.request().headers()["x-emorapy-expected-principal"],
        ).toBe(mayaId);
        if (mode === "switched") {
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toBeVisible();
          await expect(page.getByText(source)).toBeHidden();
          await expect(composer).toBeHidden();
          await expect(
            page.getByText(/unsaved private text will be lost/i),
          ).toBeVisible();
        } else {
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toHaveCount(0);
          await expect(page.getByText(source)).toBeVisible();
          await expect(composer).toBeVisible();
        }
        await expect(composer).toHaveValue(draft);
        if (mode === "controlled403")
          await expect(
            page.getByText("Fictional scoped denial."),
          ).toBeVisible();
        const runs = await pool.query(
          "SELECT id,owner_user_id,task_id,status,failure_kind,started_at FROM private_model_runs WHERE fixture_namespace=$1 AND thread_id=$2 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE, thread.id],
        );
        const messages = await pool.query(
          "SELECT id,owner_user_id,author_type,content FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE, thread.id],
        );
        const receipts = await pool.query(
          "SELECT id FROM operation_receipts WHERE fixture_namespace=$1 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE],
        );
        expect(runs.rows).toEqual(baselineRuns.rows);
        expect(messages.rows).toEqual(baselineMessages.rows);
        expect(receipts.rows).toEqual(baselineReceipts.rows);
        expect(posts).toBe(1);
        console.log(
          JSON.stringify({
            stage,
            mode,
            status: response.status(),
            actualStatus,
            header:
              response.request().headers()["x-emorapy-expected-principal"] ??
              null,
            posts,
            draftVisible: await composer.isVisible(),
            sourceVisible: await page.getByText(source).isVisible(),
            runsUnchanged: true,
            messagesUnchanged: true,
            receiptsUnchanged: true,
          }),
        );
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
