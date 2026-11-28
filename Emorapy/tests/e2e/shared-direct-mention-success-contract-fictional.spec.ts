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

test("[ACTIVE-067] fictional p1 created and replay route contract for both actors", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(75_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional profile required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    expect(mayaId).not.toBe(danielId);
    const identity = `success067_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    for (const [actor, actorId, partner, partnerId, label] of [
      [maya, mayaId, daniel, danielId, "maya"],
      [daniel, danielId, maya, mayaId, "daniel"],
    ] as const) {
      const current = (
        await (await partner.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      const priorId = randomUUID();
      const priorResponse = await partner.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `contract-prior-${label}`,
            "X-Emorapy-Expected-Principal": partnerId,
          },
          data: {
            text: `Fictional prior human ${label}`,
            clientMessageId: priorId,
            expectedRoomVersion: current.roomVersion,
            facilitatorRequested: false,
            requestKind: null,
          },
        },
      );
      expect(priorResponse.status()).toBe(200);
      const afterPrior = (await priorResponse.json()).data as RoomReadModel;
      const sourceId = randomUUID();
      const sentResponse = await actor.request.post(
        `/api/rooms/${roomId}/messages`,
        {
          headers: {
            "Idempotency-Key": `contract-source-${label}`,
            "X-Emorapy-Expected-Principal": actorId,
          },
          data: {
            text: `@Emorapy, fictional explicit request ${label}.`,
            clientMessageId: sourceId,
            expectedRoomVersion: afterPrior.roomVersion,
            facilitatorRequested: true,
            requestKind: "direct_conversation",
          },
        },
      );
      expect(sentResponse.status()).toBe(200);
      const sent = (await sentResponse.json()).data as RoomReadModel;
      const source = sent.messages.find((item) => item.id === sourceId);
      const prior = sent.messages.find((item) => item.id === priorId);
      expect(source).toMatchObject({
        authorType: "human",
        authorUserId: actorId,
        facilitatorRequestStatus: "not_started",
      });
      expect(prior).toMatchObject({
        authorType: "human",
        authorUserId: partnerId,
      });
      if (!source || !prior) throw new Error("Expected both fictional sources");
      const body = {
        directMentionMessageId: sourceId,
        expectedRoomVersion: sent.roomVersion,
        expectedCharterVersion: sent.charter.version,
      };
      const key = `contract-operation-${label}`;
      const requestHeaders = {
        "Idempotency-Key": key,
        "X-Emorapy-Expected-Principal": actorId,
      };
      const response = await actor.request.post(
        `/api/cases/${caseId}/interventions`,
        { headers: requestHeaders, data: body },
      );
      expect(response.status()).toBe(200);
      const created = await response.json();
      expect(created.receipt).toMatchObject({
        commandType: "shared_intervention.request",
        targetId: caseId,
        resultingVersion: created.data.roomVersion,
        idempotencyStatus: "created",
      });
      expect(created.data.message).toMatchObject({
        authorType: "shared_facilitator",
        messageType: "facilitator_intervention",
        status: "saved",
        intervention: {
          id: created.receipt.operationId,
          triggerId: "explicit_mention",
          charterRuleId: "direct_mention_v1",
          timing: "direct_request",
        },
      });
      expect(created.data.message.intervention.sources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceId: `message:${sourceId}:v${source.version}`,
            sourceVersion: source.version,
            sourceUserId: actorId,
            authority: "shared_human_message",
          }),
          expect.objectContaining({
            sourceId: `message:${priorId}:v${prior.version}`,
            sourceVersion: prior.version,
            sourceUserId: partnerId,
            authority: "shared_human_message",
          }),
        ]),
      );
      const replayResponse = await actor.request.post(
        `/api/cases/${caseId}/interventions`,
        { headers: requestHeaders, data: body },
      );
      expect(replayResponse.status()).toBe(200);
      const replay = await replayResponse.json();
      expect(replay.receipt).toEqual({
        ...created.receipt,
        idempotencyStatus: "replayed",
      });
      expect(replay.data).toEqual(created.data);
      const forbidden = await partner.request.post(
        `/api/cases/${caseId}/interventions`,
        {
          headers: {
            "Idempotency-Key": `contract-other-${label}`,
            "X-Emorapy-Expected-Principal": partnerId,
          },
          data: body,
        },
      );
      expect(forbidden.status()).toBe(403);
      const actual = await db.query<{
        provider: string;
        prompt_version: string;
        result_class: string;
      }>(
        "select provider,prompt_version,result_class from model_execution_receipts where fixture_namespace=$1 and operation_id=$2 and attempt_number is not null",
        [env.DEMO_FIXTURE_NAMESPACE, created.receipt.operationId],
      );
      expect(actual.rows).toEqual([
        { provider: "fake", prompt_version: "p1", result_class: "completed" },
      ]);
      const ownerView = (
        await (await actor.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      const partnerView = (
        await (await partner.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      for (const view of [ownerView, partnerView]) {
        expect(
          view.messages.find((item) => item.id === sourceId),
        ).toMatchObject({
          facilitatorRequestStatus: "published",
          facilitatorRequestRecoverable: false,
        });
        expect(
          view.messages.find((item) => item.id === created.data.message.id),
        ).toMatchObject({ intervention: { id: created.receipt.operationId } });
      }
      console.log(
        JSON.stringify({
          actor: label,
          created: created.receipt.idempotencyStatus,
          replay: replay.receipt.idempotencyStatus,
          sourceAndPriorBound: true,
          otherActorStatus: forbidden.status(),
          fakeModelReceipts: actual.rows.length,
          bothRoomViews: true,
        }),
      );
    }
  } finally {
    await maya.close();
    await daniel.close();
    await db.end();
  }
});
