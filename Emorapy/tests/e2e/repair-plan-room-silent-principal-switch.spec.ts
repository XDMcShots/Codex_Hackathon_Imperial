import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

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

async function skipAgreement(
  context: BrowserContext,
  caseId: string,
  identity: string,
) {
  const roomResponse = await context.request.get(`/api/cases/${caseId}/room`);
  expect(roomResponse.status()).toBe(200);
  const room = (await roomResponse.json()) as Envelope<{
    roomVersion: number;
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

async function saveGeneralOptions(page: Page) {
  await page
    .getByRole("button", {
      name: "Use the reviewed general options",
      exact: true,
    })
    .click();
  await expect(page.locator("body")).toContainText(
    "Your private planning preference was saved",
  );
}

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "Requires contextual local profile.",
);

for (const scenario of [
  "room_switch",
  "room_same",
  "standalone_switch",
  "standalone_errors",
  "standalone_focus_same",
  "standalone_guard_double",
  "standalone_guard_invalid",
  "standalone_guard_unmount",
  "standalone_focus_denied",
  "standalone_dispatch_stale",
  "standalone_dispatch_invalid",
  "standalone_dispatch_hidden",
  "standalone_inflight_hidden",
  "standalone_inflight_unmount",
  "standalone_inflight_denied",
  "standalone_inflight_403",
  "standalone_inflight_500",
  "standalone_hidden_only_get",
  "standalone_visible_only_get",
  "standalone_hidden_only_command",
  "standalone_visible_only_command",
  "standalone_hidden_visible_get",
  "standalone_hidden_visible_command",
  "room_held_hidden",
  "room_guard_epoch",
  "room_late_neutral",
  "room_hidden_stale_command",
] as const) {
  test(`[ACTIVE-076][RP-001] ${scenario}`, async ({ baseURL, browser }) => {
    test.setTimeout(60_000);
    if (!baseURL) throw new Error("A local test URL is required.");
    const identity = `repair_plan_silent_switch_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const page = await maya.newPage();
    const partner = await daniel.newPage();
    let releaseOld = () => {};
    let releaseNew = () => {};
    let releaseNavigation = () => {};
    let releaseGuard = () => {};
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(partner, "Daniel"),
      ]);
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const danielId = (await (await daniel.request.get("/api/me")).json()).data
        .id as string;
      expect(mayaId).not.toBe(danielId);
      const { caseId } = await createActiveRoom(maya, daniel, identity, {
        neutralTopic: "A communication difficulty",
      });
      await authorizeSharedFrame(maya, daniel, caseId, identity);
      await skipAgreement(maya, caseId, identity);
      const room = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as { roomId: string };
      await Promise.all([
        page.goto(`/cases/${caseId}/repair-plan`),
        partner.goto(`/cases/${caseId}/repair-plan`),
      ]);
      await page
        .getByRole("button", { name: "Review the shared options privately" })
        .click();
      await expect(
        page.getByRole("heading", { name: "Choose your private fit" }),
      ).toBeVisible();
      await partner.reload();
      await saveGeneralOptions(page);
      await partner.reload();
      await saveGeneralOptions(partner);
      await page.reload();
      await page
        .getByRole("button", { name: "Prepare shared options" })
        .click();
      await expect(
        page.getByRole("heading", {
          name: "Choose privately from the shared options",
        }),
      ).toBeVisible();
      await partner.reload();
      const candidate = partner.getByTestId("repair-plan-candidate").first();
      const candidateTitle = (
        await candidate.getByRole("heading", { level: 4 }).textContent()
      )?.trim();
      if (!candidateTitle) throw new Error("Expected candidate title.");
      await candidate
        .getByRole("button", {
          name: `Mark preferred — ${candidateTitle}`,
          exact: true,
        })
        .click();
      await partner
        .getByRole("button", { name: "Save my private choice" })
        .click();
      await expect(
        partner.getByText("Your private ballot was saved", { exact: false }),
      ).toBeVisible();
      const mayaDesignResponse = await maya.request.get(
        `/api/cases/${caseId}/repair-plan-design`,
      );
      const danielDesignResponse = await daniel.request.get(
        `/api/cases/${caseId}/repair-plan-design`,
      );
      expect(mayaDesignResponse.status()).toBe(200);
      expect(danielDesignResponse.status()).toBe(200);
      const mayaDesign = (await mayaDesignResponse.json()).data;
      const danielDesign = (await danielDesignResponse.json()).data;
      expect(mayaDesign.currentSession.state).toBe("ballot_open");
      expect(mayaDesign.currentSession.actorBallot).toBeNull();
      expect(
        danielDesign.currentSession.actorBallot.preferredCandidateId,
      ).toBeTruthy();
      const danielChoice = danielDesign.currentSession.actorBallot
        .preferredCandidateId as string;
      expect(danielChoice).toBe(danielDesign.currentSession.candidates[0].id);
      if (
        scenario === "standalone_switch" ||
        scenario === "standalone_errors" ||
        scenario === "standalone_focus_same" ||
        scenario === "standalone_guard_double" ||
        scenario === "standalone_guard_invalid" ||
        scenario === "standalone_guard_unmount" ||
        scenario === "standalone_focus_denied" ||
        scenario === "standalone_dispatch_stale" ||
        scenario === "standalone_dispatch_invalid" ||
        scenario === "standalone_dispatch_hidden" ||
        scenario === "standalone_inflight_hidden" ||
        scenario === "standalone_inflight_unmount" ||
        scenario === "standalone_inflight_denied" ||
        scenario === "standalone_inflight_403" ||
        scenario === "standalone_inflight_500" ||
        scenario === "standalone_hidden_only_get" ||
        scenario === "standalone_visible_only_get" ||
        scenario === "standalone_hidden_only_command" ||
        scenario === "standalone_visible_only_command" ||
        scenario === "standalone_hidden_visible_get" ||
        scenario === "standalone_hidden_visible_command"
      ) {
        await page.goto(`/cases/${caseId}/repair-plan`);
        await page.bringToFront();
        const preferredButton = page.getByRole("button", {
          name: `Mark preferred — ${candidateTitle}`,
          exact: true,
        });
        await expect(preferredButton).toBeVisible();
        if (
          scenario === "standalone_hidden_only_get" ||
          scenario === "standalone_visible_only_get" ||
          scenario === "standalone_hidden_only_command" ||
          scenario === "standalone_visible_only_command" ||
          scenario === "standalone_hidden_visible_get" ||
          scenario === "standalone_hidden_visible_command"
        ) {
          const isGet = scenario.endsWith("_get");
          const hidden = scenario.includes("_hidden_");
          const returnVisible = scenario.includes("_hidden_visible_");
          let releaseRead = () => {};
          let markHeld = () => {};
          let releaseFresh = () => {};
          let freshHeld = false;
          let readCount = 0;
          const freshGate = new Promise<void>((resolve) => {
            releaseFresh = resolve;
          });
          const gate = new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
          const held = new Promise<void>((resolve) => {
            markHeld = resolve;
          });
          try {
            if (isGet) {
              const session = mayaDesign.currentSession;
              const saved = await maya.request.put(
                `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/ballot`,
                {
                  headers: {
                    "Idempotency-Key": `${identity}_maya_ballot_external`,
                  },
                  data: {
                    expectedSessionVersion: session.version,
                    expectedCandidateSetVersion: session.candidateSetVersion,
                    expectedBallotVersion: 0,
                    preferredCandidateId: danielChoice,
                    openToCandidateId: null,
                  },
                },
              );
              expect(saved.status()).toBe(200);
              const savedDesign = (await saved.json()).data;
              expect(savedDesign.currentSession.state).toBe("overlap_resolved");
              await page.route(
                `**/api/cases/${caseId}/repair-plan-design`,
                async (route) => {
                  if (route.request().method() !== "GET")
                    return route.continue();
                  const response = await route.fetch();
                  expect(response.status()).toBe(200);
                  readCount += 1;
                  if (readCount > 1) {
                    freshHeld = true;
                    await freshGate;
                    await route.fulfill({ response }).catch(() => undefined);
                    return;
                  }
                  markHeld();
                  await gate;
                  await route.fulfill({ response }).catch(() => undefined);
                },
              );
              await page.evaluate(() =>
                window.dispatchEvent(new Event("focus")),
              );
            } else {
              if (returnVisible) {
                await page.route(
                  `**/api/cases/${caseId}/repair-plan-design`,
                  async (route) => {
                    const response = await route.fetch();
                    freshHeld = true;
                    await freshGate;
                    await route.fulfill({ response }).catch(() => undefined);
                  },
                );
              }
              await preferredButton.click();
              await page.route(
                `**/api/cases/${caseId}/repair-plan-design-sessions/*/ballot`,
                async (route) => {
                  if (route.request().method() !== "PUT")
                    return route.continue();
                  const response = await route.fetch();
                  expect(response.status()).toBe(200);
                  markHeld();
                  await gate;
                  await route.fulfill({ response }).catch(() => undefined);
                },
              );
              await page
                .getByRole("button", { name: "Save my private choice" })
                .click();
            }
            await held;
            if (hidden) {
              await page.evaluate(() => {
                Object.defineProperty(document, "visibilityState", {
                  configurable: true,
                  value: "hidden",
                });
                document.dispatchEvent(new Event("visibilitychange"));
              });
            }
            if (returnVisible) {
              await page.evaluate(() => {
                Object.defineProperty(document, "visibilityState", {
                  configurable: true,
                  value: "visible",
                });
                document.dispatchEvent(new Event("visibilitychange"));
              });
            }
            const responseDelivered = page.waitForResponse((response) => {
              const path = new URL(response.url()).pathname;
              return (
                response.request().method() === (isGet ? "GET" : "PUT") &&
                (isGet
                  ? path === `/api/cases/${caseId}/repair-plan-design`
                  : path.endsWith("/ballot"))
              );
            });
            releaseRead();
            expect((await responseDelivered).status()).toBe(200);
            await page.evaluate(
              () =>
                new Promise<void>((resolve) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                  ),
                ),
            );
            if (hidden) {
              await expect(
                page.getByRole("heading", {
                  name: "Choose privately from the shared options",
                }),
              ).toBeVisible();
              await expect(
                page.getByRole("heading", {
                  name: "A common option can be seen",
                }),
              ).toHaveCount(0);
              if (returnVisible) {
                if (!isGet) {
                  expect(freshHeld).toBe(false);
                  await page
                    .getByRole("button", {
                      name: "Check current planning state",
                    })
                    .click();
                }
                await expect.poll(() => freshHeld).toBe(true);
                releaseFresh();
                await expect(
                  page.getByRole("heading", {
                    name: "A common option can be seen",
                  }),
                ).toBeVisible();
              }
            } else {
              await expect(
                page.getByRole("heading", {
                  name: "A common option can be seen",
                }),
              ).toBeVisible();
            }
          } finally {
            releaseRead();
            releaseFresh();
          }
          return;
        }
        if (
          scenario === "standalone_inflight_hidden" ||
          scenario === "standalone_inflight_unmount" ||
          scenario === "standalone_inflight_denied" ||
          scenario === "standalone_inflight_403" ||
          scenario === "standalone_inflight_500"
        ) {
          let reads = 0;
          let captured = false;
          let releaseRead = () => {};
          const gate = new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
          let navigationStarted = false;
          const navigationGate = new Promise<void>((resolve) => {
            releaseNavigation = resolve;
          });
          await page.route(
            `**/api/cases/${caseId}/repair-plan-design`,
            async (route) => {
              reads += 1;
              if (reads !== 1) return route.continue();
              const response = await route.fetch();
              expect(response.status()).toBe(200);
              captured = true;
              await gate;
              if (
                scenario === "standalone_inflight_403" ||
                scenario === "standalone_inflight_500"
              ) {
                await route
                  .fulfill({
                    status: scenario === "standalone_inflight_403" ? 403 : 500,
                    contentType: "application/json",
                    body: JSON.stringify({ error: { code: "forbidden" } }),
                  })
                  .catch(() => undefined);
              } else {
                await route.fulfill({ response }).catch(() => undefined);
              }
            },
          );
          try {
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await expect.poll(() => captured).toBe(true);
            if (scenario === "standalone_inflight_denied") {
              await page.route(
                `**/cases/${caseId}/repair-plan`,
                async (route) => {
                  if (!route.request().isNavigationRequest())
                    return route.continue();
                  navigationStarted = true;
                  await navigationGate;
                  await route.continue().catch(() => undefined);
                },
              );
              const switched = await maya.request.post("/api/demo/session", {
                data: { fictionalPrincipalKey: "daniel" },
              });
              expect(switched.status()).toBe(200);
            }
            await page.evaluate(() =>
              window.dispatchEvent(new PopStateEvent("popstate")),
            );
            if (scenario === "standalone_inflight_denied") {
              await expect.poll(() => navigationStarted).toBe(true);
            } else {
              await expect
                .poll(() =>
                  page.evaluate(() =>
                    document.documentElement.hasAttribute(
                      "data-authenticated-page-stale",
                    ),
                  ),
                )
                .toBe(false);
              if (scenario === "standalone_inflight_unmount")
                await page.goto("/home");
              else if (scenario === "standalone_inflight_hidden")
                await page.evaluate(() => {
                  Object.defineProperty(document, "visibilityState", {
                    configurable: true,
                    value: "hidden",
                  });
                  document.dispatchEvent(new Event("visibilitychange"));
                });
            }
            releaseRead();
            await page.waitForTimeout(1_000);
            expect(reads).toBe(1);
          } finally {
            releaseRead();
          }
          return;
        }
        if (
          scenario === "standalone_dispatch_stale" ||
          scenario === "standalone_dispatch_invalid" ||
          scenario === "standalone_dispatch_hidden"
        ) {
          await preferredButton.click();
          let commands = 0;
          let reads = 0;
          page.on("request", (request) => {
            const path = new URL(request.url()).pathname;
            if (path.endsWith("/ballot") && request.method() === "PUT")
              commands += 1;
            if (
              path.endsWith("/repair-plan-design") &&
              request.method() === "GET"
            )
              reads += 1;
          });
          await page.evaluate(
            (attribute) => {
              if (attribute === "hidden") {
                Object.defineProperty(document, "visibilityState", {
                  configurable: true,
                  value: "hidden",
                });
                document.dispatchEvent(new Event("visibilitychange"));
                window.dispatchEvent(new Event("focus"));
              } else {
                document.documentElement.setAttribute(attribute, "true");
              }
              const button = Array.from(
                document.querySelectorAll("button"),
              ).find((element) =>
                element.textContent?.includes("Save my private choice"),
              );
              if (!button) throw new Error("Missing ballot command button");
              button.click();
            },
            scenario === "standalone_dispatch_stale"
              ? "data-authenticated-page-stale"
              : scenario === "standalone_dispatch_invalid"
                ? "data-authenticated-principal-invalid"
                : "hidden",
          );
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
          expect(commands).toBe(0);
          expect(reads).toBe(0);
          return;
        }
        if (
          scenario === "standalone_guard_double" ||
          scenario === "standalone_guard_invalid" ||
          scenario === "standalone_guard_unmount" ||
          scenario === "standalone_focus_denied"
        ) {
          const priorPrincipal = await (
            await maya.request.get("/api/me")
          ).json();
          if (scenario === "standalone_focus_denied") {
            const switched = await maya.request.post("/api/demo/session", {
              data: { fictionalPrincipalKey: "daniel" },
            });
            expect(switched.status()).toBe(200);
          }
          const guardGate = new Promise<void>((resolve) => {
            releaseGuard = resolve;
          });
          let guardReads = 0;
          let childReads = 0;
          let childStatus = 0;
          let navigationStarted = false;
          const navigationGate = new Promise<void>((resolve) => {
            releaseNavigation = resolve;
          });
          await page.route("**/api/me", async (route) => {
            guardReads += 1;
            await guardGate;
            if (scenario === "standalone_focus_denied") {
              // Controlled delayed response, authorized before the switch.
              await route
                .fulfill({
                  status: 200,
                  contentType: "application/json",
                  body: JSON.stringify(priorPrincipal),
                })
                .catch(() => undefined);
            } else {
              await route.continue().catch(() => undefined);
            }
          });
          await page.route(`**/cases/${caseId}/repair-plan`, async (route) => {
            if (!route.request().isNavigationRequest()) return route.continue();
            navigationStarted = true;
            await navigationGate;
            await route.continue().catch(() => undefined);
          });
          await page.route(
            `**/api/cases/${caseId}/repair-plan-design`,
            async (route) => {
              childReads += 1;
              const response = await route.fetch();
              childStatus = response.status();
              await route.fulfill({ response }).catch(() => undefined);
            },
          );
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await expect.poll(() => guardReads).toBe(1);
          expect(childReads).toBe(0);
          if (scenario === "standalone_focus_denied") {
            releaseGuard();
            await expect.poll(() => childStatus).toBe(401);
            await expect.poll(() => navigationStarted).toBe(true);
          } else if (scenario === "standalone_guard_invalid") {
            await page.evaluate(async () => {
              const root = document.documentElement;
              root.setAttribute("data-authenticated-principal-invalid", "true");
              await Promise.resolve();
              root.removeAttribute("data-authenticated-principal-invalid");
              await Promise.resolve();
            });
            releaseGuard();
            await expect
              .poll(() =>
                page.evaluate(() =>
                  document.documentElement.hasAttribute(
                    "data-authenticated-page-stale",
                  ),
                ),
              )
              .toBe(false);
            expect(childReads).toBe(0);
            return;
          } else if (scenario === "standalone_guard_unmount") {
            await page.goto("/home");
            releaseGuard();
            await page.evaluate(
              () =>
                new Promise<void>((resolve) =>
                  requestAnimationFrame(() => resolve()),
                ),
            );
            expect(childReads).toBe(0);
            return;
          } else {
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await expect.poll(() => guardReads).toBe(2);
            expect(childReads).toBe(0);
            releaseGuard();
            await expect.poll(() => childStatus).toBe(200);
            await expect
              .poll(() =>
                page.evaluate(() =>
                  document.documentElement.hasAttribute(
                    "data-authenticated-page-stale",
                  ),
                ),
              )
              .toBe(false);
            await expect(preferredButton).toBeVisible();
            await expect(
              page.getByRole("button", {
                name: `Preferred ✓ — ${candidateTitle}`,
                exact: true,
              }),
            ).toHaveCount(0);
          }
          expect(childReads).toBe(1);
          return;
        }
        if (scenario === "standalone_focus_same") {
          await page.waitForLoadState("networkidle");
          let focusReads = 0;
          page.on("request", (request) => {
            if (
              request.method() === "GET" &&
              new URL(request.url()).pathname ===
                `/api/cases/${caseId}/repair-plan-design`
            )
              focusReads += 1;
          });
          const session = mayaDesign.currentSession;
          const vote = await maya.request.put(
            `/api/cases/${caseId}/repair-plan-design-sessions/${session.id}/ballot`,
            {
              headers: { "Idempotency-Key": `${identity}_maya_focus_ballot` },
              data: {
                expectedSessionVersion: session.version,
                expectedCandidateSetVersion: session.candidateSetVersion,
                expectedBallotVersion: 0,
                preferredCandidateId: danielChoice,
                openToCandidateId: null,
              },
            },
          );
          expect(vote.status()).toBe(200);
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await expect(
            page.getByRole("heading", { name: "A common option can be seen" }),
          ).toBeVisible();
          expect(focusReads).toBe(1);
          return;
        }
        if (scenario === "standalone_errors") {
          await page.waitForLoadState("networkidle");
          let errorReads = 0;
          page.on("request", (request) => {
            if (
              request.method() === "GET" &&
              new URL(request.url()).pathname ===
                `/api/cases/${caseId}/repair-plan-design`
            )
              errorReads += 1;
          });
          for (const status of [403, 500]) {
            await page.route(
              `**/api/cases/${caseId}/repair-plan-design`,
              (route) =>
                route.fulfill({
                  status,
                  contentType: "application/json",
                  body: JSON.stringify({ error: { code: "forbidden" } }),
                }),
            );
            const response = page.waitForResponse(
              (candidate) =>
                candidate.request().method() === "GET" &&
                new URL(candidate.url()).pathname ===
                  `/api/cases/${caseId}/repair-plan-design`,
            );
            await page.evaluate(() =>
              document.dispatchEvent(new Event("visibilitychange")),
            );
            expect((await response).status()).toBe(status);
            await expect
              .poll(() =>
                page.evaluate(() =>
                  document.documentElement.hasAttribute(
                    "data-authenticated-principal-invalid",
                  ),
                ),
              )
              .toBe(false);
            await expect(preferredButton).toBeVisible();
            expect(errorReads).toBe(status === 403 ? 1 : 2);
            await page.unroute(`**/api/cases/${caseId}/repair-plan-design`);
          }
          return;
        }
        await preferredButton.click();
        const switched = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
        expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
          danielId,
        );
        let navigationStarted = false;
        const navigationGate = new Promise<void>((resolve) => {
          releaseNavigation = resolve;
        });
        await page.route(`**/cases/${caseId}/repair-plan`, async (route) => {
          if (!route.request().isNavigationRequest()) return route.continue();
          navigationStarted = true;
          await navigationGate;
          await route.continue().catch(() => undefined);
        });
        let ballotStatus = 0;
        await page.route(
          `**/api/cases/${caseId}/repair-plan-design-sessions/*/ballot`,
          async (route) => {
            const response = await route.fetch();
            ballotStatus = response.status();
            await route.fulfill({ response }).catch(() => undefined);
          },
        );
        await page
          .getByRole("button", { name: "Save my private choice" })
          .click();
        await expect.poll(() => ballotStatus).toBe(401);
        await expect.poll(() => navigationStarted).toBe(true);
        const after = (
          await (
            await daniel.request.get(`/api/cases/${caseId}/repair-plan-design`)
          ).json()
        ).data;
        expect(after.currentSession.actorBallot).toEqual(
          danielDesign.currentSession.actorBallot,
        );
        return;
      }
      await page.addInitScript(() => {
        class ControlledEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror: ((event: Event) => void) | null = null;
          constructor() {
            super();
            (
              window as unknown as { testPlanRoomSource: EventTarget }
            ).testPlanRoomSource = this;
            queueMicrotask(() => {
              if (this.readyState !== 2) {
                this.readyState = 1;
                this.onopen?.(new Event("open"));
              }
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: ControlledEventSource,
        });
      });
      await page.goto(`/rooms/${room.roomId}`);
      const plan = await openDetailsPath(page, "Repair Plan");
      await expect(
        plan.getByRole("heading", {
          name: "Choose privately from the shared options",
        }),
      ).toBeVisible();
      await expect(
        plan.getByRole("button", {
          name: `Mark preferred — ${candidateTitle}`,
          exact: true,
        }),
      ).toBeVisible();
      if (scenario === "room_hidden_stale_command") {
        let releaseCommand = () => {};
        let commandHeld = false;
        let commandCompleted = false;
        let childReads = 0;
        const commandGate = new Promise<void>((resolve) => {
          releaseCommand = resolve;
        });
        await page.route(
          `**/api/cases/${caseId}/repair-plan-design`,
          (route) => {
            childReads += 1;
            return route.continue();
          },
        );
        await page.route(
          `**/api/cases/${caseId}/repair-plan-design-sessions/*/ballot`,
          async (route) => {
            commandHeld = true;
            await commandGate;
            await route
              .fulfill({
                status: 409,
                contentType: "application/json",
                body: JSON.stringify({ error: { code: "stale_version" } }),
              })
              .catch(() => undefined);
            commandCompleted = true;
          },
        );
        try {
          await plan
            .getByRole("button", {
              name: `Mark preferred — ${candidateTitle}`,
              exact: true,
            })
            .click();
          await plan
            .getByRole("button", { name: "Save my private choice" })
            .click();
          await expect.poll(() => commandHeld).toBe(true);
          await page.evaluate(() => {
            const source = (
              window as unknown as {
                testPlanRoomSource: {
                  onerror: ((event: Event) => void) | null;
                };
              }
            ).testPlanRoomSource;
            source.onerror?.(new Event("error"));
          });
          await expect
            .poll(() =>
              page
                .locator('[data-testid="repair-plan-design"]')
                .evaluate((node) => Boolean(node.closest("[inert]"))),
            )
            .toBe(true);
          releaseCommand();
          await expect.poll(() => commandCompleted).toBe(true);
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
          expect(childReads).toBe(0);
          await expect(
            page.getByText("Room tools need a fresh page", { exact: false }),
          ).toBeVisible();
        } finally {
          releaseCommand();
        }
        return;
      }
      if (
        scenario === "room_held_hidden" ||
        scenario === "room_guard_epoch" ||
        scenario === "room_late_neutral"
      ) {
        let releaseDesign = () => {};
        let held = false;
        let completed = false;
        let childReads = 0;
        let releaseRoomDeny = () => {};
        const gate = new Promise<void>((resolve) => {
          releaseDesign = resolve;
        });
        const roomDenyGate = new Promise<void>((resolve) => {
          releaseRoomDeny = resolve;
        });
        await page.route(
          `**/api/cases/${caseId}/repair-plan-design`,
          async (route) => {
            childReads += 1;
            const response = await route.fetch();
            const data = await response.json();
            // Test-controlled 200 changes only the private ballot in the real
            // actor-authorized payload, making a stale apply observable.
            data.data.currentSession.actorBallot =
              danielDesign.currentSession.actorBallot;
            held = true;
            await gate;
            await route
              .fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify(data),
              })
              .catch(() => undefined);
            completed = true;
          },
        );
        if (scenario === "room_late_neutral") {
          await page.route(`**/api/rooms/${room.roomId}`, async (route) => {
            await roomDenyGate;
            await route.fulfill({
              status: 401,
              contentType: "application/json",
              body: JSON.stringify({ error: { code: "unauthenticated" } }),
            });
          });
        }
        try {
          await page.evaluate(
            ({ eventCaseId, version }) => {
              const source = (
                window as unknown as { testPlanRoomSource: EventTarget }
              ).testPlanRoomSource;
              source.dispatchEvent(
                new MessageEvent("room.snapshot_changed", {
                  data: JSON.stringify({
                    eventType: "room.snapshot_changed",
                    caseId: eventCaseId,
                    caseVersion: version,
                    payload: { reason: "repair_plan_design_changed" },
                  }),
                }),
              );
            },
            {
              eventCaseId: caseId,
              version: mayaDesign.currentSession.sourceRoomVersion ?? 1,
            },
          );
          await expect.poll(() => held).toBe(true);
          if (scenario === "room_held_hidden") {
            await page.evaluate(() => {
              const source = (
                window as unknown as {
                  testPlanRoomSource: {
                    onerror: ((event: Event) => void) | null;
                  };
                }
              ).testPlanRoomSource;
              source.onerror?.(new Event("error"));
            });
            await expect
              .poll(() =>
                page
                  .locator('[data-testid="repair-plan-design"]')
                  .evaluate((node) => Boolean(node.closest("[inert]"))),
              )
              .toBe(true);
          } else if (scenario === "room_guard_epoch") {
            await page.evaluate(async () => {
              const root = document.documentElement;
              root.setAttribute("data-authenticated-page-stale", "true");
              await Promise.resolve();
              root.removeAttribute("data-authenticated-page-stale");
              await Promise.resolve();
            });
          } else {
            releaseRoomDeny();
            await expect(
              page.getByRole("heading", {
                name: "Reload this room to continue.",
              }),
            ).toBeVisible();
          }
          releaseDesign();
          await expect.poll(() => completed).toBe(true);
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
          await expect(
            page.locator(
              `[data-testid="repair-plan-design"] button[aria-label="Preferred ✓ — ${candidateTitle}"]`,
            ),
          ).toHaveCount(0);
          if (scenario === "room_late_neutral") {
            await expect(
              page.getByRole("heading", {
                name: "Reload this room to continue.",
              }),
            ).toBeVisible();
          }
          expect(childReads).toBe(1);
        } finally {
          releaseDesign();
          releaseRoomDeny();
        }
        return;
      }
      await page.bringToFront();
      let roomReads = 0;
      let oldRoomVersion = 0;
      let oldHeld = false;
      let newHeld = false;
      const oldGate = new Promise<void>((resolve) => {
        releaseOld = resolve;
      });
      const newGate = new Promise<void>((resolve) => {
        releaseNew = resolve;
      });
      await page.route(
        (url) =>
          url.pathname === `/api/rooms/${room.roomId}` &&
          !url.searchParams.has("cursor"),
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const number = ++roomReads;
          if (number === 1) {
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            const old = (await response.json()).data;
            expect(
              old.participants.find(
                (participant: { isCurrentUser: boolean }) =>
                  participant.isCurrentUser,
              ).id,
            ).toBe(mayaId);
            oldRoomVersion = old.roomVersion;
            oldHeld = true;
            await oldGate;
            return route.fulfill({ response });
          }
          newHeld = true;
          await newGate;
          return route.continue();
        },
      );
      const firstDesignRead = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/repair-plan-design`,
      );
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect.poll(() => oldHeld).toBe(true);
      expect((await firstDesignRead).status()).toBe(200);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      const switchedActor = scenario === "room_switch";
      if (switchedActor) {
        const switched = await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        });
        expect(switched.status()).toBe(200);
      }
      expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
        switchedActor ? danielId : mayaId,
      );
      const oldResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/rooms/${room.roomId}`,
      );
      releaseOld();
      await oldResponse;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect(
        page.locator("[data-connection-reconciliation]"),
      ).toHaveCount(0);
      await expect(
        page.getByText(/^(Maya \+ Daniel|Daniel \+ Maya)$/),
      ).toBeVisible();
      await page.route(
        `**/api/cases/${caseId}/repair-plan-design`,
        async (route) => {
          const response = await route.fetch();
          await route.fulfill({ response });
        },
      );
      const designRead = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            `/api/cases/${caseId}/repair-plan-design`,
      );
      // A controlled event triggers the child refresh without invoking the
      // foreground session guard. The child GET itself reaches the real server.
      await page.evaluate(
        ({ eventCaseId, version }) => {
          const source = (
            window as unknown as { testPlanRoomSource: EventTarget }
          ).testPlanRoomSource;
          source.dispatchEvent(
            new MessageEvent("room.snapshot_changed", {
              data: JSON.stringify({
                eventType: "room.snapshot_changed",
                caseId: eventCaseId,
                caseVersion: version,
                payload: { reason: "repair_plan_design_changed" },
              }),
            }),
          );
        },
        { eventCaseId: caseId, version: oldRoomVersion },
      );
      await expect.poll(() => newHeld).toBe(true);
      const refreshed = await designRead;
      if (switchedActor) {
        expect(refreshed.status()).toBe(401);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: `Preferred ✓ — ${candidateTitle}`,
            exact: true,
          }),
        ).toHaveCount(0);
      } else {
        expect(refreshed.status()).toBe(200);
        expect(
          (await refreshed.json()).data.currentSession.actorBallot,
        ).toBeNull();
        await expect(
          plan.getByRole("button", {
            name: `Mark preferred — ${candidateTitle}`,
            exact: true,
          }),
        ).toBeVisible();
      }
    } finally {
      releaseOld();
      releaseNew();
      releaseNavigation();
      releaseGuard();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
