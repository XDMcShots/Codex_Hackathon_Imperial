import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["switched", "same-actor"] as const) {
  test(`[ACTIVE-088] private Safety dismiss ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake profile required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await observer.newPage(), "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const actor = (await (await observer.request.get("/api/me")).json()).data
        .id as string;
      const partner = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(actor).not.toBe(partner);
      const identity = `safety_dismiss_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      const opened = await maya.request.post(
        `/api/cases/${caseId}/safety/checks`,
        {
          headers: {
            "Idempotency-Key": `${identity}_open`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: { expectedCaseVersion: room.roomVersion },
        },
      );
      expect(opened.status()).toBe(200);
      const check = (await opened.json()).data.check;
      expect(check.id).toBeTruthy();
      await page.goto(`/cases/${caseId}/safety`);
      await page
        .getByText("Private support and shared safety", { exact: true })
        .click();
      const button = page.getByRole("button", {
        name: "Dismiss private check",
      });
      await expect(button).toBeVisible();
      const key = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      await page.evaluate(
        (storageKey) =>
          sessionStorage.setItem(
            storageKey,
            JSON.stringify({ text: "FICTIONAL_UNSENT_DRAFT" }),
          ),
        key,
      );
      if (mode === "switched") {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          partner,
        );
      }
      const path = `/api/cases/${caseId}/safety/checks/${check.id}/actions`;
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      await button.click();
      const response = await responsePromise;
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      expect(response.request().postDataJSON().action).toBe("dismiss");
      const operationKey = response.request().headers()["idempotency-key"];
      const receipt = await pool.query(
        "SELECT actor_user_id, command_type, target_id FROM operation_receipts WHERE fixture_namespace = $1 AND idempotency_key = $2",
        [database.DEMO_FIXTURE_NAMESPACE, operationKey],
      );
      const safety = await pool.query(
        "SELECT owner_user_id, current_status, current_version FROM safety_holds WHERE fixture_namespace = $1 AND case_id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      const caseState = await pool.query(
        "SELECT status FROM repair_cases WHERE fixture_namespace = $1 AND id = $2",
        [database.DEMO_FIXTURE_NAMESPACE, caseId],
      );
      expect(caseState.rows[0].status).not.toBe("safety_hold");
      expect(safety.rowCount).toBe(1);
      expect(safety.rows[0].owner_user_id).toBe(actor);
      expect(
        await page.evaluate(
          (storageKey) =>
            JSON.parse(sessionStorage.getItem(storageKey) ?? "null")?.text,
          key,
        ),
      ).toBe("FICTIONAL_UNSENT_DRAFT");
      const partnerRead = await daniel.request.get(
        `/api/cases/${caseId}/safety`,
      );
      expect(partnerRead.status()).toBe(200);
      expect((await partnerRead.json()).data).toMatchObject({
        state: "ordinary_flow",
        check: null,
      });
      if (mode === "switched") {
        expect(response.status()).toBe(401);
        expect(receipt.rowCount).toBe(0);
        expect(safety.rows[0].current_status).toBe("private_check");
        expect(Number(safety.rows[0].current_version)).toBe(1);
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(button).toHaveCount(0);
      } else {
        expect(response.status()).toBe(200);
        expect(receipt.rowCount).toBe(1);
        expect(receipt.rows[0]).toMatchObject({
          actor_user_id: actor,
          command_type: "safety_check.dismiss",
          target_id: check.id,
        });
        expect(safety.rows[0].current_status).toBe("dismissed");
        expect(Number(safety.rows[0].current_version)).toBe(2);
        await expect(
          page.getByText(
            "Private check dismissed. Shared activity is unchanged.",
          ),
        ).toBeVisible();
      }
    } finally {
      await Promise.all([
        maya.close(),
        observer.close(),
        daniel.close(),
        pool.end(),
      ]);
    }
  });
}
