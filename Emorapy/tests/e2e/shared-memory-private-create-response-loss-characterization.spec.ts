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

for (const mode of ["committed", "not-forwarded"] as const) {
  test(`[ACTIVE-105] private proposal create ${mode} response loss requires exact retry`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("isolated fictional fake profile required");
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
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const partner = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(actor).not.toBe(partner);
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `create_loss_${mode}_${Date.now()}`,
      );
      await page.goto(`/cases/${caseId}/outcome`);
      await submitEligibleOutcome(
        page,
        "FICTIONAL_CREATE_RESPONSE_LOSS_INSIGHT",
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
      const ownerBefore = await read(maya);
      const partnerBefore = await read(daniel);
      const source = ownerBefore.private.source;
      if (!source) throw new Error("Missing fictional source");
      expect(ownerBefore.private.proposal).toBeNull();
      expect(ownerBefore.private.availableActions).toContain("create_proposal");
      const modelBefore = await db.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      const requests: Array<{ key: string; body: string; actor: string }> = [];
      const firstReceipts: Array<{ operationId: string; targetId: string }> =
        [];
      let secondStatus = 0;
      const secondReceipts: Array<{
        operationId: string;
        targetId: string;
        idempotencyStatus: string;
      }> = [];
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const request = route.request();
        requests.push({
          key: request.headers()["idempotency-key"] ?? "",
          body: request.postData() ?? "",
          actor: request.headers()["x-emorapy-expected-principal"] ?? "",
        });
        expect(requests.at(-1)?.actor).toBe(actor);
        if (requests.length === 1) {
          if (mode === "committed") {
            const real = await route.fetch();
            expect(real.status()).toBe(200);
            const result = await real.json();
            expect(result.receipt).toMatchObject({
              commandType: "shared_memory.create_proposal",
              idempotencyStatus: "created",
              resultingVersion: 1,
            });
            firstReceipts.push(result.receipt);
          }
          await route.fulfill({
            status: 500,
            json: {
              error: {
                code: "internal_failure",
                message: "The shared-memory change was not saved.",
              },
            },
          });
          return;
        }
        expect(requests.length).toBe(2);
        const real = await route.fetch();
        secondStatus = real.status();
        const result = await real.json();
        if (result.receipt) secondReceipts.push(result.receipt);
        await route.fulfill({ response: real, json: result });
      });
      const createButton = page.getByRole("button", {
        name: "Review exact shared effect",
      });
      await expect(createButton).toBeVisible();
      const firstResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === path,
      );
      await createButton.click();
      expect((await firstResponse).status()).toBe(500);
      expect(requests).toHaveLength(1);
      expect(JSON.parse(requests[0]!.body)).toEqual({
        expectedPrivateProposalVersion: source.privateProposalVersion,
        target: "case_limited_perspective",
      });
      const ownerAfterFirst = await read(maya);
      const partnerAfterFirst = await read(daniel);
      if (mode === "committed") {
        expect(ownerAfterFirst.private.proposal).toMatchObject({
          id: firstReceipts[0]?.targetId,
          status: "draft",
          target: "case_limited_perspective",
          version: 1,
        });
      } else expect(ownerAfterFirst.private.proposal).toBeNull();
      expect(partnerAfterFirst).toEqual(partnerBefore);
      await expect(
        page.getByText("Your private draft request could not be confirmed."),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Retrying may create this private draft for the first time. Creating a draft does not share it with your partner.",
        ),
      ).toBeVisible();
      await expect(createButton).toBeDisabled();
      await expect(
        page.getByRole("radio", { name: /Shared fact/ }),
      ).toBeDisabled();
      await expect(
        page.getByRole("radio", { name: /This case only/ }),
      ).toBeChecked();
      expect(requests).toHaveLength(1);
      await page
        .getByRole("button", { name: "Retry same draft request" })
        .click();
      await expect.poll(() => requests.length).toBe(2);
      await expect.poll(() => secondStatus).toBe(200);
      expect(requests[1]).toEqual(requests[0]);
      expect(secondReceipts[0]).toMatchObject({
        idempotencyStatus: mode === "committed" ? "replayed" : "created",
      });
      if (mode === "committed")
        expect(secondReceipts[0]?.operationId).toBe(
          firstReceipts[0]?.operationId,
        );
      await expect(
        page.getByText(
          "A private shared-memory draft was created. Your partner still cannot see it.",
        ),
      ).toBeVisible();
      const ownerAfter = await read(maya);
      const partnerAfter = await read(daniel);
      expect(ownerAfter.private.proposal).toMatchObject({
        status: "draft",
        target: "case_limited_perspective",
        version: 1,
      });
      expect(partnerAfter).toEqual(partnerBefore);
      const proposalId = ownerAfter.private.proposal?.id;
      const rows = await db.query(
        "select r.actor_user_id,r.idempotency_key,r.command_type,r.target_id,r.id from operation_receipts r where r.fixture_namespace=$1 and r.target_id=$2 and r.command_type='shared_memory.create_proposal'",
        [env.DEMO_FIXTURE_NAMESPACE, proposalId],
      );
      expect(rows.rows).toEqual([
        {
          actor_user_id: actor,
          idempotency_key: requests[0]!.key,
          command_type: "shared_memory.create_proposal",
          target_id: proposalId,
          id:
            mode === "committed"
              ? firstReceipts[0]?.operationId
              : secondReceipts[0]?.operationId,
        },
      ]);
      const decisions = await db.query(
        "select count(*)::int as count from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2",
        [env.DEMO_FIXTURE_NAMESPACE, proposalId],
      );
      expect(decisions.rows[0].count).toBe(0);
      const modelAfter = await db.query(
        "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
        [env.DEMO_FIXTURE_NAMESPACE],
      );
      expect(modelAfter.rows).toEqual(modelBefore.rows);
      expect(requests).toHaveLength(2);
    } finally {
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
