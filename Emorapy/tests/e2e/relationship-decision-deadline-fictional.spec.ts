import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import { startSession } from "./support/active-room";

for (const scenario of ["committed", "unforwarded", "normal"] as const) {
  test(`[ACTIVE-085] fictional second confirmation ${scenario} has truthful deadline handling`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(90_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const db = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await daniel.newPage();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await Promise.all([
        startSession(await maya.newPage(), "Maya"),
        startSession(page, "Daniel"),
      ]);
      const actor = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const create = await maya.request.post("/api/relationships", {
        headers: {
          "Idempotency-Key": `decision_deadline_${scenario}_${Date.now()}`,
        },
        data: {
          inviteeUserId: actor,
          neutralLabel: "Fictional exact relationship terms",
          expiresAt: "2099-08-01T12:34:56.789Z",
        },
      });
      expect(create.status()).toBe(200);
      const proposal = (await create.json()).data;
      const path = `/api/relationships/${proposal.id}/decisions`;
      const first = await maya.request.post(path, {
        data: {
          proposalVersion: proposal.version,
          expectedVersion: proposal.version,
          decision: "accept",
        },
      });
      expect(first.status()).toBe(200);
      await page.goto("/relationship");
      await expect(
        page.getByText("Fictional exact relationship terms"),
      ).toBeVisible();
      await page.clock.install();
      let attempts = 0,
        actualStatus = 0,
        overviewRequests = 0;
      let actorHeader = "",
        body: unknown = null,
        receipt: {
          operationId: string;
          commandType: string;
          targetId: string;
          resultingVersion: number;
          idempotencyStatus: string;
        } | null = null;
      await page.route("**/api/relationships", async (route) => {
        if (route.request().method() === "GET") overviewRequests++;
        await route.continue();
      });
      await page.route(`**${path}`, async (route) => {
        attempts++;
        actorHeader =
          route.request().headers()["x-emorapy-expected-principal"] ?? "";
        body = route.request().postDataJSON();
        if (scenario === "unforwarded") {
          await held;
          await route.abort();
          return;
        }
        const response = await route.fetch();
        actualStatus = response.status();
        const payload = await response.json();
        expect(payload.receipt).toMatchObject({
          commandType: "relationship.proposal.decide",
          targetId: proposal.id,
          resultingVersion: proposal.version,
          idempotencyStatus: "not_applicable",
        });
        expect(payload.data).toMatchObject({
          id: proposal.id,
          version: proposal.version,
          status: "confirmed",
          acceptanceCount: 2,
          currentActorDecision: "accept",
        });
        expect(payload.data.relationshipId).toBeTruthy();
        receipt = payload.receipt;
        if (scenario === "committed") await held;
        await route.fulfill({ response, json: payload });
      });
      await page.getByRole("button", { name: "Confirm request" }).click();
      await expect.poll(() => attempts).toBe(1);
      if (scenario !== "unforwarded")
        await expect.poll(() => actualStatus).toBe(200);
      expect(actorHeader).toBe(actor);
      expect(body).toEqual({
        proposalVersion: proposal.version,
        expectedVersion: proposal.version,
        decision: "accept",
      });
      const rows = await db.query<{
        status: string;
        decisions: string;
        relationship_id: string | null;
        actor_decisions: string;
      }>(
        `select p.status, (select count(*)::text from relationship_proposal_decisions d where d.proposal_id=p.id and d.decision='accept') as decisions,
          (select r.id from relationships r where r.established_by_proposal_id=p.id and r.fixture_namespace=p.fixture_namespace) as relationship_id,
          (select count(*)::text from relationship_proposal_decisions d where d.proposal_id=p.id and d.user_id=$3 and d.decision='accept') as actor_decisions
          from relationship_proposals p where p.id=$1 and p.fixture_namespace=$2`,
        [proposal.id, namespace, actor],
      );
      expect(rows.rows).toHaveLength(1);
      if (scenario === "unforwarded") {
        expect(rows.rows[0]).toMatchObject({
          status: "accepted_by_one",
          decisions: "1",
          relationship_id: null,
          actor_decisions: "0",
        });
        expect(receipt).toBeNull();
      } else {
        expect(rows.rows[0]).toMatchObject({
          status: "confirmed",
          decisions: "2",
          actor_decisions: "1",
        });
        expect(rows.rows[0]?.relationship_id).toBeTruthy();
        expect(receipt).not.toBeNull();
      }
      if (scenario === "normal") {
        await expect(
          page.getByRole("heading", { name: /You and Maya are linked/ }),
        ).toBeVisible();
        expect(overviewRequests).toBe(1);
      } else {
        await page.clock.fastForward(10_001);
        await expect(
          page.getByText(
            "Your decision may already have been recorded. Its result is unconfirmed.",
            { exact: false },
          ),
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Reload relationship" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Confirm request" }),
        ).toBeDisabled();
        await expect(
          page.getByRole("button", { name: "Decline without a reason" }),
        ).toBeDisabled();
        await page.clock.fastForward(60_000);
        expect(attempts).toBe(1);
        expect(overviewRequests).toBe(0);
        if (scenario === "committed") {
          release();
          await page.clock.runFor(100);
          await expect(
            page.getByRole("link", { name: "Reload relationship" }),
          ).toBeVisible();
          await expect(
            page.getByRole("heading", { name: /You and Maya are linked/ }),
          ).toHaveCount(0);
          expect(attempts).toBe(1);
          expect(overviewRequests).toBe(0);
        }
      }
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
