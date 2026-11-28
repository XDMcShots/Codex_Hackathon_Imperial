import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";
for (const stage of ["head", "older", "fallback"] as const)
  for (const mode of ["switched", "same", "controlled403"] as const) {
    test(`[ACTIVE-092] Reflection ${stage} ${mode}`, async ({
      browser,
      baseURL,
    }) => {
      test.setTimeout(120_000);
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
        const actor = (await (await context.request.get("/api/me")).json()).data
          .id;
        const created = await context.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `reflect-read-${Date.now()}` },
        });
        expect(created.status()).toBe(200);
        const thread = (await created.json()).data;
        let version = thread.version,
          sourceId = "";
        const text = `Fictional Reflection ${stage} ${mode} message 00`;
        for (let i = 0; i < 51; i++) {
          const response = await context.request.post(
            `/api/private/threads/${thread.id}/messages`,
            {
              data: {
                text: `Fictional Reflection ${stage} ${mode} message ${String(i).padStart(2, "0")}`,
                clientMessageId: `reflection-${stage}-${mode}-${Date.now()}-${i}`,
                expectedThreadVersion: version,
              },
            },
          );
          expect(response.status()).toBe(200);
          const data = (await response.json()).data;
          version = data.thread.version;
          if (i === 0) sourceId = data.messageId;
        }
        const headResponse = await context.request.get(
          `/api/private/threads/${thread.id}`,
        );
        expect(headResponse.status()).toBe(200);
        const head = (await headResponse.json()).data;
        const baseline = await pool.query(
          "SELECT id,task_id,status,failure_kind FROM private_model_runs WHERE fixture_namespace=$1 AND thread_id=$2 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE, thread.id],
        );
        const runPath = `/api/private/threads/${thread.id}/runs`,
          readPath = `/api/private/threads/${thread.id}`;
        let posts = 0,
          switchCount = 0,
          olderCount = 0,
          headCount = 0;
        const switchActor = async () => {
          expect(
            (
              await context.request.post("/api/demo/session", {
                data: { fictionalPrincipalKey: "daniel" },
              })
            ).status(),
          ).toBe(200);
          switchCount++;
        };
        await page.route(`**${runPath}`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          posts++;
          expect(route.request().postDataJSON().sourceMessageId).toBe(sourceId);
          if (stage === "head") return route.abort("failed");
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
        const old = page.locator("article").filter({ hasText: text });
        await expect(old).toBeVisible();
        const composer = page.locator("#private-message");
        const draft = `Fictional unsent ${stage} ${mode}`;
        await composer.fill(draft);
        await composer.evaluate((element) => {
          (window as unknown as { savedComposer: Element }).savedComposer =
            element;
        });
        await old.locator('summary[aria-label="Message actions"]').click();
        if (stage === "head") {
          await old
            .getByRole("button", { name: "Organize my thoughts" })
            .click();
          await expect(
            old.getByText("The reflection could not be confirmed.", {
              exact: false,
            }),
          ).toBeVisible();
        }
        if (stage === "head" && mode === "switched") await switchActor();
        await page.route(
          new RegExp(`${readPath}(?:\\?.*)?$`),
          async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            const u = new URL(route.request().url());
            if (u.pathname !== readPath) return route.continue();
            const older = u.searchParams.has("cursor");
            if (older) olderCount++;
            else headCount++;
            if (stage === "older" && older && mode === "switched")
              await switchActor();
            if (stage === "fallback" && older) {
              if (mode === "switched") await switchActor();
              return route.fulfill({
                status: 409,
                json: {
                  error: {
                    code: "stale_version",
                    message: "Fictional stale cursor.",
                  },
                },
              });
            }
            const target =
              (stage === "older" && older) ||
              (stage === "head" && !older) ||
              (stage === "fallback" && !older);
            if (target && mode === "controlled403")
              return route.fulfill({
                status: 403,
                json: {
                  error: {
                    code: "forbidden",
                    message: "Fictional scoped denial.",
                  },
                },
              });
            return route.continue();
          },
        );
        const target = page.waitForResponse((r) => {
          const u = new URL(r.url());
          return (
            r.request().method() === "GET" &&
            u.pathname === readPath &&
            (stage === "older"
              ? u.searchParams.has("cursor")
              : !u.searchParams.has("cursor"))
          );
        });
        if (stage === "head")
          await old
            .getByRole("button", { name: "Check latest messages" })
            .click();
        else
          await old
            .getByRole("button", { name: "Organize my thoughts" })
            .click();
        const response = await target;
        expect(response.status()).toBe(
          mode === "same" ? 200 : mode === "controlled403" ? 403 : 401,
        );
        expect(
          response.request().headers()["x-emorapy-expected-principal"],
        ).toBe(actor);
        if (mode === "same") {
          if (stage === "fallback") await expect(old).toHaveCount(0);
          else await expect(old).toBeVisible();
          await expect(composer).toHaveValue(draft);
        } else if (mode === "switched") {
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toBeVisible();
          await expect(old).toBeHidden();
          await expect(composer).toBeHidden();
          await expect(composer).toHaveValue(draft);
          await expect(
            page.getByText(/unsaved private text will be lost/i),
          ).toBeVisible();
        } else {
          await expect(
            page.getByText("This conversation is unavailable."),
          ).toBeVisible();
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toHaveCount(0);
          await expect(composer).toHaveCount(0);
        }
        const after = await pool.query(
          "SELECT id,task_id,status,failure_kind FROM private_model_runs WHERE fixture_namespace=$1 AND thread_id=$2 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE, thread.id],
        );
        expect(after.rows).toEqual(baseline.rows);
        expect(posts).toBe(1);
        expect(switchCount).toBe(mode === "switched" ? 1 : 0);
        const savedComposer = await page.evaluate(() => {
          const e = (
            window as unknown as { savedComposer: HTMLTextAreaElement }
          ).savedComposer;
          return { connected: e.isConnected, value: e.value };
        });
        expect(savedComposer.value).toBe(draft);
        console.log(
          JSON.stringify({
            stage,
            mode,
            status: response.status(),
            header:
              response.request().headers()["x-emorapy-expected-principal"] ??
              null,
            olderCount,
            headCount,
            posts,
            actor,
            savedComposer,
          }),
        );
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
