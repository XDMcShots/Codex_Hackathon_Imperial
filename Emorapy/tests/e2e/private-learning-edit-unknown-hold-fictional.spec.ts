import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const mode of ["committed", "unforwarded"] as const) {
  test(`[ACTIVE-110] fictional Learning edit ${mode} unknown holds conflicting commands`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fictional fake required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const observer = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
    const verifier = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `learning_unknown_${mode}_${Date.now()}`,
      );
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(page, "Fictional initial insight");
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      const editor = page.getByLabel("Wording to review");
      await expect(editor).toBeVisible();
      await page
        .getByRole("button", { name: "Review exact shared effect" })
        .click();
      const sharedEditor = page.getByLabel(
        "Exact wording under private review",
      );
      await expect(sharedEditor).toBeVisible();
      await sharedEditor.fill("Fictional unsaved shared draft B");
      await expect(
        page.getByRole("button", { name: "Save shared wording" }),
      ).toBeEnabled();
      const sharedRead = await maya.request.get(
        `/api/cases/${caseId}/shared-memory`,
      );
      expect(sharedRead.status()).toBe(200);
      const sharedProposal = (await sharedRead.json()).data.private.proposal;
      expect(sharedProposal.status).toBe("draft");
      const learningPath = `/api/cases/${caseId}/learning`;
      const initial = (await (await maya.request.get(learningPath)).json())
        .data;
      const proposal = initial.proposal;
      expect(proposal.status).toBe("draft");
      const partnerOutcomeBefore = (
        await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      const ownerOutcomeBefore = (
        await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      let outcomePosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname === `/api/cases/${caseId}/outcomes`
        )
          outcomePosts++;
      });
      const modelBefore = await observer.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      const editPath = `${learningPath}/proposals/${proposal.id}/edits`;
      const sentText = "Fictional Learning edit A";
      const laterText = "Fictional Learning local draft B";
      await editor.fill(sentText);
      let originalKey = "",
        originalBody = "",
        browserPosts = 0;
      await page.route(`**${editPath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        browserPosts++;
        originalKey = route.request().headers()["idempotency-key"] ?? "";
        originalBody = route.request().postData() ?? "";
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        expect(JSON.parse(originalBody)).toMatchObject({
          expectedProposalVersion: proposal.version,
          exactText: sentText,
        });
        if (mode === "committed") {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const payload = await response.json();
          expect(payload.receipt.idempotencyStatus).toBe("created");
        }
        await route.fulfill({
          status: 500,
          json: {
            error: {
              code: "internal_failure",
              message: "Fictional controlled response loss.",
            },
          },
        });
      });
      await page
        .getByRole("button", { name: "Save wording", exact: true })
        .click();
      await expect(
        page.getByText("The private wording change could not be confirmed."),
      ).toBeVisible();
      await editor.fill(laterText);
      const afterFirst = await observer.query(
        "select current_status, current_version::int as current_version from private_learning_proposals where fixture_namespace=$1 and id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
      );
      const firstReceipt = await verifier.query(
        "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and idempotency_key=$3",
        [env.DEMO_FIXTURE_NAMESPACE, actor, originalKey],
      );
      expect(firstReceipt.rowCount).toBe(mode === "committed" ? 1 : 0);
      expect(afterFirst.rows[0].current_version).toBe(
        proposal.version + (mode === "committed" ? 1 : 0),
      );
      await expect(editor).toHaveValue(laterText);
      await expect(sharedEditor).toHaveValue(
        "Fictional unsaved shared draft B",
      );
      const submit = page.getByRole("button", {
        name: "Submit corrected private version",
      });
      await expect(submit).toBeDisabled();
      const learningSection = page.locator("section").filter({
        has: page.getByRole("heading", {
          name: "Nothing is remembered by default.",
        }),
      });
      for (const name of ["Save wording", "Approve for private use", "Reject"])
        await expect(
          learningSection.getByRole("button", { name, exact: true }),
        ).toBeDisabled();
      await expect(
        page.getByText(
          "The earlier private wording change may already have been saved or may still be processing.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Reloading may lose unsaved tool drafts and does not cancel the earlier request.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload private follow-up" }),
      ).toBeVisible();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect(editor).toHaveValue(laterText);
      await expect(sharedEditor).toHaveValue(
        "Fictional unsaved shared draft B",
      );
      const ownerAfter = (
        await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      expect(ownerAfter.status).toBe("submitted");
      expect(ownerAfter).toEqual(ownerOutcomeBefore);
      expect(outcomePosts).toBe(0);
      const sharedState = await observer.query(
        "select current_status from shared_memory_proposals where fixture_namespace=$1 and id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, sharedProposal.id],
      );
      expect(sharedState.rows).toEqual([{ current_status: "draft" }]);
      expect(
        (
          await (
            await daniel.request.get(`/api/cases/${caseId}/outcome`)
          ).json()
        ).data,
      ).toEqual(partnerOutcomeBefore);
      const modelAfter = await observer.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      expect(modelAfter.rows).toEqual(modelBefore.rows);
      expect(browserPosts).toBe(1);
      console.log(
        JSON.stringify({
          mode,
          first: afterFirst.rows[0],
          editReceipts: firstReceipt.rowCount,
          browserLearningPosts: browserPosts,
          outcomeSubmitDisabled: true,
          draftsVisible: true,
          sharedStatus: sharedState.rows[0].current_status,
          partnerUnchanged: true,
          modelReceiptsUnchanged: true,
        }),
      );
    } finally {
      await Promise.all([
        maya.close(),
        daniel.close(),
        observer.end(),
        verifier.end(),
      ]);
    }
  });
}
