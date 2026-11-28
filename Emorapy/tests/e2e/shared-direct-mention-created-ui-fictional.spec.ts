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

test("[ACTIVE-067] real fake Direct Mention created through Room UI", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(75_000);
  if (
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
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: {
    posts: number;
    key: string;
    actor: string;
    sourceId: string;
    result: unknown;
  } = { posts: 0, key: "", actor: "", sourceId: "", result: null };
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await partner.newPage(), "Daniel"),
    ]);
    const actor = (await (await owner.request.get("/api/me")).json()).data
      .id as string;
    const partnerId = (await (await partner.request.get("/api/me")).json()).data
      .id as string;
    expect(actor).not.toBe(partnerId);
    const identity = `direct067created_${Date.now()}`;
    const { caseId } = await createActiveRoom(owner, partner, identity);
    const roomId = await enableMention(owner, partner, caseId, identity);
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
    await page.route(`**/api/cases/${caseId}/interventions`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      seen.posts++;
      const request = route.request();
      seen.key = request.headers()["idempotency-key"] ?? "";
      seen.actor = request.headers()["x-emorapy-expected-principal"] ?? "";
      const body = JSON.parse(request.postData() ?? "{}");
      seen.sourceId = body.directMentionMessageId;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      seen.result = await response.json();
      await gate;
      return route.fulfill({ response, json: seen.result });
    });
    const sourceText = "@Emorapy, consider this fictional requested reply.";
    await page.getByLabel("Message the room").fill(sourceText);
    await page.getByRole("button", { name: "@ Emorapy" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => seen.result, { timeout: 15_000 }).not.toBeNull();
    const result = seen.result as {
      data: {
        roomVersion: number;
        message: {
          id: string;
          text: string;
          intervention: {
            id: string;
            triggerId: string;
            charterRuleId: string;
            timing: string;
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
      receipt: {
        operationId: string;
        commandType: string;
        targetId: string;
        resultingVersion: number;
        idempotencyStatus: string;
      };
    };
    expect(seen.posts).toBe(1);
    expect(seen.actor).toBe(actor);
    expect(seen.key).toMatch(/^shared_intervention_/);
    expect(result.receipt).toMatchObject({
      operationId: result.data.message.intervention.id,
      commandType: "shared_intervention.request",
      targetId: caseId,
      resultingVersion: result.data.roomVersion,
      idempotencyStatus: "created",
    });
    expect(result.data.message.intervention).toMatchObject({
      triggerId: "explicit_mention",
      charterRuleId: "direct_mention_v1",
      timing: "direct_request",
    });
    expect(result.data.message.intervention.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: `message:${seen.sourceId}:v1`,
          sourceVersion: 1,
          sourceUserId: actor,
          authority: "shared_human_message",
          text: sourceText,
        }),
      ]),
    );
    const draft = "Fictional unsent human B";
    await page.getByLabel("Message the room").fill(draft);
    release();
    await expect(page.getByText("Emorapy replied in the Room.")).toBeVisible();
    await expect(
      page.getByText(result.data.message.text, { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    expect(seen.posts).toBe(1);
    const row = await db.query<{
      id: string;
      status: string;
      direct_mention_claim_runtime: string;
    }>(
      "select id,status,direct_mention_claim_runtime from ai_interventions where fixture_namespace=$1 and case_id=$2 and direct_mention_message_id=$3",
      [env.DEMO_FIXTURE_NAMESPACE, caseId, seen.sourceId],
    );
    expect(row.rows).toEqual([
      {
        id: result.receipt.operationId,
        status: "displayed",
        direct_mention_claim_runtime: "local_fake_p1_v1",
      },
    ]);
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
        current.messages.find((message) => message.id === seen.sourceId),
      ).toMatchObject({
        facilitatorRequestStatus: "published",
        facilitatorRequestRecoverable: false,
      });
      expect(
        current.messages.find(
          (message) => message.id === result.data.message.id,
        ),
      ).toMatchObject({
        text: result.data.message.text,
        intervention: { id: result.receipt.operationId },
      });
    }
    console.log(
      JSON.stringify({
        browserPosts: seen.posts,
        created: true,
        sourceBound: true,
        displayedClaim: row.rowCount,
        completedFakeModel: model.rowCount,
        bothRoomViews: true,
        unsentDraftPreserved: true,
      }),
    );
  } finally {
    release();
    await owner.close();
    await partner.close();
    await db.end();
  }
});
