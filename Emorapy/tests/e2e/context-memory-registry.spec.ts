import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";

import { createDemoSessionService } from "../../src/server/auth/demo-session-service";
import {
  sessionCookieName,
  signSessionReference,
} from "../../src/server/auth/session-cookie";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { parseDemoSessionEnvironment } from "../../src/server/config/demo-session-environment";
import { createDatabaseConnection } from "../../src/server/data/database";
import { fictionalPrincipalsForReviewerRun } from "../../src/server/data/fixtures/fictional-principals";
import { createRegistryMemoryFixture } from "../integration/support/context-registry-fixture";
import { homeHeading } from "./support/home";

const environment = parseTestDatabaseEnvironment(process.env);
const key = `registry-e2e-${Date.now()}`;
let mayaId = "";
let danielId = "";
const demoEnvironment = parseDemoSessionEnvironment(process.env);
const reviewerRunId = randomUUID();
const principals = fictionalPrincipalsForReviewerRun(
  environment.DEMO_FIXTURE_NAMESPACE,
  reviewerRunId,
);
const sessions = new Map<string, { sessionId: string; expiresAt: Date }>();

async function startSession(page: Page, name: "Maya" | "Daniel") {
  const session = sessions.get(name)!;
  await page.context().addCookies([
    {
      name: sessionCookieName,
      value: signSessionReference(
        session.sessionId,
        demoEnvironment.APP_ENV,
        demoEnvironment.SESSION_SIGNING_SECRET,
      ),
      url: process.env.APP_BASE_URL!,
      httpOnly: true,
      sameSite: "Lax",
      expires: Math.floor(session.expiresAt.getTime() / 1_000),
    },
  ]);
  await page.goto("/home");
  await expect(homeHeading(page, name)).toBeVisible();
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const connection = createDatabaseConnection(environment);
  try {
    const identityService = createDemoSessionService({
      database: connection.database,
      environment: demoEnvironment,
      createReviewerRunId: () => reviewerRunId,
    });
    for (const name of ["Maya", "Daniel"] as const)
      sessions.set(
        name,
        await identityService.replaceReviewerRunSession(
          null,
          name === "Maya" ? "maya" : "daniel",
        ),
      );
    for (let index = 0; index < 7; index += 1) {
      const fixture = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
        now: new Date(),
        keyPrefix: `${key}-${index}`,
        relationshipAlreadyLinked: index > 0,
        principals,
      });
      mayaId = fixture.maya.id;
      danielId = fixture.daniel.id;
      // Keep these task-owned source-review fixtures out of unrelated Home and
      // orientation navigation tests without removing retained domain records.
      await connection.pool.query(
        `insert into relationship_room_preferences (room_id, user_id, archived_at, fixture_namespace)
        select r.id, p.user_id, now(), r.fixture_namespace from relationship_rooms r
        join case_participants p on p.case_id = r.case_id and p.fixture_namespace = r.fixture_namespace
        where r.case_id = $1 and r.fixture_namespace = $2
        on conflict (fixture_namespace, room_id, user_id) do update set archived_at = excluded.archived_at`,
        [fixture.caseId, environment.DEMO_FIXTURE_NAMESPACE],
      );
    }
  } finally {
    await connection.close();
  }
});

for (const name of ["Maya", "Daniel"] as const) {
  test(`[EMO-UX-004B2][NFR-PRIV-001] ${name} opens owner-only metadata, pages without prefetch, and reviews the canonical source`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await startSession(page, name);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/memory/registry"))
        requests.push(request.url());
    });
    const response = await page.goto("/memory");
    const html = await response!.text();
    expect(html).not.toContain("PRIVATE_REFLECTION_CANARY");
    expect(html).not.toContain("Memory ");
    expect(requests).toEqual([]);
    const disclosure = page.locator("details").filter({
      has: page.locator("summary", { hasText: "Confirmed private memories" }),
    });
    const summary = disclosure.locator("summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(disclosure.locator("li")).toHaveCount(6);
    await expect(summary).toBeFocused();
    const first = await disclosure.locator("li").first().textContent();
    const api = await page
      .context()
      .request.get(`/api/memory/registry?collection=private_memories`, {
        headers: {
          "X-Emorapy-Expected-Principal": name === "Maya" ? mayaId : danielId,
        },
      });
    expect(api.status()).toBe(200);
    expect(api.headers()["cache-control"]).toContain("no-store");
    expect(await api.text()).not.toMatch(
      /CANARY|exactText|Clear updates about changed plans/,
    );
    const navigations: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/outcome")) navigations.push(request.url());
    });
    await page.waitForTimeout(300);
    expect(navigations).toEqual([]);
    await disclosure.getByRole("button", { name: /Next records/ }).click();
    await expect(disclosure.locator("li").first()).not.toHaveText(first!);
    await expect(disclosure.locator("li").first()).toBeVisible();
    expect(await disclosure.locator("li").count()).toBeLessThanOrEqual(6);
    const detail = disclosure
      .getByRole("link", { name: /Review at source/ })
      .first();
    const href = await detail.getAttribute("href");
    expect(href).toMatch(/^\/cases\/[a-f0-9-]+\/outcome$/);
    await detail.click();
    await expect(page).toHaveURL(href!);
    await expect(
      page.getByRole("heading", {
        name: "Your experience does not have to match theirs.",
      }),
    ).toBeVisible();
  });
}

test("[EMO-UX-004B2] independent section failure/retry, stale expiry and superseded-response rejection", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await startSession(page, "Maya");
  await page.goto("/memory");
  const privateList = page.locator("details").filter({
    has: page.locator("summary", { hasText: "Confirmed private memories" }),
  });
  await privateList.locator("summary").click();
  await expect(privateList.locator("li")).toHaveCount(6);
  let fail = true;
  await page.route(
    "**/api/memory/registry?collection=shared_memories*",
    async (route) => {
      if (fail)
        await route.fulfill({
          status: 503,
          json: { error: { code: "internal_failure" } },
        });
      else await route.continue();
    },
  );
  const sharedList = page.locator("details").filter({
    has: page.locator("summary", { hasText: "Shared relationship memory" }),
  });
  await sharedList.locator("summary").click();
  await expect(sharedList.getByText(/could not load/)).toBeVisible();
  await expect(privateList.locator("li")).toHaveCount(6);
  await expect(
    page.getByRole("heading", { name: "Shared context", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Open Trust Ledger/ }),
  ).toHaveCount(0);
  fail = false;
  await sharedList.getByRole("button", { name: "Refresh this list" }).click();
  await expect(sharedList.getByText("Nothing here yet.")).toBeVisible();

  // A short server freshness duration proves destination suppression without
  // advancing a browser wall clock or renewing permission locally.
  await page.route(
    "**/api/memory/registry?collection=private_memories*",
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.freshForMs = 400;
      await route.fulfill({ response, json: body });
    },
  );
  await privateList.getByRole("button", { name: "Refresh this list" }).click();
  await expect(privateList.getByText(/may be out of date/)).toBeVisible();
  await expect(
    privateList.getByRole("link", { name: /Review at source/ }),
  ).toHaveCount(0);
  await page.unroute("**/api/memory/registry?collection=private_memories*");
  // Closing while a response is delayed must not leave hidden source records.
  await page.route(
    "**/api/memory/registry?collection=private_memories*",
    async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 250));
      await route.fulfill({ response });
    },
  );
  await privateList.getByRole("button", { name: "Refresh this list" }).click();
  await privateList.locator("summary").click();
  await page.waitForTimeout(400);
  await expect(privateList.locator("li")).toHaveCount(0);
});

test("[EMO-UX-004B2][NFR-A11Y-001] disclosures and populated rows support keyboard, narrow screens and 200% text", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await startSession(page, "Maya");
  await page.goto("/memory");
  for (const viewport of [
    { width: 1440, height: 1024 },
    { width: 390, height: 844 },
    { width: 360, height: 800 },
    { width: 320, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    for (const summary of await page.locator("details summary").all()) {
      expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      if ((await summary.locator("..").getAttribute("open")) === null)
        await summary.click();
    }
    const populated = page.locator("details").filter({
      has: page.locator("summary", { hasText: "Confirmed private memories" }),
    });
    await expect(populated.locator("li")).toHaveCount(6);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    for (const action of await populated.locator("button, a").all())
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const results = await new AxeBuilder({ page }).analyze();
    expect(
      results.violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious",
      ),
    ).toEqual([]);
  }
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  for (const action of await page
    .locator("details[open] button, details[open] a, details summary")
    .all())
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("[EMO-UX-004B2][NFR-PRIV-001] actual PostgreSQL section cancellation preserves Private review and recovers", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await startSession(page, "Maya");
  await page.goto("/memory");
  const pool = new Pool({ connectionString: environment.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("lock table context_capsules in access exclusive mode");
    const capsuleList = page.locator("details").filter({
      has: page.locator("summary", {
        hasText: "Your reviewable Context Capsules",
      }),
    });
    await capsuleList.locator("summary").click();
    await expect(capsuleList.getByText(/could not load/)).toBeVisible();
    const privateList = page.locator("details").filter({
      has: page.locator("summary", { hasText: "Confirmed private memories" }),
    });
    await privateList.locator("summary").click();
    await expect(privateList.locator("li")).toHaveCount(6);
    await client.query("rollback");
    await capsuleList
      .getByRole("button", { name: "Refresh this list" })
      .click();
    await expect(capsuleList.locator("li")).toHaveCount(6);
  } finally {
    await client.query("rollback");
    client.release();
    await pool.end();
  }
});

test("[EMO-UX-004B2][NFR-PRIV-001] populated records cannot survive another-tab account switch or sign-out", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await startSession(page, "Maya");
  await page.goto("/memory");
  const memories = page.locator("details").filter({
    has: page.locator("summary", { hasText: "Confirmed private memories" }),
  });
  await memories.locator("summary").click();
  await expect(memories.locator("li")).toHaveCount(6);
  const mayaReference = await memories
    .locator("li")
    .first()
    .locator("p")
    .first()
    .textContent();
  const other = await page.context().newPage();
  try {
    // The local chooser intentionally selects global seed accounts. Use the
    // actual issued reciprocal reviewer session to keep this fixture isolated.
    await startSession(other, "Daniel");
    await page.bringToFront();
    // Headless Chromium does not consistently emit the native focus event
    // when activating a tab; exercise the same revisit signal as account-transition.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      page.getByRole("heading", { name: "Private to Daniel" }),
    ).toBeVisible();
    await expect(memories.locator("li")).toHaveCount(0);
    await memories.locator("summary").click();
    await expect(memories.locator("li")).toHaveCount(6);
    expect(await memories.textContent()).not.toContain(mayaReference!);
    const signedOut = await page.context().request.delete("/api/session");
    expect(signedOut.status()).toBe(200);
    await memories.getByRole("button", { name: "Refresh this list" }).click();
    await expect(page).toHaveURL(/\/start$/);
    await expect(
      page.getByRole("link", { name: /Review at source/ }),
    ).toHaveCount(0);
  } finally {
    await other.close();
  }
});
