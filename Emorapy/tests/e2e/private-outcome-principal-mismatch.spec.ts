import {
  expect,
  test,
  type Browser,
  type BrowserContext,
} from "@playwright/test";
import { Pool } from "pg";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import type { SharedMemoryActorReadModel } from "@/shared/contracts/memory";
import { startSession } from "./support/active-room";
import {
  openNoPlanOutcome,
  submitEligibleOutcome,
} from "./support/outcome-path";

async function memory(context: BrowserContext, caseId: string) {
  const response = await context.request.get(
    `/api/cases/${caseId}/shared-memory`,
  );
  expect(response.status()).toBe(200);
  return (await response.json()).data as SharedMemoryActorReadModel;
}

async function setup(browser: Browser, baseURL: string, label: string) {
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const observer = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partner = await daniel.newPage();
  const observerPage = await observer.newPage();
  await Promise.all([
    startSession(page, "Maya"),
    startSession(partner, "Daniel"),
    startSession(observerPage, "Maya"),
  ]);
  const caseId = await openNoPlanOutcome(
    maya,
    daniel,
    `outcome_actor_${label}_${Date.now()}`,
  );
  for (const [current, insight] of [
    [page, "MAYA_FICTIONAL_PRIVATE_OUTCOME_CANARY"],
    [partner, "DANIEL_FICTIONAL_PRIVATE_OUTCOME_CANARY"],
  ] as const) {
    await current.goto(`/cases/${caseId}/outcome`);
    await submitEligibleOutcome(current, insight);
    await current
      .getByRole("button", { name: "Draft a private memory note" })
      .click();
    await current.getByLabel("Wording to review").fill(insight);
    await current
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await expect(
      current.getByText(
        "Your private proposal wording was saved as a new unapproved version.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      current.getByRole("button", { name: "Review exact shared effect" }),
    ).toBeVisible();
  }
  const mayaMemory = await memory(observer, caseId);
  const danielMemory = await memory(daniel, caseId);
  expect(mayaMemory.private.source).not.toBeNull();
  expect(danielMemory.private.source).not.toBeNull();
  expect(mayaMemory.private.source!.exactText).toBe(
    "MAYA_FICTIONAL_PRIVATE_OUTCOME_CANARY",
  );
  expect(danielMemory.private.source!.exactText).toBe(
    "DANIEL_FICTIONAL_PRIVATE_OUTCOME_CANARY",
  );
  expect(mayaMemory.private.source!.privateProposalVersion).toBe(
    danielMemory.private.source!.privateProposalVersion,
  );
  expect(mayaMemory.private.proposal).toBeNull();
  expect(danielMemory.private.proposal).toBeNull();
  const mayaId = (await (await maya.request.get("/api/me")).json()).data
    .id as string;
  const danielId = (await (await daniel.request.get("/api/me")).json()).data
    .id as string;
  expect(mayaId).not.toBe(danielId);
  return {
    maya,
    daniel,
    observer,
    page,
    caseId,
    mayaId,
    danielId,
    danielMemory,
  };
}

test("[PB-001B] a switched principal cannot create another owner's proposal from a mounted private outcome", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const database = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(database.DATABASE_URL);
  const pool = new Pool({ connectionString: database.DATABASE_URL });
  const context = await setup(browser, baseURL, "switch");
  const {
    maya,
    daniel,
    observer,
    page,
    caseId,
    mayaId,
    danielId,
    danielMemory,
  } = context;
  try {
    const switched = await maya.request.post("/api/demo/session", {
      data: { fictionalPrincipalKey: "daniel" },
    });
    expect(switched.status()).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      danielId,
    );
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/shared-memory`,
    );
    await page
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    const response = await responsePromise;
    const payload = response.status() === 200 ? await response.json() : null;
    const mayaAfter = await memory(observer, caseId);
    const danielAfter = await memory(daniel, caseId);
    let receiptActor: string | null = null;
    if (payload?.receipt?.operationId) {
      const receipt = await pool.query<{ actor_user_id: string }>(
        "select actor_user_id from operation_receipts where id = $1",
        [payload.receipt.operationId],
      );
      receiptActor = receipt.rows[0]?.actor_user_id ?? null;
    }
    const displayedText = await page
      .getByLabel("Exact wording under private review")
      .inputValue({ timeout: 1_000 })
      .catch(() => null);
    console.log(
      JSON.stringify({
        expectedActor: mayaId,
        actualActor: danielId,
        requestExpectedActor:
          response.request().headers()["x-emorapy-expected-principal"] ?? null,
        status: response.status(),
        receiptActor,
        mayaProposal: mayaAfter.private.proposal?.id ?? null,
        danielProposal: danielAfter.private.proposal?.id ?? null,
        displayedDanielSource:
          displayedText === danielMemory.private.source?.exactText,
      }),
    );
    expect
      .soft(response.request().headers()["x-emorapy-expected-principal"])
      .toBe(mayaId);
    expect.soft(response.status()).toBe(401);
    expect.soft(receiptActor).not.toBe(danielId);
    expect.soft(danielAfter.private.proposal).toBeNull();
    expect.soft(displayedText).not.toBe(danielMemory.private.source?.exactText);
    expect(mayaAfter.private.proposal).toBeNull();
  } finally {
    await Promise.all([
      maya.close(),
      daniel.close(),
      observer.close(),
      pool.end(),
    ]);
  }
});

async function fillOutcomeDraft(page: import("@playwright/test").Page) {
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
  await page
    .getByLabel("Possible insight · still private")
    .fill("MAYA_PRIVATE_DRAFT_CANARY");
}

for (const switchActor of [true, false]) {
  test(`[ACTIVE-072] private outcome draft save ${switchActor ? "denies a switched principal" : "succeeds for the mounted principal"}`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const observer = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
        startSession(await observer.newPage(), "Maya"),
      ]);
      const caseId = await openNoPlanOutcome(
        maya,
        daniel,
        `outcome_save_${switchActor}_${Date.now()}`,
      );
      const mayaId = (await (await observer.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      await page.goto(`/cases/${caseId}/outcome`);
      await fillOutcomeDraft(page);
      const beforeMaya = (
        await (
          await observer.request.get(`/api/cases/${caseId}/outcome`)
        ).json()
      ).data;
      const beforeDaniel = (
        await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      expect(beforeMaya.version).toBe(beforeDaniel.version);
      if (switchActor) {
        expect(
          (
            await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            })
          ).status(),
        ).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
      }
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/cases/${caseId}/outcomes`,
      );
      await page.getByRole("button", { name: "Save private draft" }).click();
      const response = await responsePromise;
      expect(response.request().headers()["x-emorapy-expected-principal"]).toBe(
        mayaId,
      );
      expect(response.status()).toBe(switchActor ? 401 : 200);
      const afterMaya = (
        await (
          await observer.request.get(`/api/cases/${caseId}/outcome`)
        ).json()
      ).data;
      const afterDaniel = (
        await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
      ).data;
      expect(afterDaniel.version).toBe(beforeDaniel.version);
      if (switchActor) {
        expect(afterMaya.version).toBe(beforeMaya.version);
      } else {
        expect(afterMaya.version).toBeGreaterThan(beforeMaya.version);
        expect(afterMaya.answers.shareableInsightDraft).toBe(
          "MAYA_PRIVATE_DRAFT_CANARY",
        );
      }
    } finally {
      await Promise.all([maya.close(), daniel.close(), observer.close()]);
    }
  });
}

test("[ACTIVE-072] an observed denial remains hidden when an earlier private read returns late", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const { maya, daniel, observer, page, caseId } = await setup(
    browser,
    baseURL,
    "late",
  );
  await page
    .getByRole("button", { name: "Review exact shared effect" })
    .click();
  await expect(
    page.getByLabel("Exact wording under private review"),
  ).toBeVisible();
  const previousProposal = (await memory(observer, caseId)).private.proposal;
  expect(previousProposal).not.toBeNull();
  let releaseRead: () => void = () => {};
  const readReleased = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let markReadHeld: () => void = () => {};
  let lateReadDelivered = false;
  const readHeld = new Promise<void>((resolve) => {
    markReadHeld = resolve;
  });
  let markReadFinished: () => void = () => {};
  const readFinished = new Promise<void>((resolve) => {
    markReadFinished = resolve;
  });
  try {
    await page.route(`**/api/cases/${caseId}/shared-memory`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      body.data.private.proposal = {
        ...previousProposal,
        exactText: "LATE_PRIVATE_RESPONSE_CANARY",
      };
      markReadHeld();
      await readReleased;
      try {
        await route.fulfill({ response, json: body });
        lateReadDelivered = true;
      } catch {
        // A navigation may cancel the held request before delivery.
      }
      markReadFinished();
    });
    await page.route("**/*", async (route) => {
      if (!route.request().isNavigationRequest()) return route.fallback();
      await route.abort("aborted").catch(() => undefined);
    });
    await page.route(`**/api/cases/${caseId}/outcomes`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "unauthorized" } }),
      });
    });
    await page.getByLabel("Wording to review").fill("MAYA_LATE_READ_CANARY");
    await page
      .getByRole("button", { name: "Save wording", exact: true })
      .click();
    await readHeld;
    const denial = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/cases/${caseId}/outcomes`,
    );
    await page.getByRole("button", { name: "Save private draft" }).click();
    expect((await denial).status()).toBe(401);
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.getAttribute(
            "data-authenticated-principal-invalid",
          ),
        ),
      )
      .toBe("true");
    releaseRead();
    await readFinished;
    expect(lateReadDelivered).toBe(true);
    await expect(
      page.getByLabel("Exact wording under private review"),
    ).not.toHaveValue("LATE_PRIVATE_RESPONSE_CANARY");
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.body).visibility),
      )
      .toBe("hidden");
    expect(
      await page.evaluate(() =>
        document.documentElement.getAttribute(
          "data-authenticated-principal-invalid",
        ),
      ),
    ).toBe("true");
  } finally {
    releaseRead();
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});

test("[PB-001B] the mounted outcome can create its own private proposal", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const context = await setup(browser, baseURL, "same");
  const { maya, daniel, observer, page, caseId } = context;
  try {
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/cases/${caseId}/shared-memory`,
    );
    await page
      .getByRole("button", { name: "Review exact shared effect" })
      .click();
    expect((await responsePromise).status()).toBe(200);
    expect((await memory(observer, caseId)).private.proposal).not.toBeNull();
    expect((await memory(daniel, caseId)).private.proposal).toBeNull();
  } finally {
    await Promise.all([maya.close(), daniel.close(), observer.close()]);
  }
});
