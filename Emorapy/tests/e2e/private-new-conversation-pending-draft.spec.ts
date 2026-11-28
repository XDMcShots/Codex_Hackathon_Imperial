import { expect } from "@playwright/test";
import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

test("[ACTIVE-091] new conversation locks editing until cancelled or completed", async ({
  browser,
  baseURL,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fake required");
  const db = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(db.DATABASE_URL);
  const pool = new Pool({ connectionString: db.DATABASE_URL });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await startSession(page, "Maya");
    const actor = (await (await context.request.get("/api/me")).json()).data
      .id as string;
    const threadResponse = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `new_conversation_pending_${Date.now()}` },
    });
    expect(threadResponse.status()).toBe(200);
    const original = (await threadResponse.json()).data;
    await page.goto(`/private?thread=${original.id}`);
    const composer = page.getByLabel("Message your companion");
    await expect(composer).toHaveValue("");
    await page
      .getByRole("button", { name: "Conversation details", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Conversation details" })
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    await expect(composer).toHaveJSProperty("readOnly", true);
    await expect(
      page.getByText(
        "Cancel New conversation in Conversation details to resume editing.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(composer).toHaveJSProperty("readOnly", false);
    await composer.fill("Fictional draft after cancel");
    await expect(composer).toHaveValue("Fictional draft after cancel");
    await composer.fill("");
    await page
      .getByRole("dialog", { name: "Conversation details" })
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    await expect(composer).toHaveJSProperty("readOnly", true);
    let committedStatus = 0,
      newThreadId = "",
      requests = 0,
      runPosts = 0;
    page.on("request", (req) => {
      if (
        req.method() === "POST" &&
        new URL(req.url()).pathname.endsWith("/runs")
      )
        runPosts++;
    });
    await page.route("**/api/private/threads", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      expect(route.request().postDataJSON().command).toBe("new_conversation");
      requests++;
      const result = await route.fetch();
      committedStatus = result.status();
      if (committedStatus === 200) newThreadId = (await result.json()).data.id;
      await gate;
      return route.fulfill({ response: result });
    });
    await page.getByRole("button", { name: "Start new conversation" }).click();
    await expect.poll(() => committedStatus).toBe(200);
    expect(newThreadId).not.toBe(original.id);
    const rows = await pool.query(
      "SELECT id,owner_user_id,status FROM private_threads WHERE fixture_namespace=$1 AND id = ANY($2::uuid[]) ORDER BY status",
      [isolatedFixture.namespace, [original.id, newThreadId]],
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.find((r) => r.id === original.id)?.status).toBe(
      "archived",
    );
    expect(rows.rows.find((r) => r.id === newThreadId)?.status).toBe("active");
    expect(rows.rows.every((r) => r.owner_user_id === actor)).toBe(true);
    await page
      .getByRole("button", { name: "Close Conversation details" })
      .click();
    await expect(composer).toBeVisible();
    await expect(composer).toHaveJSProperty("readOnly", true);
    await expect(
      page.getByText(
        "Starting your new conversation. Editing will resume when it finishes.",
      ),
    ).toBeVisible();
    const response = page.waitForResponse(
      (resp) =>
        new URL(resp.url()).pathname === "/api/private/threads" &&
        resp.request().method() === "POST",
    );
    release();
    expect((await response).status()).toBe(200);
    await expect
      .poll(async () => page.url().includes(`thread=${newThreadId}`))
      .toBe(true);
    await expect(composer).toHaveJSProperty("readOnly", false);
    const text = "Fictional draft after starting";
    await composer.fill(text);
    await expect(composer).toHaveValue(text);
    const messages = await pool.query(
      "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND thread_id = ANY($2::uuid[])",
      [isolatedFixture.namespace, [original.id, newThreadId]],
    );
    console.log(
      JSON.stringify({
        committedStatus,
        requests,
        distinctNewThread: newThreadId !== original.id,
        oldStatus: rows.rows.find((r) => r.id === original.id)?.status,
        newStatus: rows.rows.find((r) => r.id === newThreadId)?.status,
        actorCorrect: rows.rows.every((r) => r.owner_user_id === actor),
        editableAfterCompletion: true,
        dbMessages: messages.rowCount,
        runPosts,
      }),
    );
    expect(requests).toBe(1);
    expect(messages.rowCount).toBe(0);
    expect(runPosts).toBe(0);
  } finally {
    release();
    await Promise.all([context.close(), pool.end()]);
  }
});
