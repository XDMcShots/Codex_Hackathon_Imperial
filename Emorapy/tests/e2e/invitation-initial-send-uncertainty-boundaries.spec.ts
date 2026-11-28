import { expect, test } from "@playwright/test";
import { Pool, type PoolClient } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

for (const mode of [
  "malformed-receipt",
  "expired-retry",
  "inflight-404",
  "late-401",
] as const) {
  test(`[ACTIVE-099] initial send ${mode}`, async ({ browser, baseURL }) => {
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
    let lock: PoolClient | undefined;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posts = 0;
    let actualStatus = 0;
    let delivered = false;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      await ensureLinked(
        maya,
        daniel,
        `invitation_boundary_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      const actor = (await (await maya.request.get("/api/me")).json()).data.id;
      const created = await maya.request.post("/api/cases", {
        headers: { "Idempotency-Key": `boundary_draft_${Date.now()}` },
        data: {
          entryMode: "progressive_room",
          neutralTopic: "A plan that changed",
        },
      });
      expect(created.status()).toBe(200);
      const createdCase = (await created.json()).data;
      const caseId = createdCase.id as string;
      await page.goto(`/cases/${caseId}/invite`);
      if (mode === "inflight-404") {
        lock = await pool.connect();
        await lock.query("BEGIN");
        const result = await lock.query(
          "SELECT id FROM relationships WHERE fixture_namespace=$1 AND id=$2 FOR UPDATE",
          [db.DEMO_FIXTURE_NAMESPACE, createdCase.relationshipId],
        );
        expect(result.rowCount).toBe(1);
      }
      await page.route(`**/api/cases/${caseId}/invitations`, async (route) => {
        posts += 1;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        if (mode === "expired-retry") return route.abort("failed");
        const response = await route.fetch();
        actualStatus = response.status();
        if (mode === "malformed-receipt") {
          expect(actualStatus).toBe(200);
          const body = await response.json();
          body.receipt.targetId = "00000000-0000-4000-8000-000000000002";
          return route.fulfill({ status: 200, json: body });
        }
        if (mode === "late-401") {
          expect(actualStatus).toBe(401);
          await gate;
          try {
            await route.fulfill({ response });
            delivered = true;
          } catch {
            delivered = false;
          }
          return;
        }
        return route.fulfill({ response });
      });
      if (mode === "late-401") {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
      }
      await page.getByRole("button", { name: "Send invitation" }).click();
      if (mode === "late-401") {
        await expect.poll(() => actualStatus).toBe(401);
        await page
          .getByRole("link", { name: "Return home", exact: true })
          .click();
        await expect(page).toHaveURL(/\/home$/);
        release();
        await expect.poll(() => delivered).toBe(true);
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toHaveCount(0);
      } else {
        await expect(
          page.getByRole("heading", {
            name: "Invitation status could not be confirmed",
          }),
        ).toBeVisible({ timeout: 18_000 });
        await expect(page.getByText("Not sent", { exact: true })).toHaveCount(
          0,
        );
        expect(posts).toBe(1);
        if (mode === "malformed-receipt") {
          expect(actualStatus).toBe(200);
          await expect(
            page.getByRole("button", { name: "Retry same invitation" }),
          ).toHaveCount(0);
          expect(
            (
              await pool.query(
                "SELECT id FROM case_invitations WHERE fixture_namespace=$1 AND case_id=$2",
                [db.DEMO_FIXTURE_NAMESPACE, caseId],
              )
            ).rowCount,
          ).toBe(1);
        }
        if (mode === "expired-retry") {
          await page.clock.setFixedTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
          await page
            .getByRole("button", { name: "Retry same invitation" })
            .click();
          await expect(
            page.getByText(/original invitation request has expired/i),
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Retry same invitation" }),
          ).toHaveCount(0);
          expect(posts).toBe(1);
        }
        if (mode === "inflight-404") {
          const check = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
              `/api/cases/${caseId}/invitation`,
          );
          await page
            .getByRole("button", { name: "Check invitation status" })
            .click();
          expect((await check).status()).toBe(404);
          await expect(
            page.getByRole("heading", {
              name: "Invitation status could not be confirmed",
            }),
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Send invitation" }),
          ).toHaveCount(0);
          expect(posts).toBe(1);
          await lock!.query("COMMIT");
          lock!.release();
          lock = undefined;
          await expect
            .poll(
              async () =>
                (
                  await pool.query(
                    "SELECT id FROM case_invitations WHERE fixture_namespace=$1 AND case_id=$2",
                    [db.DEMO_FIXTURE_NAMESPACE, caseId],
                  )
                ).rowCount,
            )
            .toBe(1);
          await expect(
            page.getByRole("heading", {
              name: "Invitation status could not be confirmed",
            }),
          ).toBeVisible();
        }
      }
    } finally {
      release();
      if (lock) {
        await lock.query("ROLLBACK");
        lock.release();
      }
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
