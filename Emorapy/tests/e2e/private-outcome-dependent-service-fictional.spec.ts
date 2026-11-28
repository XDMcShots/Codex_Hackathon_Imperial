import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const action of ["save", "submit"] as const) {
  for (const mode of ["committed", "not-forwarded"] as const) {
    test(`[ACTIVE-104] submitted ${action} ${mode} preserves both dependent drafts through exact retry`, async ({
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
          `outcome_unknown_${action}_${mode.replaceAll("-", "_")}_${Date.now()}`,
        );
        const actor = (await (await maya.request.get("/api/me")).json()).data
          .id as string;
        const outcomePath = `/api/cases/${caseId}/outcome`;
        await page.goto(`/cases/${caseId}/outcome`);
        await submitEligibleOutcome(page, "Fictional initial shared insight");
        await page
          .getByRole("button", { name: "Draft a private memory note" })
          .click();
        await page
          .getByRole("button", { name: "Review exact shared effect" })
          .click();
        const shared = page.getByLabel("Exact wording under private review");
        const learning = page.getByLabel("Wording to review");
        await expect(shared).toBeVisible();
        await expect(learning).toBeVisible();
        await shared.fill("Fictional unsaved shared B");
        await learning.fill("Fictional unsaved learning B");
        const before = (await (await maya.request.get(outcomePath)).json())
          .data;
        expect(before.status).toBe("submitted");
        const partnerBefore = (
          await (await daniel.request.get(outcomePath)).json()
        ).data;
        const modelBefore = await db.query(
          "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
          [env.DEMO_FIXTURE_NAMESPACE],
        );
        const reflection = page.getByLabel("Private reflection · optional");
        const a = "Fictional private answer A sent before response loss.";
        const b = "Fictional private answer B entered while A is pending.";
        await reflection.fill(a);
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let posts = 0;
        let firstStatus = 0;
        let secondStatus = 0;
        let firstKey = "";
        let secondKey = "";
        let firstBody = "";
        let firstOperation = "";
        let secondOperation = "";
        let firstStarted = false;
        let readsAfter = 0;
        await page.route(`**/api/cases/${caseId}/outcome`, async (route) => {
          if (firstStarted && route.request().method() === "GET") readsAfter++;
          await route.continue();
        });
        await page.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          posts++;
          const request = route.request();
          expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
          const key = request.headers()["idempotency-key"] ?? "";
          expect(key).toMatch(/^outcome_/);
          const body = request.postDataJSON();
          expect(body).toMatchObject({
            action,
            expectedOutcomeVersion: before.version,
            expectedPromptSchemaVersion: before.promptSchemaVersion,
            answers: { privateReflection: a },
          });
          if (posts === 1) {
            firstKey = key;
            firstBody = request.postData() ?? "";
            if (mode === "committed") {
              const response = await route.fetch();
              firstStatus = response.status();
              const result = await response.json();
              expect(firstStatus).toBe(200);
              expect(result.receipt).toMatchObject({
                commandType: `outcome.${action}`,
                targetId: before.outcomeId,
                resultingVersion: before.version + 1,
                idempotencyStatus: "created",
              });
              firstOperation = result.receipt.operationId;
            }
            firstStarted = true;
            await gate;
            await route.fulfill({
              status: 500,
              json: {
                error: {
                  code: "internal_failure",
                  message: "Fictional temporary service error.",
                },
              },
            });
            return;
          }
          expect(posts).toBe(2);
          secondKey = key;
          expect(secondKey).toBe(firstKey);
          expect(request.postData()).toBe(firstBody);
          const response = await route.fetch();
          secondStatus = response.status();
          const result = await response.json();
          expect(secondStatus).toBe(200);
          expect(result.receipt).toMatchObject({
            commandType: `outcome.${action}`,
            targetId: before.outcomeId,
            resultingVersion: before.version + 1,
            idempotencyStatus: mode === "committed" ? "replayed" : "created",
          });
          secondOperation = result.receipt.operationId;
          if (mode === "committed")
            expect(secondOperation).toBe(firstOperation);
          await route.fulfill({ response, json: result });
        });
        const button = page.getByRole("button", {
          name:
            action === "save"
              ? "Save private draft"
              : "Submit corrected private version",
          exact: true,
        });
        await button.click();
        await expect.poll(() => firstStarted).toBe(true);
        await reflection.fill(b);
        await expect(shared).toBeHidden();
        await expect(learning).toBeHidden();
        release();
        await expect(
          page.getByText(
            `Retrying may ${action} the earlier answers for the first time. Your later changes are not included.`,
          ),
        ).toBeVisible();
        await expect(reflection).toHaveValue(b);
        await expect(button).toBeDisabled();
        await expect(
          page.getByRole("button", { name: "Save private draft", exact: true }),
        ).toBeDisabled();
        await expect(
          page.getByRole("button", {
            name: "Submit corrected private version",
            exact: true,
          }),
        ).toBeDisabled();
        const skip = page.getByRole("button", { name: "Skip this follow-up" });
        if (await skip.count()) await expect(skip).toBeDisabled();
        expect(posts).toBe(1);
        expect(readsAfter).toBe(0);
        const firstCurrent = (
          await (await maya.request.get(outcomePath)).json()
        ).data;
        expect(firstCurrent.version).toBe(
          before.version + (mode === "committed" ? 1 : 0),
        );
        if (mode === "committed")
          expect(firstCurrent.answers.privateReflection).toBe(a);
        expect(
          (await (await daniel.request.get(outcomePath)).json()).data,
        ).toEqual(partnerBefore);
        await page
          .getByRole("button", { name: "Retry same private request" })
          .click();
        await expect.poll(() => secondStatus).toBe(200);
        await expect(
          page.getByText(
            action === "save"
              ? "Earlier private draft was saved. Your later changes are not saved."
              : "Earlier private outcome was submitted. Your later changes are not submitted.",
          ),
        ).toBeVisible();
        await expect(reflection).toHaveValue(b);
        await expect(shared).toBeHidden();
        await expect(learning).toBeHidden();
        await expect(shared).toHaveValue("Fictional unsaved shared B");
        await expect(learning).toHaveValue("Fictional unsaved learning B");
        await expect(
          page.getByRole("link", { name: "Reload private follow-up" }),
        ).toBeVisible();
        const modelAfter = await db.query(
          "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
          [env.DEMO_FIXTURE_NAMESPACE],
        );
        expect(modelAfter.rows).toEqual(modelBefore.rows);
        const current = (await (await maya.request.get(outcomePath)).json())
          .data;
        expect(current.version).toBe(before.version + 1);
        expect(current.answers.privateReflection).toBe(a);
        expect(current.status).toBe(action === "save" ? "draft" : "submitted");
        expect(
          (await (await daniel.request.get(outcomePath)).json()).data,
        ).toEqual(partnerBefore);
        const rows = await db.query(
          "select o.owner_user_id, v.version, v.status, v.private_reflection, r.id as operation_id, r.command_type, r.idempotency_key from private_outcomes o join private_outcome_versions v on v.outcome_id=o.id and v.fixture_namespace=o.fixture_namespace join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where o.fixture_namespace=$1 and o.id=$2 and v.version=$3",
          [env.DEMO_FIXTURE_NAMESPACE, before.outcomeId, before.version + 1],
        );
        expect(rows.rows).toEqual([
          {
            owner_user_id: actor,
            version: String(before.version + 1),
            status: action === "save" ? "draft" : "submitted",
            private_reflection: a,
            operation_id:
              mode === "committed" ? firstOperation : secondOperation,
            command_type: `outcome.${action}`,
            idempotency_key: firstKey,
          },
        ]);
        expect(posts).toBe(2);
        console.log(
          JSON.stringify({
            action,
            mode,
            firstStatus,
            secondStatus,
            sameKey: firstKey === secondKey,
            firstOwnerStatus: firstCurrent.status,
            finalOwnerStatus: current.status,
            finalReflection: "A",
            partnerUnchanged: true,
            posts,
          }),
        );
      } finally {
        release();
        await Promise.all([maya.close(), daniel.close(), db.end()]);
      }
    });
  }
}
