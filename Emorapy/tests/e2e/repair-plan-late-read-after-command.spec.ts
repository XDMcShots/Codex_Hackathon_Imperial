import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";
import { repairPlanFitPublicEffectNoticeVersion } from "@/shared/contracts/repair-plan-contextual-selection";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

test.skip(
  process.env.REPAIR_PLAN_CO_DESIGN_V1 !== "contextual",
  "Requires contextual local profile.",
);

for (const readOrder of [
  "late",
  "before",
  "after",
  "during",
  "during_newer",
] as const) {
  for (const operation of ["start", "fit"] as const) {
    if (readOrder === "during_newer" && operation === "fit") continue;
    test(`[ACTIVE-076] ${readOrder} same-actor Design read and ${operation}`, async ({
      browser,
      baseURL,
    }) => {
      test.setTimeout(90_000);
      if (!baseURL)
        throw new Error("An isolated loopback test URL is required.");
      const maya = await browser.newContext({ baseURL });
      const daniel = await browser.newContext({ baseURL });
      const page = await maya.newPage();
      let release = () => {};
      let releaseCommand = () => {};
      let releaseReadback = () => {};
      let readbackHeld = false;
      const readbackGate = new Promise<void>((resolve) => {
        releaseReadback = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let markHeld = () => {};
      const held = new Promise<void>((resolve) => {
        markHeld = resolve;
      });
      try {
        await Promise.all([
          startSession(page, "Maya"),
          startSession(await daniel.newPage(), "Daniel"),
        ]);
        const identity = `plan_late_read_${readOrder}_${Date.now()}`;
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
        await page.goto(`/cases/${caseId}/repair-plan`);
        await page.bringToFront();
        const start = page.getByRole("button", {
          name: "Review the shared options privately",
        });
        await expect(start).toBeVisible();
        const designPath = `/api/cases/${caseId}/repair-plan-design`;
        const startPath = `/api/cases/${caseId}/repair-plan-design-sessions`;
        let markCommandHeld = () => {};
        const commandHeld = new Promise<void>((resolve) => {
          markCommandHeld = resolve;
        });
        const commandGate = new Promise<void>((resolve) => {
          releaseCommand = resolve;
        });
        let starts = 0;
        let fitPosts = 0;
        let aiPosts = 0;
        page.on("request", (request) => {
          const path = new URL(request.url()).pathname;
          if (request.method() === "POST" && path === startPath) starts += 1;
          if (request.method() === "PUT" && path.endsWith("/fit"))
            fitPosts += 1;
          if (
            request.method() === "POST" &&
            (path.includes("/interventions") || path.endsWith("/frames/runs"))
          )
            aiPosts += 1;
        });
        if (operation === "fit") {
          const created = page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              new URL(response.url()).pathname === startPath,
          );
          await start.click();
          expect((await created).status()).toBe(200);
          await expect(
            page.getByRole("heading", { name: "Choose your private fit" }),
          ).toBeVisible();
        }
        let designReads = 0;
        await page.route(`**${designPath}`, async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          designReads += 1;
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          const data = (await response.json()).data;
          if (
            readOrder === "after" ||
            ((readOrder === "during" || readOrder === "during_newer") &&
              designReads > 1)
          ) {
            expect(data.currentSession.state).toBe("repair_fit_open");
            if (operation === "fit")
              expect(data.currentSession.actorFit.disposition).toBe(
                "use_general_set",
              );
          } else if (operation === "start")
            expect(data.currentSession).toBeNull();
          else {
            expect(data.currentSession.state).toBe("repair_fit_open");
            expect(data.currentSession.actorFit).toBeNull();
          }
          markHeld();
          if (readOrder === "during_newer" && designReads === 2) {
            readbackHeld = true;
            await readbackGate;
          }
          if (readOrder === "late") await gate;
          await route.fulfill({ response }).catch(() => undefined);
        });
        const readDelivered = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname === designPath,
        );
        if (readOrder === "late" || readOrder === "before") {
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await held;
          if (readOrder === "before")
            expect((await readDelivered).status()).toBe(200);
        }
        const submitted = page.waitForResponse((response) => {
          const path = new URL(response.url()).pathname;
          return operation === "start"
            ? response.request().method() === "POST" && path === startPath
            : response.request().method() === "PUT" && path.endsWith("/fit");
        });
        if (readOrder === "during" || readOrder === "during_newer") {
          await page.route(
            operation === "start" ? `**${startPath}` : `**${startPath}/*/fit`,
            async (route) => {
              markCommandHeld();
              await commandGate;
              await route.continue().catch(() => undefined);
            },
          );
        }
        if (operation === "start") await start.click();
        else
          await page
            .getByRole("button", { name: "Use the reviewed general options" })
            .click();
        if (readOrder === "during" || readOrder === "during_newer") {
          await commandHeld;
          await page.evaluate(() => {
            // Trigger only the child read; the page guard skips focus from a
            // document that does not report focus, preserving this authority.
            Object.defineProperty(document, "hasFocus", {
              configurable: true,
              value: () => false,
            });
            window.dispatchEvent(new Event("focus"));
          });
          await held;
          expect((await readDelivered).status()).toBe(200);
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
          await page.evaluate(() => {
            delete (document as { hasFocus?: () => boolean }).hasFocus;
          });
          releaseCommand();
        }
        const commandResponse = await submitted;
        expect(commandResponse.status()).toBe(200);
        if (readOrder === "during_newer") {
          const commandSession = (await commandResponse.json()).data
            .currentSession;
          await expect.poll(() => readbackHeld).toBe(true);
          const updated = await maya.request.put(
            `${startPath}/${commandSession.id}/fit`,
            {
              headers: { "Idempotency-Key": `${identity}_newer_fit` },
              data: {
                expectedSessionVersion: commandSession.version,
                expectedFitVersion: 0,
                action: "set",
                expectedPublicEffectNoticeVersion:
                  repairPlanFitPublicEffectNoticeVersion,
                fitDisposition: { disposition: "use_general_set", fit: null },
              },
            },
          );
          expect(updated.status(), JSON.stringify(await updated.json())).toBe(
            200,
          );
          await page.evaluate(() => {
            Object.defineProperty(document, "hasFocus", {
              configurable: true,
              value: () => false,
            });
            window.dispatchEvent(new Event("focus"));
          });
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
          expect(designReads).toBe(2);
          const oldReadDelivered = page.waitForResponse(
            (response) =>
              response.request().method() === "GET" &&
              new URL(response.url()).pathname === designPath,
          );
          releaseReadback();
          expect((await oldReadDelivered).status()).toBe(200);
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
          await expect(
            page.getByRole("button", { name: "Check current planning state" }),
          ).toHaveCount(0);
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await expect(
            page.getByText("Your current choice is saved privately", {
              exact: false,
            }),
          ).toBeVisible();
          expect(designReads).toBe(3);
        }
        if (readOrder === "during")
          await expect.poll(() => designReads).toBe(2);
        if (operation === "fit")
          await expect(
            page.getByText("Your current choice is saved privately", {
              exact: false,
            }),
          ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Choose your private fit" }),
        ).toBeVisible();
        const actual = await maya.request.get(designPath);
        expect(actual.status()).toBe(200);
        const actualSession = (await actual.json()).data.currentSession;
        expect(actualSession.state).toBe("repair_fit_open");
        if (operation === "fit")
          expect(actualSession.actorFit.disposition).toBe("use_general_set");
        if (readOrder === "after") {
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await held;
          expect((await readDelivered).status()).toBe(200);
        }
        if (readOrder === "late") {
          release();
          expect((await readDelivered).status()).toBe(200);
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
        }
        await expect(
          page.getByRole("heading", { name: "Choose your private fit" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: "Review the shared options privately",
          }),
        ).toHaveCount(0);
        if (operation === "fit")
          await expect(
            page.getByText("Your current choice is saved privately", {
              exact: false,
            }),
          ).toBeVisible();
        expect(starts).toBe(1);
        expect(fitPosts).toBe(operation === "fit" ? 1 : 0);
        expect(aiPosts).toBe(0);
      } finally {
        release();
        releaseCommand();
        releaseReadback();
        await Promise.all([maya.close(), daniel.close()]);
      }
    });
  }
}
