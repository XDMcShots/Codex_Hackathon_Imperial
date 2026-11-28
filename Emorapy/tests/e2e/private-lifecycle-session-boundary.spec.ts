import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

for (const command of ["archive", "reopen", "reset"] as const) {
  for (const mode of ["real-401", "controlled-403"] as const) {
    test(`[ACTIVE-082] Private lifecycle ${command} ${mode} workspace boundary`, async ({
      browser,
      baseURL,
    }) => {
      test.setTimeout(60_000);
      if (
        !baseURL ||
        process.env.APP_ENV !== "test" ||
        process.env.MODEL_PROVIDER !== "fake"
      )
        throw new Error("Isolated fake required");
      const database = parseTestDatabaseEnvironment(process.env);
      await attestTestDatabaseTarget(database.DATABASE_URL);
      const pool = new Pool({ connectionString: database.DATABASE_URL });
      const context = await browser.newContext({
        baseURL,
        viewport: { width: 1280, height: 900 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(5_000);
      try {
        await startSession(page, "Maya");
        const actor = (await (await context.request.get("/api/me")).json()).data
          .id as string;
        const created = await context.request.post("/api/private/threads", {
          headers: {
            "Idempotency-Key": `lifecycle-session-${command}-${mode}-${Date.now()}`,
          },
        });
        expect(created.status()).toBe(200);
        let thread = (await created.json()).data;
        if (command === "reopen") {
          const archived = await context.request.post(
            `/api/private/threads/${thread.id}/archive`,
            {
              headers: {
                "Idempotency-Key": `lifecycle-setup-archive-${Date.now()}`,
              },
              data: {
                expectedThreadVersion: thread.version,
                expectedEligibilityEpoch: thread.eligibilityEpoch,
              },
            },
          );
          expect(archived.status()).toBe(200);
          thread = (await archived.json()).data;
          expect(thread.status).toBe("archived");
        }
        const snapshot = async () => {
          const result = await pool.query(
            "SELECT t.status,t.version,a.continuity_epoch,a.eligibility_epoch,a.current_context_segment_id,a.lifecycle_version,(SELECT count(*) FROM private_context_segments s WHERE s.fixture_namespace=t.fixture_namespace AND s.thread_id=t.id) AS segments FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
            [database.DEMO_FIXTURE_NAMESPACE, thread.id, actor],
          );
          expect(result.rowCount).toBe(1);
          return result.rows[0];
        };
        const before = await snapshot();
        await page.goto(`/private?thread=${thread.id}`);
        const composer = page.locator("#private-message");
        const draft = `Fictional unsent lifecycle draft ${command} ${mode}`;
        if (command !== "reopen") await composer.fill(draft);
        else await expect(composer).toHaveCount(0);
        const header = page
          .locator("header")
          .filter({ hasText: "Maya" })
          .first();
        await expect(header).toBeVisible();
        await page
          .getByRole("button", { name: "Conversation details", exact: true })
          .click();
        const label =
          command === "archive"
            ? "Archive conversation"
            : command === "reopen"
              ? "Reopen conversation"
              : "Reset continuity";
        const group =
          command === "archive"
            ? "Archive this conversation?"
            : command === "reopen"
              ? "Reopen this conversation?"
              : "Reset conversation continuity?";
        await page
          .getByRole("dialog", { name: "Conversation details" })
          .getByRole("button", { name: label, exact: true })
          .click();
        const endpoint = command === "reset" ? "reset-continuity" : command;
        const path = `/api/private/threads/${thread.id}/${endpoint}`;
        let writes = 0,
          realStatus = 0,
          messagePosts = 0,
          runPosts = 0;
        const other401: string[] = [];
        page.on("request", (request) => {
          const name = new URL(request.url()).pathname;
          if (request.method() !== "POST") return;
          if (name === path) writes++;
          if (/\/messages$/.test(name)) messagePosts++;
          if (/\/runs$/.test(name)) runPosts++;
        });
        page.on("response", (response) => {
          if (
            response.status() === 401 &&
            new URL(response.url()).pathname !== path
          )
            other401.push(new URL(response.url()).pathname);
        });
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          if (mode === "controlled-403")
            return route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional lifecycle denial.",
                },
              },
            });
          const actual = await route.fetch();
          realStatus = actual.status();
          return route.fulfill({ response: actual });
        });
        if (mode === "real-401") await context.clearCookies();
        const target = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === path,
        );
        await page
          .getByRole("group", { name: group })
          .getByRole("button", { name: label, exact: true })
          .click();
        const response = await target;
        expect(response.status()).toBe(mode === "real-401" ? 401 : 403);
        const neutral = page.getByRole("heading", {
          name: "Sign in to continue",
        });
        if (mode === "real-401") await expect(neutral).toBeVisible();
        else
          await expect(
            page
              .getByRole("dialog", { name: "Conversation details" })
              .getByRole("alert"),
          ).toHaveText("Fictional lifecycle denial.");
        const after = await snapshot();
        expect(after).toEqual(before);
        expect(writes).toBe(1);
        expect(messagePosts).toBe(0);
        expect(runPosts).toBe(0);
        expect(other401).toEqual([]);
        if (mode === "real-401") expect(realStatus).toBe(401);
        console.log(
          JSON.stringify({
            command,
            mode,
            response: response.status(),
            realStatus,
            writes,
            messagePosts,
            runPosts,
            before,
            after,
            other401,
            headerVisible: await header.isVisible(),
            draftVisible:
              command === "reopen" ? null : await composer.isVisible(),
            draftValue:
              command === "reopen" ? null : await composer.inputValue(),
          }),
        );
        if (mode === "real-401") {
          await expect(neutral).toBeVisible();
          await expect(header).toBeHidden();
          if (command !== "reopen") {
            await expect(composer).toBeHidden();
            await expect(composer).toHaveValue(draft);
          }
          await expect(
            page.getByText(/unsaved private text will be lost/i),
          ).toBeVisible();
        } else {
          await expect(neutral).toHaveCount(0);
          await expect(header).toBeVisible();
          if (command !== "reopen") await expect(composer).toHaveValue(draft);
          await expect(
            page.getByText("Fictional lifecycle denial."),
          ).toBeVisible();
        }
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
}
