import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const task of ["conversation", "reflection"] as const) {
  for (const mode of ["real-401", "controlled-403"] as const) {
    test(`[ACTIVE-082] ${task} ${mode} held response body characterization`, async ({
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
        const actor = (await (await context.request.get("/api/me")).json()).data
          .id as string;
        const made = await context.request.post("/api/private/threads", {
          headers: {
            "Idempotency-Key": `run-body-${task}-${mode}-${Date.now()}`,
          },
        });
        expect(made.status()).toBe(200);
        const thread = (await made.json()).data;
        const text = `Fictional held body ${task} ${mode}`;
        const saved = await context.request.post(
          `/api/private/threads/${thread.id}/messages`,
          {
            data: {
              text,
              clientMessageId: `source-${task}-${mode}-${Date.now()}`,
              expectedThreadVersion: thread.version,
            },
          },
        );
        expect(saved.status()).toBe(200);
        const sourceId = (await saved.json()).data.messageId as string;
        const query = async () => ({
          runs: (
            await pool.query(
              "SELECT id,task_id,status,started_at FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 ORDER BY id",
              [db.DEMO_FIXTURE_NAMESPACE, actor, thread.id],
            )
          ).rows,
          messages: (
            await pool.query(
              "SELECT id,content FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 ORDER BY id",
              [db.DEMO_FIXTURE_NAMESPACE, actor, thread.id],
            )
          ).rows,
        });
        const before = await query();
        await page.goto(`/private?thread=${thread.id}`);
        const composer = page.locator("#private-message"),
          draft = `Fictional unsent draft ${task} ${mode}`;
        await composer.fill(draft);
        const header = page
          .locator("header")
          .filter({ hasText: "Maya" })
          .first();
        const message = page.locator("article").filter({ hasText: text });
        await expect(header).toBeVisible();
        await expect(message).toBeVisible();
        const path = `/api/private/threads/${thread.id}/runs`;
        let posts = 0,
          serverStatus = 0;
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          posts++;
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actor);
          expect(route.request().postDataJSON()).toMatchObject({
            sourceMessageId: sourceId,
            taskId:
              task === "conversation"
                ? "AI-PRI-CONVERSE-001"
                : "AI-PRI-REFLECT-001",
          });
          if (mode === "controlled-403")
            return route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional scoped denial.",
                },
              },
            });
          const response = await route.fetch();
          serverStatus = response.status();
          return route.fulfill({ response });
        });
        await page.evaluate((runPath) => {
          const actual = window.fetch.bind(window);
          const observed = window as unknown as {
            heldStatus: number;
            releaseBody: () => void;
            bodyParsed: boolean;
          };
          observed.heldStatus = 0;
          observed.bodyParsed = false;
          window.fetch = async (input, init) => {
            const response = await actual(input, init);
            const url =
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url;
            if (
              new URL(url, location.href).pathname !== runPath ||
              (init?.method ?? "GET") !== "POST"
            )
              return response;
            const bytes = new Uint8Array(await response.arrayBuffer());
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                observed.releaseBody = () => {
                  controller.enqueue(bytes);
                  controller.close();
                };
              },
            });
            observed.heldStatus = response.status;
            const held = new Response(stream, {
              status: response.status,
              statusText: response.statusText,
              headers: response.headers,
            });
            const parse = held.json.bind(held);
            held.json = async () => {
              const result = await parse();
              observed.bodyParsed = true;
              return result;
            };
            return held;
          };
        }, path);
        if (mode !== "controlled-403") await context.clearCookies();
        if (task === "conversation")
          await page.getByRole("button", { name: "Retry response" }).click();
        else {
          await message
            .locator('summary[aria-label="Message actions"]')
            .click();
          await message
            .getByRole("button", { name: "Organize my thoughts" })
            .click();
        }
        await expect
          .poll(() =>
            page.evaluate(
              () => (window as unknown as { heldStatus: number }).heldStatus,
            ),
          )
          .toBe(mode === "controlled-403" ? 403 : 401);
        if (mode !== "controlled-403") expect(serverStatus).toBe(401);
        expect(posts).toBe(1);
        expect(await query()).toEqual(before);
        if (mode === "real-401") {
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toBeVisible();
          await expect(header).toBeHidden();
          await expect(message).toBeHidden();
          await expect(composer).toBeHidden();
          await expect(composer).toHaveValue(draft);
        } else {
          await expect(header).toBeVisible();
          await expect(message).toBeVisible();
          await expect(composer).toHaveValue(draft);
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toHaveCount(0);
        }
        expect(
          await page.evaluate(
            () => (window as unknown as { bodyParsed: boolean }).bodyParsed,
          ),
        ).toBe(false);
        await page.evaluate(() =>
          (window as unknown as { releaseBody: () => void }).releaseBody(),
        );
        if (mode === "controlled-403")
          await expect
            .poll(() =>
              page.evaluate(
                () => (window as unknown as { bodyParsed: boolean }).bodyParsed,
              ),
            )
            .toBe(true);
        if (mode === "real-401") {
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toBeVisible();
          await expect(header).toBeHidden();
          await expect(composer).toBeHidden();
          await expect(composer).toHaveValue(draft);
        } else {
          await expect(header).toBeVisible();
          await expect(composer).toHaveValue(draft);
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toHaveCount(0);
        }
        expect(await query()).toEqual(before);
        expect(posts).toBe(1);
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
}
