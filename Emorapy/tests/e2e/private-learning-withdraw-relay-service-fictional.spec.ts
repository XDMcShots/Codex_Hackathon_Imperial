import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

test("[ACTIVE-116] fictional withdraw loss preserves drafts and retries the exact request", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const mode = process.env.ACTIVE116_LOSS_MODE;
  if (
    (mode !== "committed" && mode !== "unforwarded") ||
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("isolated fictional profile required");
  const env = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(env.DATABASE_URL);
  const db = new Pool({ connectionString: env.DATABASE_URL });
  const owner = await browser.newContext({ baseURL });
  const partner = await browser.newContext({ baseURL });
  const page = await owner.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await partner.newPage(), "Daniel"),
    ]);
    const caseId = await openNoPlanOutcome(
      owner,
      partner,
      `withdraw116_${mode}_${Date.now()}`,
    );
    const actor = (await (await owner.request.get("/api/me")).json()).data
      .id as string;
    const partnerActor = (await (await partner.request.get("/api/me")).json())
      .data.id as string;
    await page.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(page, "Fictional initial insight");
    await page
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await page.getByRole("button", { name: "Approve for private use" }).click();
    await expect(
      page.getByRole("button", { name: "Withdraw future use" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    const shared = page.getByLabel("Exact wording under private review");
    await expect(shared).toBeVisible();
    await shared.fill("Fictional unsaved shared draft B");
    const reflection = page.getByLabel("Private reflection · optional");
    await reflection.fill("Fictional unsaved private draft B");
    const learningPath = `/api/cases/${caseId}/learning`;
    const initial = (await (await owner.request.get(learningPath)).json()).data;
    const item = initial.memory;
    expect(item.status).toBe("active");
    const partnerRead = await partner.request.get(learningPath);
    expect(partnerRead.status()).toBe(200);
    const partnerBefore = (await partnerRead.json()).data;
    expect(partnerBefore).toBeTruthy();
    const modelBefore = await db.query(
      "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
      [env.DEMO_FIXTURE_NAMESPACE],
    );
    let posts = 0,
      firstStarted = false,
      firstKey = "",
      firstBody = "",
      firstOperation = "",
      secondOperation = "";
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      `**/api/cases/${caseId}/learning/memories/${item.id}/withdraw`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        const request = route.request();
        const key = request.headers()["idempotency-key"] ?? "";
        expect(request.headers()["x-emorapy-expected-principal"]).toBe(actor);
        expect(request.postDataJSON()).toEqual({
          expectedMemoryVersion: item.version,
        });
        if (posts === 1) {
          firstKey = key;
          firstBody = request.postData() ?? "";
          expect(key).toMatch(/^outcome_/);
          if (mode === "committed") {
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            const result = await response.json();
            expect(result.receipt).toMatchObject({
              commandType: "private_memory.withdraw",
              targetId: item.id,
              resultingVersion: item.version + 1,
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
                message: "Fictional response loss.",
              },
            },
          });
          return;
        }
        expect(posts).toBe(2);
        expect(key).toBe(firstKey);
        expect(request.postData()).toBe(firstBody);
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const result = await response.json();
        expect(result.receipt).toMatchObject({
          commandType: "private_memory.withdraw",
          targetId: item.id,
          resultingVersion: item.version + 1,
          idempotencyStatus: mode === "committed" ? "replayed" : "created",
        });
        secondOperation = result.receipt.operationId;
        if (mode === "committed") expect(secondOperation).toBe(firstOperation);
        await route.fulfill({ response, json: result });
      },
    );
    await page.getByRole("button", { name: "Withdraw future use" }).click();
    await expect.poll(() => firstStarted).toBe(true);
    await expect(reflection).toHaveValue("Fictional unsaved private draft B");
    await expect(shared).toHaveValue("Fictional unsaved shared draft B");
    release();
    await expect(
      page.getByText("The withdrawal could not be confirmed.", {
        exact: false,
      }),
    ).toBeVisible();
    expect(posts).toBe(1);
    await expect(reflection).toHaveValue("Fictional unsaved private draft B");
    await expect(shared).toHaveValue("Fictional unsaved shared draft B");
    const midway = await db.query(
      "select current_status,current_version from private_memory_items where fixture_namespace=$1 and id=$2 and owner_user_id=$3",
      [env.DEMO_FIXTURE_NAMESPACE, item.id, actor],
    );
    expect(midway.rows).toEqual([
      {
        current_status: mode === "committed" ? "withdrawn" : "active",
        current_version: String(item.version + (mode === "committed" ? 1 : 0)),
      },
    ]);
    await page.getByRole("button", { name: "Retry withdrawal" }).click();
    await expect.poll(() => posts).toBe(2);
    await expect(
      page.getByText("Future use stopped.", { exact: true }),
    ).toBeVisible();
    await expect(reflection).toHaveValue("Fictional unsaved private draft B");
    await expect(page.getByLabel("Unsaved shared wording")).toHaveValue(
      "Fictional unsaved shared draft B",
    );
    expect(
      (await (await partner.request.get(learningPath)).json()).data,
    ).toEqual(partnerBefore);
    expect(
      (
        await db.query(
          "select receipt_id from model_execution_receipts where fixture_namespace=$1 order by receipt_id",
          [env.DEMO_FIXTURE_NAMESPACE],
        )
      ).rows,
    ).toEqual(modelBefore.rows);
    const versions = await db.query(
      "select version,status from private_memory_item_versions where fixture_namespace=$1 and item_id=$2 order by version",
      [env.DEMO_FIXTURE_NAMESPACE, item.id],
    );
    expect(versions.rows).toEqual([
      { version: String(item.version), status: "active" },
      { version: String(item.version + 1), status: "withdrawn" },
    ]);
    const receipt = await db.query(
      "select actor_user_id,command_type,target_id,resulting_version from operation_receipts where fixture_namespace=$1 and id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, secondOperation],
    );
    expect(receipt.rows).toEqual([
      {
        actor_user_id: actor,
        command_type: "private_memory.withdraw",
        target_id: item.id,
        resulting_version: String(item.version + 1),
      },
    ]);
    expect(partnerActor).not.toBe(actor);
    expect(posts).toBe(2);
  } finally {
    await owner.close();
    await partner.close();
    await db.end();
  }
});
