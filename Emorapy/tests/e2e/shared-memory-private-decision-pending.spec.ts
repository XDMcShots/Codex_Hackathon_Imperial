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
  test(`[ACTIVE-105] ${action} response pending keeps saved wording selectable and read-only`, async ({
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
        `memory_pending_${action}_${Date.now()}`,
      );
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(
        page,
        "Fictional owner insight for exact proposal review.",
      );
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await page
        .getByRole("button", { name: "Review exact shared effect" })
        .click();
      const editor = page.getByLabel("Exact wording under private review");
      const a = "Fictional A is the saved exact proposal.";
      const b = "Fictional B was written while the decision is pending.";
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
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let status = 0;
      let posts = 0;
      let operationId = "";
      const path = `${memoryPath}/proposals/${proposal.id}/decisions`;
      await page.route(`**${path}`, async (route) => {
        posts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        expect(route.request().postDataJSON()).toEqual({
          expectedProposalVersion: proposal.version,
          decision: action === "approve" ? "source_approve" : "source_reject",
        });
        const response = await route.fetch();
        status = response.status();
        const result = await response.json();
        expect(result.receipt).toMatchObject({
          commandType: "shared_memory.decide_proposal",
          targetId: proposal.id,
          resultingVersion: proposal.version,
          idempotencyStatus: "created",
        });
        operationId = result.receipt.operationId;
        await gate;
        await route.fulfill({ response, json: result });
      });
      await page
        .getByRole("region", { name: "Sharing requires a new exact decision." })
        .getByRole("button", {
          name: action === "approve" ? "Approve exact shared effect" : "Reject",
          exact: true,
        })
        .click();
      await expect.poll(() => status).toBe(200);
      const decisions = await db.query(
        "select d.actor_user_id, d.decision, d.proposal_version, v.exact_text, r.command_type from shared_memory_proposal_decisions d join shared_memory_proposal_versions v on v.proposal_id=d.proposal_id and v.version=d.proposal_version and v.fixture_namespace=d.fixture_namespace join operation_receipts r on r.id=d.operation_id and r.fixture_namespace=d.fixture_namespace where d.fixture_namespace=$1 and d.operation_id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, operationId],
      );
      expect(decisions.rows).toEqual([
        {
          actor_user_id: actor,
          decision: action === "approve" ? "source_approve" : "source_reject",
          proposal_version: String(proposal.version),
          exact_text: a,
          command_type: "shared_memory.decide_proposal",
        },
      ]);
      await expect(editor).toBeEnabled();
      await expect(editor).toHaveJSProperty("readOnly", true);
      await expect(editor).toHaveValue(a);
      await expect(
        page.getByText(
          "The wording is read-only while your decision is recorded.",
        ),
      ).toBeVisible();
      await editor.focus();
      await editor.selectText();
      expect(
        await editor.evaluate((node: HTMLTextAreaElement) =>
          node.value.slice(node.selectionStart, node.selectionEnd),
        ),
      ).toBe(a);
      await page.evaluate(() => {
        document.addEventListener(
          "copy",
          (event) => {
            const input = document.activeElement as HTMLTextAreaElement;
            sessionStorage.setItem(
              "fictional-selected-copy",
              input.value.slice(input.selectionStart, input.selectionEnd),
            );
            event.preventDefault();
          },
          { once: true },
        );
      });
      await page.keyboard.press("ControlOrMeta+C");
      expect(
        await page.evaluate(() =>
          sessionStorage.getItem("fictional-selected-copy"),
        ),
      ).toBe(a);
      await page.keyboard.type(b);
      await expect(editor).toHaveValue(a);
      release();
      await expect(editor).toHaveCount(0);
      const partnerAfter = (await (await daniel.request.get(memoryPath)).json())
        .data;
      if (action === "approve")
        expect(
          partnerAfter.shared.items.some(
            (item: { exactText: string; status: string }) =>
              item.exactText === a && item.status === "active",
          ),
        ).toBe(true);
      else expect(partnerAfter).toEqual(partnerBefore);
      expect(JSON.stringify(partnerAfter)).not.toContain(b);
      const modelAfter = await db.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      expect(modelAfter.rows).toEqual(modelBefore.rows);
      expect(posts).toBe(1);
      console.log(
        JSON.stringify({
          action,
          decision200: status,
          pendingEditorReadOnly: true,
          editorAfterResponse: "unmounted",
          partnerSeesA: action === "approve",
          partnerSeesB: false,
          decisions: posts,
          extraModelReceipts: 0,
        }),
      );
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
