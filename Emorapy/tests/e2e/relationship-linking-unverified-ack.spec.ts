import { expect } from "@playwright/test";
import { Pool } from "pg";

import { startSession } from "./support/active-room";
import { test } from "./support/isolated-fictional-app";

for (const mode of [
  "save-old-without-receipt",
  "decision-wrong-decision",
  "decision-wrong-actor",
] as const) {
  test(`[ACTIVE-085] ${mode} cannot be announced as saved`, async ({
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
      const savedLabel = "Fictional original proposal";
      const created = await maya.request.post("/api/relationships", {
        headers: {
          "Idempotency-Key": `ack_${mode.replaceAll("-", "_")}_${Date.now()}`,
        },
        data: {
          inviteeUserId: danielId,
          neutralLabel: savedLabel,
          expiresAt: "2099-08-01T12:34:56.789Z",
        },
      });
      expect(created.status()).toBe(200);
      const original = (await created.json()).data;
      await page.goto("/relationship");
      const saved = page.getByRole("region", { name: "Saved proposal" });
      await expect(saved.getByText(savedLabel)).toBeVisible();
      if (mode === "save-old-without-receipt") {
        await page
          .getByLabel("Neutral relationship label")
          .fill("Fictional changed proposal");
        await page.route(
          `**/api/relationships/${original.id}`,
          (route) => route.fulfill({ status: 200, json: { data: original } }),
          { times: 1 },
        );
        await page.getByRole("button", { name: "Save changes" }).click();
      } else {
        const forged = {
          ...original,
          status:
            mode === "decision-wrong-decision" ? "rejected" : "accepted_by_one",
          currentActorDecision:
            mode === "decision-wrong-decision" ? "decline" : "accept",
          acceptanceCount: mode === "decision-wrong-decision" ? 0 : 1,
          availableActions: [],
          ...(mode === "decision-wrong-actor"
            ? { initiator: original.invitee, invitee: original.initiator }
            : {}),
        };
        await page.route(
          `**/api/relationships/${original.id}/decisions`,
          (route) =>
            route.fulfill({
              status: 200,
              json: {
                data: forged,
                receipt: {
                  operationId: "00000000-0000-4000-8000-000000000001",
                  commandType: "relationship.proposal.decide",
                  targetId: original.id,
                  resultingVersion: original.version,
                  idempotencyStatus: "not_applicable",
                  committedAt: "2026-10-28T00:00:00.000Z",
                },
              },
            }),
          { times: 1 },
        );
        await page.getByRole("button", { name: "Confirm request" }).click();
      }
      const readback = await pool.query<{
        version: string;
        neutral_label: string;
        decisions: string;
      }>(
        `select p.current_version as version, v.neutral_label, count(d.id)::text as decisions
         from relationship_proposals p join relationship_proposal_versions v on v.proposal_id=p.id and v.version=p.current_version
         left join relationship_proposal_decisions d on d.proposal_id=p.id
         where p.id=$1 and p.fixture_namespace=$2 group by p.current_version, v.neutral_label`,
        [original.id, namespace],
      );
      expect(readback.rows).toHaveLength(1);
      expect(Number(readback.rows[0]?.version)).toBe(original.version);
      expect(readback.rows[0]?.neutral_label).toBe(savedLabel);
      expect(readback.rows[0]?.decisions).toBe("0");
      expect(mayaId).not.toBe(danielId);
      await expect(
        page.getByText(
          mode === "save-old-without-receipt"
            ? "The save is unconfirmed."
            : "Its result is unconfirmed.",
          { exact: false },
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload relationship" }),
      ).toBeVisible();
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
