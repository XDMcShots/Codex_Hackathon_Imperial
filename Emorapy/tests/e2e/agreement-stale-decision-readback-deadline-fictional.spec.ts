import { expect, test } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test(`[ACTIVE-081] rejected stale Agreement decision held readback deadline`, async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fictional fake environment required.");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL });
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const observer = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
      startSession(await observer.newPage(), "Maya"),
    ]);
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const identity = `agreement_stale_readback_${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await enableMention(maya, daniel, caseId, identity);
    const initial = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
    const generated = await maya.request.post(
      `/api/cases/${caseId}/frames/runs`,
      {
        headers: { "Idempotency-Key": `${identity}_frame` },
        data: {
          expectedRoomVersion: initial.roomVersion,
          expectedCharterVersion: initial.charter.version,
        },
      },
    );
    expect(generated.status()).toBe(200);
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
    const frame = room.sharedFrame;
    if (!frame) throw new Error("Expected fictional frame.");
    const proposalResponse = await maya.request.post(
      `/api/cases/${caseId}/agreements`,
      {
        headers: { "Idempotency-Key": `${identity}_proposal` },
        data: {
          expectedRoomVersion: room.roomVersion,
          expectedLatestAgreementVersion: 0,
          expectedPendingAgreementVersion: null,
          expectedActiveAgreementVersion: null,
          exactText: "Send a short update if plans change.",
          purpose: "Coordinate changes.",
          responsibilityKind: "both",
          responsibleUserId: null,
          responsibilities: ["Both share updates."],
          expectedAction: "Send an update.",
          trigger: "Plans change.",
          exceptions: [],
          fallback: "Return later.",
          reviewCondition: "Either asks to review.",
          unresolvedItems: [],
          sourceFrameId: frame.id,
          sourceFrameVersion: frame.version,
          sourceManifestHash: frame.manifestHash,
          aiRunId: null,
        },
      },
    );
    expect(proposalResponse.status()).toBe(200);
    const proposal = (await proposalResponse.json()).data as NonNullable<
      RoomReadModel["agreement"]
    >;
    if (!proposal.pending) throw new Error("Expected pending Agreement.");
    const version = proposal.pending.version;
    await page.addInitScript(() => {
      class OpenEventSource extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onerror = null;
        constructor() {
          super();
          window.setTimeout(() => {
            if (this.readyState !== 0) return;
            this.readyState = 1;
            this.onopen?.(new Event("open"));
          }, 0);
        }
        close() {
          this.readyState = 2;
        }
      }
      Object.defineProperty(window, "EventSource", {
        value: OpenEventSource,
      });
    });
    await page.goto(`/rooms/${room.roomId}`);
    const draft = "FICTIONAL_HUMAN_DRAFT_AGREEMENT_DEADLINE";
    await page.getByLabel("Message the room").fill(draft);
    const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
    const stored = () =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        draftKey,
      );
    await expect.poll(stored).toBe(draft);
    await openDetailsPath(page, "Agreement", "Working accord");
    const path = `/api/cases/${caseId}/agreements/${proposal.id}/versions/${version}/decisions`;
    const roomPath = `/api/rooms/${room.roomId}`;
    const accept = page.getByRole("button", {
      name: `Accept exact v${version}`,
    });
    await expect(accept).toBeVisible();
    const before = (
      await (await daniel.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
    const partnerPage = daniel.pages()[0];
    if (!partnerPage) throw new Error("Expected Daniel's session page.");
    await partnerPage.goto(`/rooms/${room.roomId}`);
    await partnerPage
      .getByLabel("Message the room")
      .fill("Fictional human update from Daniel.");
    const sent = partnerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `${roomPath}/messages`,
    );
    await partnerPage.getByRole("button", { name: "Send message" }).click();
    expect((await sent).status()).toBe(200);
    const current = (
      await (await observer.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as RoomReadModel;
    expect(current.roomVersion).toBeGreaterThan(before.roomVersion);
    await page.clock.install();
    let posts = 0,
      readbacks = 0,
      status = 0,
      code = "",
      actorHeader = "",
      key = "",
      requestedVersion = -1;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === path
      )
        posts++;
    });
    await page.route(`**${path}`, async (route) => {
      actorHeader =
        route.request().headers()["x-emorapy-expected-principal"] ?? "";
      key = route.request().headers()["idempotency-key"] ?? "";
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        decision: "accept",
        expectedAgreementVersion: version,
      });
      requestedVersion = body.expectedRoomVersion;
      const response = await route.fetch();
      const payload = await response.json();
      status = response.status();
      code = payload.error?.code;
      await route.fulfill({ response, json: payload });
    });
    await page.route(`**${roomPath}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      readbacks++;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await held;
      await route.fulfill({ response }).catch(() => undefined);
    });
    await accept.click();
    await expect.poll(() => readbacks).toBe(1);
    expect(status).toBe(409);
    expect(code).toBe("stale_version");
    expect(actorHeader).toBe(actor);
    expect(key).toBeTruthy();
    expect(requestedVersion).toBe(before.roomVersion);
    const receipts = await db.query(
      `select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='agreement.decide' and idempotency_key=$3`,
      [env.DEMO_FIXTURE_NAMESPACE, actor, key],
    );
    expect(receipts.rows).toEqual([]);
    const decisions = await db.query(
      `select d.participant_user_id, r.id as receipt_id from agreement_decisions d join operation_receipts r on r.id=d.operation_id where d.fixture_namespace=$1 and d.agreement_id=$2 and d.superseded_at is null`,
      [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
    );
    expect(decisions.rows).toEqual([]);
    await page.clock.fastForward(10_001);
    await expect(
      page.getByText(/agreement action was not saved/i),
    ).toBeVisible();
    await expect(
      page.getByText(/current agreement state could not be verified/i),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Reload Room" })).toBeVisible();
    await expect(page.getByText(/may have been saved/i)).toHaveCount(0);
    await expect(accept).toHaveCount(0);
    await expect(page.getByLabel("Message the room")).toHaveValue(draft);
    await expect(page.getByLabel("Message the room")).toBeEnabled();
    await expect.poll(stored).toBe(draft);
    await page.clock.fastForward(60_000);
    expect(posts).toBe(1);
    expect(readbacks).toBe(1);
    release();
    await page.clock.runFor(100);
    await expect(
      page.getByText(/agreement action was not saved/i),
    ).toBeVisible();
    expect(posts).toBe(1);
  } finally {
    release();
    await Promise.all([
      maya.close(),
      daniel.close(),
      observer.close(),
      db.end(),
    ]);
  }
});
