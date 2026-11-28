import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const surface of ["narrow", "desktop"] as const) {
  for (const status of [403, 500] as const) {
    test(`[ACTIVE-091] New Conversation ${surface} ${status} preserves draft and handles the outcome`, async ({
      browser,
      isolatedFixture,
    }) => {
      test.setTimeout(60_000);
      const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
      const pool = new Pool({ connectionString: databaseUrl });
      const context = await browser.newContext({
        baseURL,
        viewport:
          surface === "narrow"
            ? { width: 390, height: 844 }
            : { width: 1280, height: 900 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(5_000);
      try {
        await startSession(page, "Maya");
        const actor = (await (await context.request.get("/api/me")).json()).data
          .id as string;
        const created = await context.request.post("/api/private/threads", {
          headers: {
            "Idempotency-Key": `modal-error-${surface}-${status}-${Date.now()}`,
          },
        });
        expect(created.status()).toBe(200);
        const thread = (await created.json()).data;
        const snapshot = async () =>
          (
            await pool.query(
              "SELECT id,status,version FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 ORDER BY id",
              [namespace, actor],
            )
          ).rows;
        const before = await snapshot();
        expect(before).toHaveLength(1);
        expect(before[0].id).toBe(thread.id);
        await page.goto("/home");
        const draft = `Fictional Home modal draft ${surface} ${status}`;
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
        const dialog = page.getByRole("dialog", {
          name: "Conversation details",
        });
        // Home targets #new-conversation; the drawer opens after freshness revalidation.
        await expect(page).toHaveURL(/#new-conversation$/);
        await expect(dialog).toBeVisible();
        await dialog
          .getByRole("button", { name: "New conversation", exact: true })
          .click();
        const confirmation = dialog.getByRole("group", {
          name: "Start a new conversation?",
        });
        await expect(confirmation).toBeVisible();
        await expect(composer).toHaveJSProperty("readOnly", true);
        const message = `Fictional lifecycle failure ${status}.`;
        let writes = 0,
          runPosts = 0;
        const other401: string[] = [];
        page.on("request", (request) => {
          const path = new URL(request.url()).pathname;
          if (request.method() === "POST" && path === "/api/private/threads")
            writes++;
          if (request.method() === "POST" && /\/runs$/.test(path)) runPosts++;
        });
        page.on("response", (response) => {
          if (response.status() === 401)
            other401.push(new URL(response.url()).pathname);
        });
        await page.route("**/api/private/threads", async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          expect(route.request().postDataJSON().command).toBe(
            "new_conversation",
          );
          return route.fulfill({
            status,
            json: {
              error: {
                code: status === 403 ? "forbidden" : "internal_failure",
                message,
              },
            },
          });
        });
        const target = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/api/private/threads",
        );
        await confirmation
          .getByRole("button", { name: "Start new conversation", exact: true })
          .click();
        expect((await target).status()).toBe(status);
        if (status === 500) {
          await expect(
            page.getByRole("heading", {
              name: "New conversation could not be confirmed",
            }),
          ).toBeVisible();
          await expect(page.getByLabel("Unsent private draft")).toHaveValue(
            draft,
          );
          await expect(
            page.getByText(/unsaved private text will be lost/i),
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Reload", exact: true }),
          ).toBeVisible();
          await expect(
            page.getByRole("button", {
              name: "Start new conversation",
              exact: true,
            }),
          ).toHaveCount(0);
          await expect(
            page.getByRole("button", { name: "Cancel", exact: true }),
          ).toHaveCount(0);
          expect(await snapshot()).toEqual(before);
          expect(writes).toBe(1);
          expect(runPosts).toBe(0);
          expect(other401).toEqual([]);
          return;
        }
        const dialogError = dialog.getByRole("alert");
        await expect(dialogError).toHaveText(message);
        const after = await snapshot();
        expect(after).toEqual(before);
        expect(writes).toBe(1);
        expect(runPosts).toBe(0);
        expect(other401).toEqual([]);
        const canCancel = await confirmation
          .getByRole("button", { name: "Cancel", exact: true })
          .isEnabled();
        const inDialog = await dialog
          .getByText(message, { exact: true })
          .count();
        const errorDomVisible = await dialogError.isVisible();
        const cdp = await context.newCDPSession(page);
        const root = await cdp.send("DOM.getDocument");
        const errorNode = await cdp.send("DOM.querySelector", {
          nodeId: root.root.nodeId,
          selector: 'dialog[open] [role="alert"]',
        });
        const described = await cdp.send("DOM.describeNode", {
          nodeId: errorNode.nodeId,
        });
        const ax = await cdp.send("Accessibility.getPartialAXTree", {
          backendNodeId: described.node.backendNodeId,
          fetchRelatives: false,
        });
        const errorAx = ax.nodes.find(
          (node) => node.backendDOMNodeId === described.node.backendNodeId,
        );
        const modal = await dialog.evaluate((element) =>
          element.matches(":modal"),
        );
        expect(canCancel).toBe(true);
        await expect(composer).toHaveValue(draft);
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
        console.log(
          JSON.stringify({
            surface,
            status,
            writes,
            runPosts,
            other401,
            threadUnchanged: JSON.stringify(before) === JSON.stringify(after),
            canCancel,
            inDialog,
            errorDomVisible,
            axIgnored: errorAx?.ignored,
            axIgnoredReasons: errorAx?.ignoredReasons?.map(
              (reason) => reason.name,
            ),
            modal,
            draftPreserved: (await composer.inputValue()) === draft,
          }),
        );
        await confirmation
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(composer).toHaveJSProperty("readOnly", false);
        await expect(composer).toHaveValue(draft);
        expect(inDialog).toBe(1);
        expect(errorAx?.ignored).toBe(false);
        expect(errorDomVisible).toBe(true);
        await expect(dialogError).toHaveText(message);
        await expect(page.getByText(message, { exact: true })).toHaveCount(1);
        await dialog
          .getByRole("button", { name: "Close Conversation details" })
          .click();
        await expect(page.getByText(message, { exact: true })).toBeVisible();
        await expect(page.getByText(message, { exact: true })).toHaveCount(1);
      } finally {
        await Promise.all([context.close(), pool.end()]);
      }
    });
  }
}
