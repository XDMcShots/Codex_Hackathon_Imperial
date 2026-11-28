import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

for (const mode of ["read-failure", "advanced-replay"] as const) {
  test(`[ACTIVE-099] ${mode} after recipient decline`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fake required");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let invitationId = "";
    const sends: Array<{
      key: string;
      body: string;
      status: number;
      receiptStatus?: string;
      receiptId?: string;
      projectionStatus?: string;
    }> = [];
    let statusReads = 0;
    let modelCalls = 0;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      await ensureLinked(
        maya,
        daniel,
        `invitation_status_${mode.replaceAll("-", "_")}`,
      );
      const created = await maya.request.post("/api/cases", {
        headers: {
          "Idempotency-Key": `invitation_status_case_${mode.replaceAll("-", "_")}`,
        },
        data: {
          entryMode: "progressive_room",
          neutralTopic: "A plan that changed",
        },
      });
      expect(created.status()).toBe(200);
      const caseId = (await created.json()).data.id as string;
      await page.goto(`/cases/${caseId}/invite`);
      await page.route("**/api/**/runs", async (route) => {
        modelCalls += 1;
        await route.abort();
      });
      await page.route(`**/api/cases/${caseId}/invitations`, async (route) => {
        const request: (typeof sends)[number] = {
          key: route.request().headers()["idempotency-key"] ?? "",
          body: route.request().postData() ?? "",
          status: 0,
        };
        sends.push(request);
        const response = await route.fetch();
        request.status = response.status();
        expect(response.status()).toBe(200);
        const body = await response.json();
        invitationId = body.data.id;
        request.receiptStatus = body.receipt.idempotencyStatus;
        request.receiptId = body.receipt.operationId;
        request.projectionStatus = body.data.status;
        if (sends.length === 1) return route.abort("failed");
        return route.fulfill({ response });
      });
      await page.route(`**/api/cases/${caseId}/invitation`, async (route) => {
        statusReads += 1;
        if (statusReads === 2 && mode === "read-failure")
          return route.abort("failed");
        return route.continue();
      });
      await page.getByRole("button", { name: "Send invitation" }).click();
      await expect(
        page.getByRole("heading", {
          name: "Invitation status could not be confirmed",
        }),
      ).toBeVisible();
      expect(sends).toHaveLength(1);
      expect(sends[0]?.receiptStatus).toBe("created");
      if (mode === "read-failure") {
        await page
          .getByRole("button", { name: "Check invitation status" })
          .click();
        await expect(
          page.getByText("Invitation sent.", { exact: true }),
        ).toBeVisible();
        expect(statusReads).toBe(1);
      }
      const declined = await daniel.request.post(
        `/api/invitations/${invitationId}/decisions`,
        {
          headers: {
            "Idempotency-Key": `decline_${mode.replaceAll("-", "_")}`,
          },
          data: { invitationVersion: 1, decision: "decline" },
        },
      );
      expect(declined.status()).toBe(200);
      expect((await declined.json()).data.status).toBe("declined");
      const row = await pool.query(
        "SELECT status FROM case_invitations WHERE fixture_namespace=$1 AND id=$2",
        [db.DEMO_FIXTURE_NAMESPACE, invitationId],
      );
      expect(row.rows).toEqual([{ status: "declined" }]);
      if (mode === "read-failure") {
        await page
          .getByRole("button", { name: "Check invitation status" })
          .click();
        await expect(
          page.getByText(/current invitation could not be verified/i),
        ).toBeVisible();
        await expect(
          page.getByText("Invitation sent.", { exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("heading", {
            name: "Invitation status could not be confirmed",
          }),
        ).toBeVisible();
        expect(statusReads).toBe(2);
        expect(sends).toHaveLength(1);
      } else {
        await page
          .getByRole("button", { name: "Retry same invitation" })
          .click();
        await expect(
          page.getByRole("heading", {
            name: "Daniel declined this invitation.",
          }),
        ).toBeVisible();
        await expect(
          page.getByText("Invitation sent.", { exact: true }),
        ).toHaveCount(0);
        expect(sends).toHaveLength(2);
        const [first, second] = sends;
        if (!first || !second) throw new Error("Missing exact retry");
        expect(second.key).toBe(first.key);
        expect(second.body).toBe(first.body);
        expect(second.receiptId).toBe(first.receiptId);
        expect(second.receiptStatus).toBe("replayed");
        expect(second.projectionStatus).toBe("declined");
      }
      const receipt = await pool.query(
        "SELECT id FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='case_invitation.send' AND target_id=$2",
        [db.DEMO_FIXTURE_NAMESPACE, invitationId],
      );
      expect(receipt.rows).toHaveLength(1);
      expect(modelCalls).toBe(0);
    } finally {
      await maya.close();
      await daniel.close();
      await pool.end();
    }
  });
}
