import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const action of ["approve", "reject"] as const) {
  for (const mode of ["committed", "not-forwarded"] as const) {
    test(`[ACTIVE-105] ${action} ${mode} decision response 500 requires exact retry`, async ({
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
      try {
        await Promise.all([
          startSession(page, "Maya"),
          startSession(await daniel.newPage(), "Daniel"),
        ]);
        const caseId = await openNoPlanOutcome(
          maya,
          daniel,
          `decision_loss_${action}_${mode}_${Date.now()}`,
        );
        const actor = (await (await maya.request.get("/api/me")).json()).data
          .id as string;
        await page.goto(`/cases/${caseId}/outcome`);
        await submitEligibleOutcome(
          page,
          "Fictional owner insight for decision response investigation.",
        );
        await page
          .getByRole("button", { name: "Draft a private memory note" })
          .click();
        await page
          .getByRole("button", { name: "Review exact shared effect" })
          .click();
        const editor = page.getByLabel("Exact wording under private review");
        const a = "Fictional A is the exact saved proposal.";
        await editor.fill(a);
        await page.getByRole("button", { name: "Save shared wording" }).click();
        await expect(
          page.getByText(
            "The exact wording was saved as a new private, unapproved version.",
          ),
        ).toBeVisible();
        const memoryPath = `/api/cases/${caseId}/shared-memory`;
        const ownerBefore = (await (await maya.request.get(memoryPath)).json())
          .data;
        const proposal = ownerBefore.private.proposal;
        expect(proposal.exactText).toBe(a);
        const partnerBefore = (
          await (await daniel.request.get(memoryPath)).json()
        ).data;
        expect(JSON.stringify(partnerBefore)).not.toContain(a);
        const modelBefore = await db.query(
          "select receipt_id from model_execution_receipts where fixture_namespace=$1",
          [env.DEMO_FIXTURE_NAMESPACE],
        );
        let posts = 0;
        let status = 0;
        let operationId = "";
        let key = "";
        let firstBody = "";
        let retryStatus = "";
        const path = `${memoryPath}/proposals/${proposal.id}/decisions`;
        await page.route(`**${path}`, async (route) => {
          posts++;
          const request = route.request();
          expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
          const requestKey = request.headers()["idempotency-key"] ?? "";
          expect(requestKey).toMatch(/^shared_memory_/);
          if (posts === 1) {
            key = requestKey;
            firstBody = request.postData() ?? "";
          } else {
            expect(posts).toBe(2);
            expect(requestKey).toBe(key);
            expect(request.postData()).toBe(firstBody);
          }
          expect(request.postDataJSON()).toEqual({
            expectedProposalVersion: proposal.version,
            decision: action === "approve" ? "source_approve" : "source_reject",
          });
          if (posts === 2 || mode === "committed") {
            const response = await route.fetch();
            status = response.status();
            const result = await response.json();
            expect(status).toBe(200);
            expect(result.receipt).toMatchObject({
              commandType: "shared_memory.decide_proposal",
              targetId: proposal.id,
              resultingVersion: proposal.version,
              idempotencyStatus:
                posts === 1 || mode === "not-forwarded"
                  ? "created"
                  : "replayed",
            });
            if (posts === 1) operationId = result.receipt.operationId;
            else {
              retryStatus = result.receipt.idempotencyStatus;
              if (mode === "committed")
                expect(result.receipt.operationId).toBe(operationId);
              else operationId = result.receipt.operationId;
              await route.fulfill({ response, json: result });
              return;
            }
          }
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "internal_failure",
                message: "Fictional temporary service error.",
              },
            }),
          });
        });
        const region = page.getByRole("region", {
          name: "Sharing requires a new exact decision.",
        });
        await region
          .getByRole("button", {
            name:
              action === "approve" ? "Approve exact shared effect" : "Reject",
            exact: true,
          })
          .click();
        await expect(
          page.getByText("Your decision could not be confirmed"),
        ).toBeVisible();
        await expect(
          page.getByText(
            "Reloading loses this retry and may lose unsaved edits.",
          ),
        ).toBeVisible();
        await expect(
          page.getByText(
            action === "approve"
              ? "Retrying may approve and share this exact wording for the first time if the earlier request did not reach the server."
              : "Retrying may reject this proposal for the first time if the earlier request did not reach the server.",
          ),
        ).toBeVisible();
        await expect(editor).toBeEnabled();
        await expect(editor).toHaveJSProperty("readOnly", true);
        await expect(editor).toHaveValue(a);
        await expect(
          region.getByRole("button", { name: "Approve exact shared effect" }),
        ).toBeDisabled();
        await expect(
          region.getByRole("button", { name: "Reject", exact: true }),
        ).toBeDisabled();
        await expect(
          region.getByRole("button", { name: "Save shared wording" }),
        ).toBeDisabled();
        const rows = await db.query(
          "select d.actor_user_id, d.decision, d.proposal_version, v.exact_text, r.command_type, r.idempotency_key from shared_memory_proposal_decisions d join shared_memory_proposal_versions v on v.proposal_id=d.proposal_id and v.version=d.proposal_version and v.fixture_namespace=d.fixture_namespace join operation_receipts r on r.id=d.operation_id and r.fixture_namespace=d.fixture_namespace where d.fixture_namespace=$1 and d.proposal_id=$2",
          [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
        );
        if (mode === "committed")
          expect(rows.rows).toEqual([
            {
              actor_user_id: actor,
              decision:
                action === "approve" ? "source_approve" : "source_reject",
              proposal_version: String(proposal.version),
              exact_text: a,
              command_type: "shared_memory.decide_proposal",
              idempotency_key: key,
            },
          ]);
        else expect(rows.rows).toEqual([]);
        const ownerAfter = (await (await maya.request.get(memoryPath)).json())
          .data;
        expect(ownerAfter.private.proposal.status).toBe(
          mode === "committed"
            ? action === "approve"
              ? "active"
              : "rejected"
            : "draft",
        );
        const partnerAfter = (
          await (await daniel.request.get(memoryPath)).json()
        ).data;
        if (mode === "committed" && action === "approve")
          expect(
            partnerAfter.shared.items.some(
              (item: { exactText: string; status: string }) =>
                item.exactText === a && item.status === "active",
            ),
          ).toBe(true);
        else expect(partnerAfter).toEqual(partnerBefore);
        expect(posts).toBe(1);
        await page.getByRole("button", { name: "Retry same decision" }).click();
        await expect
          .poll(() => retryStatus)
          .toBe(mode === "committed" ? "replayed" : "created");
        await expect(editor).toHaveCount(0);
        const finalOwner = (await (await maya.request.get(memoryPath)).json())
          .data;
        expect(finalOwner.private.proposal.status).toBe(
          action === "approve" ? "active" : "rejected",
        );
        const finalPartner = (
          await (await daniel.request.get(memoryPath)).json()
        ).data;
        if (action === "approve")
          expect(
            finalPartner.shared.items.some(
              (item: { exactText: string; status: string }) =>
                item.exactText === a && item.status === "active",
            ),
          ).toBe(true);
        else expect(finalPartner).toEqual(partnerBefore);
        const finalRows = await db.query(
          "select d.actor_user_id, d.decision, d.proposal_version, v.exact_text, r.command_type, r.idempotency_key from shared_memory_proposal_decisions d join shared_memory_proposal_versions v on v.proposal_id=d.proposal_id and v.version=d.proposal_version and v.fixture_namespace=d.fixture_namespace join operation_receipts r on r.id=d.operation_id and r.fixture_namespace=d.fixture_namespace where d.fixture_namespace=$1 and d.proposal_id=$2",
          [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
        );
        expect(finalRows.rows).toEqual([
          {
            actor_user_id: actor,
            decision: action === "approve" ? "source_approve" : "source_reject",
            proposal_version: String(proposal.version),
            exact_text: a,
            command_type: "shared_memory.decide_proposal",
            idempotency_key: key,
          },
        ]);
        expect(posts).toBe(2);
        const modelAfter = await db.query(
          "select receipt_id from model_execution_receipts where fixture_namespace=$1",
          [env.DEMO_FIXTURE_NAMESPACE],
        );
        expect(modelAfter.rows).toEqual(modelBefore.rows);
        console.log(
          JSON.stringify({
            action,
            mode,
            status,
            operationId,
            posts,
            ownerStatus: ownerAfter.private.proposal.status,
            partnerSeesA: mode === "committed" && action === "approve",
            retryStatus,
            extraModelReceipts: 0,
          }),
        );
      } finally {
        await Promise.all([maya.close(), daniel.close(), db.end()]);
      }
    });
  }
}
