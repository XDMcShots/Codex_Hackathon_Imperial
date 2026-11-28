import { expect } from "@playwright/test";
import { Pool } from "pg";
import { ensureLinked, startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "committed-abort",
  "unforwarded-abort",
  "normal-200",
  "advanced-readback",
  "controlled-403",
] as const) {
  test(`[ACTIVE-099] ${mode}`, async ({ browser, isolatedFixture }) => {
    test.setTimeout(60000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    const requests: Array<{
      key: string;
      body: string;
      status: number;
      receiptStatus?: string;
    }> = [];
    let invitationId = "";
    let runPosts = 0;
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      await ensureLinked(
        maya,
        daniel,
        `invitation_send_${mode.replaceAll("-", "_")}`,
      );
      const actor = (await (await maya.request.get("/api/me")).json()).data.id;
      const recipient = (await (await daniel.request.get("/api/me")).json())
        .data.id;
      const created = await maya.request.post("/api/cases", {
        headers: {
          "Idempotency-Key": `invitation_draft_${mode.replaceAll("-", "_")}`,
        },
        data: {
          entryMode: "progressive_room",
          neutralTopic: "A plan that changed",
        },
      });
      expect(created.status()).toBe(200);
      const caseId = (await created.json()).data.id;
      await page.goto(`/cases/${caseId}/invite`);
      await expect(
        page.getByRole("button", { name: "Send invitation" }),
      ).toBeEnabled();
      await page.route("**/api/**/runs", async (route) => {
        runPosts += 1;
        await route.abort();
      });
      await page.route(`**/api/cases/${caseId}/invitations`, async (route) => {
        const request: (typeof requests)[number] = {
          key: route.request().headers()["idempotency-key"] ?? "",
          body: route.request().postData() ?? "",
          status: 0,
        };
        requests.push(request);
        if (requests.length === 1 && mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: { error: { code: "forbidden", message: "Fictional denial" } },
          });
        if (requests.length === 1 && mode === "unforwarded-abort")
          return route.abort("failed");
        const response = await route.fetch();
        request.status = response.status();
        expect(response.status()).toBe(200);
        const body = await response.json();
        request.receiptStatus = body.receipt.idempotencyStatus;
        invitationId = body.data.id;
        if (
          requests.length === 1 &&
          (mode === "committed-abort" || mode === "advanced-readback")
        )
          return route.abort("failed");
        return route.fulfill({ response });
      });
      await page.getByRole("button", { name: "Send invitation" }).click();
      if (mode === "controlled-403") {
        await expect(page.getByText(/Fictional denial/)).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Send invitation" }),
        ).toBeEnabled();
        expect(requests).toHaveLength(1);
        expect(
          (
            await pool.query(
              "SELECT id FROM case_invitations WHERE fixture_namespace=$1 AND case_id=$2",
              [namespace, caseId],
            )
          ).rowCount,
        ).toBe(0);
        return;
      }
      if (mode !== "normal-200") {
        await expect(
          page.getByRole("heading", {
            name: "Invitation status could not be confirmed",
          }),
        ).toBeVisible();
        await expect(page.getByText("Not sent", { exact: true })).toHaveCount(
          0,
        );
        await expect(page.getByText(/invitation was not sent/i)).toHaveCount(0);
        await expect(
          page.getByText(/retry.*(?:send|deliver).*first/i),
        ).toBeVisible();
        await expect(
          page.getByText(/leaving this page loses the original retry/i),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Send invitation" }),
        ).toHaveCount(0);
        expect(requests).toHaveLength(1);
        const before = await pool.query(
          "SELECT id,inviter_user_id,intended_user_id,status FROM case_invitations WHERE fixture_namespace=$1 AND case_id=$2",
          [namespace, caseId],
        );
        const beforeReceipts = await pool.query(
          "SELECT actor_user_id,target_id FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='case_invitation.send'",
          [namespace],
        );
        if (mode === "committed-abort" || mode === "advanced-readback") {
          expect(before.rows).toEqual([
            expect.objectContaining({
              id: invitationId,
              inviter_user_id: actor,
              intended_user_id: recipient,
              status: "sent",
            }),
          ]);
          expect(beforeReceipts.rows).toEqual([
            expect.objectContaining({
              actor_user_id: actor,
              target_id: invitationId,
            }),
          ]);
          const recipientRead = await daniel.request.get(
            `/api/invitations/${invitationId}`,
          );
          expect(recipientRead.status()).toBe(200);
          expect((await recipientRead.json()).data.status).toBe("sent");
        } else {
          expect(before.rows).toHaveLength(0);
          expect(beforeReceipts.rows).toHaveLength(0);
          const checkResponse = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
              `/api/cases/${caseId}/invitation`,
          );
          await page
            .getByRole("button", { name: "Check invitation status" })
            .click();
          expect((await checkResponse).status()).toBe(404);
          await expect(
            page.getByRole("heading", {
              name: "Invitation status could not be confirmed",
            }),
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Send invitation" }),
          ).toHaveCount(0);
          expect(requests).toHaveLength(1);
        }
        if (mode === "advanced-readback") {
          const decision = await daniel.request.post(
            `/api/invitations/${invitationId}/decisions`,
            {
              headers: { "Idempotency-Key": `fictional_decline_${Date.now()}` },
              data: { invitationVersion: 1, decision: "decline" },
            },
          );
          expect(decision.status()).toBe(200);
          const checkResponse = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
              `/api/cases/${caseId}/invitation`,
          );
          await page
            .getByRole("button", { name: "Check invitation status" })
            .click();
          const read = await checkResponse;
          expect(read.status()).toBe(200);
          expect((await read.json()).data.status).toBe("declined");
          await expect(
            page.getByText("Daniel declined this invitation.", { exact: true }),
          ).toBeVisible();
          await expect(
            page.getByRole("heading", {
              name: "Invitation status could not be confirmed",
            }),
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Send invitation" }),
          ).toHaveCount(0);
          await expect(
            page.getByRole("heading", { name: "Invitation sent." }),
          ).toHaveCount(0);
          expect(requests).toHaveLength(1);
        } else {
          await page
            .getByRole("button", { name: "Retry same invitation" })
            .click();
          await expect(
            page.getByRole("heading", { name: "Invitation sent." }),
          ).toBeVisible();
          expect(requests).toHaveLength(2);
          const [first, second] = requests;
          if (!first || !second) throw new Error("Missing retry request");
          expect(second.key).toBe(first.key);
          expect(second.body).toBe(first.body);
          expect(second.receiptStatus).toBe(
            mode === "committed-abort" ? "replayed" : "created",
          );
        }
      } else {
        await expect(
          page.getByRole("heading", { name: "Invitation sent." }),
        ).toBeVisible();
        expect(requests).toHaveLength(1);
        expect(requests[0]?.receiptStatus).toBe("created");
      }
      const rows = await pool.query(
        "SELECT i.id,i.inviter_user_id,i.intended_user_id,i.status,r.actor_user_id,r.target_id FROM case_invitations i JOIN operation_receipts r ON r.target_id=i.id AND r.fixture_namespace=i.fixture_namespace WHERE i.fixture_namespace=$1 AND i.case_id=$2 AND r.command_type='case_invitation.send'",
        [namespace, caseId],
      );
      expect(rows.rows).toHaveLength(1);
      expect(rows.rows[0]).toMatchObject({
        id: invitationId,
        inviter_user_id: actor,
        intended_user_id: recipient,
        actor_user_id: actor,
        target_id: invitationId,
        status: mode === "advanced-readback" ? "declined" : "sent",
      });
      const notifications = await pool.query(
        "SELECT id FROM in_product_notifications WHERE fixture_namespace=$1 AND target_id=$2 AND event_type='case_invitation'",
        [namespace, invitationId],
      );
      expect(notifications.rows).toHaveLength(1);
      expect(runPosts).toBe(0);
    } finally {
      await maya.close();
      await daniel.close();
      await pool.end();
    }
  });
}
