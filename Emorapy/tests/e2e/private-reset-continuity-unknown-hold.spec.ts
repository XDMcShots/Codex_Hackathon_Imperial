import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "committed-500",
  "committed-abort",
  "malformed-receipt",
  "mismatched-epoch",
  "mismatched-thread-version",
  "mismatched-eligibility-epoch",
  "unchanged-segment",
  "mismatched-context-mode",
  "mismatched-mode-version",
  "mismatched-receipt-command",
  "mismatched-receipt-version",
  "no-forward-500",
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-100] reset result ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl }),
      context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `reset-char-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const snapshot = async () => {
        const r = await pool.query(
          "SELECT t.status,t.version,a.context_mode,a.context_mode_version,a.continuity_epoch,a.eligibility_epoch,a.lifecycle_version,a.current_context_segment_id,a.authority_version FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
          [namespace, thread.id, actor],
        );
        expect(r.rowCount).toBe(1);
        return r.rows[0];
      };
      const before = await snapshot();
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message"),
        draft = `Fictional unsent reset ${mode}`;
      await composer.fill(draft);
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      await drawer
        .getByRole("button", { name: "Reset continuity", exact: true })
        .click();
      const group = page.getByRole("group", {
        name: "Reset conversation continuity?",
      });
      const resetPath = `/api/private/threads/${thread.id}/reset-continuity`,
        messagePath = `/api/private/threads/${thread.id}/messages`,
        runPath = `/api/private/threads/${thread.id}/runs`;
      let resetPosts = 0,
        actualStatus = 0,
        messagePosts = 0,
        runPosts = 0,
        messageStatus = 0;
      await page.route(`**${runPath}`, (route) => {
        if (route.request().method() !== "POST") return route.continue();
        runPosts++;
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
      await page.route(`**${messagePath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        messagePosts++;
        const actual = await route.fetch();
        messageStatus = actual.status();
        return route.fulfill({ response: actual });
      });
      await page.route(`**${resetPath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        resetPosts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (mode === "controlled-403" || mode === "no-forward-500")
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional reset refusal.",
              },
            },
          });
        const response = await route.fetch();
        actualStatus = response.status();
        expect(actualStatus).toBe(200);
        if (mode === "committed-abort") return route.abort();
        if (mode === "committed-500")
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional lost response.",
              },
            },
          });
        if (
          mode === "malformed-receipt" ||
          mode.startsWith("mismatched-") ||
          mode === "unchanged-segment"
        ) {
          const payload = await response.json();
          if (mode === "malformed-receipt")
            payload.receipt.targetId = crypto.randomUUID();
          else if (mode === "mismatched-epoch")
            payload.data.continuityEpoch = thread.continuityEpoch;
          else if (mode === "mismatched-thread-version")
            payload.data.version = thread.version;
          else if (mode === "mismatched-eligibility-epoch")
            payload.data.eligibilityEpoch = thread.eligibilityEpoch;
          else if (mode === "unchanged-segment")
            payload.data.currentContextSegmentId =
              thread.currentContextSegmentId;
          else if (mode === "mismatched-context-mode")
            payload.data.contextMode = "current_segment_only";
          else if (mode === "mismatched-mode-version")
            payload.data.contextModeVersion = thread.contextModeVersion + 1;
          else if (mode === "mismatched-receipt-command")
            payload.receipt.commandType = "private_thread.archive";
          else if (mode === "mismatched-receipt-version")
            payload.receipt.resultingVersion = thread.version;
          return route.fulfill({ response, json: payload });
        }
        return route.fulfill({ response });
      });
      await group
        .getByRole("button", { name: "Reset continuity", exact: true })
        .click();
      await expect.poll(() => resetPosts).toBe(1);
      const committed =
        mode === "committed-500" ||
        mode === "committed-abort" ||
        mode === "malformed-receipt" ||
        mode.startsWith("mismatched-") ||
        mode === "unchanged-segment" ||
        mode === "same-200";
      if (committed) await expect.poll(() => actualStatus).toBe(200);
      const after = await snapshot();
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type='private_thread.reset_continuity'",
        [namespace, actor, thread.id],
      );
      expect(receipts.rowCount).toBe(committed ? 1 : 0);
      if (committed) {
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: thread.id,
        });
        for (const k of [
          "version",
          "continuity_epoch",
          "eligibility_epoch",
          "lifecycle_version",
          "authority_version",
        ])
          expect(Number(after[k])).toBe(Number(before[k]) + 1);
        expect(after.current_context_segment_id).not.toBe(
          before.current_context_segment_id,
        );
        expect(after.context_mode).toBe(before.context_mode);
        expect(after.context_mode_version).toBe(before.context_mode_version);
      } else expect(after).toEqual(before);
      if (mode === "same-200") {
        await expect(drawer).toHaveCount(0);
        await expect(composer).toHaveValue(draft);
      } else if (mode === "controlled-403") {
        await expect(drawer.getByRole("alert")).toBeVisible();
        await expect(
          group.getByRole("button", { name: "Cancel" }),
        ).toBeEnabled();
        await expect(composer).toHaveValue(draft);
        await group.getByRole("button", { name: "Cancel" }).click();
        await page.keyboard.press("Escape");
        await expect(drawer).toHaveCount(0);
      } else {
        await expect(
          page.getByRole("heading", { name: "Reset could not be confirmed" }),
        ).toBeVisible();
        const heldDraft = page.getByLabel("Unsent private draft");
        await expect(heldDraft).toHaveValue(draft);
        await expect(heldDraft).toHaveJSProperty("readOnly", true);
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Reset continuity", exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Reload", exact: true }),
        ).toBeVisible();
        expect(resetPosts).toBe(1);
        expect(messagePosts).toBe(0);
        expect(runPosts).toBe(0);
        const stored = await pool.query(
          "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
          [namespace, actor, thread.id],
        );
        expect(stored.rowCount).toBe(0);
        return;
      }
      const send = page.getByRole("button", { name: "Send privately" });
      await expect(send).toBeEnabled();
      await send.click();
      await expect.poll(() => messagePosts).toBe(1);
      await expect.poll(() => messageStatus).toBeGreaterThan(0);
      const stored = await pool.query(
        "SELECT content FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
        [namespace, actor, thread.id],
      );
      expect(messageStatus).toBe(200);
      expect(stored.rows).toEqual([{ content: draft }]);
      await expect.poll(() => runPosts).toBe(1);
      expect(resetPosts).toBe(1);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
