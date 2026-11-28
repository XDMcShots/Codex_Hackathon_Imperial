import { test } from "./support/isolated-fictional-app";
import AxeBuilder from "@axe-core/playwright";
import { expect } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;

for (const failure of ["lost_ack", "readback_failed"] as const) {
  test(`[EMO-ACTIVE-045] saved draft with ${failure} recovers by GET only`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(75_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const identity = `agr045_${failure}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    try {
      const page = await maya.newPage();
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      await authorizeSharedFrame(maya, daniel, caseId, identity);
      const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
      expect(roomResponse.status()).toBe(200);
      const { data: room } = (await roomResponse.json()) as Envelope<{
        roomId: string;
      }>;
      // This case isolates command/readback failure. A Room event is a separate
      // freshness hold and must not race the deliberately failed command GET.
      await page.addInitScript(() => {
        class QuietEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            queueMicrotask(() => {
              if (this.readyState === 2) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: QuietEventSource,
        });
      });
      await page.goto(`/cases/${caseId}/room`);
      await openDetailsPath(page, "Agreement", "Working accord");
      await page.getByRole("button", { name: "Write exact proposal" }).click();
      await page
        .getByLabel("Exact agreement wording")
        .fill("UNSENT_AGR045_TERMS");
      let posts = 0;
      let denyReadback = false;
      await page.route(`**/api/rooms/${room.roomId}`, async (route) => {
        if (denyReadback)
          await route.fulfill({
            status: 503,
            json: { error: { code: "internal_failure" } },
          });
        else await route.continue();
      });
      await page.route(
        `**/api/cases/${caseId}/agreements/drafts`,
        async (route) => {
          posts++;
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          if (failure === "lost_ack") await route.abort("failed");
          else {
            denyReadback = true;
            await route.fulfill({ response });
          }
        },
      );
      await page.getByRole("button", { name: "Draft with Emorapy" }).click();
      await expect(
        page.getByText(
          failure === "lost_ack"
            ? "The draft request was not confirmed. Check saved state before continuing. Ordinary chat and your local text are unchanged."
            : "The draft was saved, but current state could not be loaded. Check saved state; do not generate again.",
        ),
      ).toBeVisible();
      denyReadback = false;
      await page.getByRole("button", { name: "Check saved agreement" }).click();
      await expect(
        page.getByRole("heading", {
          name: "If a plan changes, send a brief update when reasonably able.",
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Accept exact v1" }),
      ).toBeVisible();
      await expect(page.getByLabel("Exact agreement wording")).toHaveValue(
        "UNSENT_AGR045_TERMS",
      );
      await page.reload();
      await openDetailsPath(page, "Agreement", "Working accord");
      await expect(
        page.getByRole("button", { name: "Draft with Emorapy" }),
      ).not.toBeVisible();
      expect(posts).toBe(1);
    } finally {
      await maya.close();
      await daniel.close();
    }
  });
}

async function authorizeSharedFrame(
  mayaContext: Parameters<typeof createActiveRoom>[0],
  danielContext: Parameters<typeof createActiveRoom>[1],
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

test("[EMO-ACTIVE-045] error metadata never grants a second draft command", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(75_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `agr045_envelopes_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    await authorizeSharedFrame(maya, daniel, caseId, identity);
    const errors = [
      ...[
        "model_unavailable",
        "budget_exhausted",
        "rate_limited",
        "invalid_model_output",
        "output_limit",
        "retryable_failure",
        "delivery_unknown",
        "forbidden",
      ].map((code) => ({
        error: {
          code,
          retryable: true,
          recoveryScope: "application",
          recoveryDisposition: "none",
          mayHaveDispatched: false,
        },
      })),
      {},
      {
        error: {
          retryable: true,
          recoveryContractVersion: "unsupported",
          recoveryDisposition: "new_generation_same_trigger",
        },
      },
      {
        error: {
          retryable: true,
          recoveryScope: "attempt",
          recoveryDisposition: "receipt_replay_only",
        },
      },
      "not-json",
    ];
    let posts = 0;
    let responseBody: unknown;
    await page.route(
      `**/api/cases/${caseId}/agreements/drafts`,
      async (route) => {
        posts++;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body:
            typeof responseBody === "string"
              ? responseBody
              : JSON.stringify(responseBody),
        });
      },
    );
    for (const [index, body] of errors.entries()) {
      responseBody = body;
      await page.goto(`/cases/${caseId}/room`);
      await openDetailsPath(page, "Agreement", "Working accord");
      await page.getByRole("button", { name: "Draft with Emorapy" }).click();
      await expect(
        page.getByText(
          "The draft request was not confirmed. Check saved state before continuing. Ordinary chat and your local text are unchanged.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Draft with Emorapy" }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Retry with Emorapy" }),
      ).not.toBeVisible();
      await page.getByRole("button", { name: "Check saved agreement" }).click();
      await expect(
        page.getByText(
          "Current saved agreement state loaded. No AI generation was requested.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Draft with Emorapy" }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Write exact proposal" }),
      ).toBeEnabled();
      await expect(page.getByLabel("Message the room")).toBeEnabled();
      expect(posts).toBe(index + 1);
    }
  } finally {
    await maya.close();
    await daniel.close();
  }
});

test("[EMO-AGR-001..012][S11][NFR-PRIV-001][NFR-A11Y-001] resolves one exact inline agreement without blocking chat or exposing private decisions", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(75_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v5b_browser_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
    );
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    const card = await openDetailsPath(mayaPage, "Agreement", "Working accord");
    await openDetailsPath(danielPage, "Agreement");
    const roomUrl = mayaPage.url();
    await expect(
      mayaPage.getByText("Make expectations explicit", { exact: true }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    await mayaPage.getByRole("button", { name: "Draft with Emorapy" }).click();
    const exactProposal =
      "If a plan changes, send a brief update when reasonably able.";
    await expect(
      mayaPage.getByRole("heading", { name: exactProposal }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("heading", { name: exactProposal }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("Awaiting separate decisions", { exact: true }),
    ).toBeVisible();
    expect(mayaPage.url()).toBe(roomUrl);

    await mayaPage.getByRole("button", { name: "Accept exact v1" }).click();
    await expect(
      mayaPage.getByText("Your acceptance is saved privately.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Change to revision request" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Change to do not accept" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Accept exact v1" }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "Your acceptance is saved privately.",
    );

    await danielPage.getByRole("button", { name: "Accept exact v1" }).click();
    await expect(
      mayaPage.getByText("Exact version jointly active", { exact: true }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText(exactProposal, { exact: true }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();

    const ordinaryDraft = "UNSENT_V5B_ORDINARY_CHAT_DRAFT";
    await mayaPage.getByLabel("Message the room").fill(ordinaryDraft);
    const summary = card.locator(":scope > summary");
    await summary.click();
    await expect(card).not.toHaveAttribute("open", "");
    expect(mayaPage.url()).toBe(roomUrl);
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      ordinaryDraft,
    );
    await summary.click();

    await mayaPage.setViewportSize({ width: 320, height: 720 });
    const overflow = await mayaPage.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    const accessibility = await new AxeBuilder({ page: mayaPage })
      .include("details")
      .analyze();
    expect(accessibility.violations).toEqual([]);

    await danielPage
      .getByRole("button", { name: "Retire active version" })
      .click();
    await expect(
      mayaPage.getByText("Make expectations explicit", { exact: true }),
    ).toBeAttached();
    await openDetailsPath(mayaPage, "Agreement", "Working accord");
    await expect(
      mayaPage.getByText("Make expectations explicit", { exact: true }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      ordinaryDraft,
    );
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-AGR-013..024][S11] keeps human revision, skip, replacement, and reverse-order activation inline", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(75_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v5b_human_browser_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  async function fillProposal(
    page: typeof mayaPage,
    exactText: string,
    purpose: string,
  ) {
    await page.getByLabel("Exact agreement wording").fill(exactText);
    await page.getByLabel("Purpose", { exact: true }).fill(purpose);
    await page
      .getByLabel("Responsibility detail")
      .fill("Both people name the changed expectation.");
    await page.getByLabel("Trigger").fill("A shared expectation changes.");
    await page.getByLabel("Expected action").fill("Send a concise update.");
    await page
      .getByLabel("Fallback")
      .fill("Return to the update later when safely able.");
    await page
      .getByLabel("Review condition")
      .fill("Either participant may request review.");
  }

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
    );
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    await openDetailsPath(mayaPage, "Agreement", "Working accord");
    await openDetailsPath(danielPage, "Agreement");
    await mayaPage
      .getByRole("button", { name: "Write exact proposal" })
      .click();
    const firstText = "Name a changed expectation when reasonably able.";
    await fillProposal(
      mayaPage,
      firstText,
      "Keep the first human proposal explicit.",
    );
    await mayaPage
      .getByRole("button", { name: "Publish exact proposal" })
      .click();

    await expect(
      danielPage.getByText(firstText, { exact: true }),
    ).toBeVisible();
    await danielPage.getByRole("button", { name: "Request revision" }).click();
    await expect(
      mayaPage.getByText("Revision requested", { exact: true }).first(),
    ).toBeAttached();
    await openDetailsPath(mayaPage, "Agreement", "Working accord");
    await expect(
      mayaPage.getByText("Revision requested", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      mayaPage.getByText(
        "This neutral room record does not identify a decision-maker, timing, or reason.",
        { exact: true },
      ),
    ).toBeVisible();

    await mayaPage.getByRole("button", { name: "Skip for now" }).click();
    await expect(
      danielPage.getByText("Skipped for now", { exact: true }).first(),
    ).toBeAttached();
    const danielCard = await openDetailsPath(
      danielPage,
      "Agreement",
      "Working accord",
    );
    await expect(
      danielPage.getByText("Skipped for now", { exact: true }).first(),
    ).toBeVisible();

    await danielPage
      .getByRole("button", { name: "Write exact proposal" })
      .click();
    const replacementText =
      "Name a changed expectation before the shared plan starts.";
    await fillProposal(
      danielPage,
      replacementText,
      "Replace the unresolved first version with exact terms.",
    );
    await danielPage
      .getByRole("button", { name: "Publish exact proposal" })
      .click();
    await expect(
      mayaPage.getByText(replacementText, { exact: true }),
    ).toBeVisible();

    await danielPage.getByRole("button", { name: "Accept exact v2" }).click();
    await expect(
      mayaPage.getByRole("button", { name: "Accept exact v2" }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Accept exact v2" }).click();
    await expect(
      danielPage.getByText("Exact version jointly active", { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByText(replacementText, { exact: true }),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toBeEnabled();
    await danielPage.reload();
    await openDetailsPath(danielPage, "Agreement", "Working accord");
    await expect(
      danielPage.getByText("Exact version jointly active", { exact: true }),
    ).toBeVisible();
    await expect(
      danielPage.getByText(replacementText, { exact: true }),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toBeEnabled();

    const readback = await mayaContext.request.get(`/api/cases/${caseId}/room`);
    expect(readback.status()).toBe(200);
    const room = (await readback.json()) as Envelope<{
      agreement: {
        active: { version: number; supersedesVersion: number | null };
        latestUnresolved: { resolutionKind: string };
      };
    }>;
    expect(room.data.agreement).toMatchObject({
      active: { version: 2, supersedesVersion: 1 },
      latestUnresolved: { resolutionKind: "skipped" },
    });
    await expect(danielCard).toHaveAttribute("open", "");
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-ACTIVE-006][S11] removes stale pending Agreement content and actions without interrupting chat", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(75_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v8b10_invalidation_browser_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
    );
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    await openDetailsPath(mayaPage, "Agreement", "Working accord");
    await openDetailsPath(danielPage, "Agreement");
    await mayaPage.getByRole("button", { name: "Draft with Emorapy" }).click();
    const staleExactText =
      "If a plan changes, send a brief update when reasonably able.";
    await expect(
      mayaPage.getByRole("heading", { name: staleExactText }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("heading", { name: staleExactText }),
    ).toBeVisible();
    await mayaPage
      .getByLabel("Message the room")
      .fill("UNSENT_V8B10_CHAT_DRAFT");

    const beforeResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(beforeResponse.status()).toBe(200);
    const before = (await beforeResponse.json()) as Envelope<{
      roomVersion: number;
      sharedFrame: {
        sources: Array<{
          claimId: string;
          sourceVersion: number;
          sourceCapsuleVersion: number;
          sourceUserId: string;
          claimType: "perspective";
        }>;
      };
      participants: Array<{ id: string; displayName: string }>;
    }>;
    const mayaId = before.data.participants.find(
      (participant) => participant.displayName === "Maya",
    )?.id;
    const source = before.data.sharedFrame.sources.find(
      (candidate) => candidate.sourceUserId === mayaId,
    );
    if (!source) throw new Error("Expected Maya's shared source.");
    const correctionResponse = await mayaContext.request.post(
      `/api/cases/${caseId}/shared-claims/${source.claimId}/corrections`,
      {
        headers: { "Idempotency-Key": `${identity}_correct_source` },
        data: {
          action: "correct",
          exactText:
            "I experienced the plan change as abrupt, without assigning intent.",
          claimType: source.claimType,
          expectedClaimVersion: source.sourceVersion,
          expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
          expectedRoomVersion: before.data.roomVersion,
        },
      },
    );
    expect(correctionResponse.status()).toBe(200);

    for (const page of [mayaPage, danielPage]) {
      await expect(
        page.getByRole("heading", { name: staleExactText }),
      ).not.toBeVisible();
      await expect(
        page.getByRole("button", { name: "Accept exact v1" }),
      ).not.toBeVisible();
      await expect(page.getByLabel("Message the room")).toBeEnabled();
    }
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      "UNSENT_V8B10_CHAT_DRAFT",
    );

    const afterResponse = await danielContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(afterResponse.status()).toBe(200);
    const afterBody = await afterResponse.text();
    expect(afterBody).not.toContain(staleExactText);
    expect(JSON.parse(afterBody)).toMatchObject({
      data: {
        sharedFrame: null,
        agreement: { pending: null, active: null },
      },
    });
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-AGR-029][EMO-FAIL-002] withholds repeat generation while preserving human continuation and read-only recovery", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(75_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v8b4_retry_browser_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
    );
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await mayaPage.goto(`/cases/${caseId}/room`);
    await openDetailsPath(mayaPage, "Agreement", "Working accord");

    const idempotencyKeys: string[] = [];
    const draftResponses: unknown[] = [];
    await mayaPage.route(
      `**/api/cases/${caseId}/agreements/drafts`,
      async (route) => {
        const headers = { ...route.request().headers() };
        idempotencyKeys.push(headers["idempotency-key"] ?? "");
        if (idempotencyKeys.length === 1) {
          headers["x-emorapy-fake-outcome"] = "invalid_schema";
        }
        const response = await route.fetch({ headers });
        draftResponses.push(await response.json());
        await route.fulfill({ response });
      },
    );

    await mayaPage.getByRole("button", { name: "Draft with Emorapy" }).click();
    await expect(
      mayaPage.getByText(
        "The draft request was not confirmed. Check saved state before continuing. Ordinary chat and your local text are unchanged.",
      ),
    ).toBeVisible();
    expect(draftResponses[0]).toMatchObject({
      error: {
        code: "invalid_model_output",
        retryable: true,
        recoveryDisposition: "none",
      },
    });
    await expect(
      mayaPage.getByRole("button", { name: "Retry with Emorapy" }),
    ).not.toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Write exact proposal" }),
    ).toBeEnabled();

    await expect(
      mayaPage.getByRole("button", { name: "Draft with Emorapy" }),
    ).toBeDisabled();
    await mayaPage
      .getByRole("button", { name: "Check saved agreement" })
      .click();
    await expect(
      mayaPage.getByRole("button", { name: "Draft with Emorapy" }),
    ).not.toBeVisible();
    await mayaPage.reload();
    await openDetailsPath(mayaPage, "Agreement", "Working accord");
    await expect(
      mayaPage.getByRole("button", { name: "Draft with Emorapy" }),
    ).not.toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Write exact proposal" }),
    ).toBeEnabled();
    expect(idempotencyKeys).toHaveLength(1);
    expect(idempotencyKeys[0]).not.toBe("");
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-AGR-031][EMO-FAIL-005] an undelivered request offers readback without another POST", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(75_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v8b4_ambiguous_browser_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
    );
    await authorizeSharedFrame(mayaContext, danielContext, caseId, identity);
    await mayaPage.goto(`/cases/${caseId}/room`);
    await openDetailsPath(mayaPage, "Agreement", "Working accord");

    const idempotencyKeys: string[] = [];
    await mayaPage.route(
      `**/api/cases/${caseId}/agreements/drafts`,
      async (route) => {
        idempotencyKeys.push(
          route.request().headers()["idempotency-key"] ?? "",
        );
        if (idempotencyKeys.length === 1) {
          await route.abort("failed");
          return;
        }
        await route.continue();
      },
    );

    await mayaPage.getByRole("button", { name: "Draft with Emorapy" }).click();
    await expect(
      mayaPage.getByText(
        "The draft request was not confirmed. Check saved state before continuing. Ordinary chat and your local text are unchanged.",
      ),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Write exact proposal" }),
    ).toBeEnabled();

    await expect(
      mayaPage.getByRole("button", { name: "Draft with Emorapy" }),
    ).toBeDisabled();
    await mayaPage
      .getByRole("button", { name: "Check saved agreement" })
      .click();
    await expect(
      mayaPage.getByText(
        "Current saved agreement state loaded. No AI generation was requested.",
      ),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Draft with Emorapy" }),
    ).toBeDisabled();
    expect(idempotencyKeys).toHaveLength(1);
    expect(idempotencyKeys[0]).not.toBe("");
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
