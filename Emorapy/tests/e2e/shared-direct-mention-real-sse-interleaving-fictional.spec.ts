import { randomUUID } from "node:crypto";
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

type Observation = {
  eventType: string;
  caseVersion: number;
  messageId: string;
  authorType: string;
};
type Receipt = {
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: string;
};
type Result = {
  data: {
    roomVersion: number;
    message: {
      id: string;
      text: string;
      intervention: {
        id: string;
        sources: Array<{
          sourceId: string;
          sourceVersion: number;
          sourceUserId: string | null;
          authority: string;
          text: string;
        }>;
      };
    };
  };
  receipt: Receipt;
};

test("[ACTIVE-067] real Room SSE before held genuine Direct Mention 200", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(75_000);
  const scenario = process.env.ACTIVE067_SSE_SCENARIO;
  if (
    (scenario !== "event" && scenario !== "head") ||
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional fake required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  const owner = await browser.newContext({ baseURL });
  const partner = await browser.newContext({ baseURL });
  const page = await owner.newPage();
  const diagnostics: Array<Record<string, unknown>> = [];
  page.on("pageerror", (error) => {
    diagnostics.push({ phase: "pageerror", name: error.name, at: Date.now() });
  });
  page.on("console", (message) => {
    if (message.type() === "error")
      diagnostics.push({ phase: "console_error", at: Date.now() });
  });
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    const kind = path.endsWith("/shared-memory")
      ? "memory"
      : path.endsWith("/interventions")
        ? "intervention"
        : null;
    if (kind)
      diagnostics.push({
        phase: "request",
        kind,
        method: request.method(),
        at: Date.now(),
      });
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    const kind = path.endsWith("/shared-memory")
      ? "memory"
      : path.endsWith("/interventions")
        ? "intervention"
        : null;
    if (kind)
      diagnostics.push({
        phase: "response",
        kind,
        status: response.status(),
        at: Date.now(),
      });
  });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: {
    posts: number;
    actor: string;
    key: string;
    body: string;
    result: Result | null;
    responseHeldAt: number;
    releasedAt: number;
  } = {
    posts: 0,
    actor: "",
    key: "",
    body: "",
    result: null,
    responseHeldAt: 0,
    releasedAt: 0,
  };
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await partner.newPage(), "Daniel"),
    ]);
    const ownerId = (await (await owner.request.get("/api/me")).json()).data
      .id as string;
    const partnerId = (await (await partner.request.get("/api/me")).json()).data
      .id as string;
    expect(ownerId).not.toBe(partnerId);
    const identity = `real_sse_067_${scenario}_${Date.now()}`;
    const { caseId } = await createActiveRoom(owner, partner, identity);
    const roomId = await enableMention(owner, partner, caseId, identity);
    const before = (
      await (await owner.request.get(`/api/rooms/${roomId}`)).json()
    ).data as RoomReadModel;
    const sourceId = randomUUID();
    const sourceText = "@Emorapy, consider this fictional stream request.";
    const sent = await owner.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `real-sse-source-${scenario}`,
        "X-Emorapy-Expected-Principal": ownerId,
      },
      data: {
        text: sourceText,
        clientMessageId: sourceId,
        expectedRoomVersion: before.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
      },
    });
    expect(sent.status()).toBe(200);
    const sourceRoom = (await sent.json()).data as RoomReadModel;
    const source = sourceRoom.messages.find((item) => item.id === sourceId);
    expect(source).toMatchObject({
      authorType: "human",
      facilitatorRequestStatus: "not_started",
      authorUserId: ownerId,
    });
    if (!source) throw new Error("missing fictional source");
    // Observe native EventSource without replacing it or modifying its events.
    await page.addInitScript({
      content: `(() => { const add=EventSource.prototype.addEventListener; const watched=new WeakSet(); window.__realRoomEvents=[]; EventSource.prototype.addEventListener=function(type, listener, options){ if(type==='room.message_committed' && !watched.has(this)){ watched.add(this); add.call(this,type,(event)=>{const value=JSON.parse(event.data);window.__realRoomEvents.push({eventType:value.eventType,caseVersion:value.caseVersion,messageId:value.payload.message.id,authorType:value.payload.message.authorType});}); } return add.call(this,type,listener,options); }; })();`,
    });
    await page.goto(`/rooms/${roomId}`);
    await expect(
      page.locator('[role="status"][data-state="live"]'),
    ).toHaveCount(1, {
      timeout: 10_000,
    });
    const resume = page.getByRole("button", { name: "Resume AI response" });
    await expect(resume).toBeVisible({ timeout: 10_000 });
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      seen.posts++;
      const request = route.request();
      seen.actor = request.headers()["x-emorapy-expected-principal"] ?? "";
      seen.key = request.headers()["idempotency-key"] ?? "";
      seen.body = request.postData() ?? "";
      const response = await route.fetch();
      diagnostics.push({
        phase: "relay_response",
        status: response.status(),
        at: Date.now(),
      });
      expect(response.status()).toBe(200);
      seen.result = (await response.json()) as Result;
      seen.responseHeldAt = Date.now();
      await gate;
      return route.fulfill({ response, json: seen.result });
    });
    // A completed panel read is an observable proxy for an accepted Memory
    // snapshot; the test does not manufacture or bypass the authority state.
    const panel = page.locator('[data-testid="shared-memory-panel"]');
    try {
      await expect
        .poll(
          async () => {
            const summary = await panel
              .locator("summary")
              .first()
              .textContent();
            return Boolean(
              summary &&
              !summary.includes("Checking shared memory") &&
              !summary.includes("unavailable"),
            );
          },
          { timeout: 5_000 },
        )
        .toBe(true);
      diagnostics.push({ phase: "memory_panel_ready", at: Date.now() });
    } catch {
      diagnostics.push({ phase: "memory_panel_not_ready", at: Date.now() });
    }
    diagnostics.push({
      phase: "resume_click",
      enabled: await resume.isEnabled(),
      at: Date.now(),
    });
    await resume.click();
    await expect.poll(() => seen.result, { timeout: 7_000 }).not.toBeNull();
    const result = seen.result;
    if (!result) throw new Error("missing committed result");
    expect(seen.posts).toBe(1);
    expect(seen.actor).toBe(ownerId);
    expect(seen.key).toMatch(/^shared_intervention_/);
    expect(JSON.parse(seen.body)).toMatchObject({
      directMentionMessageId: sourceId,
    });
    expect(result.receipt).toMatchObject({
      commandType: "shared_intervention.request",
      targetId: caseId,
      operationId: result.data.message.intervention.id,
      resultingVersion: result.data.roomVersion,
      idempotencyStatus: "created",
    });
    expect(result.data.message.intervention.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: `message:${sourceId}:v${source.version}`,
          sourceVersion: source.version,
          sourceUserId: ownerId,
          authority: "shared_human_message",
          text: sourceText,
        }),
      ]),
    );
    const events = () =>
      page.evaluate(
        () =>
          (window as unknown as { __realRoomEvents: Observation[] })
            .__realRoomEvents,
      );
    await expect
      .poll(
        async () =>
          (await events()).some(
            (event) =>
              event.messageId === result.data.message.id &&
              event.authorType === "shared_facilitator",
          ),
        { timeout: 5_000 },
      )
      .toBe(true);
    await expect(
      page.getByText(result.data.message.text, { exact: true }),
    ).toBeVisible({ timeout: 5_000 });
    const receivedReply = (await events()).find(
      (event) => event.messageId === result.data.message.id,
    );
    expect(receivedReply).toMatchObject({
      eventType: "room.message_committed",
      caseVersion: result.data.roomVersion,
    });
    const draft = "Fictional unsent human B";
    await page.getByLabel("Message the room").fill(draft);
    let partnerMessageId: string | null = null;
    if (scenario === "head") {
      const partnerRoom = (
        await (await partner.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(partnerRoom.roomVersion).toBeGreaterThanOrEqual(
        result.data.roomVersion,
      );
      partnerMessageId = randomUUID();
      const next = await partner.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": "real-sse-partner-head",
          "X-Emorapy-Expected-Principal": partnerId,
        },
        data: {
          text: "Fictional later human message",
          clientMessageId: partnerMessageId,
          expectedRoomVersion: partnerRoom.roomVersion,
          facilitatorRequested: false,
          requestKind: null,
        },
      });
      expect(next.status()).toBe(200);
      const after = (await next.json()).data as RoomReadModel;
      expect(after.roomVersion).toBeGreaterThan(result.data.roomVersion);
      await expect
        .poll(
          async () =>
            (await events()).some(
              (event) =>
                event.messageId === partnerMessageId &&
                event.authorType === "human",
            ),
          { timeout: 5_000 },
        )
        .toBe(true);
      await expect(
        page.getByText("Fictional later human message", { exact: true }),
      ).toBeVisible({ timeout: 5_000 });
      const partnerEvent = (await events()).find(
        (event) => event.messageId === partnerMessageId,
      );
      expect(partnerEvent?.caseVersion).toBe(after.roomVersion);
      expect(
        (await events()).findIndex(
          (event) => event.messageId === partnerMessageId,
        ),
      ).toBeGreaterThan(
        (await events()).findIndex(
          (event) => event.messageId === result.data.message.id,
        ),
      );
    }
    expect(Date.now() - seen.responseHeldAt).toBeLessThan(8_000);
    seen.releasedAt = Date.now();
    release();
    await expect(page.getByText("Emorapy replied in the Room.")).toBeVisible({
      timeout: 5_000,
    });
    await expect(
      page.getByText(result.data.message.text, { exact: true }),
    ).toHaveCount(1);
    if (partnerMessageId)
      await expect(
        page.getByText("Fictional later human message", { exact: true }),
      ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(seen.posts).toBe(1);
    const model = await db.query<{ provider: string; result_class: string }>(
      "select provider,result_class from model_execution_receipts where fixture_namespace=$1 and operation_id=$2 and attempt_number is not null",
      [env.DEMO_FIXTURE_NAMESPACE, result.receipt.operationId],
    );
    expect(model.rows).toEqual([
      { provider: "fake", result_class: "completed" },
    ]);
    for (const context of [owner, partner]) {
      const current = (
        await (await context.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      expect(
        current.messages.find((item) => item.id === sourceId),
      ).toMatchObject({
        facilitatorRequestStatus: "published",
        facilitatorRequestRecoverable: false,
      });
      expect(
        current.messages.find((item) => item.id === result.data.message.id),
      ).toMatchObject({
        text: result.data.message.text,
        intervention: { id: result.receipt.operationId },
      });
      if (partnerMessageId)
        expect(
          current.messages.find((item) => item.id === partnerMessageId),
        ).toMatchObject({ authorType: "human", authorUserId: partnerId });
    }
    console.log(
      JSON.stringify({
        scenario,
        sequence:
          scenario === "head"
            ? [
                "server_200_held",
                "real_reply_event",
                "real_partner_event",
                "server_200_released",
              ]
            : ["server_200_held", "real_reply_event", "server_200_released"],
        responseHoldMs: seen.releasedAt - seen.responseHeldAt,
        sourceBound: true,
        browserPosts: seen.posts,
        fakeModelReceipts: model.rowCount,
        bothRoomViews: true,
        draftPreserved: true,
      }),
    );
  } finally {
    const observedEvents = await page
      .evaluate(() =>
        (
          (window as unknown as { __realRoomEvents?: Observation[] })
            .__realRoomEvents ?? []
        ).map(({ eventType, authorType }) => ({ eventType, authorType })),
      )
      .catch(() => []);
    console.log(
      JSON.stringify({
        event: "diagnostics",
        postsMatched: seen.posts,
        diagnostics,
        observedEvents,
      }),
    );
    release();
    await owner.close();
    await partner.close();
    await db.end();
  }
});
