import { expect, test, type BrowserContext } from "@playwright/test";
import { Pool } from "pg";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { createActiveRoom, startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;

async function authorizeSharedFrame(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  caseId: string,
  identity: string,
) {
  const roomResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
  }>;
  const proposedResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/charters`,
    {
      headers: { "Idempotency-Key": `${identity}_mention` },
      data: {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: room.data.roomVersion,
        expectedEffectiveCharterVersion: room.data.charter.version,
        expectedPendingCharterVersion: null,
      },
    },
  );
  expect(proposedResponse.status()).toBe(200);
  const proposed = (await proposedResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
    pendingCharter: { version: number };
  }>;
  const approvedResponse = await danielContext.request.post(
    `/api/cases/${caseId}/charters/${proposed.data.pendingCharter.version}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_mention_approve` },
      data: {
        decision: "approve",
        expectedRoomVersion: proposed.data.roomVersion,
        expectedEffectiveCharterVersion: proposed.data.charter.version,
        expectedPendingCharterVersion: proposed.data.pendingCharter.version,
      },
    },
  );
  expect(approvedResponse.status()).toBe(200);
  const approved = (await approvedResponse.json()) as Envelope<{
    roomVersion: number;
    charter: { version: number };
  }>;
  const frameResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/frames/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_shared_frame` },
      data: {
        expectedRoomVersion: approved.data.roomVersion,
        expectedCharterVersion: approved.data.charter.version,
      },
    },
  );
  expect(frameResponse.status()).toBe(200);
}

async function resolveAgreementStage(
  context: BrowserContext,
  caseId: string,
  identity: string,
) {
  const roomResponse = await context.request.get(`/api/cases/${caseId}/room`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
    agreement: null;
    sharedFrame: { id: string; version: number; manifestHash: string };
  }>;
  const response = await context.request.post(
    `/api/cases/${caseId}/agreements/actions`,
    {
      headers: { "Idempotency-Key": `${identity}_skip_agreement` },
      data: {
        action: "skip",
        expectedRoomVersion: room.data.roomVersion,
        expectedLatestAgreementVersion: 0,
        sourceFrameId: room.data.sharedFrame.id,
        sourceFrameVersion: room.data.sharedFrame.version,
        sourceManifestHash: room.data.sharedFrame.manifestHash,
      },
    },
  );
  expect(response.status()).toBe(200);
}

async function openActivityPath(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  identity: string,
) {
  const { caseId } = await createActiveRoom(
    mayaContext,
    danielContext,
    identity,
  );
  await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
  await resolveAgreementStage(mayaContext, caseId, identity);
  return caseId;
}

for (const scenario of [
  "hidden",
  "control",
  "202",
  "204",
  "500",
  "abort",
  "403",
  "404",
  "corrupt-200",
  "readback-failure",
  "redirect",
] as const) {
  test(`[ACTIVE-077] legacy activity ${scenario} response preserves authority and recovery`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("Isolated loopback URL required.");
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let releaseCommand = () => {};
    let releaseRead = () => {};
    let markCommand = () => {};
    const commandHeld = new Promise<void>((resolve) => {
      markCommand = resolve;
    });
    const commandGate = new Promise<void>((resolve) => {
      releaseCommand = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data.id;
      const identity = `activity_recovery_${scenario}_${Date.now()}`;
      const caseId = await openActivityPath(maya, daniel, identity);
      const surfacePath = `/api/cases/${caseId}/repair-plan`;
      const preferencePath = `/api/cases/${caseId}/activity-preferences`;
      let markReload = () => {};
      const reloadAttempt = new Promise<void>((resolve) => {
        markReload = resolve;
      });
      const initial = (await (await maya.request.get(surfacePath)).json()).data;
      const started = await maya.request.post(
        `/api/cases/${caseId}/activity-candidates`,
        {
          headers: { "Idempotency-Key": `${identity}_start` },
          data: initial.startContext,
        },
      );
      expect(started.status()).toBe(200);
      await page.goto(`/cases/${caseId}/repair-plan`);
      if (scenario === "redirect") {
        await page.route(`**/cases/${caseId}/repair-plan`, async (route) => {
          markReload();
          await route.abort();
        });
      }
      await page.bringToFront();
      const select = page
        .getByRole("button", { name: "Select privately" })
        .first();
      await expect(select).toBeVisible();
      let mutations = 0;
      let reads = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path === preferencePath && request.method() === "POST")
          mutations += 1;
        if (path === surfacePath && request.method() === "GET") reads += 1;
      });
      await page.route(`**${preferencePath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
          mayaId,
        );
        markCommand();
        await commandGate;
        if (scenario === "abort") return route.abort("failed");
        if (scenario === "redirect")
          return route.fulfill({
            status: 302,
            headers: { location: "/about" },
            body: "",
          });
        if (scenario === "202" || scenario === "204")
          return route.fulfill({ status: Number(scenario), body: "" });
        if (scenario === "corrupt-200") {
          if (
            process.env.APP_ENV !== "test" ||
            process.env.MODEL_PROVIDER !== "fake"
          )
            throw new Error("Isolated fake environment required.");
          const database = parseTestDatabaseEnvironment(process.env);
          await attestTestDatabaseTarget(database.DATABASE_URL);
          const committed = await route.fetch();
          expect(committed.status()).toBe(200);
          const payload = await committed.json();
          const pool = new Pool({ connectionString: database.DATABASE_URL });
          try {
            const saved = await pool.query(
              `SELECT r.actor_user_id, r.command_type, r.idempotency_key,
                      p.participant_user_id, p.candidate_id
                 FROM operation_receipts r
                 JOIN activity_preferences p ON p.operation_id = r.id
                WHERE r.fixture_namespace = $1 AND p.fixture_namespace = $1
                  AND r.id = $2`,
              [database.DEMO_FIXTURE_NAMESPACE, payload.receipt.operationId],
            );
            expect(saved.rowCount).toBe(1);
            expect(saved.rows[0]).toMatchObject({
              actor_user_id: mayaId,
              command_type: "activity.preference",
              idempotency_key: route.request().headers()["idempotency-key"],
              participant_user_id: mayaId,
              candidate_id: route.request().postDataJSON().candidateId,
            });
          } finally {
            await pool.end();
          }
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: "{",
          });
        }
        if (scenario === "500" || scenario === "403" || scenario === "404")
          return route.fulfill({
            status: Number(scenario),
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "test_action_denied",
                message: "Activity action unavailable.",
              },
            }),
          });
        await route.continue();
      });
      const response = page
        .waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            new URL(r.url()).pathname === preferencePath,
        )
        .catch(() => null);
      if (scenario === "readback-failure") {
        await page.route(
          `**${surfacePath}`,
          async (route) => {
            await route.fulfill({ status: 500, body: "" });
          },
          { times: 1 },
        );
      }
      await select.click();
      await commandHeld;
      if (scenario === "hidden") {
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "visible",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await expect
          .poll(() =>
            page.evaluate(() =>
              document.documentElement.hasAttribute(
                "data-authenticated-page-stale",
              ),
            ),
          )
          .toBe(false);
        await expect(select).toBeDisabled();
        expect(reads).toBe(0);
      }
      releaseCommand();
      if (scenario !== "abort")
        expect((await response)?.status()).toBe(
          scenario === "redirect"
            ? 302
            : scenario === "500" ||
                scenario === "403" ||
                scenario === "404" ||
                scenario === "202" ||
                scenario === "204"
              ? Number(scenario)
              : 200,
        );
      if (scenario === "redirect") {
        await reloadAttempt;
        expect(mutations).toBe(1);
        return;
      }
      if (scenario === "hidden") {
        const check = page.getByRole("button", {
          name: "Check current activity state",
        });
        await expect(check).toBeEnabled();
        expect(reads).toBe(0);
        let markRead = () => {};
        const readHeld = new Promise<void>((resolve) => {
          markRead = resolve;
        });
        const readGate = new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
        await page.route(
          `**${surfacePath}`,
          async (route) => {
            expect(
              route.request().headers()["x-emorapy-expected-principal"],
            ).toBe(mayaId);
            const result = await route.fetch();
            expect(result.status()).toBe(200);
            markRead();
            await readGate;
            await route.fulfill({ response: result }).catch(() => undefined);
          },
          { times: 1 },
        );
        await check.evaluate((button: HTMLButtonElement) => {
          button.click();
          button.click();
        });
        await readHeld;
        await page.waitForTimeout(300);
        expect(reads).toBe(1);
        expect(mutations).toBe(1);
        releaseRead();
        await expect(check).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Selected privately" }),
        ).toBeVisible();
      } else if (scenario === "control") {
        await expect(
          page.getByRole("button", { name: "Selected privately" }),
        ).toBeVisible();
        expect(reads).toBe(1);
      } else if (scenario === "403" || scenario === "404") {
        await expect(
          page.getByText("Activity action unavailable."),
        ).toBeVisible();
        await expect(select).toBeEnabled();
      } else if (scenario === "readback-failure") {
        const check = page.getByRole("button", {
          name: "Check current activity state",
        });
        await expect(check).toBeEnabled();
        await expect(select).toBeDisabled();
        expect(reads).toBe(1);
        await check.click();
        await expect(
          page.getByRole("button", { name: "Selected privately" }),
        ).toBeVisible();
        expect(reads).toBe(2);
      } else {
        await expect(
          page.getByText(
            "The result is unconfirmed. Keep this page open and do not repeat the action.",
          ),
        ).toBeVisible();
        await expect(select).toBeDisabled();
        await expect(
          page.getByRole("button", { name: "Check current activity state" }),
        ).toHaveCount(0);
        expect(reads).toBe(0);
        if (scenario === "corrupt-200") {
          const options = page.getByRole("button", {
            name: "Select privately",
          });
          for (const option of await options.all())
            await expect(option).toBeDisabled();
          await expect(
            page.getByRole("button", {
              name: "No option for me — keep chatting",
            }),
          ).toBeDisabled();
          await expect(
            page.getByText(
              "Your response was saved privately. No partner choice, timing, or reason is shown.",
            ),
          ).toHaveCount(0);
        }
      }
      expect(mutations).toBe(1);
    } finally {
      releaseCommand();
      releaseRead();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}

test("[ACTIVE-077] both mounted principals can select and confirm the same legacy activity", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Isolated loopback URL required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const mayaPage = await maya.newPage();
  const danielPage = await daniel.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const caseId = await openActivityPath(
      maya,
      daniel,
      `activity_bilateral_${Date.now()}`,
    );
    await mayaPage.goto(`/cases/${caseId}/repair-plan`);
    await mayaPage
      .getByRole("button", { name: "Review options privately" })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Cook a simple meal together" }),
    ).toBeVisible();
    await danielPage.goto(`/cases/${caseId}/repair-plan`);
    const card = (page: typeof mayaPage) =>
      page
        .locator("article")
        .filter({
          has: page.getByRole("heading", {
            name: "Cook a simple meal together",
          }),
        })
        .last();
    await card(mayaPage)
      .getByRole("button", { name: "Select privately" })
      .click();
    await expect(
      card(mayaPage).getByRole("button", { name: "Selected privately" }),
    ).toBeVisible();
    await card(danielPage)
      .getByRole("button", { name: "Select privately" })
      .click();
    await expect(
      danielPage.getByText("Exact mutual selection", { exact: true }),
    ).toBeVisible();
    await mayaPage.reload();
    await mayaPage
      .getByRole("button", { name: "Confirm this exact option" })
      .click();
    await expect(
      mayaPage.getByText("Your exact confirmation is saved privately.", {
        exact: false,
      }),
    ).toBeVisible();
    await danielPage
      .getByRole("button", { name: "Confirm this exact option" })
      .click();
    await expect(
      danielPage.getByText(/Shared plan · v1 · candidate v1/),
    ).toBeVisible();
    await mayaPage.reload();
    await expect(
      mayaPage.getByText(/Shared plan · v1 · candidate v1/),
    ).toBeVisible();
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
