import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const stage of ["run", "readback"] as const) {
  for (const mode of ["real-401", "controlled-403"] as const) {
    test(`[ACTIVE-082] characterize Private ${stage} ${mode} and focus freshness`, async ({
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
        const created = await context.request.post("/api/private/threads", {
          headers: {
            "Idempotency-Key": `run-read-boundary-${stage}-${mode}-${Date.now()}`,
          },
        });
        expect(created.status()).toBe(200);
        const thread = (await created.json()).data;
        const sourceText = `Fictional existing source ${stage} ${mode}`;
        const saved = await context.request.post(
          `/api/private/threads/${thread.id}/messages`,
          {
            data: {
              text: sourceText,
              clientMessageId: `run-read-source-${stage}-${mode}-${Date.now()}`,
              expectedThreadVersion: thread.version,
            },
          },
        );
        expect(saved.status()).toBe(200);
        const messageId = (await saved.json()).data.messageId as string;
        await page.goto(`/private?thread=${thread.id}`);
        await expect(page.getByText(sourceText)).toBeVisible();
        const composer = page.locator("#private-message");
        const draft = `Fictional unsent private draft ${stage} ${mode}`;
        await composer.fill(draft);
        await composer.evaluate((element) => {
          (
            window as unknown as { testPrivateComposer: Element }
          ).testPrivateComposer = element;
        });
        const header = page
          .locator("header")
          .filter({ hasText: "Maya" })
          .first();
        const sidebar = page.locator('nav[aria-label="Conversation history"]');
        await expect(header).toBeVisible();
        await expect(sidebar).toBeVisible();
        const runPath = `/api/private/threads/${thread.id}/runs`;
        const readPath = `/api/private/threads/${thread.id}`;
        if (stage === "readback") {
          await page.route(`**${runPath}`, async (route) =>
            route.fulfill({
              status: 409,
              json: {
                error: {
                  code: "conflict",
                  message: "Fictional setup conflict.",
                },
              },
            }),
          );
          await page.getByRole("button", { name: "Retry response" }).click();
          await expect(
            page.getByRole("button", { name: "Check for updates" }),
          ).toBeVisible();
          await page.unroute(`**${runPath}`);
        }
        const path = stage === "run" ? runPath : readPath;
        const method = stage === "run" ? "POST" : "GET";
        let requests = 0,
          trueStatus = 0,
          meRequests = 0,
          meStatus = 0,
          reloadAttempts = 0,
          removals = 0,
          removedConfirmed = 0,
          runPosts = 0;
        const other401: string[] = [];
        page.on("request", (request) => {
          if (
            request.method() === "POST" &&
            new URL(request.url()).pathname === runPath
          )
            runPosts++;
        });
        page.on("response", (response) => {
          const pathname = new URL(response.url()).pathname;
          if (
            response.status() === 401 &&
            pathname !== path &&
            pathname !== "/api/me"
          )
            other401.push(pathname);
        });
        page.on("console", (message) => {
          if (message.text() === "FICTIONAL_ROOM_DRAFT_REMOVED") removals++;
          if (message.text() === "FICTIONAL_ROOM_DRAFT_ABSENT")
            removedConfirmed++;
        });
        const roomDraftKey = `emorapy:room-draft:v1:${actor}:00000000-0000-4000-8000-000000000001`;
        await page.evaluate((key) => {
          sessionStorage.setItem(
            key,
            JSON.stringify({ text: "FICTIONAL_ROOM_DRAFT" }),
          );
          const original = Storage.prototype.removeItem;
          Storage.prototype.removeItem = function (value) {
            const result = original.call(this, value);
            if (value === key) {
              console.log("FICTIONAL_ROOM_DRAFT_REMOVED");
              if (this.getItem(value) === null)
                console.log("FICTIONAL_ROOM_DRAFT_ABSENT");
            }
            return result;
          };
        }, roomDraftKey);
        await page.route("**/private?*", async (route) => {
          if (!route.request().isNavigationRequest()) return route.continue();
          reloadAttempts++;
          return route.abort();
        });
        await page.route("**/api/me", async (route) => {
          meRequests++;
          const actual = await route.fetch();
          meStatus = actual.status();
          return route.fulfill({ response: actual }).catch(() => undefined);
        });
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== method) return route.continue();
          requests++;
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
          const actual = await route.fetch();
          trueStatus = actual.status();
          return route.fulfill({ response: actual });
        });
        if (mode === "real-401") await context.clearCookies();
        const target = page.waitForResponse(
          (response) =>
            response.request().method() === method &&
            new URL(response.url()).pathname === path,
        );
        await page
          .getByRole("button", {
            name: stage === "run" ? "Retry response" : "Check for updates",
          })
          .click();
        const response = await target;
        expect(response.status()).toBe(mode === "real-401" ? 401 : 403);
        if (mode === "real-401")
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toBeVisible();
        else
          await expect(
            page.getByText("Fictional scoped denial."),
          ).toBeVisible();
        const beforeFocus = await page.evaluate(() => {
          const node = (
            window as unknown as { testPrivateComposer: HTMLTextAreaElement }
          ).testPrivateComposer;
          return { connected: node.isConnected, value: node.value };
        });
        const headerVisible = await header.isVisible();
        const sidebarVisible = await sidebar.isVisible();
        const sourceVisible = await page.getByText(sourceText).isVisible();
        const composerCount = await composer.count();
        const modelRuns = await pool.query(
          "SELECT started_at FROM private_model_runs WHERE fixture_namespace=$1 AND thread_id=$2 AND owner_user_id=$3",
          [namespace, thread.id, actor],
        );
        const messages = await pool.query(
          "SELECT id,content FROM private_messages WHERE fixture_namespace=$1 AND thread_id=$2 AND owner_user_id=$3 AND author_type='human'",
          [namespace, thread.id, actor],
        );
        expect(messages.rows).toEqual([{ id: messageId, content: sourceText }]);
        expect(modelRuns.rowCount).toBe(1);
        expect(modelRuns.rows[0].started_at).toBeNull();
        expect(requests).toBe(1);
        expect(runPosts).toBe(stage === "run" ? 1 : 0);
        expect(other401).toEqual([]);
        if (mode === "real-401") {
          await page.evaluate(() => {
            Object.defineProperty(document, "hasFocus", {
              configurable: true,
              value: () => true,
            });
            window.dispatchEvent(new Event("focus"));
          });
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        const roomDraftRemaining = await page.evaluate(
          (key) => sessionStorage.getItem(key) !== null,
          roomDraftKey,
        );
        console.log(
          JSON.stringify({
            stage,
            mode,
            response: response.status(),
            trueStatus,
            requests,
            runPosts,
            other401,
            headerVisible,
            sidebarVisible,
            sourceVisible,
            composerCount,
            beforeFocus,
            meRequests,
            meStatus,
            removals,
            removedConfirmed,
            reloadAttempts,
            roomDraftRemaining,
            modelRunCount: modelRuns.rowCount,
            modelRunStarted: modelRuns.rows[0].started_at !== null,
          }),
        );
        if (mode === "real-401") {
          expect(trueStatus).toBe(401);
          expect(headerVisible).toBe(false);
          expect(sidebarVisible).toBe(false);
          expect(sourceVisible).toBe(false);
          expect(composerCount).toBe(1);
          expect(beforeFocus).toEqual({ connected: true, value: draft });
          expect(meRequests).toBe(0);
          expect(removals).toBe(0);
          expect(reloadAttempts).toBe(0);
          expect(roomDraftRemaining).toBe(true);
        } else {
          expect(headerVisible).toBe(true);
          expect(sidebarVisible).toBe(true);
          expect(sourceVisible).toBe(true);
          await expect(composer).toHaveValue(draft);
          expect(meRequests).toBe(0);
          expect(removals).toBe(0);
          expect(reloadAttempts).toBe(0);
          expect(roomDraftRemaining).toBe(true);
        }
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
}
