import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { RoomReadModel } from "@/shared/contracts/room";
import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

for (const switched of [false, true]) {
  test(`Agreement existing consent: ${switched ? "switched" : "same"} principal`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL || process.env.MODEL_PROVIDER !== "fake")
      throw new Error("A fictional fake environment is required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const mounted = await browser.newContext({ baseURL });
    const page = await mounted.newPage();
    try {
      await Promise.all([
        startSession(await maya.newPage(), "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(page, switched ? "Maya" : "Daniel"),
      ]);
      const identity = `agreement_principal_${switched}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      let room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const charterResponse = await maya.request.post(
        `/api/cases/${caseId}/charters`,
        {
          headers: { "Idempotency-Key": `${identity}_charter` },
          data: {
            mode: "mention",
            triggerIds: [],
            expectedRoomVersion: room.roomVersion,
            expectedEffectiveCharterVersion: room.charter.version,
            expectedPendingCharterVersion: null,
          },
        },
      );
      expect(charterResponse.status()).toBe(200);
      const charter = (await charterResponse.json()).data;
      const approval = await daniel.request.post(
        `/api/cases/${caseId}/charters/${charter.pendingCharter.version}/decisions`,
        {
          headers: { "Idempotency-Key": `${identity}_approval` },
          data: {
            decision: "approve",
            expectedRoomVersion: charter.roomVersion,
            expectedEffectiveCharterVersion: charter.charter.version,
            expectedPendingCharterVersion: charter.pendingCharter.version,
          },
        },
      );
      expect(approval.status()).toBe(200);
      const approved = (await approval.json()).data;
      const frameResponse = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: approved.roomVersion,
            expectedCharterVersion: approved.charter.version,
          },
        },
      );
      expect(frameResponse.status()).toBe(200);
      room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const frame = room.sharedFrame;
      if (!frame) throw new Error("Expected current shared frame");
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
      if (!proposal.pending) throw new Error("Expected pending proposal");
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
      await openDetailsPath(page, "Agreement", "Working accord");
      const accept = page.getByRole("button", {
        name: `Accept exact v${proposal.pending.version}`,
      });
      await expect(accept).toBeVisible();
      const freshRoom = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const decisionPath = `/api/cases/${caseId}/agreements/${proposal.id}/versions/${proposal.pending.version}/decisions`;
      const mayaDecision = await maya.request.post(decisionPath, {
        headers: { "Idempotency-Key": `${identity}_maya_accept` },
        data: {
          decision: "accept",
          expectedRoomVersion: freshRoom.roomVersion,
          expectedAgreementVersion: proposal.pending.version,
        },
      });
      expect(mayaDecision.status()).toBe(200);
      expect((await mayaDecision.json()).data.pending.actorDecision).toBe(
        "accept",
      );
      await expect(accept).toBeVisible();
      let identityChecks = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/me") identityChecks++;
      });
      await page.evaluate(() => {
        const s = window as unknown as { signals: string[] };
        s.signals = [];
        for (const n of ["focus", "pageshow", "popstate"])
          window.addEventListener(n, () => s.signals.push(n));
        document.addEventListener("visibilitychange", () =>
          s.signals.push("visibilitychange"),
        );
      });
      if (switched) {
        const result = await mounted.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(result.status()).toBe(200);
        expect(
          (await (await mounted.request.get("/api/me")).json()).data.id,
        ).toBe(danielId);
      }
      const responsePromise = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === decisionPath,
      );
      await accept.click();
      const response = await responsePromise;
      const rows = await pool.query<{
        participant_user_id: string;
        actor_user_id: string;
        decision: string;
      }>(
        `select d.participant_user_id, r.actor_user_id, d.decision::text from agreement_decisions d join operation_receipts r on r.id = d.operation_id where d.fixture_namespace = $1 and d.agreement_id = $2 and d.superseded_at is null order by d.participant_user_id`,
        [database.DEMO_FIXTURE_NAMESPACE, proposal.id],
      );
      const afterResponse = await maya.request.get(`/api/cases/${caseId}/room`);
      expect(afterResponse.status()).toBe(200);
      const after = (await afterResponse.json()).data as RoomReadModel;
      console.log(
        JSON.stringify({
          switched,
          responseStatus: response.status(),
          expectedPrincipal:
            response.request().headers()["x-emorapy-expected-principal"] ??
            null,
          mayaId,
          danielId,
          rows: rows.rows,
          pendingVersion: after.agreement?.pending?.version ?? null,
          activeVersion: after.agreement?.active?.version ?? null,
          identityChecks,
          signals: await page.evaluate(
            () => (window as unknown as { signals: string[] }).signals,
          ),
        }),
      );
      expect.soft(identityChecks).toBe(0);
      expect
        .soft(
          await page.evaluate(
            () => (window as unknown as { signals: string[] }).signals,
          ),
        )
        .toEqual([]);
      if (switched) {
        expect.soft(response.status()).toBe(401);
        expect
          .soft(response.request().headers()["x-emorapy-expected-principal"])
          .toBe(mayaId);
        expect.soft(rows.rows).toMatchObject([
          {
            participant_user_id: mayaId,
            actor_user_id: mayaId,
            decision: "accept",
          },
        ]);
        expect
          .soft(after.agreement?.pending?.version)
          .toBe(proposal.pending.version);
        expect.soft(after.agreement?.active).toBeNull();
      } else {
        expect(response.status()).toBe(200);
        expect(rows.rows).toHaveLength(2);
        expect(rows.rows).toEqual(
          expect.arrayContaining([
            {
              participant_user_id: mayaId,
              actor_user_id: mayaId,
              decision: "accept",
            },
            {
              participant_user_id: danielId,
              actor_user_id: danielId,
              decision: "accept",
            },
          ]),
        );
        expect(after.agreement?.active?.version).toBe(proposal.pending.version);
      }
    } finally {
      await Promise.all([
        pool.end(),
        maya.close(),
        daniel.close(),
        mounted.close(),
      ]);
    }
  });
}
