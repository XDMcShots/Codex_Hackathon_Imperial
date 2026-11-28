import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "existing-edited",
  "existing-aba",
  "existing-unchanged",
  "existing-500",
  "existing-401",
  "first-edited",
  "first-unchanged",
] as const) {
  test(`[ACTIVE-091] private send ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(45_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      let existingThreadId: string | null = null;
      if (mode.startsWith("existing")) {
        const created = await context.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `draft_091_${mode}_${Date.now()}` },
        });
        expect(created.status()).toBe(200);
        existingThreadId = (await created.json()).data.id as string;
      }
      await page.goto(
        existingThreadId ? `/private?thread=${existingThreadId}` : "/private",
      );
      const composer = page.locator("#private-message");
      const submitted = "Fictional private message submitted once.";
      const edited = "Fictional newer unsent draft.";
      await composer.fill(submitted);
      let messageStatus: number | null = null;
      let messageThreadId: string | null = null;
      let posts = 0;
      let runRequests = 0;
      await page.route("**/api/private/threads/*/messages", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        messageThreadId =
          new URL(route.request().url()).pathname.split("/")[4] ?? null;
        if (mode === "existing-500") {
          messageStatus = 500;
          await gate;
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional save failed.",
              },
            },
          });
        }
        const response = await route.fetch();
        messageStatus = response.status();
        await gate;
        return route.fulfill({ response });
      });
      await page.route("**/api/private/threads/*/runs", async (route) => {
        runRequests++;
        return route.fulfill({
          status: 503,
          json: {
            error: {
              code: "model_unavailable",
              message: "Fictional provider disabled.",
            },
          },
        });
      });
      if (mode === "existing-401") await context.clearCookies();
      await page.getByRole("button", { name: "Send privately" }).click();
      await expect
        .poll(() => messageStatus)
        .toBe(
          mode === "existing-500" ? 500 : mode === "existing-401" ? 401 : 200,
        );
      expect(posts).toBe(1);
      expect(messageThreadId).toBeTruthy();
      if (existingThreadId) expect(messageThreadId).toBe(existingThreadId);
      await expect(composer).toBeEnabled();
      if (!mode.endsWith("unchanged")) {
        await composer.fill(edited);
        if (mode === "existing-aba") await composer.fill(submitted);
      }
      const expectedDraft = mode.endsWith("unchanged")
        ? ""
        : mode === "existing-aba"
          ? submitted
          : edited;
      const before = await pool.query(
        "select owner_user_id, author_type, content from private_messages where fixture_namespace=$1 and thread_id=$2 order by thread_sequence",
        [namespace, messageThreadId],
      );
      if (mode === "existing-401" || mode === "existing-500")
        expect(before.rowCount).toBe(0);
      else {
        expect(before.rowCount).toBe(1);
        expect(before.rows[0]).toMatchObject({
          owner_user_id: actor,
          author_type: "human",
          content: submitted,
        });
      }
      release();
      if (mode === "existing-401")
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
      else if (mode === "existing-500")
        await expect(
          page.getByText("Your original message is unconfirmed.", {
            exact: true,
          }),
        ).toBeVisible();
      else await expect.poll(() => runRequests).toBe(1);
      await expect(composer).toHaveValue(expectedDraft);
      const after = await pool.query(
        "select author_type, content from private_messages where fixture_namespace=$1 and thread_id=$2 order by thread_sequence",
        [namespace, messageThreadId],
      );
      expect(after.rowCount).toBe(
        mode === "existing-401" || mode === "existing-500" ? 0 : 1,
      );
      expect(posts).toBe(1);
      expect(runRequests).toBe(
        mode === "existing-401" || mode === "existing-500" ? 0 : 1,
      );
    } finally {
      release();
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
