import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { openNoPlanOutcome } from "./support/outcome-path";

for (const mode of ["later-edit", "no-later-edit"] as const) {
  test(`[ACTIVE-104] stale Outcome ${mode} avoids the failing automatic read and explicit reload shows current state`, async ({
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
      const identity = `outcome_stale_${mode.replaceAll("-", "_")}_${Date.now()}`;
      const caseId = await openNoPlanOutcome(maya, daniel, identity);
      const actor = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const before = (
        await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      const partnerBefore = (
        await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      await page.goto(`/cases/${caseId}/outcome`);
      await page.getByLabel("Did you feel heard?").selectOption("yes");
      await page
        .getByLabel("Was your experience represented accurately enough?")
        .selectOption("yes");
      await page
        .getByLabel("Did the agreement feel realistic?")
        .selectOption("yes");
      await page
        .getByLabel("What effect did the activity or no-plan path have?")
        .selectOption("helped");
      await page
        .getByLabel("Did the agreed communication behavior occur?")
        .selectOption("yes");
      const reflection = page.getByLabel("Private reflection · optional");
      const first = "Fictional A was held before server admission.";
      const later = "Fictional B was typed while A remained in flight.";
      const newer = "Fictional C was saved by the same owner separately.";
      await reflection.fill(first);
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let capturedBody:
        | {
            action: string;
            expectedOutcomeVersion: number;
            expectedPromptSchemaVersion: string;
            answers: Record<string, unknown>;
          }
        | undefined;
      let firstKey = "";
      let posts = 0;
      let status = 0;
      let errorCode = "";
      let failedReadbacks = 0;
      await page.route(`**/api/cases/${caseId}/outcome`, async (route) => {
        if (status !== 409 || route.request().method() !== "GET")
          return route.continue();
        failedReadbacks++;
        await route.fulfill({
          status: 500,
          json: { error: { code: "internal_failure" } },
        });
      });
      await page.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          actor,
        );
        firstKey = route.request().headers()["idempotency-key"] ?? "";
        capturedBody = route.request().postDataJSON();
        await gate;
        const result = await route.fetch();
        status = result.status();
        const json = await result.json();
        errorCode = json.error?.code ?? "";
        await route.fulfill({ response: result, json });
      });
      await page.getByRole("button", { name: "Save private draft" }).click();
      await expect.poll(() => posts).toBe(1);
      expect(capturedBody!.expectedOutcomeVersion).toBe(before.version);
      if (mode === "later-edit") {
        await reflection.fill(later);
        await expect(reflection).toHaveValue(later);
      }
      const otherKey = `${identity}_second_save`;
      const cResponse = await maya.request.post(
        `/api/cases/${caseId}/outcomes`,
        {
          headers: {
            "Idempotency-Key": otherKey,
            "X-Emorapy-Expected-Principal": actor,
          },
          data: {
            ...capturedBody!,
            answers: { ...capturedBody!.answers, privateReflection: newer },
          },
        },
      );
      expect(cResponse.status()).toBe(200);
      const cResult = await cResponse.json();
      expect(cResult.receipt).toMatchObject({
        commandType: "outcome.save",
        targetId: before.outcomeId,
        resultingVersion: before.version + 1,
        idempotencyStatus: "created",
      });
      const rows = await db.query(
        "select r.actor_user_id, r.idempotency_key, v.private_reflection from private_outcome_versions v join operation_receipts r on r.id=v.operation_id and r.fixture_namespace=v.fixture_namespace where v.fixture_namespace=$1 and v.outcome_id=$2 and r.id=$3",
        [
          env.DEMO_FIXTURE_NAMESPACE,
          before.outcomeId,
          cResult.receipt.operationId,
        ],
      );
      expect(rows.rows).toEqual([
        {
          actor_user_id: actor,
          idempotency_key: otherKey,
          private_reflection: newer,
        },
      ]);
      release();
      await expect.poll(() => status).toBe(409);
      expect(errorCode).toBe("stale_version");
      await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(
        0,
      );
      expect(failedReadbacks).toBe(0);
      const actual = (
        await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      expect(actual.version).toBe(before.version + 1);
      expect(actual.answers.privateReflection).toBe(newer);
      expect(
        (
          await (
            await daniel.request.get(`/api/cases/${caseId}/outcome`)
          ).json()
        ).data,
      ).toEqual(partnerBefore);
      expect(posts).toBe(1);
      const originalReceipts = await db.query(
        "select id from operation_receipts where fixture_namespace=$1 and actor_user_id=$2 and command_type='outcome.save' and idempotency_key=$3",
        [env.DEMO_FIXTURE_NAMESPACE, actor, firstKey],
      );
      expect(originalReceipts.rows).toHaveLength(0);
      await expect(reflection).toHaveValue(
        mode === "later-edit" ? later : first,
      );
      await expect(
        page.getByRole("button", { name: "Save private draft" }),
      ).toBeDisabled();
      await expect(
        page.getByText(
          "The private follow-up changed. Your visible edits may not be saved. Copy them before reloading to review the current version.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Reload private follow-up" }),
      ).toBeVisible();
      expect(posts).toBe(1);
      await page
        .getByRole("link", { name: "Reload private follow-up" })
        .click();
      await expect(
        page.getByLabel("Private reflection · optional"),
      ).toHaveValue(newer);
      expect(failedReadbacks).toBe(0);
      expect(posts).toBe(1);
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close(), db.end()]);
    }
  });
}
