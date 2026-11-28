import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "committed-500",
  "committed-abort",
  "committed-404",
  "committed-409",
  "missing-receipt",
  "wrong-target",
  "wrong-version",
  "wrong-mode",
  "wrong-segment",
  "wrong-epoch",
  "no-forward-500",
  "controlled-403",
  "same-200",
] as const) {
  test(`[ACTIVE-095] Private context mode ${mode} handles acknowledgement`, async ({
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
        headers: { "Idempotency-Key": `context-hold-${mode}-${Date.now()}` },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const readAuthority = async () => {
        const result = await pool.query(
          "SELECT t.status,t.version,a.context_mode,a.context_mode_version,a.continuity_epoch,a.eligibility_epoch,a.current_context_segment_id,a.authority_version FROM private_threads t JOIN private_thread_context_authorities a ON a.thread_id=t.id AND a.fixture_namespace=t.fixture_namespace WHERE t.fixture_namespace=$1 AND t.id=$2 AND t.owner_user_id=$3",
          [namespace, thread.id, actor],
        );
        expect(result.rowCount).toBe(1);
        return result.rows[0];
      };
      const before = await readAuthority();
      expect(before.context_mode).toBe("ordinary");
      await page.goto(`/private?thread=${thread.id}`);
      const draft = `Fictional unsent context hold ${mode}`;
      await page.locator("#private-message").fill(draft);
      await page
        .getByRole("button", { name: "Conversation details", exact: true })
        .click();
      const drawer = page.getByRole("dialog", { name: "Conversation details" });
      await drawer
        .getByRole("button", {
          name: "Use current conversation only",
          exact: true,
        })
        .click();
      const group = page.getByRole("group", {
        name: "Use current conversation only?",
      });
      const path = `/api/private/threads/${thread.id}/context-modes/current-segment-only`;
      let writes = 0,
        actualStatus = 0;
      const extraPosts: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "POST") {
          const url = new URL(request.url()).pathname;
          if (url !== path) extraPosts.push(url);
        }
      });
      await page.route(`**/api/private/threads/${thread.id}/runs`, (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: "model_unavailable" } },
        }),
      );
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        writes++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (mode === "no-forward-500" || mode === "controlled-403")
          return route.fulfill({
            status: mode === "controlled-403" ? 403 : 500,
            json: {
              error: {
                code:
                  mode === "controlled-403" ? "forbidden" : "internal_failure",
                message: "Fictional context refusal.",
              },
            },
          });
        const actual = await route.fetch();
        actualStatus = actual.status();
        expect(actualStatus).toBe(200);
        if (mode === "committed-abort") return route.abort();
        if (
          mode === "committed-500" ||
          mode === "committed-404" ||
          mode === "committed-409"
        )
          return route.fulfill({
            status:
              mode === "committed-500"
                ? 500
                : mode === "committed-404"
                  ? 404
                  : 409,
            json: {
              error: {
                code:
                  mode === "committed-404"
                    ? "not_found"
                    : mode === "committed-409"
                      ? "conflict"
                      : "internal_failure",
                message: "Fictional post-commit response.",
              },
            },
          });
        if (mode !== "same-200") {
          const payload = await actual.json();
          if (mode === "missing-receipt") delete payload.receipt;
          if (mode === "wrong-target")
            payload.receipt.targetId = "00000000-0000-4000-8000-000000000001";
          if (mode === "wrong-version") payload.receipt.resultingVersion += 1;
          if (mode === "wrong-mode") payload.data.contextMode = "ordinary";
          if (mode === "wrong-segment")
            payload.data.currentContextSegmentId =
              thread.currentContextSegmentId;
          if (mode === "wrong-epoch")
            payload.data.continuityEpoch = thread.continuityEpoch;
          return route.fulfill({ status: 200, json: payload });
        }
        return route.fulfill({ response: actual });
      });
      await group
        .getByRole("button", {
          name: "Use current conversation only",
          exact: true,
        })
        .click();
      await expect.poll(() => writes).toBe(1);
      const committed = mode !== "no-forward-500" && mode !== "controlled-403";
      if (committed) await expect.poll(() => actualStatus).toBe(200);
      const after = await readAuthority();
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='private_thread.enter_current_segment_only'",
        [namespace, actor],
      );
      expect(receipts.rowCount).toBe(committed ? 1 : 0);
      if (committed) {
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: actor,
          target_id: thread.id,
        });
        expect(after.context_mode).toBe("current_segment_only");
        expect(after.current_context_segment_id).not.toBe(
          before.current_context_segment_id,
        );
        expect(Number(after.version)).toBe(Number(before.version) + 1);
        expect(Number(after.context_mode_version)).toBe(
          Number(before.context_mode_version) + 1,
        );
        expect(Number(after.continuity_epoch)).toBe(
          Number(before.continuity_epoch) + 1,
        );
        expect(Number(after.eligibility_epoch)).toBe(
          Number(before.eligibility_epoch) + 1,
        );
      } else expect(after).toEqual(before);
      console.log(
        JSON.stringify({
          mode,
          actualStatus,
          writes,
          modeBefore: before.context_mode,
          modeAfter: after.context_mode,
          beforeSegment: before.current_context_segment_id,
          afterSegment: after.current_context_segment_id,
          receiptCount: receipts.rowCount,
          extraPosts,
        }),
      );
      if (mode === "same-200") {
        await expect(
          page
            .getByRole("status")
            .filter({ hasText: "Current conversation only" }),
        ).toBeVisible();
        await expect(page.locator("#private-message")).toHaveValue(draft);
      } else if (mode === "controlled-403") {
        await expect(drawer.getByRole("alert")).toHaveText(
          "Fictional context refusal.",
        );
        await expect(
          group.getByRole("button", { name: "Cancel" }),
        ).toBeEnabled();
        await expect(page.locator("#private-message")).toHaveValue(draft);
      } else {
        const heading = page.getByRole("heading", {
          name: "Context change could not be confirmed",
        });
        await expect(heading).toBeVisible();
        await expect(heading).toBeFocused();
        const draftField = page.getByLabel("Unsent private draft");
        await expect(draftField).toHaveValue(draft);
        await expect(draftField).toHaveAttribute("readonly", "");
        await expect(
          page.getByText(/unsaved private text will be lost when you reload/i),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Reload", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Send privately" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", {
            name: "Use current conversation only",
            exact: true,
          }),
        ).toHaveCount(0);
        expect(writes).toBe(1);
      }
      expect(extraPosts).toEqual([]);
      const runs = await pool.query(
        "SELECT id FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3",
        [namespace, actor, thread.id],
      );
      expect(runs.rowCount).toBe(0);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
