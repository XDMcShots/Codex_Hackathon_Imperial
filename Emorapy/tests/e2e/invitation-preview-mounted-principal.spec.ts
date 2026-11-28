import { expect } from "@playwright/test";
import { Pool } from "pg";
import { ensureLinked, startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "switched",
  "real-401",
  "controlled-403",
  "same-actor",
] as const) {
  test(`[ACTIVE-099] invitation preview mounted principal ${mode}`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      await ensureLinked(
        maya,
        daniel,
        `invitation_session_${mode.replaceAll("-", "_")}`,
      );
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const created = await maya.request.post("/api/cases", {
        headers: {
          "Idempotency-Key": `invite_session_draft_${mode.replaceAll("-", "_")}`,
        },
        data: {
          entryMode: "progressive_room",
          neutralTopic: "A plan that changed",
        },
      });
      expect(created.status()).toBe(200);
      const caseId = (await created.json()).data.id as string;
      await page.goto(`/cases/${caseId}/invite`);
      const header = page.locator("header").filter({ hasText: "Maya" }).first();
      const preview = page.getByRole("heading", {
        name: "Here's what Daniel will see.",
      });
      await expect(header).toBeVisible();
      await expect(preview).toBeVisible();
      await expect(
        page.getByText("A plan that changed", { exact: true }),
      ).toBeVisible();
      let posts = 0,
        meRequests = 0,
        focuses = 0,
        navigations = 0,
        runPosts = 0;
      let serverStatus = 0,
        errorCode = "",
        invitationId = "";
      let expectedHeader: string | null = null;
      await page.exposeFunction("recordInviteFocus", () => {
        focuses++;
      });
      await page.evaluate(() =>
        window.addEventListener("focus", () =>
          (
            window as unknown as { recordInviteFocus: () => void }
          ).recordInviteFocus(),
        ),
      );
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path === "/api/me") meRequests++;
        if (request.isNavigationRequest()) navigations++;
        if (request.method() === "POST" && /\/runs(?:\/|$)/.test(path))
          runPosts++;
      });
      await page.route("**/api/**/runs", (route) => route.abort());
      await page.route(`**/api/cases/${caseId}/invitations`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        expectedHeader =
          route.request().headers()["x-emorapy-expected-principal"] ?? null;
        if (mode === "controlled-403")
          return route.fulfill({
            status: 403,
            json: {
              error: {
                code: "forbidden",
                message: "Fictional invitation denial.",
              },
            },
          });
        const actual = await route.fetch();
        serverStatus = actual.status();
        const payload = await actual.json();
        errorCode = payload.error?.code ?? "";
        invitationId = payload.data?.id ?? "";
        return route.fulfill({ response: actual });
      });
      if (mode === "switched")
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
      if (mode === "real-401") await maya.clearCookies();
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/invitations`,
      );
      await page.getByRole("button", { name: "Send invitation" }).click();
      const status = (await responsePromise).status();
      const [invitations, receipts, notifications, charters, decisions, cases] =
        await Promise.all([
          pool.query(
            "SELECT id,inviter_user_id,intended_user_id,status,current_version FROM case_invitations WHERE fixture_namespace=$1 AND case_id=$2",
            [namespace, caseId],
          ),
          pool.query(
            "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND command_type='case_invitation.send'",
            [namespace],
          ),
          pool.query(
            "SELECT recipient_user_id,target_id,event_type FROM in_product_notifications WHERE fixture_namespace=$1 AND event_type='case_invitation'",
            [namespace],
          ),
          pool.query(
            "SELECT id,proposer_user_id,status,mode FROM room_charter_versions WHERE fixture_namespace=$1 AND case_id=$2",
            [namespace, caseId],
          ),
          pool.query(
            "SELECT participant_user_id,decision FROM room_charter_decisions WHERE fixture_namespace=$1 AND case_id=$2",
            [namespace, caseId],
          ),
          pool.query(
            "SELECT status,created_by_user_id FROM repair_cases WHERE fixture_namespace=$1 AND id=$2",
            [namespace, caseId],
          ),
        ]);
      console.log(
        JSON.stringify({
          mode,
          status,
          serverStatus,
          errorCode,
          expectedHeader,
          posts,
          meRequests,
          focuses,
          navigations,
          runPosts,
          invitationCount: invitations.rowCount,
          receiptCount: receipts.rowCount,
          localNotificationCount: notifications.rowCount,
          charterCount: charters.rowCount,
          decisionCount: decisions.rowCount,
          caseStatus: cases.rows[0]?.status,
          charters: charters.rows,
          decisions: decisions.rows,
        }),
      );
      if (mode !== "same-actor") {
        expect(cases.rows[0]).toMatchObject({
          status: "private_draft",
          created_by_user_id: mayaId,
        });
        expect([
          invitations.rowCount,
          receipts.rowCount,
          notifications.rowCount,
          charters.rowCount,
          decisions.rowCount,
        ]).toEqual([0, 0, 0, 0, 0]);
      }
      expect(status).toBe(
        mode === "switched"
          ? 401
          : mode === "real-401"
            ? 401
            : mode === "controlled-403"
              ? 403
              : 200,
      );
      if (mode === "same-actor") {
        await expect(
          page.getByRole("heading", { name: "Invitation sent." }),
        ).toBeVisible();
      } else if (mode === "controlled-403") {
        await expect(header).toBeVisible();
        await expect(preview).toBeVisible();
        await expect(
          page.getByText("Fictional invitation denial."),
        ).toBeVisible();
      } else {
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
        await expect(header).toBeHidden();
        await expect(preview).toBeHidden();
      }
      expect(expectedHeader).toBe(mayaId);
      expect(posts).toBe(1);
      expect(meRequests).toBe(0);
      expect(focuses).toBe(0);
      expect(runPosts).toBe(0);
      expect(cases.rows[0]?.created_by_user_id).toBe(mayaId);
      if (mode === "same-actor") {
        expect(invitations.rows).toEqual([
          expect.objectContaining({
            id: invitationId,
            inviter_user_id: mayaId,
            intended_user_id: danielId,
            status: "sent",
            current_version: "1",
          }),
        ]);
        expect(receipts.rows).toEqual([
          expect.objectContaining({
            actor_user_id: mayaId,
            target_id: invitationId,
          }),
        ]);
        expect(notifications.rows).toEqual([
          expect.objectContaining({
            recipient_user_id: danielId,
            target_id: invitationId,
          }),
        ]);
        expect(charters.rows).toEqual([
          expect.objectContaining({
            proposer_user_id: mayaId,
            status: "pending",
          }),
        ]);
        expect(decisions.rows).toEqual([
          expect.objectContaining({ participant_user_id: mayaId }),
        ]);
      } else {
        expect(navigations).toBe(0);
        expect(cases.rows[0]?.status).toBe("private_draft");
        expect(invitations.rowCount).toBe(0);
        expect(receipts.rowCount).toBe(0);
        expect(notifications.rowCount).toBe(0);
        expect(charters.rowCount).toBe(0);
        expect(decisions.rowCount).toBe(0);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
