import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { readPartnerDecisionToken } from "./support/shared-memory";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

for (const action of ["submit", "save"] as const) {
  test(`[ACTIVE-104] fictional normal ${action} dependent draft characterization`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("fictional fake profile required");
    const env = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(env.DATABASE_URL);
    const db = new Pool({ connectionString: env.DATABASE_URL });
    const maya = await browser.newContext({ baseURL }),
      daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const partner = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `outcome_normal_dependents_${action}_${Date.now()}`,
      );
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(
        page,
        "FICTIONAL_PRIVATE_INSIGHT_DEPENDENT_A",
      );
      await page
        .getByRole("button", { name: "Draft a private memory note" })
        .click();
      await expect(
        page.getByRole("button", { name: "Review exact shared effect" }),
      ).toBeVisible();
      const path = `/api/cases/${caseId}/shared-memory`;
      const read = async (context: typeof maya) => {
        const response = await context.request.get(path);
        expect(response.status()).toBe(200);
        return (await response.json()).data as SharedMemoryActorReadModel;
      };
      const source = (await read(maya)).private.source;
      if (!source) throw new Error("Missing fictional learning source");
      const created = await maya.request.post(path, {
        headers: { "Idempotency-Key": `dependent_create_${Date.now()}` },
        data: {
          target: "durable_shared_fact",
          expectedPrivateProposalVersion: source.privateProposalVersion,
        },
      });
      expect(created.status()).toBe(200);
      const proposal = (
        (await created.json()).data as SharedMemoryActorReadModel
      ).private.proposal;
      if (!proposal) throw new Error("Missing fictional draft");
      const decidePath = `${path}/proposals/${proposal.id}/decisions`;
      const approved = await maya.request.post(decidePath, {
        headers: { "Idempotency-Key": `dependent_approve_${Date.now()}` },
        data: {
          expectedProposalVersion: proposal.version,
          decision: "source_approve",
        },
      });
      expect(approved.status()).toBe(200);
      const accepted = await daniel.request.post(decidePath, {
        headers: { "Idempotency-Key": `dependent_accept_${Date.now()}` },
        data: {
          decisionToken: await readPartnerDecisionToken(
            daniel.request,
            path,
            proposal.id,
          ),
          decision: "accept",
        },
      });
      expect(accepted.status()).toBe(200);
      const item = (
        (await accepted.json()).data as SharedMemoryActorReadModel
      ).shared.items.find(
        (x) => x.status === "active" && x.target === "durable_shared_fact",
      );
      if (!item) throw new Error("Missing active fictional item");
      const correctionText = "Fictional partner correction for a shared fact.";
      const correction = await daniel.request.post(
        `${path}/items/${item.id}/corrections`,
        {
          headers: { "Idempotency-Key": `dependent_correct_${Date.now()}` },
          data: {
            expectedItemVersion: item.version,
            exactText: correctionText,
          },
        },
      );
      expect(correction.status()).toBe(200);
      const partnerBefore = await read(daniel);
      expect(
        partnerBefore.shared.items.find((x) => x.id === item.id)?.status,
      ).toBe("correction_pending");
      const ownerBefore = await read(maya);
      const current = ownerBefore.private.proposal;
      if (!current) throw new Error("Missing fictional correction proposal");
      expect(current.status).toBe("correction_pending");
      await page.reload();
      const oldShared = page.getByLabel("Exact wording under private review");
      await expect(oldShared).toHaveValue(correctionText);
      await expect(
        page.getByRole("button", { name: "Approve for private use" }),
      ).toBeEnabled();
      const oldApprove = page.getByRole("button", {
        name: "Approve exact shared effect",
      });
      await expect(oldApprove).toBeEnabled();
      const learningDraft = page.getByLabel("Wording to review");
      const localLearning = "FICTIONAL_UNSAVED_PRIVATE_LEARNING_B";
      const localShared = "FICTIONAL_UNSAVED_SHARED_CORRECTION_B";
      await learningDraft.fill(localLearning);
      await oldShared.fill(localShared);
      const oldOutcome = (
        await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      const partnerOutcomeBefore = (
        await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      const modelBefore = await db.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      const textA = "FICTIONAL_CORRECTED_OUTCOME_A";
      await page.getByLabel("Private reflection · optional").fill(textA);
      let operationId = "",
        status = 0,
        posts = 0,
        requestKey = "";
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        requestKey = route.request().headers()["idempotency-key"] ?? "";
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        expect(route.request().postDataJSON()).toMatchObject({
          action,
          expectedOutcomeVersion: oldOutcome.version,
          answers: { privateReflection: textA },
        });
        const response = await route.fetch();
        status = response.status();
        expect(status).toBe(200);
        const json = await response.json();
        operationId = json.receipt.operationId;
        expect(json.receipt).toMatchObject({
          commandType: `outcome.${action}`,
          targetId: oldOutcome.outcomeId,
          resultingVersion: oldOutcome.version + 1,
          idempotencyStatus: "created",
        });
        await gate;
        await route.fulfill({ response, json }).catch(() => undefined);
      });
      await page
        .getByRole("button", {
          name:
            action === "submit"
              ? "Submit corrected private version"
              : "Save private draft",
        })
        .click();
      await expect.poll(() => operationId).not.toBe("");
      expect(requestKey).toBeTruthy();
      const outcome = (
        await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      expect(outcome).toMatchObject({
        version: oldOutcome.version + 1,
        status: action === "submit" ? "submitted" : "draft",
        answers: { privateReflection: textA },
      });
      const ownerRows = await db.query(
        `select o.owner_user_id, v.version::int as version, v.status, v.private_reflection, r.id as operation_id, r.actor_user_id, r.command_type, r.idempotency_key from private_outcomes o join private_outcome_versions v on v.outcome_id=o.id and v.fixture_namespace=o.fixture_namespace join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where o.fixture_namespace=$1 and o.case_id=$2 and r.id=$3`,
        [env.DEMO_FIXTURE_NAMESPACE, caseId, operationId],
      );
      expect(ownerRows.rows).toEqual([
        {
          owner_user_id: actor,
          version: oldOutcome.version + 1,
          status: action === "submit" ? "submitted" : "draft",
          private_reflection: textA,
          operation_id: operationId,
          actor_user_id: actor,
          command_type: `outcome.${action}`,
          idempotency_key: requestKey,
        },
      ]);
      const rows = await db.query(
        `select p.current_status as proposal_status,p.current_version::int as proposal_version,i.current_status as item_status,i.current_version::int as item_version,l.current_status as learning_status from shared_memory_proposals p join shared_memory_items i on i.proposal_id=p.id and i.fixture_namespace=p.fixture_namespace join private_learning_proposals l on l.id=p.source_private_proposal_id and l.fixture_namespace=p.fixture_namespace where p.fixture_namespace=$1 and p.id=$2`,
        [env.DEMO_FIXTURE_NAMESPACE, proposal.id],
      );
      const partnerAfter = await read(daniel);
      expect(JSON.stringify(partnerAfter)).not.toContain(textA);
      expect(
        (
          await (
            await daniel.request.get(`/api/cases/${caseId}/outcome`)
          ).json()
        ).data,
      ).toEqual(partnerOutcomeBefore);
      expect(partner).not.toBe(actor);
      release();
      await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
        0,
      );
      await page.waitForTimeout(250);
      const observation = async (label: string) => {
        const locator = page.getByLabel(label);
        const count = await locator.count();
        return {
          count,
          visible: count ? await locator.isVisible() : false,
          value: count ? await locator.inputValue() : null,
          inert: count
            ? await locator.evaluate((element) =>
                Boolean(element.closest("[inert]")),
              )
            : null,
        };
      };
      await expect(
        page.getByRole("link", { name: "Reload private follow-up" }),
      ).toBeVisible();
      await expect(learningDraft).toBeHidden();
      await expect(learningDraft).toHaveValue(localLearning);
      await expect(oldShared).toBeHidden();
      await expect(oldShared).toHaveValue(localShared);
      expect((await observation("Wording to review")).inert).toBe(true);
      expect(
        (await observation("Exact wording under private review")).inert,
      ).toBe(true);
      const body = await page.locator("body").innerText();
      console.log(
        JSON.stringify({
          action,
          db: rows.rows,
          partnerItem: partnerAfter.shared.items.find((x) => x.id === item.id)
            ?.status,
          learning: await observation("Wording to review"),
          shared: await observation("Exact wording under private review"),
          reloadLinks: await page
            .getByRole("link", { name: /reload/i })
            .count(),
          text: body
            .split("\n")
            .filter((line) =>
              /saved|reload|draft|review|unavailable/i.test(line),
            )
            .slice(-25),
          posts,
        }),
      );
      expect(posts).toBe(1);
      const modelAfter = await db.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      expect(modelAfter.rows).toEqual(modelBefore.rows);
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
