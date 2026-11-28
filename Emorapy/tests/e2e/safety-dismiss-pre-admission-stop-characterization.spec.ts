import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type APIResponse } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createActiveRoom, startSession } from "./support/active-room";

for (const mode of ["pending", "unknown"] as const) {
  test(`[ACTIVE-088] fictional Stop wins before an earlier ${mode} dismissal reaches the service`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fictional fake required");
    const environment = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    const pool = new Pool({ connectionString: environment.DATABASE_URL });
    const owner = await browser.newContext({ baseURL });
    const partner = await browser.newContext({ baseURL });
    const page = await owner.newPage();
    let releaseDismiss = () => {};
    let releaseStop = () => {};
    let relayArrived = () => {};
    const dismissGate = new Promise<void>((resolve) => {
      releaseDismiss = resolve;
    });
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    const arrived = new Promise<void>((resolve) => {
      relayArrived = resolve;
    });
    let lateStatus = 0;
    let lateCode = "";
    let queuedBody = "";
    let queuedKey = "";
    const relayServer = createServer(async (request, response) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        queuedBody = body.toString("utf8");
        queuedKey = String(request.headers["idempotency-key"] ?? "");
        const headers = new Headers();
        for (const [key, value] of Object.entries(request.headers)) {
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
        relayArrived();
        await dismissGate;
        const forwarded = await fetch(new URL(request.url ?? "/", baseURL), {
          method: "POST",
          headers,
          body,
        });
        lateStatus = forwarded.status;
        const result = await forwarded.json();
        lateCode = result.error?.code ?? "";
        response.writeHead(lateStatus, { "content-type": "application/json" });
        response.end(JSON.stringify(result));
      } catch (error) {
        console.error("SAFETY_RELAY_ERROR", error);
        response.writeHead(500);
        response.end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      relayServer.once("error", reject);
      relayServer.listen(0, "127.0.0.1", resolve);
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await partner.newPage(), "Daniel"),
      ]);
      const actor = (await (await owner.request.get("/api/me")).json()).data
        .id as string;
      const { caseId } = await createActiveRoom(
        owner,
        partner,
        `safety_delayed_dismiss_${Date.now()}`,
      );
      const room = (
        await (await owner.request.get(`/api/cases/${caseId}/room`)).json()
      ).data;
      const opened = await owner.request.post(
        `/api/cases/${caseId}/safety/checks`,
        {
          headers: {
            "Idempotency-Key": `safety_open_${crypto.randomUUID()}`,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: { expectedCaseVersion: room.roomVersion },
        },
      );
      expect(opened.status()).toBe(200);
      const check = (await opened.json()).data.check;
      const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
      await page.goto(`/cases/${caseId}/safety`);
      await page.evaluate(
        (key) =>
          sessionStorage.setItem(
            key,
            JSON.stringify({ text: "FICTIONAL_DRAFT_DURING_STOP" }),
          ),
        draftKey,
      );
      await page
        .getByText("Private support and shared safety", { exact: true })
        .click();
      const path = `/api/cases/${caseId}/safety/checks/${check.id}/actions`;
      const attempts: Array<{
        action: string;
        key: string;
        body: string;
        actor: string;
      }> = [];
      let relay: Promise<APIResponse | null> | undefined;
      let stopStatus = 0;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const request = route.request();
        const input = request.postDataJSON();
        attempts.push({
          action: input.action,
          key: request.headers()["idempotency-key"] ?? "",
          body: request.postData() ?? "",
          actor: request.headers()["x-emorapy-expected-principal"] ?? "",
        });
        if (input.action === "dismiss") {
          relay = route
            .fetch({
              url: `http://127.0.0.1:${(relayServer.address() as AddressInfo).port}${path}`,
            })
            .catch(() => null);
          await arrived;
          if (mode === "pending") {
            const forwarded = await relay;
            if (forwarded) return route.fulfill({ response: forwarded });
            return;
          }
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional gateway error.",
              },
            },
          });
        }
        const result = await route.fetch();
        stopStatus = result.status();
        expect(stopStatus).toBe(200);
        await stopGate;
        return route.fulfill({ response: result });
      });
      await page.clock.install();
      await page.getByRole("button", { name: "Dismiss private check" }).click();
      await arrived;
      if (mode === "unknown")
        await expect(page.getByText(/Dismissal is unconfirmed/)).toBeVisible();
      else
        await expect(
          page.getByRole("button", { name: "Dismissing..." }),
        ).toBeDisabled();
      expect(attempts).toHaveLength(1);
      expect(queuedBody).toBe(attempts[0]!.body);
      expect(queuedKey).toBe(attempts[0]!.key);
      expect(attempts[0]!.actor).toBe(actor);
      await page.getByRole("button", { name: "Stop shared activity" }).click();
      await expect.poll(() => stopStatus).toBe(200);
      await page.clock.fastForward(1_000);
      await expect(
        page.getByRole("button", { name: "Saving..." }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: /Dismiss private check|Dismissing/ }),
      ).toBeDisabled();
      expect(attempts).toHaveLength(2);
      expect(attempts[1]!.action).toBe("activate_hold");
      expect(attempts[1]!.key).not.toBe(queuedKey);
      expect(attempts[1]!.actor).toBe(actor);
      releaseStop();
      await expect(
        page.getByRole("heading", {
          name: "This shared space is unavailable.",
        }),
      ).toBeVisible();
      releaseDismiss();
      await expect.poll(() => lateStatus).not.toBe(0);
      await relay;
      expect(lateStatus).toBe(409);
      expect(lateCode).toBe("stale_version");
      const rows = await pool.query(
        "select h.owner_user_id,h.current_status,c.status as case_status from safety_holds h join repair_cases c on c.id=h.case_id and c.fixture_namespace=h.fixture_namespace where h.fixture_namespace=$1 and h.id=$2",
        [environment.DEMO_FIXTURE_NAMESPACE, check.id],
      );
      expect(rows.rows).toEqual([
        {
          owner_user_id: actor,
          current_status: "active_hold",
          case_status: "safety_hold",
        },
      ]);
      const receipts = await pool.query(
        "select actor_user_id,command_type,idempotency_key from operation_receipts where fixture_namespace=$1 and target_id=$2 and command_type in ('safety_check.dismiss','safety_hold.activate')",
        [environment.DEMO_FIXTURE_NAMESPACE, check.id],
      );
      expect(receipts.rows).toEqual([
        {
          actor_user_id: actor,
          command_type: "safety_hold.activate",
          idempotency_key: attempts[1]!.key,
        },
      ]);
      const partnerRead = await partner.request.get(
        `/api/cases/${caseId}/safety`,
      );
      expect(partnerRead.status()).toBe(200);
      expect((await partnerRead.json()).data.state).toBe("safety_hold");
      expect(
        await page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        ),
      ).toBe("FICTIONAL_DRAFT_DURING_STOP");
    } finally {
      releaseDismiss();
      releaseStop();
      await Promise.all([
        owner.close(),
        partner.close(),
        pool.end(),
        new Promise<void>((resolve) => relayServer.close(() => resolve())),
      ]);
    }
  });
}
