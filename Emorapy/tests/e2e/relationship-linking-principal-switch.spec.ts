import { expect } from "@playwright/test";

import { test } from "./support/isolated-fictional-app";
import { Pool } from "pg";

import type { RelationshipProposalReadModel } from "@/shared/contracts/relationship";
import { startSession } from "./support/active-room";

for (const mode of ["switched", "same"] as const) {
  test(`[ACTIVE-084] linking acceptance ${mode} principal`, async ({
    browser,
    isolatedFixture,
  }) => {
    test.setTimeout(60_000);
    const { origin: baseURL, databaseUrl, namespace } = isolatedFixture;
    const pool = new Pool({ connectionString: databaseUrl });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const created = await maya.request.post("/api/relationships", {
        headers: {
          "Idempotency-Key": `linking_principal_${mode}_${Date.now()}`,
        },
        data: {
          inviteeUserId: danielId,
          neutralLabel: "Fictional connection",
          expiresAt: new Date(Date.now() + 86400_000).toISOString(),
        },
      });
      expect(created.status()).toBe(200);
      const proposal = (await created.json())
        .data as RelationshipProposalReadModel;
      expect(proposal.currentActorDecision).toBeNull();
      expect(proposal.acceptanceCount).toBe(0);
      expect(proposal.status).toBe("proposed");
      await page.goto("/relationship");
      const confirm = page.getByRole("button", { name: "Confirm request" });
      await expect(confirm).toBeEnabled();
      if (mode === "switched") {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
      }
      const seen: Array<{
        status: number;
        actorHeader: string | undefined;
        data: RelationshipProposalReadModel | null;
      }> = [];
      await page.route(
        `**/api/relationships/${proposal.id}/decisions`,
        async (route) => {
          const actorHeader = route.request().headers()[
            "x-emorapy-expected-principal"
          ];
          const response = await route.fetch();
          const data =
            response.status() === 200
              ? ((await response.json()).data as RelationshipProposalReadModel)
              : null;
          seen.push({ status: response.status(), actorHeader, data });
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      await confirm.click();
      await expect.poll(() => seen.length).toBe(1);
      const response = seen[0];
      if (!response) throw new Error("Expected proposal decision response");
      const decisions = await pool.query<{
        user_id: string;
        decision: string;
        proposal_version: string;
      }>(
        "select user_id, decision, proposal_version from relationship_proposal_decisions where proposal_id=$1",
        [proposal.id],
      );
      const linked = await pool.query<{ count: string }>(
        "select count(*)::text as count from relationships where established_by_proposal_id=$1 and fixture_namespace=$2",
        [proposal.id, namespace],
      );
      if (mode === "switched") {
        console.log(
          JSON.stringify({
            status: response.status,
            actorHeaderPresent: Boolean(response.actorHeader),
            decisionCount: decisions.rowCount,
            decisionActor:
              decisions.rows[0]?.user_id === danielId
                ? "Daniel"
                : decisions.rows[0]?.user_id === mayaId
                  ? "Maya"
                  : "none",
            responseStatus: response.data?.status,
            relationships: linked.rows[0]?.count,
          }),
        );
        expect.soft(response.status).toBe(401);
        expect.soft(response.actorHeader).toBe(mayaId);
        expect.soft(decisions.rows).toHaveLength(0);
        expect(linked.rows[0]?.count).toBe("0");
        await expect(
          page.getByRole("heading", { name: "Sign in to continue" }),
        ).toBeVisible();
      } else {
        expect(response.status).toBe(200);
        expect(response.actorHeader).toBe(mayaId);
        expect(decisions.rows).toHaveLength(1);
        expect(decisions.rows[0]?.user_id).toBe(mayaId);
        expect(decisions.rows[0]?.decision).toBe("accept");
        expect(Number(decisions.rows[0]?.proposal_version)).toBe(
          proposal.version,
        );
        expect(response.data?.status).toBe("accepted_by_one");
        expect(response.data?.acceptanceCount).toBe(1);
        expect(linked.rows[0]?.count).toBe("0");
        await expect(
          page.getByText(
            "Your confirmation is recorded. Nothing is shared until the other person confirms.",
          ),
        ).toBeVisible();
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
