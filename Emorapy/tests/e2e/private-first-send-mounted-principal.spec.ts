import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "before-create",
  "after-create",
  "after-list",
  "same-actor",
] as const) {
  test(`[ACTIVE-092] first send ${mode} stays bound to mounted actor`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      await page.goto("/private");
      const draft = `Fictional Maya private first message ${mode}`;
      const composer = page.getByLabel("Message your companion");
      await composer.fill(draft);
      const before = await pool.query(
        "SELECT id FROM private_threads WHERE fixture_namespace=$1",
        [namespace],
      );
      expect(before.rowCount).toBe(0);
      let switchCount = 0,
        runPosts = 0;
      const switchActor = async () => {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        switchCount++;
      };
      const observed: {
        method: string;
        path: string;
        status: number;
        principal: string | null;
      }[] = [];
      page.on("response", (response) => {
        const request = response.request();
        const path = new URL(response.url()).pathname;
        if (
          (path === "/api/private/threads" &&
            (request.method() === "POST" || request.method() === "GET")) ||
          (request.method() === "POST" &&
            /^\/api\/private\/threads\/[^/]+\/messages$/.test(path))
        ) {
          observed.push({
            method: request.method(),
            path,
            status: response.status(),
            principal:
              request.headers()["x-emorapy-expected-principal"] ?? null,
          });
        }
      });
      await page.route("**/api/private/threads/*/runs", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        runPosts++;
        return route.fulfill({
          status: 503,
          json: {
            error: {
              code: "internal_failure",
              message: "Fictional run disabled",
            },
          },
        });
      });
      if (mode === "after-create" || mode === "after-list") {
        await page.route("**/api/private/threads**", async (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          if (path !== "/api/private/threads") return route.continue();
          if (
            (mode === "after-create" && request.method() === "POST") ||
            (mode === "after-list" && request.method() === "GET")
          ) {
            const actual = await route.fetch();
            expect(actual.status()).toBe(200);
            await switchActor();
            return route.fulfill({ response: actual });
          }
          return route.continue();
        });
      }
      if (mode === "before-create") await switchActor();
      const terminal = page.waitForResponse((response) => {
        const path = new URL(response.url()).pathname;
        if (mode === "before-create")
          return (
            path === "/api/private/threads" &&
            response.request().method() === "POST"
          );
        if (mode === "after-create")
          return (
            path === "/api/private/threads" &&
            response.request().method() === "GET"
          );
        return (
          /^\/api\/private\/threads\/[^/]+\/messages$/.test(path) &&
          response.request().method() === "POST"
        );
      });
      await page.getByRole("button", { name: "Send privately" }).click();
      expect((await terminal).status()).toBe(mode === "same-actor" ? 200 : 401);
      if (mode === "same-actor") await expect.poll(() => runPosts).toBe(1);
      else {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(composer).toBeHidden();
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByText(/unsaved private text will be lost/i),
        ).toBeVisible();
      }
      const threads = await pool.query(
        "SELECT id,owner_user_id FROM private_threads WHERE fixture_namespace=$1",
        [namespace],
      );
      const messages = await pool.query(
        "SELECT thread_id,owner_user_id,content,author_type FROM private_messages WHERE fixture_namespace=$1",
        [namespace],
      );
      const runs = await pool.query(
        "SELECT owner_user_id,status,failure_kind,started_at FROM private_model_runs WHERE fixture_namespace=$1",
        [namespace],
      );
      expect(observed.length).toBeGreaterThan(0);
      expect(observed.every((item) => item.principal === mayaId)).toBe(true);
      expect(switchCount).toBe(mode === "same-actor" ? 0 : 1);
      if (mode === "before-create") expect(threads.rowCount).toBe(0);
      else {
        expect(threads.rowCount).toBe(1);
        expect(threads.rows[0].owner_user_id).toBe(mayaId);
      }
      if (mode === "same-actor") {
        expect(messages.rows).toMatchObject([
          {
            owner_user_id: mayaId,
            thread_id: threads.rows[0].id,
            content: draft,
            author_type: "human",
          },
        ]);
        expect(runs.rows).toMatchObject([
          {
            owner_user_id: mayaId,
            status: "withheld",
            failure_kind: "pending_execution",
            started_at: null,
          },
        ]);
      } else {
        expect(messages.rowCount).toBe(0);
        expect(runs.rowCount).toBe(0);
        expect(runPosts).toBe(0);
      }
      console.log(
        JSON.stringify({
          mode,
          observed,
          threads: threads.rowCount,
          messages: messages.rowCount,
          runs: runs.rowCount,
          runPosts,
          switchCount,
        }),
      );
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
