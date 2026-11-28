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

for (const scenario of ["committed", "unforwarded"] as const) {
  test(`[ACTIVE-081] fictional Agreement decision ${scenario} deadline`, async ({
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
      const identity = `agreement_deadline_${scenario}_${Date.now()}`;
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
      const accept = page.getByRole("button", {
        name: `Accept exact v${version}`,
      });
      await expect(accept).toBeVisible();
      await page.clock.install();
      let posts = 0,
        actorHeader = "",
        key = "",
        operationId = "",
        actualStatus = 0;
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
        expect(route.request().postDataJSON()).toMatchObject({
          decision: "accept",
        });
        if (scenario === "unforwarded") {
          await held;
          await route.abort().catch(() => undefined);
          return;
        }
        const response = await route.fetch();
        const payload = await response.json();
        actualStatus = response.status();
        expect(actualStatus).toBe(200);
        expect(payload.receipt).toMatchObject({
          commandType: "agreement.decide",
          targetId: proposal.id,
          resultingVersion: version,
          idempotencyStatus: "created",
        });
        operationId = payload.receipt.operationId;
        await held;
        await route.fulfill({ response, json: payload }).catch(() => undefined);
      });
      await accept.click();
      await expect.poll(() => posts).toBe(1);
      if (scenario === "committed")
        await expect.poll(() => operationId).not.toBe("");
      expect(actorHeader).toBe(actor);
      expect(key).toBeTruthy();
      const observed = await observer.request.get(`/api/cases/${caseId}/room`);
      expect(observed.status()).toBe(200);
      const actual = (await observed.json()).data as RoomReadModel;
      const decisions = await db.query(
        `select d.participant_user_id, r.actor_user_id, d.decision::text, r.id as receipt_id, r.target_id, r.resulting_version::int as resulting_version from agreement_decisions d join operation_receipts r on r.id = d.operation_id where d.fixture_namespace = $1 and d.agreement_id = $2 and d.superseded_at is null`,
        [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
      );
      if (scenario === "committed") {
        expect(actualStatus).toBe(200);
        expect(actual.agreement?.pending?.actorDecision).toBe("accept");
        expect(decisions.rows).toEqual([
          {
            participant_user_id: actor,
            actor_user_id: actor,
            decision: "accept",
            receipt_id: operationId,
            target_id: proposal.id,
            resulting_version: version,
          },
        ]);
      } else {
        expect(actual.agreement?.pending?.actorDecision).toBeNull();
        expect(decisions.rows).toEqual([]);
      }
      await page.clock.fastForward(10_001);
      await expect(
        page
          .getByText(/may have been saved|(?:could not be|not) confirmed/i)
          .first(),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload Room" }),
      ).toBeVisible();
      await expect(accept).toHaveCount(0);
      await expect(page.getByLabel("Message the room")).toHaveValue(draft);
      await expect(page.getByLabel("Message the room")).toBeEnabled();
      await expect.poll(stored).toBe(draft);
      await page.clock.fastForward(60_000);
      expect(posts).toBe(1);
      if (scenario === "committed") {
        release();
        await page.clock.runFor(100);
        await expect(
          page
            .getByText(/may have been saved|(?:could not be|not) confirmed/i)
            .first(),
        ).toBeVisible();
        expect(posts).toBe(1);
      }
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
}
