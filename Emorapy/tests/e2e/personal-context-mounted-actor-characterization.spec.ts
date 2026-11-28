import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "switched",
  "same-actor",
  "controlled-403",
  "duplicate",
] as const) {
  test(`[ACTIVE-096] Personal Context mounted actor ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const mounted = await browser.newContext({ baseURL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await mounted.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await maya.newPage(), "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const getItems = async (context: typeof maya) => {
        const response = await context.request.get("/api/private/context");
        expect(response.status()).toBe(200);
        return (await response.json()).data.items as Array<{
          id: string;
          kind: string;
          value: string;
        }>;
      };
      expect(
        (await getItems(maya)).filter(
          (item) => item.kind === "response_length",
        ),
      ).toHaveLength(0);
      expect(
        (await getItems(daniel)).filter(
          (item) => item.kind === "response_length",
        ),
      ).toHaveLength(0);
      await page.goto("/private/context");
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      await expect(header).toBeVisible();
      const card = page.locator("form").filter({
        has: page.getByRole("heading", { name: "Response length" }),
      });
      await card.getByRole("combobox").selectOption("concise");
      if (mode === "duplicate") {
        const seeded = await daniel.request.post("/api/private/context/items", {
          headers: { "Idempotency-Key": `context_existing_${Date.now()}` },
          data: { kind: "response_length", value: "detailed" },
        });
        expect(seeded.status()).toBe(200);
      }
      let meCalls = 0,
        navigations = 0,
        focusEvents = 0,
        posts = 0,
        expectedHeader: string | null = null;
      await page.exposeFunction("recordFictionalFocus", () => {
        focusEvents++;
      });
      await page.evaluate(() =>
        window.addEventListener("focus", () =>
          (
            window as unknown as { recordFictionalFocus: () => void }
          ).recordFictionalFocus(),
        ),
      );
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path === "/api/me") meCalls++;
        if (request.isNavigationRequest()) navigations++;
        if (
          request.method() === "POST" &&
          path === "/api/private/context/items"
        ) {
          posts++;
          expectedHeader =
            request.headers()["x-emorapy-expected-principal"] ?? null;
        }
      });
      if (mode === "switched" || mode === "duplicate") {
        const switched = await mounted.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
      }
      if (mode === "controlled-403")
        await page.route("**/api/private/context/items", (route) =>
          route.fulfill({
            status: 403,
            json: {
              error: {
                code: "forbidden",
                message: "Fictional context denial.",
              },
            },
          }),
        );
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/api/private/context/items",
      );
      await card.getByRole("button", { name: "Save preference" }).click();
      const response = await responsePromise;
      const status = response.status();
      expect(status).toBe(
        mode === "controlled-403" ? 403 : mode === "same-actor" ? 200 : 401,
      );
      const mayaItems = (await getItems(maya)).filter(
        (item) => item.kind === "response_length",
      );
      const danielItems = (await getItems(daniel)).filter(
        (item) => item.kind === "response_length",
      );
      const rows = await pool.query(
        "SELECT i.id,i.owner_user_id,i.kind,i.current_version,v.normalized_value FROM personal_context_items i JOIN personal_context_item_versions v ON v.fixture_namespace=i.fixture_namespace AND v.item_id=i.id AND v.version=i.current_version WHERE i.fixture_namespace=$1 AND i.kind='response_length' ORDER BY i.owner_user_id",
        [namespace],
      );
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='personal_context.create' ORDER BY actor_user_id",
        [namespace],
      );
      expect(posts).toBe(1);
      expect(expectedHeader).toBe(mayaId);
      expect(meCalls).toBe(0);
      expect(navigations).toBe(0);
      expect(focusEvents).toBe(0);
      if (mode === "switched" || mode === "duplicate") {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(header).toBeHidden();
        const selection = page.locator("#preference-response_length");
        await expect(selection).toBeHidden();
        await expect(selection).toHaveValue("concise");
        expect(
          await selection.evaluate((element) =>
            Boolean(element.closest("[inert]")),
          ),
        ).toBe(true);
        await expect(
          page.getByText(/unsaved.*(selection|preference).*lost/i),
        ).toBeVisible();
      } else await expect(header).toBeVisible();
      if (mode === "same-actor") {
        const owner = mayaId;
        expect(rows.rowCount).toBe(1);
        expect(rows.rows[0]).toMatchObject({
          owner_user_id: owner,
          kind: "response_length",
          normalized_value: "concise",
        });
        expect(receipts.rowCount).toBe(1);
        expect(receipts.rows[0]).toMatchObject({
          actor_user_id: owner,
          target_id: rows.rows[0].id,
        });
        expect(danielItems).toHaveLength(0);
        expect(mayaItems[0]).toMatchObject({
          kind: "response_length",
          value: "concise",
        });
        await expect(
          page.getByText("Response length was saved."),
        ).toBeVisible();
      } else if (mode === "controlled-403" || mode === "switched") {
        expect(rows.rowCount).toBe(0);
        expect(receipts.rowCount).toBe(0);
        if (mode === "controlled-403")
          await expect(
            page.getByText("Fictional context denial."),
          ).toBeVisible();
      } else {
        expect(rows.rowCount).toBe(1);
        expect(rows.rows[0]).toMatchObject({
          owner_user_id: danielId,
          normalized_value: "detailed",
        });
        expect(receipts.rowCount).toBe(1);
        expect(mayaItems).toHaveLength(0);
        expect(danielItems[0]).toMatchObject({ value: "detailed" });
      }
      console.log(
        JSON.stringify({
          mode,
          status,
          expectedHeader,
          posts,
          meCalls,
          navigations,
          focusEvents,
          headerVisible: await header.isVisible(),
          itemOwners: rows.rows.map((row) =>
            row.owner_user_id === mayaId ? "Maya" : "Daniel",
          ),
          itemValues: rows.rows.map((row) => row.normalized_value),
          receiptActors: receipts.rows.map((row) =>
            row.actor_user_id === mayaId ? "Maya" : "Daniel",
          ),
          mayaItems: mayaItems.length,
          danielItems: danielItems.length,
        }),
      );
    } finally {
      await Promise.all([
        mounted.close(),
        maya.close(),
        daniel.close(),
        pool.end(),
      ]);
    }
  });
}
