import { createServer, type IncomingHttpHeaders } from "node:http";
import { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { ensureLinked, startSession } from "./support/active-room";

for (const action of ["remind", "withdraw", "renew"] as const) {
  test(`owner invitation pre-admission gate ${action}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fake required");
    const db = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(db.DATABASE_URL);
    const pool = new Pool({ connectionString: db.DATABASE_URL });
    const maya = await browser.newContext({ baseURL }),
      daniel = await browser.newContext({ baseURL }),
      page = await maya.newPage();
    let release = () => {},
      accepted = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrived = new Promise<void>((resolve) => {
      accepted = resolve;
    });
    let forwarded = false,
      serverStatus = 0,
      serverPayload: unknown = null,
      proxyBody = "",
      proxyHeaders: IncomingHttpHeaders | null = null;
    const proxy = createServer(async (req, res) => {
      try {
        if (req.method !== "POST") throw new Error("Expected owner POST.");
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        proxyBody = body.toString("utf8");
        proxyHeaders = req.headers;
        accepted();
        await gate;
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (
            value === undefined ||
            [
              "host",
              "connection",
              "content-length",
              "transfer-encoding",
            ].includes(key.toLowerCase())
          )
            continue;
          headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
        forwarded = true;
        const response = await fetch(new URL(req.url ?? "/", baseURL), {
          method: "POST",
          headers,
          body,
        });
        serverStatus = response.status;
        serverPayload = await response.json();
        res.writeHead(serverStatus, { "content-type": "application/json" });
        res.end(JSON.stringify(serverPayload));
      } catch (error) {
        res.writeHead(500);
        res.end();
        console.error("RELAY_ERROR", error);
      }
    });
    await new Promise<void>((resolve, reject) => {
      proxy.once("error", reject);
      proxy.listen(0, "127.0.0.1", resolve);
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      await ensureLinked(maya, daniel, `owner_gate_${action}_${Date.now()}`);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const created = await maya.request.post("/api/cases", {
        headers: {
          "Idempotency-Key": `owner_gate_case_${action}_${Date.now()}`,
        },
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
            "Idempotency-Key": `owner_gate_send_${action}_${Date.now()}`,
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
            headers: {
              "Idempotency-Key": `owner_gate_setup_withdraw_${Date.now()}`,
            },
            data: { expectedVersion: invitation.version },
          },
        );
        expect(withdrawal.status()).toBe(200);
        invitation = (await withdrawal.json()).data;
        expect(invitation.status).toBe("withdrawn");
      }
      await page.goto(`/cases/${room.id}/invite`);
      const actionLabel =
        action === "remind"
          ? "Send one neutral reminder"
          : action === "withdraw"
            ? "Withdraw invitation"
            : "Renew invitation";
      await expect(
        page.getByRole("button", { name: actionLabel, exact: true }),
      ).toBeVisible();
      const endpoint =
        action === "remind"
          ? "reminder"
          : action === "withdraw"
            ? "withdrawal"
            : "renewal";
      const path = `/api/invitations/${invitation.id}/${endpoint}`;
      let posts = 0,
        reads = 0,
        observedProjection: unknown = null,
        clientKey = "",
        clientBody = "";
      let relay: Promise<unknown> | undefined;
      page.on("response", async (response) => {
        if (
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            `/api/cases/${room.id}/invitation` &&
          response.status() === 200
        ) {
          reads++;
          observedProjection = (await response.json()).data;
        }
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        clientKey = route.request().headers()["idempotency-key"] ?? "";
        clientBody = route.request().postData() ?? "";
        expect(clientKey).toBeTruthy();
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        relay = route
          .fetch({
            url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}${path}`,
          })
          .catch(() => null);
        await arrived;
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: "internal_failure",
              message: "Fictional gateway error while original remains queued.",
            },
          },
        });
      });
      await page
        .getByRole("button", { name: actionLabel, exact: true })
        .click();
      await page.getByRole("button", { name: "Confirm action" }).click();
      await expect.poll(() => posts).toBe(1);
      // A user-triggered check and the older automatic read both observe the
      // real server while the original operation remains before admission.
      const checkStatus = page.getByRole("button", {
        name: "Check invitation status",
        exact: true,
      });
      await expect
        .poll(async () => reads > 0 || (await checkStatus.count()) > 0)
        .toBe(true);
      if ((await checkStatus.count()) > 0 && (await checkStatus.isEnabled())) {
        await checkStatus.click();
      }
      await expect.poll(() => reads).toBeGreaterThan(0);
      const enabledActions = async () => {
        const result: string[] = [];
        for (const label of [
          "Send one neutral reminder",
          "Withdraw invitation",
          "Renew invitation",
        ]) {
          const candidate = page.getByRole("button", {
            name: label,
            exact: true,
          });
          if ((await candidate.count()) && (await candidate.isEnabled()))
            result.push(label);
        }
        return result;
      };
      const enabledAfterRead = await enabledActions();
      expect(forwarded).toBe(false);
      const old = observedProjection as {
        status: string;
        version: number;
        availableActions: string[];
      };
      expect(old.status).toBe(invitation.status);
      expect(old.version).toBe(invitation.version);
      expect(old.availableActions).toContain(action);
      const before = (
        await pool.query(
          "SELECT status,current_version FROM case_invitations WHERE fixture_namespace=$1 AND id=$2",
          [db.DEMO_FIXTURE_NAMESPACE, invitation.id],
        )
      ).rows[0];
      const beforeReceipts = await pool.query(
        "SELECT id FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type=$4",
        [
          db.DEMO_FIXTURE_NAMESPACE,
          actor,
          invitation.id,
          `case_invitation.${action}`,
        ],
      );
      expect(beforeReceipts.rowCount).toBe(0);
      expect(proxyHeaders?.["idempotency-key"]).toBe(clientKey);
      expect(proxyHeaders?.["x-emorapy-expected-principal"]).toBe(actor);
      expect(proxyBody).toBe(clientBody);
      release();
      await expect.poll(() => serverStatus, { timeout: 10000 }).toBe(200);
      await relay;
      const after = (
        await pool.query(
          "SELECT status,current_version FROM case_invitations WHERE fixture_namespace=$1 AND id=$2",
          [db.DEMO_FIXTURE_NAMESPACE, invitation.id],
        )
      ).rows[0];
      const receipts = await pool.query(
        "SELECT actor_user_id,target_id,resulting_version FROM operation_receipts WHERE fixture_namespace=$1 AND actor_user_id=$2 AND target_id=$3 AND command_type=$4",
        [
          db.DEMO_FIXTURE_NAMESPACE,
          actor,
          invitation.id,
          `case_invitation.${action}`,
        ],
      );
      const reminders = await pool.query(
        "SELECT id,delivery_status FROM case_invitation_reminders WHERE fixture_namespace=$1 AND invitation_id=$2",
        [db.DEMO_FIXTURE_NAMESPACE, invitation.id],
      );
      const notifications = await pool.query(
        "SELECT event_type FROM in_product_notifications WHERE fixture_namespace=$1 AND target_id=$2",
        [db.DEMO_FIXTURE_NAMESPACE, invitation.id],
      );
      expect(receipts.rowCount).toBe(1);
      expect(receipts.rows[0]).toMatchObject({
        actor_user_id: actor,
        target_id: invitation.id,
        resulting_version: String(
          invitation.version + (action === "renew" ? 1 : 0),
        ),
      });
      expect(after).toMatchObject({
        status: action === "withdraw" ? "withdrawn" : "sent",
        current_version: String(
          invitation.version + (action === "renew" ? 1 : 0),
        ),
      });
      expect(reminders.rowCount).toBe(action === "remind" ? 1 : 0);
      expect(notifications.rowCount).toBe(action === "withdraw" ? 1 : 2);
      expect(serverPayload).toMatchObject({
        receipt: {
          commandType: `case_invitation.${action}`,
          targetId: invitation.id,
          resultingVersion: invitation.version + (action === "renew" ? 1 : 0),
          idempotencyStatus: "created",
        },
      });
      expect(posts).toBe(1);
      const enabledAfterCommit = await enabledActions();
      console.log(
        `OWNER_ACTION_GATE ${JSON.stringify({ action, old, before, after, reads, posts, serverStatus, receipt: receipts.rows, reminders: reminders.rows, notifications: notifications.rows, enabledAfterRead, enabledAfterCommit, serverPayload })}`,
      );
      expect(enabledAfterRead).toEqual([]);
      expect(enabledAfterCommit).toEqual([]);
      await expect(
        page.getByRole("heading", {
          name: "Invitation action could not be confirmed",
        }),
      ).toBeVisible();
    } finally {
      release();
      await Promise.all([
        maya.close(),
        daniel.close(),
        pool.end(),
        new Promise<void>((resolve) => proxy.close(() => resolve())),
      ]);
    }
  });
}
