import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";
import { repairPlanFitPublicEffectNoticeVersion } from "@/shared/contracts/repair-plan-contextual-selection";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "Requires contextual local profile.",
);

for (const scenario of [
  "superseded",
  "current",
  "readback-403",
  "readback-500",
  "readback-401",
  "hidden",
] as const) {
  test(`[ACTIVE-076] ${scenario} co-design command response follows a Room read`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error("An isolated loopback test URL is required.");
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let release = () => {};
    let markCommitted = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const committed = new Promise<void>((resolve) => {
      markCommitted = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const superseded = scenario !== "current";
      const identity = `plan_late_command_${scenario}_${Date.now()}`;
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      const roomId = await enableMention(maya, daniel, caseId, identity);
      const current = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      const frame = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: current.roomVersion,
            expectedCharterVersion: current.charter.version,
          },
        },
      );
      expect(frame.status()).toBe(200);
      const framed = (
        await (await maya.request.get(`/api/rooms/${roomId}`)).json()
      ).data as RoomReadModel;
      if (!framed.sharedFrame) throw new Error("Expected a Shared Frame.");
      const skip = await maya.request.post(
        `/api/cases/${caseId}/agreements/actions`,
        {
          headers: { "Idempotency-Key": `${identity}_skip` },
          data: {
            action: "skip",
            expectedRoomVersion: framed.roomVersion,
            expectedLatestAgreementVersion: 0,
            sourceFrameId: framed.sharedFrame.id,
            sourceFrameVersion: framed.sharedFrame.version,
            sourceManifestHash: framed.sharedFrame.manifestHash,
          },
        },
      );
      expect(skip.status()).toBe(200);
      await page.addInitScript(() => {
        class ControlledSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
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
          value: ControlledSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
      await page
        .getByLabel("Message the room")
        .fill("FICTIONAL_LATE_PLAN_COMMAND_DRAFT");
      const plan = await openDetailsPath(page, "Repair Plan");
      const start = plan.getByRole("button", {
        name: "Review the shared options privately",
      });
      await expect(start).toBeVisible();
      const startPath = `/api/cases/${caseId}/repair-plan-design-sessions`;
      const designPath = `/api/cases/${caseId}/repair-plan-design`;
      let sessionId = "";
      let sessionVersion = 0;
      let latestVersion = 0;
      let trackReadback = false;
      let readbackRequests = 0;
      let readbackStatus = 0;
      let pageMutations = 0;
      page.on("request", (request) => {
        if (
          trackReadback &&
          request.method() === "GET" &&
          new URL(request.url()).pathname === designPath
        )
          readbackRequests += 1;
        if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method()))
          pageMutations += 1;
      });
      page.on("response", (response) => {
        if (
          trackReadback &&
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === designPath
        )
          readbackStatus = response.status();
      });
      await page.route(`**${startPath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        sessionId = payload.data.currentSession.id;
        sessionVersion = payload.data.currentSession.version;
        expect(payload.data.currentSession.state).toBe("repair_fit_open");
        markCommitted();
        await gate;
        await route.fulfill({ response }).catch(() => undefined);
      });
      const submitted = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === startPath,
      );
      await start.click();
      await committed;
      if (superseded) {
        for (const [context, suffix] of [
          [maya, "maya"],
          [daniel, "daniel"],
        ] as const) {
          const fit = await context.request.put(
            `/api/cases/${caseId}/repair-plan-design-sessions/${sessionId}/fit`,
            {
              headers: { "Idempotency-Key": `${identity}_fit_${suffix}` },
              data: {
                expectedSessionVersion: sessionVersion,
                expectedFitVersion: 0,
                action: "set",
                expectedPublicEffectNoticeVersion:
                  repairPlanFitPublicEffectNoticeVersion,
                fitDisposition: { disposition: "use_general_set", fit: null },
              },
            },
          );
          expect(fit.status()).toBe(200);
        }
        const prepared = await daniel.request.post(
          `/api/cases/${caseId}/repair-plan-design-sessions/${sessionId}/candidate-sets`,
          {
            headers: { "Idempotency-Key": `${identity}_candidates` },
            data: {
              expectedSessionVersion: sessionVersion,
              expectedCandidateSetVersion: null,
            },
          },
        );
        expect(prepared.status()).toBe(200);
        const next = (await prepared.json()).data.currentSession;
        expect(next.state).toBe("ballot_open");
        expect(next.version).toBeGreaterThan(sessionVersion);
        latestVersion = next.version;
        const independent = await maya.request.get(designPath);
        expect(independent.status()).toBe(200);
        expect((await independent.json()).data.currentSession.state).toBe(
          "ballot_open",
        );
        await openDetailsPath(page, "Room settings");
        const head = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === `/api/rooms/${roomId}`,
        );
        await page.getByRole("button", { name: "Refresh messages" }).click();
        expect((await head).status()).toBe(200);
        const latestRoom = (
          await (await maya.request.get(`/api/rooms/${roomId}`)).json()
        ).data as RoomReadModel;
        await openDetailsPath(page, "Repair Plan");
        const childRead = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === designPath,
        );
        await page.evaluate(
          ({ caseId, version }) => {
            (
              window as unknown as { testPlanRoomSource: EventTarget }
            ).testPlanRoomSource.dispatchEvent(
              new MessageEvent("room.snapshot_changed", {
                data: JSON.stringify({
                  eventType: "room.snapshot_changed",
                  caseId,
                  caseVersion: version,
                  payload: { reason: "repair_plan_design_changed" },
                }),
              }),
            );
          },
          { caseId, version: latestRoom.roomVersion },
        );
        const childResponse = await childRead;
        expect(childResponse.status()).toBe(200);
        const childSession = (await childResponse.json()).data.currentSession;
        expect(childSession.state).toBe("ballot_open");
        expect(childSession.version).toBe(latestVersion);
        await expect(
          plan.getByRole("heading", {
            name: "Choose privately from the shared options",
          }),
        ).toBeVisible();
        if (scenario === "readback-403" || scenario === "readback-500") {
          let rejected = false;
          await page.route(`**${designPath}`, async (route) => {
            if (route.request().method() !== "GET" || rejected)
              return route.continue();
            rejected = true;
            await route.fulfill({
              status: scenario === "readback-403" ? 403 : 500,
              contentType: "application/json",
              body: JSON.stringify({
                error: { code: "test_readback_failure" },
              }),
            });
          });
        }
        trackReadback = true;
        if (scenario === "readback-401") await maya.clearCookies();
        if (scenario === "hidden") {
          await page.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              value: "hidden",
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
        }
      }
      release();
      expect((await submitted).status()).toBe(200);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      if (scenario === "readback-401") {
        await expect.poll(() => readbackStatus).toBe(401);
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", {
            name: "Choose privately from the shared options",
          }),
        ).toHaveCount(0);
        expect(pageMutations).toBe(1);
        return;
      }
      if (scenario === "hidden") expect(readbackRequests).toBe(0);
      if (scenario === "readback-403" || scenario === "readback-500") {
        await expect(plan.getByRole("alert")).toContainText(
          "The latest planning state could not be confirmed",
        );
        await expect(
          plan.getByRole("heading", {
            name: "Choose privately from the shared options",
          }),
        ).toBeVisible();
        const leave = plan.getByRole("button", {
          name: "Continue without a Plan",
        });
        await expect(leave).toBeDisabled();
        await leave.evaluate((button: HTMLButtonElement) => {
          button.disabled = false;
          button.click();
        });
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        expect(pageMutations).toBe(1);
        const checked = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === designPath,
        );
        await plan
          .getByRole("button", { name: "Check current planning state" })
          .click();
        expect((await checked).status()).toBe(200);
        await expect(leave).toBeEnabled();
        await expect(
          plan.getByRole("button", { name: "Check current planning state" }),
        ).toHaveCount(0);
      }
      await expect(page.getByLabel("Message the room")).toHaveValue(
        "FICTIONAL_LATE_PLAN_COMMAND_DRAFT",
      );
      expect(pageMutations).toBe(1);
      const finalRead = await maya.request.get(designPath);
      expect(finalRead.status()).toBe(200);
      const finalSession = (await finalRead.json()).data.currentSession;
      expect(finalSession.state).toBe(
        superseded ? "ballot_open" : "repair_fit_open",
      );
      expect(finalSession.version).toBe(
        superseded ? latestVersion : sessionVersion,
      );
      if (superseded)
        await expect(
          plan.getByRole("heading", {
            name: "Choose privately from the shared options",
          }),
        ).toBeVisible();
      else
        await expect(
          plan.getByRole("heading", { name: "Choose your private fit" }),
        ).toBeVisible();
    } finally {
      release();
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
