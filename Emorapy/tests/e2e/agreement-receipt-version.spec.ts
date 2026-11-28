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

for (const tamper of [true, false]) {
  test(`[ACTIVE-081] Agreement decision receipt version ${tamper ? "mismatch" : "matching"}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("An isolated fictional fake environment is required.");
    const database = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(database.DATABASE_URL);
    const pool = new Pool({ connectionString: database.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let releaseResponse = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const identity = `agreement_unknown_${Date.now()}`;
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
      if (!frame) throw new Error("Expected current fictional frame.");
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
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;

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
      const humanDraft = "FICTIONAL_HUMAN_DRAFT_SURVIVES_AGREEMENT_UNKNOWN";
      await page.getByLabel("Message the room").fill(humanDraft);
      await openDetailsPath(page, "Agreement", "Working accord");
      const decisionPath = `/api/cases/${caseId}/agreements/${proposal.id}/versions/${proposal.pending.version}/decisions`;
      let committedOperationId = "";
      let posts = 0;
      const gate = new Promise<void>((resolve) => {
        releaseResponse = resolve;
      });
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname === decisionPath
        )
          posts++;
      });
      await page.route(`**${decisionPath}`, async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const result = await response.json();
        expect(result.receipt.resultingVersion).toBe(proposal.pending!.version);
        committedOperationId = result.receipt.operationId;
        await gate;
        await route.fulfill({
          status: 200,
          json: {
            ...result,
            receipt: {
              ...result.receipt,
              resultingVersion:
                result.receipt.resultingVersion + (tamper ? 1 : 0),
            },
          },
        });
      });
      await page
        .getByRole("button", {
          name: `Accept exact v${proposal.pending.version}`,
        })
        .click();
      await expect.poll(() => committedOperationId).not.toBe("");
      const decisions = await pool.query<{
        participant_user_id: string;
        actor_user_id: string;
        decision: string;
      }>(
        `select d.participant_user_id, r.actor_user_id, d.decision::text from agreement_decisions d join operation_receipts r on r.id = d.operation_id where d.fixture_namespace = $1 and d.agreement_id = $2 and r.id = $3 and d.superseded_at is null`,
        [database.DEMO_FIXTURE_NAMESPACE, proposal.id, committedOperationId],
      );
      expect(decisions.rows).toEqual([
        {
          participant_user_id: actor,
          actor_user_id: actor,
          decision: "accept",
        },
      ]);
      const observed = await observer.request.get(`/api/cases/${caseId}/room`);
      expect(observed.status()).toBe(200);
      const actual = (await observed.json()).data as RoomReadModel;
      expect(actual.agreement?.pending?.actorDecision).toBe("accept");
      releaseResponse();
      await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
        0,
      );
      if (tamper) {
        await expect
          .soft(
            page
              .getByText(/may have been saved|(?:could not be|not) confirmed/i)
              .first(),
          )
          .toBeVisible();
        await expect
          .soft(page.getByRole("link", { name: /reload/i }).first())
          .toBeVisible();
        for (const name of [
          `Accept exact v${proposal.pending.version}`,
          "Request revision",
          "Do not accept",
          "Change to revision request",
          "Change to do not accept",
        ]) {
          await expect.soft
            .poll(async () => {
              const button = page.getByRole("button", { name, exact: true });
              return (
                (await button.count()) === 0 || !(await button.isEnabled())
              );
            })
            .toBe(true);
        }
      } else {
        await expect(
          page.getByText("Your acceptance is saved privately.", {
            exact: false,
          }),
        ).toBeVisible();
        await expect(
          page.getByText(/may have been saved|(?:could not be|not) confirmed/i),
        ).toHaveCount(0);
      }
      expect.soft(posts).toBe(1);
      await expect(page.getByLabel("Message the room")).toHaveValue(humanDraft);
      await expect(page.getByLabel("Message the room")).toBeEnabled();
    } finally {
      releaseResponse();
      await pool.end();
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}
