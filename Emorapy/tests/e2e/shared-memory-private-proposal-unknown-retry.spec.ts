import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const mode of ["committed", "not-forwarded"] as const) {
  test(`[ACTIVE-105] explicit same-operation retry after ${mode} 500`, async ({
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
        `shared_ambig_${mode.replaceAll("-", "_")}_${Date.now()}`,
      );
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(
        page,
        "Fictional private note for Memory edit investigation.",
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
      const a = "Fictional A edit whose response may be lost.";
      const b = "Fictional B later editing after the first request.";
      await editor.fill(a);
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const attempts: Array<{
        key: string;
        body: { expectedProposalVersion: number; exactText: string };
      }> = [];
      let firstReady = false;
      let firstActualStatus = 0;
      let secondActualStatus = 0;
      let operationId = "";
      let retryReceipt: {
        operationId: string;
        commandType: string;
        targetId: string;
        resultingVersion: number;
        idempotencyStatus: string;
      } | null = null;
      let decisions = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/decisions`
        )
          decisions++;
      });
      const path = `/api/cases/${caseId}/shared-memory/proposals/${proposal.id}/edits`;
      await page.route(`**${path}`, async (route) => {
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        attempts.push({
          key: route.request().headers()["idempotency-key"] ?? "",
          body: route.request().postDataJSON(),
        });
        if (attempts.length === 1) {
          if (mode === "committed") {
            const response = await route.fetch();
            firstActualStatus = response.status();
            expect(firstActualStatus).toBe(200);
            const result = await response.json();
            expect(result.receipt).toMatchObject({
              commandType: "shared_memory.edit_proposal",
              targetId: proposal.id,
              resultingVersion: proposal.version + 1,
              idempotencyStatus: "created",
            });
            operationId = result.receipt.operationId;
          }
          firstReady = true;
          await gate;
          await route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "Fictional controlled response failure.",
              },
            },
          });
          return;
        }
        const response = await route.fetch();
        secondActualStatus = response.status();
        const json = await response.json();
        retryReceipt = json.receipt;
        await route.fulfill({ response, json });
      });
      await page.getByRole("button", { name: "Save shared wording" }).click();
      await expect.poll(() => firstReady).toBe(true);
      expect(attempts[0]?.body).toEqual({
        expectedProposalVersion: proposal.version,
        exactText: a,
      });
      await editor.fill(b);
      await expect(editor).toHaveValue(b);
      release();
      await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
        0,
      );
      await expect(editor).toHaveValue(b);
      const afterFirst = await readMemory(maya);
      expect(afterFirst.private.proposal.version).toBe(
        proposal.version + (mode === "committed" ? 1 : 0),
      );
      if (mode === "committed")
        expect(afterFirst.private.proposal.exactText).toBe(a);
      const receiptsBeforeRetry = await db.query(
        "select id, actor_user_id, target_id, resulting_version from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='shared_memory.edit_proposal' and idempotency_key=$3",
        [env.DEMO_FIXTURE_NAMESPACE, actor, attempts[0]!.key],
      );
      expect(receiptsBeforeRetry.rowCount).toBe(mode === "committed" ? 1 : 0);
      if (mode === "committed")
        expect(receiptsBeforeRetry.rows[0]?.id).toBe(operationId);
      expect(attempts).toHaveLength(1);
      expect(decisions).toBe(0);
      expect(await readMemory(daniel)).toEqual(partnerBefore);
      await expect(
        page.getByText(
          "The private wording change could not be confirmed. It may have been saved or may still be processing.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Retrying may save the earlier wording for the first time if the first request did not reach the server. Your later wording is not included.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Save shared wording" }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Approve exact shared effect" }),
      ).toBeDisabled();
      const retryButton = page.getByRole("button", {
        name: "Retry same wording request",
      });
      await expect(retryButton).toBeEnabled();
      await retryButton.click();
      await expect.poll(() => secondActualStatus).toBe(200);
      await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
        0,
      );
      expect(attempts).toHaveLength(2);
      expect(attempts[1]).toEqual(attempts[0]);
      const receipt = retryReceipt as {
        operationId: string;
        commandType: string;
        targetId: string;
        resultingVersion: number;
        idempotencyStatus: string;
      } | null;
      expect(receipt).toMatchObject({
        commandType: "shared_memory.edit_proposal",
        targetId: proposal.id,
        resultingVersion: proposal.version + 1,
        idempotencyStatus: mode === "committed" ? "replayed" : "created",
      });
      if (!receipt) throw new Error("Missing retry receipt");
      if (mode === "committed") expect(receipt.operationId).toBe(operationId);
      const final = await readMemory(maya);
      expect(final.private.proposal.version).toBe(proposal.version + 1);
      expect(final.private.proposal.exactText).toBe(a);
      const receiptsAfter = await db.query(
        "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='shared_memory.edit_proposal' and idempotency_key=$3",
        [env.DEMO_FIXTURE_NAMESPACE, actor, attempts[0]!.key],
      );
      expect(receiptsAfter.rows).toEqual([{ id: receipt.operationId }]);
      expect(await readMemory(daniel)).toEqual(partnerBefore);
      expect(decisions).toBe(0);
      await expect(editor).toHaveValue(b);
      await expect(
        page.getByRole("button", { name: "Approve exact shared effect" }),
      ).toBeDisabled();
      await expect(
        page.getByText(
          "Earlier private wording was saved. Your later changes are not saved.",
        ),
      ).toBeVisible();
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
