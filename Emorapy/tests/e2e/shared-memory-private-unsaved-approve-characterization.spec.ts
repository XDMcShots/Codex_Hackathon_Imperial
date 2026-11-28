import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const mode of ["unsaved", "saved"] as const) {
  test(`[ACTIVE-072] private shared memory approval with ${mode} wording`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Isolated fictional test and fake model required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const pool = new Pool({ connectionString: env.DATABASE_URL });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    try {
      const page = await maya.newPage();
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `shared_unsaved_${mode}_${Date.now()}`,
      );
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(
        page,
        "FICTIONAL_PRIVATE_OUTCOME_CONSENT_CANARY",
      );
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await page
        .getByRole("button", { name: "Review exact shared effect" })
        .click();
      const field = page.getByLabel("Exact wording under private review");
      const saved = "Fictional A: We will give a clear update.";
      const unsaved = "Fictional B: We will ask before changing plans.";
      await field.fill(saved);
      await page.getByRole("button", { name: "Save shared wording" }).click();
      await expect(
        page.getByText(
          "The exact wording was saved as a new private, unapproved version.",
        ),
      ).toBeVisible();
      const path = `/api/cases/${caseId}/shared-memory`;
      const before = await maya.request.get(path);
      expect(before.status()).toBe(200);
      const proposal = (
        (await before.json()).data as SharedMemoryActorReadModel
      ).private.proposal;
      if (!proposal) throw new Error("Expected owner private proposal");
      expect(proposal.exactText).toBe(saved);
      const partnerBefore = await daniel.request.get(path);
      expect(partnerBefore.status()).toBe(200);
      expect(JSON.stringify((await partnerBefore.json()).data)).not.toContain(
        saved,
      );
      const approve = page.getByRole("button", {
        name: "Approve exact shared effect",
      });
      let approvedVersion = proposal.version;
      const approvedText = mode === "unsaved" ? unsaved : saved;
      if (mode === "unsaved") {
        let decisionPosts = 0;
        page.on("request", (request) => {
          if (
            request.method() === "POST" &&
            new URL(request.url()).pathname ===
              `${path}/proposals/${proposal.id}/decisions`
          )
            decisionPosts++;
        });
        await field.fill(unsaved);
        await expect(field).toHaveValue(unsaved);
        await expect(approve).toBeDisabled();
        await expect(page.getByText(/save or (restore|revert)/i)).toBeVisible();
        const decisionsBeforeSave = await pool.query<{ count: number }>(
          "select count(*)::int as count from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2",
          [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
        );
        expect(decisionsBeforeSave.rows[0]?.count).toBe(0);
        expect(decisionPosts).toBe(0);
        const partnerWhileEditing = await daniel.request.get(path);
        expect(partnerWhileEditing.status()).toBe(200);
        expect(
          JSON.stringify((await partnerWhileEditing.json()).data),
        ).not.toContain(saved);
        const editPromise = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname ===
              `${path}/proposals/${proposal.id}/edits`,
        );
        await page.getByRole("button", { name: "Save shared wording" }).click();
        const edit = await editPromise;
        expect(edit.status()).toBe(200);
        expect(edit.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        expect(edit.request().postDataJSON()).toMatchObject({
          expectedProposalVersion: proposal.version,
          exactText: unsaved,
        });
        const editPayload = await edit.json();
        approvedVersion = proposal.version + 1;
        expect(editPayload.receipt).toMatchObject({
          commandType: "shared_memory.edit_proposal",
          targetId: proposal.id,
          resultingVersion: approvedVersion,
          idempotencyStatus: "created",
        });
        const editReceipt = await pool.query<{ actor_user_id: string }>(
          "select actor_user_id from operation_receipts where fixture_namespace=$1 and id=$2",
          [env.DEMO_FIXTURE_NAMESPACE, editPayload.receipt.operationId],
        );
        expect(editReceipt.rows).toEqual([{ actor_user_id: actor }]);
        await expect(field).toHaveValue(unsaved);
        await expect(approve).toBeEnabled();
        const current = await maya.request.get(path);
        expect(current.status()).toBe(200);
        expect(
          ((await current.json()).data as SharedMemoryActorReadModel).private
            .proposal,
        ).toMatchObject({
          id: proposal.id,
          version: approvedVersion,
          exactText: unsaved,
        });
        expect(decisionPosts).toBe(0);
      } else {
        await expect(field).toHaveValue(saved);
      }
      const modelBefore = await pool.query<{
        task_id: string;
        provider: string;
        attempt_number: number | null;
      }>(
        "select task_id, provider, attempt_number from model_execution_receipts where fixture_namespace=$1 order by created_at, receipt_id",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `${path}/proposals/${proposal.id}/decisions`,
      );
      await expect(approve).toBeEnabled();
      await approve.click();
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      expect(response.request().postDataJSON()).toMatchObject({
        decision: "source_approve",
        expectedProposalVersion: approvedVersion,
      });
      const payload = await response.json();
      expect(payload.receipt).toMatchObject({
        commandType: "shared_memory.decide_proposal",
        targetId: proposal.id,
        resultingVersion: approvedVersion,
        idempotencyStatus: "created",
      });
      const decision = await pool.query<{
        actor_user_id: string;
        proposal_version: string;
        decision: string;
        exact_text: string;
        command_type: string;
      }>(
        `select d.actor_user_id,d.proposal_version,d.decision,v.exact_text,r.command_type from shared_memory_proposal_decisions d join shared_memory_proposal_versions v on v.proposal_id=d.proposal_id and v.version=d.proposal_version and v.fixture_namespace=d.fixture_namespace join operation_receipts r on r.id=d.operation_id and r.fixture_namespace=d.fixture_namespace where d.fixture_namespace=$1 and d.operation_id=$2`,
        [env.DEMO_FIXTURE_NAMESPACE, payload.receipt.operationId],
      );
      expect(decision.rows).toHaveLength(1);
      expect(decision.rows[0]).toMatchObject({
        actor_user_id: actor,
        proposal_version: String(approvedVersion),
        decision: "source_approve",
        exact_text: approvedText,
        command_type: "shared_memory.decide_proposal",
      });
      await expect(
        page.getByText("Current proposal status: active.", { exact: false }),
      ).toBeVisible();
      await expect(field).toHaveCount(0);
      const partner = await daniel.request.get(path);
      expect(partner.status()).toBe(200);
      const partnerData = (await partner.json())
        .data as SharedMemoryActorReadModel;
      expect(
        partnerData.shared.items.some(
          (item) => item.exactText === approvedText && item.status === "active",
        ),
      ).toBe(true);
      expect(JSON.stringify(partnerData)).not.toContain(
        mode === "unsaved" ? saved : unsaved,
      );
      expect(JSON.stringify(partnerData)).not.toContain(
        "FICTIONAL_PRIVATE_OUTCOME_CONSENT_CANARY",
      );
      const modelAfter = await pool.query(
        "select task_id, provider, attempt_number from model_execution_receipts where fixture_namespace=$1 order by created_at, receipt_id",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      expect(modelAfter.rows).toEqual(modelBefore.rows);
      expect(modelBefore.rows.every((row) => row.provider === "fake")).toBe(
        true,
      );
      console.log(
        `fictional model execution receipts before approval: ${JSON.stringify(modelBefore.rows)}; approval added 0`,
      );
    } finally {
      await Promise.all([maya.close(), daniel.close(), pool.end()]);
    }
  });
}
