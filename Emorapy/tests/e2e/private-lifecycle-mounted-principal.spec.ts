import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
for (const command of ["new-conversation", "archive"] as const)
  for (const mode of ["switched", "same", "controlled403"] as const) {
    test(`[ACTIVE-092] lifecycle ${command} ${mode}`, async ({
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
          .id;
        const danielId = (await (await daniel.request.get("/api/me")).json())
          .data.id;
        const created = await maya.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `maya-lifecycle-${Date.now()}` },
        });
        expect(created.status()).toBe(200);
        const thread = (await created.json()).data;
        const other = await daniel.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `daniel-lifecycle-${Date.now()}` },
        });
        expect(other.status()).toBe(200);
        const otherThread = (await other.json()).data;
        expect(mayaId).not.toBe(danielId);
        const snapshot = async () => ({
          threads: (
            await pool.query(
              "SELECT id,owner_user_id,status,version FROM private_threads WHERE fixture_namespace=$1 ORDER BY id",
              [namespace],
            )
          ).rows,
          receipts: (
            await pool.query(
              "SELECT id,actor_user_id,command_type,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 ORDER BY id",
              [namespace],
            )
          ).rows,
          messages: (
            await pool.query(
              "SELECT id FROM private_messages WHERE fixture_namespace=$1",
              [namespace],
            )
          ).rows,
          runs: (
            await pool.query(
              "SELECT id FROM private_model_runs WHERE fixture_namespace=$1",
              [namespace],
            )
          ).rows,
        });
        const before = await snapshot();
        expect(
          before.threads.find((item) => item.id === otherThread.id)
            ?.owner_user_id,
        ).toBe(danielId);
        await page.goto("/home");
        const draft = `Fictional unsent lifecycle ${command} ${mode}`;
        const launcher = page.getByRole("region", {
          name: "Start a private chat",
        });
        await launcher
          .getByLabel("Start a private chat", { exact: true })
          .fill(draft);
        await launcher
          .getByRole("button", { name: "Open private chat" })
          .click();
        const composer = page.locator("#private-message");
        await expect(composer).toHaveValue(draft);
        await composer.evaluate((e) => {
          (
            window as unknown as { savedComposer: HTMLTextAreaElement }
          ).savedComposer = e as HTMLTextAreaElement;
        });
        const dialog = page.getByRole("dialog", {
          name: "Conversation details",
        });
        // Home targets #new-conversation; the drawer opens after freshness revalidation.
        await expect(page).toHaveURL(/#new-conversation$/);
        await expect(dialog).toBeVisible();
        const label =
          command === "archive" ? "Archive conversation" : "New conversation";
        await dialog.getByRole("button", { name: label, exact: true }).click();
        const group = page.getByRole("group", {
          name:
            command === "archive"
              ? "Archive this conversation?"
              : "Start a new conversation?",
        });
        const path =
          command === "archive"
            ? `/api/private/threads/${thread.id}/archive`
            : "/api/private/threads";
        let requests = 0,
          actualStatus: number | null = null,
          runPosts = 0;
        page.on("request", (r) => {
          if (
            r.method() === "POST" &&
            /\/runs$/.test(new URL(r.url()).pathname)
          )
            runPosts++;
        });
        await page.route(`**${path}`, async (route) => {
          if (
            route.request().method() !== "POST" ||
            new URL(route.request().url()).pathname !== path
          )
            return route.continue();
          requests++;
          if (mode === "controlled403")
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
          actualStatus = actual.status();
          return route.fulfill({ response: actual });
        });
        if (mode === "switched")
          expect(
            (
              await maya.request.post("/api/demo/session", {
                data: { fictionalPrincipalKey: "daniel" },
              })
            ).status(),
          ).toBe(200);
        const done = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            new URL(r.url()).pathname === path,
        );
        await group
          .getByRole("button", {
            name:
              command === "archive"
                ? "Archive conversation"
                : "Start new conversation",
            exact: true,
          })
          .click();
        const response = await done;
        expect(response.status()).toBe(
          mode === "same" ? 200 : mode === "switched" ? 401 : 403,
        );
        if (mode !== "controlled403")
          expect(actualStatus).toBe(response.status());
        expect(
          response.request().headers()["x-emorapy-expected-principal"],
        ).toBe(mayaId);
        if (mode === "switched") {
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toBeVisible();
          await expect(
            page.locator("header").filter({ hasText: "Maya" }).first(),
          ).toBeHidden();
          await expect(composer).toBeHidden();
          await expect(composer).toHaveValue(draft);
          await expect(
            page.getByText(/unsaved private text will be lost/i),
          ).toBeVisible();
        } else if (mode === "controlled403") {
          await expect(dialog.getByRole("alert")).toBeVisible();
          await expect(
            page.getByRole("heading", { name: "Sign in to continue" }),
          ).toHaveCount(0);
          await expect(
            page.locator("header").filter({ hasText: "Maya" }).first(),
          ).toBeVisible();
          await expect(composer).toBeVisible();
          await expect(composer).toHaveValue(draft);
        } else if (command === "new-conversation")
          await expect(composer).toHaveValue(draft);
        const after = await snapshot();
        expect(after.messages).toEqual(before.messages);
        expect(after.runs).toEqual(before.runs);
        expect(runPosts).toBe(0);
        expect(requests).toBe(1);
        expect(after.threads.find((r) => r.id === otherThread.id)).toEqual(
          before.threads.find((r) => r.id === otherThread.id),
        );
        if (mode === "same") {
          expect(after.threads.find((r) => r.id === thread.id).status).toBe(
            "archived",
          );
          const added = after.receipts.filter(
            (r) => !before.receipts.some((old) => old.id === r.id),
          );
          expect(added).toHaveLength(1);
          expect(added[0].actor_user_id).toBe(mayaId);
          expect(added[0].command_type).toBe(
            command === "archive"
              ? "private_thread.archive"
              : "private_thread.new_conversation",
          );
          if (command === "new-conversation") {
            expect(after.threads).toHaveLength(3);
            expect(
              after.threads.find((r) => r.id === added[0].target_id),
            ).toMatchObject({ owner_user_id: mayaId, status: "active" });
          } else {
            expect(after.threads).toHaveLength(2);
            expect(added[0].target_id).toBe(thread.id);
          }
        } else {
          expect(after.threads).toEqual(before.threads);
          expect(after.receipts).toEqual(before.receipts);
        }
        const retained = await page.evaluate(() => {
          const e = (
            window as unknown as { savedComposer: HTMLTextAreaElement }
          ).savedComposer;
          return { connected: e.isConnected, value: e.value };
        });
        expect(retained.value).toBe(draft);
        console.log(
          JSON.stringify({
            command,
            mode,
            status: response.status(),
            actualStatus,
            header:
              response.request().headers()["x-emorapy-expected-principal"] ??
              null,
            requests,
            runPosts,
            threadsBefore: before.threads.length,
            threadsAfter: after.threads.length,
            receiptBefore: before.receipts.length,
            receiptAfter: after.receipts.length,
            retained,
            danielUntouched: true,
          }),
        );
      } finally {
        await Promise.all([maya.close(), daniel.close(), pool.end()]);
      }
    });
  }
