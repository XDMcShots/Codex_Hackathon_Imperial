import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

for (const action of ["remind", "withdraw", "renew"] as const) {
  for (const first of ["committed", "not-forwarded"] as const) {
    test(`owner ${action} explicitly retries identical operation after ${first}`, async ({
      browser,
      baseURL,
    }) => {
      if (
        !baseURL ||
        process.env.APP_ENV !== "test" ||
        process.env.MODEL_PROVIDER !== "fake"
      )
        throw new Error("isolated fake required");
      const db = parseTestDatabaseEnvironment(process.env);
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
        await ensureLinked(maya, daniel, `owner_retry_${action}_${Date.now()}`);
        const actor = (await (await maya.request.get("/api/me")).json()).data
          .id as string;
        const created = await maya.request.post("/api/cases", {
          headers: { "Idempotency-Key": `retry_case_${action}_${Date.now()}` },
          data: {
            entryMode: "progressive_room",
            neutralTopic: "A plan that changed",
          },
        });
        expect(created.status()).toBe(200);
        const room = (await created.json()).data;
        const initial = await maya.request.post(
          `/api/cases/${room.id}/invitations`,
          {
            headers: {
              "Idempotency-Key": `retry_send_${action}_${Date.now()}`,
            },
            data: {
              expectedCaseVersion: room.version,
              expiresAt: new Date(Date.now() + 6 * 86400000).toISOString(),
            },
          },
        );
        expect(initial.status()).toBe(200);
        let invitation = (await initial.json()).data;
        if (action === "renew") {
          const withdrawal = await maya.request.post(
            `/api/invitations/${invitation.id}/withdrawal`,
            {
              headers: { "Idempotency-Key": `retry_setup_${Date.now()}` },
              data: { expectedVersion: invitation.version },
            },
          );
          expect(withdrawal.status()).toBe(200);
          invitation = (await withdrawal.json()).data;
        }
        await page.goto(`/cases/${room.id}/invite`);
        const label =
          action === "remind"
            ? "Send one neutral reminder"
            : action === "withdraw"
              ? "Withdraw invitation"
              : "Renew invitation";
        const endpoint =
          action === "remind"
            ? "reminder"
            : action === "withdraw"
              ? "withdrawal"
              : "renewal";
        const path = `/api/invitations/${invitation.id}/${endpoint}`;
        const requests: Array<{ key: string; actor: string; body: string }> =
          [];
        let firstReceipt: unknown;
        let retryReceipt: unknown;
        await page.route(`**${path}`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const headers = route.request().headers();
          requests.push({
            key: headers["idempotency-key"] ?? "",
            actor: headers["x-emorapy-expected-principal"] ?? "",
            body: route.request().postData() ?? "",
          });
          if (requests.length === 1) {
            if (first === "committed") {
              const response = await route.fetch();
              expect(response.status()).toBe(200);
              firstReceipt = (await response.json()).receipt;
            }
            return route.fulfill({
              status: 500,
              json: {
                error: {
                  code: "internal_failure",
                  message: "controlled response loss",
                },
              },
            });
          }
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          retryReceipt = (await response.json()).receipt;
          return route.fulfill({ response });
        });
        await page.getByRole("button", { name: label, exact: true }).click();
        await page.getByRole("button", { name: "Confirm action" }).click();
        await expect(
          page.getByRole("heading", {
            name: "Invitation action could not be confirmed",
          }),
        ).toBeVisible();
        expect(requests).toHaveLength(1);
        const retry = page.getByRole("button", {
          name: "Retry same action",
          exact: true,
        });
        await expect(retry).toBeEnabled();
        await retry.click();
        await expect.poll(() => requests.length).toBe(2);
        await expect.poll(() => retryReceipt).toBeTruthy();
        expect(requests[0]).toEqual(requests[1]);
        expect(requests[0]?.key).toBeTruthy();
        expect(requests[0]?.actor).toBe(actor);
        const receipt = retryReceipt as {
          idempotencyStatus: string;
          commandType: string;
          targetId: string;
          operationId: string;
          resultingVersion: number;
        };
        expect(receipt).toMatchObject({
          idempotencyStatus: first === "committed" ? "replayed" : "created",
          commandType: `case_invitation.${action}`,
          targetId: invitation.id,
          resultingVersion: invitation.version + (action === "renew" ? 1 : 0),
        });
        if (first === "committed")
          expect(firstReceipt).toMatchObject({
            ...receipt,
            idempotencyStatus: "created",
          });
        const saved = await pool.query(
          "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type=$4",
          [
            db.DEMO_FIXTURE_NAMESPACE,
            actor,
            invitation.id,
            `case_invitation.${action}`,
          ],
        );
        expect(saved.rowCount).toBe(1);
        const reminders = await pool.query(
          "SELECT id FROM case_invitation_reminders WHERE fixture_namespace=$1 AND invitation_id=$2",
          [db.DEMO_FIXTURE_NAMESPACE, invitation.id],
        );
        expect(reminders.rowCount).toBe(action === "remind" ? 1 : 0);
        const notifications = await pool.query(
          "SELECT id FROM in_product_notifications WHERE fixture_namespace=$1 AND target_id=$2",
          [db.DEMO_FIXTURE_NAMESPACE, invitation.id],
        );
        expect(notifications.rowCount).toBe(action === "withdraw" ? 1 : 2);
      } finally {
        await Promise.all([maya.close(), daniel.close(), pool.end()]);
      }
    });
  }
}
