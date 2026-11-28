import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const mode of ["reject-draft", "approve-then-stale-reject"] as const) {
  test(`[ACTIVE-110] fictional ${mode} Learning authority`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("fictional fake required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const db = new Pool({ connectionString: env.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `learning_reject_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(page, "Fictional Learning authority insight");
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await expect(page.getByLabel("Wording to review")).toBeVisible();
      const path = `/api/cases/${caseId}/learning`;
      const before = (await (await maya.request.get(path)).json()).data;
      expect(before.proposal.status).toBe("draft");
      expect(before.memory).toBeNull();
      const decisions = `${path}/proposals/${before.proposal.id}/decisions`;
      if (mode === "approve-then-stale-reject") {
        const approved = await maya.request.post(decisions, {
          headers: { "Idempotency-Key": `approve_${Date.now()}` },
          data: {
            expectedProposalVersion: before.proposal.version,
            decision: "approve",
          },
        });
        expect(approved.status()).toBe(200);
        const result = await approved.json();
        expect(result.data.memory.status).toBe("active");
      }
      const reject = await maya.request.post(decisions, {
        headers: { "Idempotency-Key": `reject_${Date.now()}` },
        data: {
          expectedProposalVersion: before.proposal.version,
          decision: "reject",
        },
      });
      const rejectPayload = await reject.json();
      const after = (await (await maya.request.get(path)).json()).data;
      const rows = await db.query(
        "select current_status from private_memory_items where fixture_namespace=$1 and proposal_id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, before.proposal.id],
      );
      if (mode === "reject-draft") {
        expect(reject.status()).toBe(200);
        expect(after.proposal.status).toBe("rejected");
        expect(after.memory).toBeNull();
        expect(rows.rowCount).toBe(0);
      } else {
        expect(reject.status()).toBe(409);
        expect(rejectPayload.error.code).toBe("stale_version");
        expect(after.proposal.status).toBe("approved");
        expect(after.memory.status).toBe("active");
        expect(rows.rows).toEqual([{ current_status: "active" }]);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
