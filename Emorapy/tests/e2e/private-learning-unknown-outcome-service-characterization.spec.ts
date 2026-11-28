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
  test(`[ACTIVE-110] fictional Learning edit ${mode} blocks local Outcome before another client changes the source and original replay`, async ({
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
        committedOperation = "",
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
          committedOperation = payload.receipt.operationId;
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
        page.getByText("The private wording change could not be confirmed.", {
          exact: false,
        }),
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
      const outcomePath = `/api/cases/${caseId}/outcomes`;
      let outcomeBrowserPosts = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname === outcomePath
        )
          outcomeBrowserPosts++;
      });
      await submit.evaluate((button: HTMLButtonElement) => button.click());
      expect(outcomeBrowserPosts).toBe(0);
      await expect(editor).toHaveValue(laterText);
      await expect(sharedEditor).toHaveValue(
        "Fictional unsaved shared draft B",
      );
      // A separate client may still change the source while this view holds its unknown edit.
      const currentOutcome = (
        await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      const outcomeResponse = await maya.request.post(outcomePath, {
        headers: {
          "Idempotency-Key": `external-outcome-${mode}-${Date.now()}`,
        },
        data: {
          action: "submit",
          expectedOutcomeVersion: currentOutcome.version,
          expectedPromptSchemaVersion: currentOutcome.promptSchemaVersion,
          answers: {
            ...currentOutcome.answers,
            privateReflection: "Fictional change in another client",
          },
        },
      });
      expect(outcomeResponse.status()).toBe(200);
      expect((await outcomeResponse.json()).receipt.commandType).toBe(
        "outcome.submit",
      );
      expect(outcomeBrowserPosts).toBe(0);
      const afterOutcome = await observer.query(
        "select current_status, current_version::int as current_version from private_learning_proposals where fixture_namespace=$1 and id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
      );
      const visibleAfter = await editor.count();
      const learningValueAfter = visibleAfter
        ? await editor.inputValue()
        : null;
      const sharedCountAfter = await sharedEditor.count();
      const sharedValueAfter = sharedCountAfter
        ? await sharedEditor.inputValue()
        : null;
      const sharedState = await observer.query(
        "select current_status, current_version::int as current_version from shared_memory_proposals where fixture_namespace=$1 and id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, sharedProposal.id],
      );
      const late = await maya.request.post(editPath, {
        headers: { "Idempotency-Key": originalKey },
        data: JSON.parse(originalBody),
      });
      const latePayload = await late.json();
      if (mode === "committed") {
        expect(late.status()).toBe(200);
        expect(latePayload.receipt).toMatchObject({
          operationId: committedOperation,
          idempotencyStatus: "replayed",
        });
      } else {
        expect(late.status()).toBe(409);
        expect(latePayload.error.code).toBe("stale_version");
      }
      const afterLate = await verifier.query(
        "select current_status, current_version::int as current_version from private_learning_proposals where fixture_namespace=$1 and id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
      );
      const lateReceipts = await verifier.query(
        "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and idempotency_key=$3",
        [env.DEMO_FIXTURE_NAMESPACE, actor, originalKey],
      );
      expect(afterLate.rows).toEqual(afterOutcome.rows);
      expect(lateReceipts.rowCount).toBe(mode === "committed" ? 1 : 0);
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
          afterOutcome: afterOutcome.rows[0],
          lateStatus: late.status(),
          lateCode: latePayload.error?.code ?? null,
          lateReceipt: latePayload.receipt?.idempotencyStatus ?? null,
          visibleLearningEditorCount: visibleAfter,
          learningDraftBVisible: learningValueAfter === laterText,
          visibleSharedEditorCount: sharedCountAfter,
          sharedDraftBVisible:
            sharedValueAfter === "Fictional unsaved shared draft B",
          sharedState: sharedState.rows[0],
          browserPosts,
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
