import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";
import { privateFutureUseWithdrawalEffectPreviewVersion } from "@/shared/contracts/private-conversation";
import { startSession } from "./support/active-room";

for (const scenario of [
  "older-source-head-omits-target",
  "advanced-epoch-replay",
] as const) {
  test(`[ACTIVE-102] withdrawal ${scenario} remains unconfirmed`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(120_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl }),
      context = await browser.newContext({ baseURL }),
      page = await context.newPage(),
      other = await context.newPage();
    try {
      await startSession(page, "Maya");
      const actor = (await (await context.request.get("/api/me")).json()).data
        .id as string;
      const created = await context.request.post("/api/private/threads", {
        headers: {
          "Idempotency-Key": `withdraw-range-${scenario}-${Date.now()}`,
          "X-Emorapy-Expected-Principal": actor,
        },
      });
      expect(created.status()).toBe(200);
      const thread = (await created.json()).data;
      const count = scenario === "older-source-head-omits-target" ? 51 : 2;
      let version = thread.version;
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const saved = await context.request.post(
          `/api/private/threads/${thread.id}/messages`,
          {
            headers: { "X-Emorapy-Expected-Principal": actor },
            data: {
              text: `Fictional ${scenario} source ${String(i).padStart(2, "0")}.`,
              clientMessageId: `withdraw-range-${scenario}-${Date.now()}-${i}`,
              expectedThreadVersion: version,
            },
          },
        );
        expect(saved.status()).toBe(200);
        const result = (await saved.json()).data;
        ids.push(result.messageId);
        version = result.thread.version;
      }
      const target = ids[0];
      if (!target) throw new Error("Target required");
      const second = ids[1];
      if (!second) throw new Error("Second source required");
      const runSnapshot = async () =>
        (
          await pool.query(
            "SELECT id,started_at FROM private_model_runs WHERE fixture_namespace=$1 AND owner_user_id=$2 AND thread_id=$3 ORDER BY id",
            [namespace, actor, thread.id],
          )
        ).rows;
      const beforeRuns = await runSnapshot();
      expect(beforeRuns.length).toBe(count);
      expect(beforeRuns.every((run) => run.started_at === null)).toBe(true);
      await page.goto(`/private?thread=${thread.id}`);
      await other.goto("/home");
      const sourceText = `Fictional ${scenario} source 00.`,
        article = page.locator("article").filter({ hasText: sourceText });
      if (scenario === "older-source-head-omits-target") {
        await expect(article).toHaveCount(0);
        await page.getByRole("button", { name: "Load older messages" }).click();
      }
      await expect(article).toBeVisible();
      const composer = page.locator("#private-message"),
        draft = `Fictional unsent ${scenario} draft`;
      await composer.fill(draft);
      const path = `/api/private/messages/${target}/future-use-withdrawals`;
      let posts = 0,
        firstStatus = 0,
        replayStatus = 0,
        secondStatus = 0,
        runPosts = 0,
        messagePosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          /\/messages$/.test(new URL(request.url()).pathname)
        )
          messagePosts++;
      });
      await page.route("**/api/private/threads/*/runs", (route) => {
        if (route.request().method() !== "POST") return route.continue();
        runPosts++;
        return route.fulfill({ status: 503 });
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        const key = route.request().headers()["idempotency-key"];
        if (!key) throw new Error("Missing operation key");
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        const body = route.request().postDataJSON();
        const initial = await route.fetch();
        firstStatus = initial.status();
        expect(firstStatus).toBe(200);
        const result = await initial.json();
        expect(result.receipt.targetId).toBe(target);
        expect(result.receipt.idempotencyStatus).toBe("created");
        if (scenario === "older-source-head-omits-target") {
          expect(
            result.data.thread.messages.some(
              (item: { id: string }) => item.id === target,
            ),
          ).toBe(false);
          expect(result.data.thread.olderMessagesCursor).toBeTruthy();
          return route.fulfill({ response: initial, json: result });
        }
        const otherSource = result.data.thread.messages.find(
          (item: { id: string }) => item.id === second,
        );
        expect(otherSource).toBeTruthy();
        expect(otherSource.futureModelUseState).toBe("eligible");
        const advanced = await other.request.post(
          `/api/private/messages/${second}/future-use-withdrawals`,
          {
            headers: {
              "Idempotency-Key": `withdraw-other-${crypto.randomUUID()}`,
              "X-Emorapy-Expected-Principal": actor,
            },
            data: {
              effectPreviewVersion:
                privateFutureUseWithdrawalEffectPreviewVersion,
              expectedThreadId: thread.id,
              expectedMessageVersion: otherSource.version,
              expectedFutureModelUseState: "eligible",
              expectedFutureModelUseVersion: otherSource.futureModelUseVersion,
              expectedEligibilityEpoch: result.data.thread.eligibilityEpoch,
            },
          },
        );
        secondStatus = advanced.status();
        expect(secondStatus).toBe(200);
        const replay = await other.request.post(path, {
          headers: {
            "Idempotency-Key": key,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: body,
        });
        replayStatus = replay.status();
        expect(replayStatus).toBe(200);
        const replayResult = await replay.json();
        expect(replayResult.receipt.idempotencyStatus).toBe("replayed");
        expect(replayResult.receipt.operationId).toBe(
          result.receipt.operationId,
        );
        expect(replayResult.receipt.resultingVersion).toBe(
          result.receipt.resultingVersion,
        );
        expect(replayResult.data.thread.eligibilityEpoch).toBe(
          result.data.thread.eligibilityEpoch + 1,
        );
        return route.fulfill({ response: replay, json: replayResult });
      });
      await article.locator('summary[aria-label="Message actions"]').click();
      await article
        .getByRole("button", { name: "Stop future AI use", exact: true })
        .click();
      await article
        .getByRole("group", { name: "Stop future AI use of this message?" })
        .getByRole("button", { name: "Stop future AI use", exact: true })
        .click();
      await expect.poll(() => posts).toBe(1);
      await expect.poll(() => firstStatus).toBe(200);
      if (scenario === "advanced-epoch-replay") {
        await expect.poll(() => secondStatus).toBe(200);
        await expect.poll(() => replayStatus).toBe(200);
      }
      const rows = await pool.query(
        "SELECT id,future_model_use_state,future_model_use_version FROM private_messages WHERE fixture_namespace=$1 AND owner_user_id=$2 AND id = ANY($3::uuid[]) ORDER BY id",
        [namespace, actor, [target, second]],
      );
      expect(rows.rowCount).toBe(2);
      expect(rows.rows.find((row) => row.id === target)).toMatchObject({
        future_model_use_state: "withdrawn",
        future_model_use_version: "2",
      });
      expect(rows.rows.find((row) => row.id === second)).toMatchObject({
        future_model_use_state:
          scenario === "advanced-epoch-replay" ? "withdrawn" : "eligible",
      });
      const receipts = await pool.query(
        "SELECT target_id,actor_user_id FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND command_type='private_message.withdraw_future_use' AND target_id = ANY($3::uuid[])",
        [namespace, actor, [target, second]],
      );
      expect(receipts.rowCount).toBe(
        scenario === "advanced-epoch-replay" ? 2 : 1,
      );
      expect(await runSnapshot()).toEqual(beforeRuns);
      await expect(
        page.getByRole("heading", {
          name: "Future AI use could not be confirmed",
        }),
      ).toBeVisible();
      const held = page.getByLabel("Unsent private draft");
      await expect(held).toHaveValue(draft);
      await expect(held).toHaveJSProperty("readOnly", true);
      await expect(
        page.getByRole("button", { name: "Reload", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Send privately" }),
      ).toHaveCount(0);
      expect(posts).toBe(1);
      expect(runPosts).toBe(0);
      expect(messagePosts).toBe(0);
    } finally {
      await Promise.all([context.close(), pool.end()]);
    }
  });
}
