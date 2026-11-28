import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { startSession } from "./support/active-room";
import { openNoPlanOutcome } from "./support/outcome-path";

test("[ACTIVE-072] a committed Outcome response cannot read back or update a newer page after unmount", async ({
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
      `outcome_late_success_${Date.now()}`,
    );
    const actor = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const roomId = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data.roomId as string;
    const before = (
      await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    const partnerBefore = (
      await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    await page.goto(`/rooms/${roomId}`);
    const roomDraft = "Fictional Maya Room draft during late Outcome success.";
    await page.getByLabel("Message the room").fill(roomDraft);
    const roomKey = `emorapy:room-draft:v1:${actor}:${roomId}`;
    const storedDraft = () =>
      page.evaluate(
        (key) =>
          JSON.parse(sessionStorage.getItem(key) ?? "null")?.text ?? null,
        roomKey,
      );
    await expect.poll(storedDraft).toBe(roomDraft);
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
    const oldInput = page.getByLabel("Private reflection · optional");
    const savedText = "Fictional private Outcome saved before leaving.";
    await oldInput.fill(savedText);
    const path = `/api/cases/${caseId}/outcomes`;
    await oldInput.evaluate((node, target) => {
      const w = window as unknown as {
        oldInput: Element;
        documentToken: string;
      };
      w.oldInput = node;
      w.documentToken = "same-document";
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const url =
          typeof args[0] === "string"
            ? args[0]
            : args[0] instanceof Request
              ? args[0].url
              : args[0].href;
        if (new URL(url, location.href).pathname === target)
          sessionStorage.setItem("fictional-outcome-success-received", "true");
        return response;
      };
    }, path);
    let posts = 0;
    let received = 0;
    let operationId = "";
    let key = "";
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      key = route.request().headers()["idempotency-key"] ?? "";
      const result = await route.fetch();
      received = result.status();
      expect(received).toBe(200);
      const json = await result.json();
      expect(json.receipt).toMatchObject({
        commandType: "outcome.save",
        targetId: before.outcomeId,
        resultingVersion: before.version + 1,
        idempotencyStatus: "created",
      });
      operationId = json.receipt.operationId;
      await gate;
      await route.fulfill({ response: result, json });
    });
    await page.getByRole("button", { name: "Save private draft" }).click();
    await expect.poll(() => received).toBe(200);
    const saved = await db.query(
      "select r.id, r.actor_user_id, r.idempotency_key, v.private_reflection from operation_receipts r join private_outcome_versions v on v.operation_id=r.id and v.fixture_namespace=r.fixture_namespace where r.fixture_namespace=$1 and r.id=$2",
      [env.DEMO_FIXTURE_NAMESPACE, operationId],
    );
    expect(saved.rows).toEqual([
      {
        id: operationId,
        actor_user_id: actor,
        idempotency_key: key,
        private_reflection: savedText,
      },
    ]);
    await page.getByRole("link", { name: "EMORAPY", exact: true }).click();
    await expect(page).toHaveURL(/\/home$/);
    expect(
      await page.evaluate(
        () => (window as unknown as { documentToken?: string }).documentToken,
      ),
    ).toBe("same-document");
    expect(
      await page.evaluate(
        () =>
          !(window as unknown as { oldInput: Element }).oldInput.isConnected,
      ),
    ).toBe(true);
    const homeInput = page.getByRole("textbox", {
      name: "Start a private chat",
    });
    const homeDraft = "Fictional new Home draft after Outcome unmount.";
    await homeInput.fill(homeDraft);
    await expect.poll(storedDraft).toBe(roomDraft);
    let subsequentReads = 0;
    let reloads = 0;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        request.method() === "GET" &&
        (url.pathname === `/api/cases/${caseId}/outcome` ||
          url.pathname === `/api/cases/${caseId}/learning`)
      )
        subsequentReads++;
      if (request.isNavigationRequest() && request.frame() === page.mainFrame())
        reloads++;
    });
    const late = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" && new URL(r.url()).pathname === path,
    );
    release();
    expect((await late).status()).toBe(200);
    await expect
      .poll(() =>
        page.evaluate(() =>
          sessionStorage.getItem("fictional-outcome-success-received"),
        ),
      )
      .toBe("true");
    const after = (
      await (await maya.request.get(`/api/cases/${caseId}/outcome`)).json()
    ).data;
    expect(after.version).toBe(before.version + 1);
    expect(after.answers.privateReflection).toBe(savedText);
    expect(
      (await (await daniel.request.get(`/api/cases/${caseId}/outcome`)).json())
        .data,
    ).toEqual(partnerBefore);
    expect(posts).toBe(1);
    expect(subsequentReads).toBe(0);
    expect(reloads).toBe(0);
    expect(
      await page.evaluate(
        () => (window as unknown as { documentToken?: string }).documentToken,
      ),
    ).toBe("same-document");
    await expect(homeInput).toHaveValue(homeDraft);
    await expect.poll(storedDraft).toBe(roomDraft);
  } finally {
    release();
    await Promise.all([maya.close(), daniel.close(), db.end()]);
  }
});
