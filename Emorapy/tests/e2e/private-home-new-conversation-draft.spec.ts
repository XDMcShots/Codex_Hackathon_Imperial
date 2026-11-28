import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

test("[ACTIVE-091] Home carried draft survives new conversation", async ({
  browser,
  baseURL,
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
  try {
    await startSession(page, "Maya");
    const actor = (await (await context.request.get("/api/me")).json()).data
      .id as string;
    const created = await context.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `home_new_chat_${Date.now()}` },
    });
    expect(created.status()).toBe(200);
    const original = (await created.json()).data;
    const text = "Fictional Home carried private draft";
    const launcher = page.getByRole("region", { name: "Start a private chat" });
    await launcher
      .getByLabel("Start a private chat", { exact: true })
      .fill(text);
    await launcher.getByRole("button", { name: "Open private chat" }).click();
    const composer = page.getByLabel("Message your companion");
    await expect(composer).toHaveValue(text);
    await expect(
      page.getByText("From Home. Nothing is sent until you press Send."),
    ).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Conversation details" });
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    await expect(composer).toHaveJSProperty("readOnly", true);
    await expect(composer).toHaveValue(text);
    let runPosts = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/runs"))
        runPosts++;
    });
    const responsePromise = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname === "/api/private/threads",
    );
    await page.getByRole("button", { name: "Start new conversation" }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    const createdThread = (await response.json()).data;
    expect(createdThread.id).not.toBe(original.id);
    await expect
      .poll(() => page.url().includes(`thread=${createdThread.id}`))
      .toBe(true);
    await expect(composer).toHaveJSProperty("readOnly", false);
    await expect(composer).toHaveValue(text);
    await expect(
      page.getByText("From Home. Nothing is sent until you press Send."),
    ).toBeVisible();
    const rows = await pool.query(
      "SELECT id,owner_user_id,status FROM private_threads WHERE fixture_namespace=$1 AND id = ANY($2::uuid[])",
      [db.DEMO_FIXTURE_NAMESPACE, [original.id, createdThread.id]],
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.find((r) => r.id === original.id)?.status).toBe(
      "archived",
    );
    expect(rows.rows.find((r) => r.id === createdThread.id)?.status).toBe(
      "active",
    );
    expect(rows.rows.every((r) => r.owner_user_id === actor)).toBe(true);
    const messages = await pool.query(
      "SELECT id FROM private_messages WHERE fixture_namespace=$1 AND thread_id = ANY($2::uuid[])",
      [db.DEMO_FIXTURE_NAMESPACE, [original.id, createdThread.id]],
    );
    expect(messages.rowCount).toBe(0);
    expect(runPosts).toBe(0);
    console.log(
      JSON.stringify({
        trueStatus: response.status(),
        draftPreserved: true,
        noticePreserved: true,
        oldArchived: true,
        newActive: true,
        messageWrites: messages.rowCount,
        runPosts,
      }),
    );
  } finally {
    await Promise.all([context.close(), pool.end()]);
  }
});
