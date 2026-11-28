import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createActiveRoom, startSession } from "./support/active-room";

for (const order of ["retry-first", "original-first"] as const) {
  test(`[ACTIVE-088] fictional Stop 409, explicit revalidation and ${order} admission`, async ({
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
    let release = () => {};
    let accepted = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrived = new Promise<void>((resolve) => {
      accepted = resolve;
    });
    let originalStatus = 0;
    let originalCode = "";
    let originalReceipt = "";
    const relay = createServer(async (request, response) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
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
        accepted();
        await gate;
        const actual = await fetch(new URL(request.url ?? "/", baseURL), {
          method: "POST",
          headers,
          body,
        });
        originalStatus = actual.status;
        const payload = await actual.json();
        originalCode = payload.error?.code ?? "";
        originalReceipt = payload.receipt?.operationId ?? "";
        response.writeHead(actual.status, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify(payload));
      } catch (error) {
        console.error("SAFETY_CONFLICT_RELAY_ERROR", error);
        response.writeHead(500);
        response.end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      relay.once("error", reject);
      relay.listen(0, "127.0.0.1", resolve);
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
        `safety_conflict_${order.replaceAll("-", "_")}_${Date.now()}`,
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
            JSON.stringify({ text: "FICTIONAL_STOP_REVALIDATE_DRAFT" }),
          ),
        draftKey,
      );
      await page
        .getByText("Private support and shared safety", { exact: true })
        .click();
      const path = `/api/cases/${caseId}/safety/checks/${check.id}/actions`;
      const attempts: Array<{ key: string; actor: string; body: string }> = [];
      let forwarded: Promise<unknown> | undefined;
      let manualReads = 0;
      await page.route(`**/api/cases/${caseId}/safety`, async (route) => {
        if (route.request().method() === "GET") manualReads++;
        await route.continue();
      });
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const request = route.request();
        expect(request.postDataJSON().action).toBe("activate_hold");
        attempts.push({
          key: request.headers()["idempotency-key"] ?? "",
          actor: request.headers()["x-emorapy-expected-principal"] ?? "",
          body: request.postData() ?? "",
        });
        if (attempts.length === 1) {
          forwarded = route
            .fetch({
              url: `http://127.0.0.1:${(relay.address() as AddressInfo).port}${path}`,
            })
            .catch(() => null);
          await arrived;
          return route.fulfill({
            status: 409,
            json: {
              error: {
                code: "stale_version",
                message: "Fictional gateway response.",
              },
            },
          });
        }
        return route.continue();
      });
      await page.getByRole("button", { name: "Stop shared activity" }).click();
      await expect(
        page.getByRole("button", { name: "Check current safety status" }),
      ).toBeVisible();
      expect(attempts).toHaveLength(1);
      expect(manualReads).toBe(0);
      expect(originalStatus).toBe(0);
      const checkResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === `/api/cases/${caseId}/safety`,
      );
      await page
        .getByRole("button", { name: "Check current safety status" })
        .click();
      const checked = await checkResponse;
      expect(checked.status()).toBe(200);
      expect((await checked.json()).data.state).toBe("private_check");
      expect(manualReads).toBe(1);
      await expect(
        page.getByRole("button", { name: "Stop shared activity" }),
      ).toBeEnabled();
      await expect(
        page.getByText(
          "The stop request could not be confirmed. Shared activity may already have stopped or may still stop.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Dismiss private check" }),
      ).toBeDisabled();
      expect(attempts).toHaveLength(1);
      if (order === "original-first") {
        release();
        await expect.poll(() => originalStatus).toBe(200);
        await forwarded;
        expect(attempts).toHaveLength(1);
      }
      const secondResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      await page.getByRole("button", { name: "Stop shared activity" }).click();
      const second = await secondResponse;
      expect(second.status()).toBe(order === "retry-first" ? 200 : 409);
      if (order === "original-first") {
        expect((await second.json()).error.code).toBe("stale_version");
        await expect(
          page.getByRole("button", { name: "Check current safety status" }),
        ).toBeVisible();
        const afterResponse = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === `/api/cases/${caseId}/safety`,
        );
        await page
          .getByRole("button", { name: "Check current safety status" })
          .click();
        const after = await afterResponse;
        expect((await after.json()).data.state).toBe("safety_hold");
      }
      await expect(
        page.getByRole("heading", {
          name: "This shared space is unavailable.",
        }),
      ).toBeVisible();
      if (order === "retry-first") {
        release();
        await expect.poll(() => originalStatus).toBe(409);
        expect(originalCode).toBe("stale_version");
        await forwarded;
      }
      expect(attempts).toHaveLength(2);
      expect(attempts[0]!.actor).toBe(actor);
      expect(attempts[1]!.actor).toBe(actor);
      expect(attempts[0]!.key).not.toBe(attempts[1]!.key);
      expect(attempts[0]!.body).toBe(attempts[1]!.body);
      const receipts = await pool.query(
        "select id,actor_user_id,command_type,target_id,idempotency_key from operation_receipts where fixture_namespace=$1 and target_id=$2 and command_type='safety_hold.activate'",
        [environment.DEMO_FIXTURE_NAMESPACE, check.id],
      );
      expect(receipts.rowCount).toBe(1);
      expect(receipts.rows[0]).toMatchObject({
        actor_user_id: actor,
        command_type: "safety_hold.activate",
        target_id: check.id,
        idempotency_key:
          order === "retry-first" ? attempts[1]!.key : attempts[0]!.key,
      });
      if (order === "original-first")
        expect(receipts.rows[0].id).toBe(originalReceipt);
      const state = await pool.query(
        "select h.current_status,h.current_version,c.status,c.version from safety_holds h join repair_cases c on c.id=h.case_id and c.fixture_namespace=h.fixture_namespace where h.fixture_namespace=$1 and h.id=$2",
        [environment.DEMO_FIXTURE_NAMESPACE, check.id],
      );
      expect(state.rows[0]).toMatchObject({
        current_status: "active_hold",
        status: "safety_hold",
      });
      expect(Number(state.rows[0].current_version)).toBe(check.version + 1);
      const partnerRead = await partner.request.get(
        `/api/cases/${caseId}/safety`,
      );
      expect((await partnerRead.json()).data.state).toBe("safety_hold");
      expect(
        await page.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          draftKey,
        ),
      ).toBe("FICTIONAL_STOP_REVALIDATE_DRAFT");
    } finally {
      release();
      await Promise.all([
        owner.close(),
        partner.close(),
        pool.end(),
        new Promise<void>((resolve) => relay.close(() => resolve())),
      ]);
    }
  });
}
