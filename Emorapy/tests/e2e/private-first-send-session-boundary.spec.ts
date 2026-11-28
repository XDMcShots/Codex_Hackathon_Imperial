import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const stage of ["create", "message"] as const) {
  for (const mode of ["real-401", "controlled-403"] as const) {
    test(`[ACTIVE-082] first Private send ${stage} ${mode} workspace boundary`, async ({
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
        const prior = await pool.query(
          "SELECT id FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2",
          [namespace, actor],
        );
        expect(prior.rowCount).toBe(0);
        await page.goto("/private");
        const composer = page.locator("#private-message");
        const draft = `Fictional first Private draft ${stage} ${mode}`;
        await composer.fill(draft);
        const header = page
          .locator("header")
          .filter({ hasText: "Maya" })
          .first();
        await expect(header).toBeVisible();
        let creates = 0,
          messages = 0,
          runs = 0,
          listStatus = 0,
          createStatus = 0,
          messageStatus = 0;
        const other401: string[] = [];
        page.on("request", (request) => {
          const url = new URL(request.url());
          if (request.method() !== "POST") return;
          if (url.pathname === "/api/private/threads") creates++;
          if (/^\/api\/private\/threads\/[^/]+\/messages$/.test(url.pathname))
            messages++;
          if (/^\/api\/private\/threads\/[^/]+\/runs$/.test(url.pathname))
            runs++;
        });
        page.on("response", (response) => {
          const path = new URL(response.url()).pathname;
          if (
            response.status() === 401 &&
            !(
              stage === "create" &&
              path === "/api/private/threads" &&
              response.request().method() === "POST"
            ) &&
            !(
              stage === "message" &&
              /\/messages$/.test(path) &&
              response.request().method() === "POST"
            )
          )
            other401.push(path);
        });
        await page.route("**/api/private/threads*", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (
            url.pathname === "/api/private/threads" &&
            request.method() === "POST"
          ) {
            if (stage === "create" && mode === "controlled-403")
              return route.fulfill({
                status: 403,
                json: {
                  error: {
                    code: "forbidden",
                    message: "Fictional create denied.",
                  },
                },
              });
            const actual = await route.fetch();
            createStatus = actual.status();
            return route.fulfill({ response: actual });
          }
          if (
            url.pathname === "/api/private/threads" &&
            request.method() === "GET" &&
            stage === "message"
          ) {
            const actual = await route.fetch();
            listStatus = actual.status();
            expect(listStatus).toBe(200);
            if (mode === "real-401") await context.clearCookies();
            return route.fulfill({ response: actual });
          }
          return route.continue();
        });
        await page.route("**/api/private/threads/*/messages", async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          if (mode === "controlled-403")
            return route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "Fictional message denied.",
                },
              },
            });
          const actual = await route.fetch();
          messageStatus = actual.status();
          return route.fulfill({ response: actual });
        });
        if (stage === "create" && mode === "real-401")
          await context.clearCookies();
        const target = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            (stage === "create"
              ? new URL(response.url()).pathname === "/api/private/threads"
              : /^\/api\/private\/threads\/[^/]+\/messages$/.test(
                  new URL(response.url()).pathname,
                )),
        );
        await page.getByRole("button", { name: "Send privately" }).click();
        const response = await target;
        expect(response.status()).toBe(mode === "real-401" ? 401 : 403);
        const neutral = page.getByRole("heading", {
          name: "Sign in to continue",
        });
        if (mode === "real-401") {
          await expect(neutral).toBeVisible();
        } else {
          await expect(
            page.getByRole("status").filter({
              hasText:
                stage === "create"
                  ? "Your conversation could not be confirmed."
                  : "Your original message is unconfirmed.",
            }),
          ).toBeVisible();
        }
        const threads = await pool.query(
          "SELECT id,owner_user_id FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2",
          [namespace, actor],
        );
        const saved = await pool.query(
          "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2",
          [namespace, actor],
        );
        const modelRuns = await pool.query(
          "SELECT id FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2",
          [namespace, actor],
        );
        expect(threads.rowCount).toBe(stage === "message" ? 1 : 0);
        expect(saved.rowCount).toBe(0);
        expect(modelRuns.rowCount).toBe(0);
        expect(creates).toBe(1);
        expect(messages).toBe(stage === "message" ? 1 : 0);
        expect(runs).toBe(0);
        expect(other401).toEqual([]);
        if (stage === "message") {
          expect(createStatus).toBe(200);
          expect(listStatus).toBe(200);
        }
        if (stage === "message" && mode === "real-401")
          expect(messageStatus).toBe(401);
        console.log(
          JSON.stringify({
            stage,
            mode,
            response: response.status(),
            createStatus,
            listStatus,
            messageStatus,
            creates,
            messages,
            runs,
            threads: threads.rowCount,
            saved: saved.rowCount,
            modelRuns: modelRuns.rowCount,
            other401,
            headerVisible: await header.isVisible(),
            draftVisible: await composer.isVisible(),
            draftValue: await composer.inputValue(),
          }),
        );
        if (mode === "real-401") {
          await expect(neutral).toBeVisible();
          await expect(header).toBeHidden();
          await expect(composer).toBeHidden();
          await expect(composer).toHaveValue(draft);
          await expect(
            page.getByText(/unsaved private text will be lost/i),
          ).toBeVisible();
        } else {
          await expect(neutral).toHaveCount(0);
          await expect(header).toBeVisible();
          await expect(composer).toHaveValue(draft);
          await expect(
            page.getByRole("button", { name: "Send privately" }),
          ).toBeDisabled();
        }
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
}
