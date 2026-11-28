import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { startSession } from "./support/active-room";

test("[ACTIVE-096] foreign Personal Context PATCH remains a scoped real 404", async ({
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
  const db = parseTestDatabaseEnvironment({
    ...process.env,
    DEMO_FIXTURE_NAMESPACE: isolatedFixture.namespace,
  });
  await attestTestDatabaseTarget(db.DATABASE_URL);
  const pool = new Pool({ connectionString: db.DATABASE_URL });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const mayaId = (await (await maya.request.get("/api/me")).json()).data.id;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id;
    const created = await daniel.request.post("/api/private/context/items", {
      headers: { "Idempotency-Key": `foreign-item-${Date.now()}` },
      data: { kind: "response_length", value: "detailed" },
    });
    expect(created.status()).toBe(200);
    const item = (await created.json()).data;
    const mayaCreated = await maya.request.post("/api/private/context/items", {
      headers: { "Idempotency-Key": `maya-item-${Date.now()}` },
      data: { kind: "response_length", value: "detailed" },
    });
    expect(mayaCreated.status()).toBe(200);
    const mayaItem = (await mayaCreated.json()).data;
    await page.goto("/private/context");
    const card = page
      .locator("form")
      .filter({ has: page.getByRole("heading", { name: "Response length" }) });
    await card.getByRole("combobox").selectOption("concise");
    const before = await pool.query(
      "SELECT i.id,i.owner_user_id,i.current_version,i.current_status,v.normalized_value FROM personal_context_items i JOIN personal_context_item_versions v ON v.item_id=i.id AND v.version=i.current_version AND v.fixture_namespace=i.fixture_namespace WHERE i.fixture_namespace=$1 ORDER BY i.id",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    const receiptBefore = await pool.query(
      "SELECT id,actor_user_id,command_type,target_id FROM operation_receipts WHERE fixture_namespace=$1 ORDER BY id",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    let foreignStatus = 0;
    let foreignCode = "";
    await page.route(
      `**/api/private/context/items/${mayaItem.id}`,
      async (route) => {
        expect(route.request().method()).toBe("PATCH");
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          mayaId,
        );
        const result = await route.fetch({
          url: `${baseURL}/api/private/context/items/${item.id}`,
        });
        foreignStatus = result.status();
        foreignCode = (await result.json()).error.code;
        await route.fulfill({ response: result });
      },
    );
    await card.getByRole("button", { name: "Save change" }).click();
    await expect(
      card.getByText("This preference change could not be confirmed."),
    ).toBeVisible();
    expect(foreignStatus).toBe(404);
    expect(foreignCode).toBe("not_found");
    expect(
      (
        await pool.query(
          "SELECT i.id,i.owner_user_id,i.current_version,i.current_status,v.normalized_value FROM personal_context_items i JOIN personal_context_item_versions v ON v.item_id=i.id AND v.version=i.current_version AND v.fixture_namespace=i.fixture_namespace WHERE i.fixture_namespace=$1 ORDER BY i.id",
          [db.DEMO_FIXTURE_NAMESPACE],
        )
      ).rows,
    ).toEqual(before.rows);
    expect(
      (
        await pool.query(
          "SELECT id,actor_user_id,command_type,target_id FROM operation_receipts WHERE fixture_namespace=$1 ORDER BY id",
          [db.DEMO_FIXTURE_NAMESPACE],
        )
      ).rows,
    ).toEqual(receiptBefore.rows);
    expect(before.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          owner_user_id: danielId,
          normalized_value: "detailed",
        }),
        expect.objectContaining({
          owner_user_id: mayaId,
          normalized_value: "detailed",
        }),
      ]),
    );
    await expect(
      page.getByRole("heading", { name: "How I want support" }),
    ).toBeVisible();
    await expect(card.getByRole("combobox")).toHaveValue("concise");
    await expect(card.getByRole("combobox")).toBeDisabled();
    await expect(card.getByRole("button", { name: "Save change" })).toHaveCount(
      0,
    );
    await expect(card.getByRole("button", { name: "Stop using" })).toHaveCount(
      0,
    );
    await expect(card.getByRole("button", { name: "Reload" })).toBeVisible();
    await expect(
      page.getByText(/Unsaved preference selections may be lost/),
    ).toBeVisible();
    await expect(page.locator("#preference-directness")).toBeEnabled();
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([maya.close(), daniel.close(), pool.end()]);
  }
});

test("[ACTIVE-096] a delayed real Personal Context 401 cannot neutralize a later page", async ({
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
  const db = parseTestDatabaseEnvironment({
    ...process.env,
    DEMO_FIXTURE_NAMESPACE: isolatedFixture.namespace,
  });
  await attestTestDatabaseTarget(db.DATABASE_URL);
  const pool = new Pool({ connectionString: db.DATABASE_URL });
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  let release = () => {},
    signal = () => {};
  const held = new Promise<void>((r) => {
    signal = r;
  });
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let actualStatus = 0,
    delivered = false;
  try {
    await startSession(page, "Maya");
    const mayaId = (await (await context.request.get("/api/me")).json()).data
      .id;
    await page.goto("/private/context");
    const card = page
      .locator("form")
      .filter({ has: page.getByRole("heading", { name: "Response length" }) });
    await card.getByRole("combobox").selectOption("concise");
    expect(
      (
        await context.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        })
      ).status(),
    ).toBe(200);
    await page.route("**/api/private/context/items", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      const actual = await route.fetch();
      actualStatus = actual.status();
      signal();
      await gate;
      try {
        await route.fulfill({ response: actual });
        delivered = true;
      } catch {
        delivered = false;
      }
    });
    await card.getByRole("button", { name: "Save preference" }).click();
    await held;
    expect(actualStatus).toBe(401);
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await expect(page).toHaveURL(/\/home$/);
    release();
    await expect.poll(() => delivered).toBe(true);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toHaveCount(0);
    await expect(page).toHaveURL(/\/home$/);
    const rows = await pool.query(
      "SELECT id FROM personal_context_items WHERE fixture_namespace=$1",
      [db.DEMO_FIXTURE_NAMESPACE],
    );
    expect(rows.rowCount).toBe(0);
  } finally {
    release();
    await Promise.all([context.close(), pool.end()]);
  }
});
