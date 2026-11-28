import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "real-401-held",
  "real-401-late-unmount",
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-082] private readback held body ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({ baseURL }),
      page = await context.newPage();
    let releaseResponse = () => {};
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `held-read-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const sourceText = `Fictional private readback source ${mode}`;
      const saved = await context.request.post(
        `/api/private/threads/${thread.id}/messages`,
        {
          headers: { "X-Emorapy-Expected-Principal": actor },
          data: {
            text: sourceText,
            clientMessageId: `held-read-source-${mode}-${Date.now()}`,
            expectedThreadVersion: thread.version,
          },
        },
      );
      expect(saved.status()).toBe(200);
      const messageId = (await saved.json()).data.messageId as string;
      const state = async () => ({
        messages: (
          await pool.query(
            "SELECT id,content FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 ORDER BY id",
            [namespace, actor, thread.id],
          )
        ).rows,
        runs: (
          await pool.query(
            "SELECT id,started_at FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 ORDER BY id",
            [namespace, actor, thread.id],
          )
        ).rows,
      });
      const before = await state();
      expect(before.messages).toEqual([{ id: messageId, content: sourceText }]);
      expect(before.runs.length).toBe(1);
      expect(before.runs[0].started_at).toBeNull();
      await page
        .getByRole("link", { name: "New private chat" })
        .first()
        .click();
      await expect(page).toHaveURL(/\/private/);
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      if (await drawer.isVisible()) await page.keyboard.press("Escape");
      const composer = page.locator("#private-message"),
        draft = `Fictional held readback draft ${mode}`;
      await expect(page.getByText(sourceText)).toBeVisible();
      await composer.fill(draft);
      await composer.evaluate((node) =>
        Object.assign(window, {
          heldReadOriginalComposer: node,
          heldReadDocumentMarker: "same-document",
        }),
      );
      const runPath = `/api/private/threads/${thread.id}/runs`,
        readPath = `/api/private/threads/${thread.id}`;
      let runPosts = 0,
        messagePosts = 0,
        requests = 0,
        realStatus = 0;
      const other401: string[] = [];
      await page.route(`**${runPath}`, (route) => {
        if (route.request().method() !== "POST") return route.continue();
        runPosts++;
        return route.fulfill({
          status: 409,
          json: {
            error: { code: "conflict", message: "Fictional setup conflict." },
          },
        });
      });
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          /\/messages$/.test(new URL(request.url()).pathname)
        )
          messagePosts++;
      });
      page.on("response", (response) => {
        if (
          response.status() === 401 &&
          new URL(response.url()).pathname !== readPath
        )
          other401.push(new URL(response.url()).pathname);
      });
      await page.getByRole("button", { name: "Retry response" }).click();
      await expect(
        page.getByRole("button", { name: "Check for updates" }),
      ).toBeVisible();
      expect(runPosts).toBe(1);
      await page.evaluate((path) => {
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        Reflect.set(window, "releaseHeldPrivateReadBody", release);
        const original = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const response = await original(...args);
          const url =
            typeof args[0] === "string"
              ? args[0]
              : args[0] instanceof Request
                ? args[0].url
                : args[0].href;
          if (
            new URL(url, location.href).pathname === path &&
            response.status === 401
          ) {
            Reflect.set(window, "privateReadHeadersDelivered", true);
            const json = response.json.bind(response);
            response.json = async () => {
              Reflect.set(window, "privateReadBodyHeld", true);
              await gate;
              const payload = await json();
              Reflect.set(window, "privateReadErrorCode", payload.error?.code);
              Reflect.set(window, "privateReadBodyDelivered", true);
              return payload;
            };
          }
          return response;
        };
      }, readPath);
      await page.route(`**${readPath}`, async (route) => {
        if (
          route.request().method() !== "GET" ||
          new URL(route.request().url()).pathname !== readPath
        )
          return route.continue();
        requests++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: {
              error: { code: "forbidden", message: "Fictional scoped denial." },
            },
          });
        const actual = await route.fetch(
          mode === "same-200"
            ? {}
            : { headers: { ...route.request().headers(), cookie: "" } },
        );
        realStatus = actual.status();
        expect(realStatus).toBe(mode === "same-200" ? 200 : 401);
        if (realStatus === 401) {
          expect((await actual.json()).error.code).toBe("unauthenticated");
          if (mode === "real-401-late-unmount") await responseGate;
        }
        return route.fulfill({ response: actual });
      });
      await page.getByRole("button", { name: "Check for updates" }).click();
      await expect.poll(() => requests).toBe(1);
      if (mode === "real-401-held") {
        await expect
          .poll(() =>
            page.evaluate(() =>
              Reflect.get(window, "privateReadHeadersDelivered"),
            ),
          )
          .toBe(true);
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        expect(
          await page.evaluate(
            () => Reflect.get(window, "privateReadBodyDelivered") === true,
          ),
        ).toBe(false);
        await expect(
          page.locator("header").filter({ hasText: "Maya" }).first(),
        ).toBeHidden();
        await expect(page.getByText(sourceText)).toBeHidden();
        const retained = await page.evaluate(() => {
          const node = Reflect.get(
            window,
            "heldReadOriginalComposer",
          ) as HTMLTextAreaElement;
          return { connected: node.isConnected, value: node.value };
        });
        expect(retained).toEqual({ connected: true, value: draft });
        await page.evaluate(() =>
          Reflect.get(window, "releaseHeldPrivateReadBody")(),
        );
      } else if (mode === "real-401-late-unmount") {
        await expect.poll(() => realStatus).toBe(401);
        await page.goBack();
        await expect(page).toHaveURL(/\/home$/);
        await page
          .getByRole("link", { name: "New private chat" })
          .first()
          .click();
        await expect(page).toHaveURL(/\/private/);
        if (await drawer.isVisible()) await page.keyboard.press("Escape");
        expect(
          await page.evaluate(() =>
            Reflect.get(window, "heldReadDocumentMarker"),
          ),
        ).toBe("same-document");
        expect(
          await composer.evaluate(
            (node) => node !== Reflect.get(window, "heldReadOriginalComposer"),
          ),
        ).toBe(true);
        await composer.fill("Fictional new mount private draft");
        const delivered = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === readPath,
        );
        releaseResponse();
        expect((await delivered).status()).toBe(401);
        await expect
          .poll(() =>
            page.evaluate(() =>
              Reflect.get(window, "privateReadHeadersDelivered"),
            ),
          )
          .toBe(true);
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        await expect(composer).toBeVisible();
        await expect(composer).toHaveValue("Fictional new mount private draft");
      } else if (mode === "controlled-403") {
        await expect(page.getByText("Fictional scoped denial.")).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        await expect(composer).toHaveValue(draft);
      } else {
        await expect.poll(() => realStatus).toBe(200);
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        await expect(composer).toHaveValue(draft);
      }
      expect(await state()).toEqual(before);
      expect(requests).toBe(1);
      expect(runPosts).toBe(1);
      expect(messagePosts).toBe(0);
      expect(other401).toEqual([]);
    } finally {
      releaseResponse();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
