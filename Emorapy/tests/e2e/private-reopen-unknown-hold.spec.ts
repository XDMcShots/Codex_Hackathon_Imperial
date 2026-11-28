import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "committed-500",
  "committed-abort",
  "malformed-receipt",
  "mismatched-receipt-command",
  "mismatched-receipt-version",
  "mismatched-thread-version",
  "mismatched-continuity-epoch",
  "mismatched-eligibility-epoch",
  "unchanged-segment",
  "mismatched-context-mode",
  "mismatched-mode-version",
  "no-forward-500",
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-101] reopen result ${mode}`, async ({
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
        headers: { "Idempotency-Key": `reopen-char-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const initial = (await created.json()).data;
      const archived = await context.request.post(
        `/api/private/threads/${initial.id}/archive`,
        {
          headers: { "Idempotency-Key": `reopen-setup-${mode}-${Date.now()}` },
          data: {
            expectedThreadVersion: initial.version,
            expectedEligibilityEpoch: initial.eligibilityEpoch,
          },
        },
      );
      expect(archived.status()).toBe(200);
      const thread = (await archived.json()).data;
      expect(thread.status).toBe("archived");
      const beforeActive = await pool.query(
        "SELECT id FROM private_threads WHERE fixture_namespace=$1 AND owner_user_id=$2 AND purpose=(SELECT purpose FROM private_threads WHERE id=$3) AND status=$4",
        [namespace, actor, thread.id, "active"],
      );
      expect(beforeActive.rowCount).toBe(0);
      const snapshot = async () => {
        const r = await pool.query(
          "SELECT t.status,t.version,a.context_mode,a.context_mode_version,a.continuity_epoch,a.eligibility_epoch,a.lifecycle_version,a.current_context_segment_id,a.authority_version,(SELECT count(*) FROM private_context_segments s WHERE s.fixture_namespace=t.fixture_namespace AND s.thread_id=t.id) AS segments FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
          [namespace, thread.id, actor],
        );
        expect(r.rowCount).toBe(1);
        return r.rows[0];
      };
      const before = await snapshot();
      await page.goto(`/private?thread=${thread.id}`);
      const composer = page.locator("#private-message");
      await expect(composer).toHaveCount(0);
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      await drawer
        .getByRole("button", { name: "Reopen conversation", exact: true })
        .click();
      const group = page.getByRole("group", {
        name: "Reopen this conversation?",
      });
      const path = `/api/private/threads/${thread.id}/reopen`;
      let writes = 0,
        firstStatus = 0,
        retryStatus = 0,
        runPosts = 0,
        messagePosts = 0;
      const keys: string[] = [];
      await page.route("**/api/private/threads/*/runs", (route) => {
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
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          /\/messages$/.test(new URL(request.url()).pathname)
        )
          messagePosts++;
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        writes++;
        const key = route.request().headers()["idempotency-key"];
        expect(key).toBeTruthy();
        if (!key) throw new Error("Reopen idempotency key is required.");
        keys.push(key);
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (
          writes === 1 &&
          (mode === "controlled-403" || mode === "no-forward-500")
        )
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional reopen refusal.",
              },
            },
          });
        const response = await route.fetch();
        if (writes === 1) {
          firstStatus = response.status();
          expect(firstStatus).toBe(200);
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
            else if (mode === "mismatched-receipt-command")
              payload.receipt.commandType = "private_thread.archive";
            else if (mode === "mismatched-receipt-version")
              payload.receipt.resultingVersion = thread.version;
            else if (mode === "mismatched-thread-version")
              payload.data.version = thread.version;
            else if (mode === "mismatched-continuity-epoch")
              payload.data.continuityEpoch = thread.continuityEpoch;
            else if (mode === "mismatched-eligibility-epoch")
              payload.data.eligibilityEpoch = thread.eligibilityEpoch;
            else if (mode === "unchanged-segment")
              payload.data.currentContextSegmentId =
                thread.currentContextSegmentId;
            else if (mode === "mismatched-context-mode")
              payload.data.contextMode = "current_segment_only";
            else if (mode === "mismatched-mode-version")
              payload.data.contextModeVersion = thread.contextModeVersion + 1;
            return route.fulfill({ response, json: payload });
          }
        } else retryStatus = response.status();
        return route.fulfill({ response });
      });
      await group
        .getByRole("button", { name: "Reopen conversation", exact: true })
        .click();
      await expect.poll(() => writes).toBe(1);
      const committed =
        mode === "committed-500" ||
        mode === "committed-abort" ||
        mode === "malformed-receipt" ||
        mode.startsWith("mismatched-") ||
        mode === "unchanged-segment" ||
        mode === "same-200";
      if (committed) await expect.poll(() => firstStatus).toBe(200);
      const afterFirst = await snapshot();
      const receipts = async () =>
        pool.query(
          "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type='private_thread.reopen'",
          [namespace, actor, thread.id],
        );
      const initialReceipts = await receipts();
      expect(initialReceipts.rowCount).toBe(committed ? 1 : 0);
      if (committed) {
        expect(initialReceipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: thread.id,
          resulting_version: String(Number(before.version) + 1),
        });
        expect(afterFirst.status).toBe("active");
        for (const k of [
          "version",
          "continuity_epoch",
          "eligibility_epoch",
          "lifecycle_version",
          "authority_version",
          "segments",
        ])
          expect(Number(afterFirst[k])).toBe(Number(before[k]) + 1);
        expect(afterFirst.current_context_segment_id).not.toBe(
          before.current_context_segment_id,
        );
        expect(afterFirst.context_mode).toBe(before.context_mode);
        expect(afterFirst.context_mode_version).toBe(
          before.context_mode_version,
        );
      } else expect(afterFirst).toEqual(before);
      if (mode === "same-200") {
        await expect(composer).toBeVisible();
      } else if (mode === "controlled-403") {
        await expect(drawer.getByRole("alert")).toBeVisible();
        await expect(
          group.getByRole("button", { name: "Cancel" }),
        ).toBeEnabled();
        await expect(composer).toHaveCount(0);
        await group.getByRole("button", { name: "Cancel" }).click();
        await drawer
          .getByRole("button", { name: "Reopen conversation", exact: true })
          .click();
        await group
          .getByRole("button", { name: "Reopen conversation", exact: true })
          .click();
        await expect.poll(() => writes).toBe(2);
        await expect.poll(() => retryStatus).toBeGreaterThan(0);
        expect(keys[1]).not.toBe(keys[0]);
        expect(retryStatus).toBe(200);
        await expect(composer).toBeVisible();
      } else {
        await expect(
          page.getByRole("heading", { name: "Reopen could not be confirmed" }),
        ).toBeVisible();
        await expect(composer).toHaveCount(0);
        await expect(
          page.getByRole("button", {
            name: "Reopen conversation",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Reload", exact: true }),
        ).toBeVisible();
      }
      const final = await snapshot(),
        finalReceipts = await receipts();
      const messages = await pool.query(
        "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
        [namespace, actor, thread.id],
      );
      if (mode !== "controlled-403") {
        expect(writes).toBe(1);
        expect(final).toEqual(afterFirst);
        expect(finalReceipts.rows).toEqual(initialReceipts.rows);
      }
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
      expect(messages.rowCount).toBe(0);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
