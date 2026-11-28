import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const command of ["reopen", "reset"] as const) {
  for (const mode of ["switched", "same-actor-200"] as const) {
    test(`[ACTIVE-092] Private lifecycle ${command} ${mode} workspace boundary`, async ({
      browser,
      isolatedFixture,
    }) => {
      test.setTimeout(60_000);
      const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
      const pool = new Pool({ connectionString: databaseUrl });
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
            [namespace, thread.id, actor],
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
          command === "reopen" ? "Reopen conversation" : "Reset continuity";
        const group =
          command === "reopen"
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
          const actual = await route.fetch();
          realStatus = actual.status();
          return route.fulfill({ response: actual });
        });
        if (mode === "switched")
          expect(
            (
              await context.request.post("/api/demo/session", {
                data: { fictionalPrincipalKey: "daniel" },
              })
            ).status(),
          ).toBe(200);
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
        expect(response.status()).toBe(mode === "switched" ? 401 : 200);
        expect(
          response.request().headers()["x-emorapy-expected-principal"],
        ).toBe(actor);
        const neutral = page.getByRole("heading", {
          name: "Sign in to continue",
        });
        if (mode === "switched") await expect(neutral).toBeVisible();

        const after = await snapshot();
        const receipts = await pool.query(
          "SELECT actor_user_id,command_type,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND command_type=$2",
          [
            namespace,
            command === "reopen"
              ? "private_thread.reopen"
              : "private_thread.reset_continuity",
          ],
        );
        if (mode === "switched") {
          expect(after).toEqual(before);
          expect(receipts.rowCount).toBe(0);
        } else {
          expect(realStatus).toBe(200);
          expect(after.status).toBe("active");
          expect(Number(after.version)).toBe(Number(before.version) + 1);
          expect(Number(after.continuity_epoch)).toBe(
            Number(before.continuity_epoch) + 1,
          );
          expect(Number(after.eligibility_epoch)).toBe(
            Number(before.eligibility_epoch) + 1,
          );
          expect(after.current_context_segment_id).not.toBe(
            before.current_context_segment_id,
          );
          expect(receipts.rowCount).toBe(1);
          expect(receipts.rows[0]).toMatchObject({
            actor_user_id: actor,
            target_id: thread.id,
          });
        }
        expect(writes).toBe(1);
        expect(messagePosts).toBe(0);
        expect(runPosts).toBe(0);
        expect(other401).toEqual([]);
        if (mode === "switched") expect(realStatus).toBe(401);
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
        if (mode === "switched") {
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
        }
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
}
