import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const mode of ["later-edit", "same-actor-control"] as const) {
  test(`[Shared Memory investigation] private proposal edit ${mode}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fictional fake required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const db = new Pool({ connectionString: env.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `shared_draft_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(
        page,
        "Fictional owner insight for a private proposal.",
      );
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await page
        .getByRole("button", { name: "Review exact shared effect" })
        .click();
      const editor = page.getByLabel("Exact wording under private review");
      await expect(editor).toBeVisible();
      const readMemory = async (context: typeof maya) => {
        const response = await context.request.get(
          `/api/cases/${caseId}/shared-memory`,
        );
        expect(response.status()).toBe(200);
        return (await response.json()).data;
      };
      const initial = await readMemory(maya);
      const proposal = initial.private.proposal;
      expect(proposal.status).toBe("draft");
      const partnerBefore = await readMemory(daniel);
      const first = "Fictional private wording A saved to the proposal.";
      const later = "Fictional private wording B edited during the save.";
      await editor.fill(first);
      let edits = 0;
      let decisions = 0;
      let status = 0;
      let operationId = "";
      let key = "";
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/decisions`
        )
          decisions++;
      });
      await page.route(
        `**/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/edits`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          edits++;
          expect(
            route.request().headers()["x-emorapy-expected-principal"],
          ).toBe(actor);
          key = route.request().headers()["idempotency-key"] ?? "";
          expect(route.request().postDataJSON()).toEqual({
            expectedProposalVersion: proposal.version,
            exactText: first,
          });
          const response = await route.fetch();
          status = response.status();
          const result = await response.json();
          expect(result.receipt).toMatchObject({
            commandType: "shared_memory.edit_proposal",
            targetId: proposal.id,
            resultingVersion: proposal.version + 1,
            idempotencyStatus: "created",
          });
          expect(result.data.private.proposal.exactText).toBe(first);
          operationId = result.receipt.operationId;
          await gate;
          await route.fulfill({ response, json: result });
        },
      );
      await page.getByRole("button", { name: "Save shared wording" }).click();
      await expect.poll(() => status).toBe(200);
      const rows = await db.query(
        "select v.version, v.status, v.exact_text, v.created_by_user_id, r.id as operation_id, r.idempotency_key from shared_memory_proposal_versions v join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where v.fixture_namespace=$1 and v.proposal_id=$2 and r.id=$3",
        [env.DEMO_FIXTURE_NAMESPACE, proposal.id, operationId],
      );
      expect(rows.rows).toEqual([
        {
          version: String(proposal.version + 1),
          status: "draft",
          exact_text: first,
          created_by_user_id: actor,
          operation_id: operationId,
          idempotency_key: key,
        },
      ]);
      if (mode === "later-edit") {
        await expect(editor).toBeEnabled();
        await editor.fill(later);
        await expect(editor).toHaveValue(later);
      }
      release();
      await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
        0,
      );
      const ownerAfter = await readMemory(maya);
      expect(ownerAfter.private.proposal).toMatchObject({
        id: proposal.id,
        version: proposal.version + 1,
        status: "draft",
        exactText: first,
      });
      const partnerAfter = await readMemory(daniel);
      expect(partnerAfter).toEqual(partnerBefore);
      expect(JSON.stringify(partnerAfter)).not.toContain(first);
      expect(JSON.stringify(partnerAfter)).not.toContain(later);
      expect(edits).toBe(1);
      expect(decisions).toBe(0);
      await expect
        .soft(editor)
        .toHaveValue(mode === "later-edit" ? later : first);
      const approve = page.getByRole("button", {
        name: "Approve exact shared effect",
      });
      if (mode === "later-edit") {
        await expect.soft(approve).toBeDisabled();
        await expect
          .soft(
            page.getByText(
              "Earlier private wording was saved. Your later changes are not saved.",
            ),
          )
          .toBeVisible();
      } else {
        await expect(approve).toBeEnabled();
        await expect(
          page.getByText(
            "The exact wording was saved as a new private, unapproved version.",
          ),
        ).toBeVisible();
      }
      expect(decisions).toBe(0);
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
