import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test("[ACTIVE-067] 500 before admission holds this source until a non-dispatching check", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional fake required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let release = () => {};
  let accept = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const arrived = new Promise<void>((resolve) => {
    accept = resolve;
  });
  let forwarded = false;
  let originalStatus = 0;
  let originalError = "";
  let originalReceipt: {
    operationId: string;
    commandType: string;
    targetId: string;
    idempotencyStatus: string;
    resultingVersion: number;
  } | null = null;
  let queuedBody = "";
  let queuedKey = "";
  const relayServer = createServer(async (req, res) => {
    try {
      if (req.method !== "POST")
        throw new Error("Expected Direct Mention POST");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      queuedBody = body.toString("utf8");
      queuedKey = String(req.headers["idempotency-key"] ?? "");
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
      accept();
      await gate;
      forwarded = true;
      const response = await fetch(new URL(req.url ?? "/", baseURL), {
        method: "POST",
        headers,
        body,
      });
      originalStatus = response.status;
      const result = await response.json();
      originalError = result.error?.code ?? "";
      originalReceipt = result.receipt ?? null;
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
    } catch (error) {
      console.error("MENTION_RELAY_ERROR", error);
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    relayServer.once("error", reject);
    relayServer.listen(0, "127.0.0.1", resolve);
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `mention_gateway_500_${Date.now()}`,
    );
    const roomId = await enableMention(
      maya,
      daniel,
      caseId,
      `mention_gateway_500_${Date.now()}`,
    );
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          queueMicrotask(() => {
            if (this.readyState !== 2) {
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            }
          });
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    const requests: Array<{ key: string; actor: string; body: string }> = [];
    let relay: Promise<unknown> | undefined;
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const headers = route.request().headers();
      requests.push({
        key: headers["idempotency-key"] ?? "",
        actor: headers["x-emorapy-expected-principal"] ?? "",
        body: route.request().postData() ?? "",
      });
      if (requests.length === 1) {
        relay = route
          .fetch({
            url: `http://127.0.0.1:${(relayServer.address() as AddressInfo).port}/api/cases/${caseId}/interventions`,
          })
          .catch(() => null);
        await arrived;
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
      return route.fulfill({
        status: 500,
        json: { error: { code: "unexpected_extra_request" } },
      });
    });
    const message = "@Emorapy, consider this fictional pending request.";
    await page.getByLabel("Message the room").fill(message);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => requests.length).toBe(1);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    expect(forwarded).toBe(false);
    expect(queuedKey).toBe(requests[0]?.key);
    expect(queuedBody).toBe(requests[0]?.body);
    expect(requests[0]?.actor).toBe(actor);
    const old = JSON.parse(queuedBody) as { directMentionMessageId: string };
    const initial = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    expect(
      initial.messages.find((item) => item.id === old.directMentionMessageId),
    ).toMatchObject({ facilitatorRequestStatus: "not_started" });
    const draft =
      "Fictional unsent human draft during the unconfirmed request.";
    await page.getByLabel("Message the room").fill(draft);
    const status = page.getByRole("button", {
      name: "Check AI response",
      exact: true,
    });
    await expect(status).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await status.click();
    await expect(
      page.getByText("Current AI response status checked."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    expect(requests).toHaveLength(1);
    expect(forwarded).toBe(false);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    // Explicit test relay: deliver original A once; this is not a product retry.
    release();
    await expect.poll(() => originalStatus).not.toBe(0);
    await relay;
    expect(originalStatus).toBe(200);
    expect(originalError).toBe("");
    const interventions = await db.query<{
      id: string;
      status: string;
      actor_user_id: string;
      claim_runtime: string | null;
    }>(
      `select id,status,actor_user_id,direct_mention_claim_runtime as claim_runtime from ai_interventions where fixture_namespace=$1 and case_id=$2 and direct_mention_message_id=$3`,
      [env.DEMO_FIXTURE_NAMESPACE, caseId, old.directMentionMessageId],
    );
    const attempts = await db.query<{
      provider: string;
      attempt_number: number;
      result_class: string;
    }>(
      `select e.provider,e.attempt_number,e.result_class from model_execution_receipts e join ai_interventions i on i.id=e.operation_id and i.fixture_namespace=e.fixture_namespace where i.fixture_namespace=$1 and i.case_id=$2 and i.direct_mention_message_id=$3 and e.attempt_number is not null`,
      [env.DEMO_FIXTURE_NAMESPACE, caseId, old.directMentionMessageId],
    );
    expect(interventions.rows).toHaveLength(1);
    expect(attempts.rows).toHaveLength(1);
    expect(interventions.rows[0]).toMatchObject({
      actor_user_id: actor,
      status: "displayed",
      claim_runtime: "local_fake_p1_v1",
    });
    expect(originalReceipt).toMatchObject({
      operationId: interventions.rows[0]?.id,
      commandType: "shared_intervention.request",
      targetId: caseId,
      idempotencyStatus: "created",
    });
    expect(attempts.rows[0]).toMatchObject({ provider: "fake" });
    const after = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    expect(
      after.messages.find((item) => item.id === old.directMentionMessageId),
    ).toMatchObject({
      facilitatorRequestStatus: "published",
      facilitatorRequestRecoverable: false,
    });
    expect(requests).toHaveLength(1);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    console.log(
      JSON.stringify({
        firstForwardedByTestRelay: forwarded,
        browserPosts: requests.length,
        originalStatus,
        originalError,
        interventionCount: interventions.rowCount,
        interventionStatus: interventions.rows[0]?.status,
        claimRuntime: interventions.rows[0]?.claim_runtime,
        attempts: attempts.rows,
      }),
    );
  } finally {
    release();
    await Promise.all([
      maya.close(),
      daniel.close(),
      db.end(),
      new Promise<void>((resolve) => relayServer.close(() => resolve())),
    ]);
  }
});
