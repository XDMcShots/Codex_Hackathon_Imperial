import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";

test("[ACTIVE-094] fictional first-thread create response-loss recovery", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(75_000);
  const mode = process.env.ACTIVE094_FIRST_THREAD_MODE;
  if (
    !baseURL ||
    (mode !== "committed" && mode !== "unforwarded" && mode !== "normal") ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("An isolated fictional fake profile is required.");
  const db = parseTestDatabaseEnvironment(process.env);
  if (
    !/^active063-[a-z0-9-]+$/.test(db.DEMO_FIXTURE_NAMESPACE) ||
    db.DEMO_FIXTURE_NAMESPACE !== process.env.ACTIVE063_TEST_NAMESPACE
  )
    throw new Error("A separately attested fictional namespace is required.");
  await attestTestDatabaseTarget(db.DATABASE_URL);
  const pool = new Pool({ connectionString: db.DATABASE_URL, max: 1 });
  const owner = await browser.newContext({ baseURL });
  const other = await browser.newContext({ baseURL });
  const page = await owner.newPage();
  let release = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await other.newPage(), "Daniel"),
    ]);
    const actor = (await (await owner.request.get("/api/me")).json()).data
      .id as string;
    const otherActor = (await (await other.request.get("/api/me")).json()).data
      .id as string;
    expect(actor).not.toBe(otherActor);
    const before = await pool.query(
      "select id from private_threads where fixture_namespace=$1",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    expect(before.rowCount).toBe(0);
    const baselineReceipts = await pool.query(
      "select count(*)::int as count from model_execution_receipts where fixture_namespace=$1",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    expect(baselineReceipts.rows[0].count).toBe(0);
    await page.goto("/private");
    const composer = page.getByLabel("Message your companion");
    const original = `Fictional original A ${mode} remains unsent.`;
    const later = `Fictional editable later draft B ${mode}.`;
    let arrived = false;
    let createPosts = 0;
    let messagePosts = 0;
    let runPosts = 0;
    let createStatus: number | null = null;
    let threadId: string | null = null;
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (path === "/api/private/threads") createPosts++;
      else if (/^\/api\/private\/threads\/[^/]+\/messages$/.test(path))
        messagePosts++;
      else if (/^\/api\/private\/threads\/[^/]+\/runs$/.test(path)) runPosts++;
    });
    await page.route("**/api/private/threads/*/runs", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      return route.fulfill({
        status: 503,
        json: { error: { code: "model_unavailable" } },
      });
    });
    await page.route("**/api/private/threads", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      expect(route.request().postData()).toBeNull();
      if (mode !== "unforwarded") {
        const response = await route.fetch();
        createStatus = response.status();
        expect(createStatus).toBe(200);
        const envelope = (await response.json()) as {
          data: { id: string; status: string };
          receipt: { targetId: string; commandType: string };
        };
        threadId = envelope.data.id;
        expect(envelope.data.status).toBe("active");
        expect(envelope.receipt).toMatchObject({
          commandType: "private_thread.create",
          targetId: threadId,
        });
        arrived = true;
        await barrier;
        if (mode === "normal")
          return route.fulfill({ response, json: envelope });
      } else {
        arrived = true;
        await barrier;
      }
      return route.fulfill({
        status: 500,
        json: { error: { code: "internal_failure" } },
      });
    });
    await composer.fill(original);
    await page.getByRole("button", { name: "Send privately" }).click();
    await expect.poll(() => arrived).toBe(true);
    expect(createPosts).toBe(1);
    expect(messagePosts).toBe(0);
    expect(runPosts).toBe(0);
    await composer.fill(later);
    release();

    if (mode === "normal") {
      await expect(page.getByText(original, { exact: true })).toBeVisible();
      await expect.poll(() => messagePosts).toBe(1);
      await expect.poll(() => runPosts).toBe(1);
      await expect(composer).toHaveValue(later);
    } else {
      await expect(
        page.getByText("Your conversation could not be confirmed."),
      ).toBeVisible();
      await expect(page.getByLabel("Original unsent message")).toHaveValue(
        original,
      );
      await expect(composer).toHaveValue(later);
      await expect(
        page.getByRole("button", { name: "Send privately" }),
      ).toBeDisabled();
      expect(createPosts).toBe(1);
      expect(messagePosts).toBe(0);
      expect(runPosts).toBe(0);
    }

    const threads = await pool.query<{ id: string; owner_user_id: string }>(
      "select id, owner_user_id from private_threads where fixture_namespace=$1",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    if (mode === "unforwarded") {
      expect(createStatus).toBeNull();
      expect(threads.rowCount).toBe(0);
    } else {
      expect(threads.rows).toEqual([{ id: threadId, owner_user_id: actor }]);
      const unauthorized = await other.request.get(
        `/api/private/threads/${threadId}`,
        { headers: { "X-Emorapy-Expected-Principal": otherActor } },
      );
      expect(unauthorized.status()).toBe(404);
    }
    const messages = await pool.query<{
      owner_user_id: string;
      content: string;
    }>(
      "select owner_user_id, content from private_messages where fixture_namespace=$1 and author_type='human'",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    expect(messages.rows).toEqual(
      mode === "normal" ? [{ owner_user_id: actor, content: original }] : [],
    );
    const model = await pool.query(
      "select count(*)::int as count from model_execution_receipts where fixture_namespace=$1",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    expect(model.rows[0].count).toBe(0);
    const otherThreads = await other.request.get(
      "/api/private/threads?status=all",
      {
        headers: { "X-Emorapy-Expected-Principal": otherActor },
      },
    );
    expect(otherThreads.status()).toBe(200);
    const otherPage = (await otherThreads.json()).data as {
      threads: Array<{ id: string }>;
    };
    expect(otherPage.threads).toEqual([]);
    console.log(
      JSON.stringify({
        mode,
        createPosts,
        messagePosts,
        runPosts,
        ownerThreadCount: threads.rowCount,
        humanMessageCount: messages.rowCount,
        modelReceipts: model.rows[0].count,
        otherActorExcluded: true,
      }),
    );
  } finally {
    release();
    await Promise.all([owner.close(), other.close(), pool.end()]);
  }
});
