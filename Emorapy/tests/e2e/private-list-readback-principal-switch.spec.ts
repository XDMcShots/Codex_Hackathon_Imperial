import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { startSession } from "./support/active-room";

test("[ACTIVE-092] uncursored list rejects switched account after real lifecycle commit", async ({
  browser,
  isolatedFixture,
}) => {
  test.setTimeout(60_000);
  const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
  const pool = new Pool({ connectionString: databaseUrl });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const mresp = await maya.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `list_maya_${Date.now()}` },
    });
    expect(mresp.status()).toBe(200);
    const mt = (await mresp.json()).data;
    const dresp = await daniel.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `list_daniel_${Date.now()}` },
    });
    expect(dresp.status()).toBe(200);
    const dt = (await dresp.json()).data;
    expect(mt.id).not.toBe(dt.id);
    await page.goto("/home");
    const draft = "Fictional Home unsent list draft";
    const launcher = page.getByRole("region", { name: "Start a private chat" });
    await launcher
      .getByLabel("Start a private chat", { exact: true })
      .fill(draft);
    await launcher.getByRole("button", { name: "Open private chat" }).click();
    const composer = page.getByLabel("Message your companion");
    await expect(composer).toHaveValue(draft);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            !document.documentElement.hasAttribute(
              "data-authenticated-page-stale",
            ),
        ),
      )
      .toBe(true);
    const sidebar = page.getByRole("navigation", {
      name: "Conversation history",
    });
    await expect(sidebar.locator(`[data-thread-id="${mt.id}"]`)).toBeVisible();
    await expect(sidebar.locator(`[data-thread-id="${dt.id}"]`)).toHaveCount(0);
    await page.evaluate(() => {
      const state = window as unknown as { switchSignals: string[] };
      state.switchSignals = [];
      for (const name of ["focus", "pageshow", "popstate"])
        window.addEventListener(name, () => state.switchSignals.push(name));
      document.addEventListener("visibilitychange", () =>
        state.switchSignals.push("visibilitychange"),
      );
    });
    let real401s = 0,
      meRequests = 0,
      commands = 0,
      runPosts = 0;
    let newMayaThread = "";
    let commandStatus = 0;
    page.on("request", (req) => {
      if (new URL(req.url()).pathname === "/api/me") meRequests++;
      if (
        req.method() === "POST" &&
        new URL(req.url()).pathname.endsWith("/runs")
      )
        runPosts++;
    });
    page.on("response", (res) => {
      if (res.status() === 401) real401s++;
    });
    await page.route("**/api/private/threads", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      expect(route.request().postDataJSON().command).toBe("new_conversation");
      commands++;
      const response = await route.fetch();
      commandStatus = response.status();
      if (commandStatus === 200)
        newMayaThread = (await response.json()).data.id;
      await gate;
      return route.fulfill({ response });
    });
    const details = page.getByRole("dialog", { name: "Conversation details" });
    await expect(details).toBeVisible();
    await page
      .getByRole("dialog", { name: "Conversation details" })
      .getByRole("button", { name: "New conversation", exact: true })
      .click();
    await page.getByRole("button", { name: "Start new conversation" }).click();
    await expect.poll(() => commandStatus).toBe(200);
    expect(newMayaThread).not.toBe(mt.id);
    let listPayload: { error?: { code?: string } } | undefined;
    await page.route("**/api/private/threads?**", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      listPayload = await response.json();
      return route.fulfill({ response, json: listPayload });
    });
    const listResponsePromise = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        new URL(res.url()).pathname === "/api/private/threads" &&
        new URL(res.url()).searchParams.get("status") === "all" &&
        !new URL(res.url()).searchParams.has("cursor"),
      { timeout: 10_000 },
    );
    expect(
      (
        await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        })
      ).status(),
    ).toBe(200);
    release();
    const listResponse = await listResponsePromise;
    expect(listResponse.status()).toBe(401);
    expect(
      listResponse.request().headers()["x-emorapy-expected-principal"],
    ).toBe(mayaId);
    const list = listPayload;
    expect(list?.error?.code).toBe("unauthenticated");
    expect(JSON.stringify(list)).not.toContain(dt.id);
    const rows = await pool.query(
      "SELECT id,owner_user_id,status,version FROM private_threads WHERE fixture_namespace=$1 AND id = ANY($2::uuid[])",
      [namespace, [mt.id, dt.id, newMayaThread]],
    );
    expect(rows.rows).toHaveLength(3);
    expect(rows.rows.find((r) => r.id === dt.id)?.owner_user_id).toBe(danielId);
    expect(rows.rows.find((r) => r.id === newMayaThread)?.owner_user_id).toBe(
      mayaId,
    );
    const danielRow = sidebar.locator(`[data-thread-id="${dt.id}"]`);
    await expect(danielRow).toHaveCount(0);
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
    const signals = await page.evaluate(
      () => (window as unknown as { switchSignals: string[] }).switchSignals,
    );
    expect(signals).toEqual([]);
    expect(real401s).toBe(1);
    expect(meRequests).toBe(0);
    expect(commands).toBe(1);
    expect(runPosts).toBe(0);
    console.log(
      JSON.stringify({
        commandStatus,
        commands,
        listStatus: listResponse.status(),
        listActorMatchedMaya: true,
        danielThreadAbsent: true,
        mayaHeaderHidden: true,
        draftPreserved: true,
        real401s,
        meRequests,
        signals,
      }),
    );
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});
