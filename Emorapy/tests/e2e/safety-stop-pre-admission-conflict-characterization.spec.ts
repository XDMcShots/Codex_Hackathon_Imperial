import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-088] an injected 409 can precede actual delayed Stop admission", async ({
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
  let trueStatus = 0;
  let operationId = "";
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
      const result = await fetch(new URL(request.url ?? "/", baseURL), {
        method: "POST",
        headers,
        body,
      });
      trueStatus = result.status;
      const payload = await result.json();
      operationId = payload.receipt?.operationId ?? "";
      response.writeHead(result.status, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    } catch (error) {
      console.error("SAFETY_STOP_RELAY_ERROR", error);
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
      `safety_409_relay_${Date.now()}`,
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
    await page.goto(`/cases/${caseId}/safety`);
    await page
      .getByText("Private support and shared safety", { exact: true })
      .click();
    const path = `/api/cases/${caseId}/safety/checks/${check.id}/actions`;
    let key = "";
    let forwarded: Promise<unknown> | undefined;
    let posts = 0;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      expect(route.request().postDataJSON().action).toBe("activate_hold");
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      key = route.request().headers()["idempotency-key"] ?? "";
      forwarded = route
        .fetch({
          url: `http://127.0.0.1:${(relay.address() as AddressInfo).port}${path}`,
        })
        .catch(() => null);
      await arrived;
      await route.fulfill({
        status: 409,
        json: {
          error: {
            code: "stale_version",
            message: "Fictional gateway response.",
          },
        },
      });
    });
    await page.getByRole("button", { name: "Stop shared activity" }).click();
    await expect(
      page.getByText(/The stop request could not be confirmed/),
    ).toBeVisible();
    expect(trueStatus).toBe(0);
    expect(posts).toBe(1);
    const before = await owner.request.get(`/api/cases/${caseId}/safety`);
    expect((await before.json()).data.state).toBe("private_check");
    release();
    await expect.poll(() => trueStatus).toBe(200);
    await forwarded;
    const receipt = await pool.query(
      "select actor_user_id,command_type,target_id from operation_receipts where fixture_namespace=$1 and id=$2 and idempotency_key=$3",
      [environment.DEMO_FIXTURE_NAMESPACE, operationId, key],
    );
    expect(receipt.rows).toEqual([
      {
        actor_user_id: actor,
        command_type: "safety_hold.activate",
        target_id: check.id,
      },
    ]);
    const partnerRead = await partner.request.get(
      `/api/cases/${caseId}/safety`,
    );
    expect(partnerRead.status()).toBe(200);
    expect((await partnerRead.json()).data.state).toBe("safety_hold");
    await expect(
      page.getByText(/The stop request could not be confirmed/),
    ).toBeVisible();
    expect(posts).toBe(1);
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
