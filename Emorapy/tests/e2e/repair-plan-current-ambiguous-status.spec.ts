import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";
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

for (const scenario of ["202", "204", "500", "403", "valid"] as const) {
  test(`[ACTIVE-076] ${scenario} co-design response preserves outcome authority`, async ({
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
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const identity = `plan_corrupt_response_${scenario}_${Date.now()}`;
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
      let pageMutations = 0;
      const observed: {
        receipt: { operationId: string; idempotencyStatus: string } | null;
        session: { id: string; state: string; version: number } | null;
      } = { receipt: null, session: null };
      page.on("request", (request) => {
        if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method()))
          pageMutations++;
      });
      await page.route(`**${startPath}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (scenario === "403") {
          await route.fulfill({
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "forbidden" } }),
          });
          return;
        }
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json();
        if (!observed.receipt) {
          observed.receipt = payload.receipt;
          observed.session = payload.data.currentSession;
          if (scenario !== "valid") {
            await route.fulfill({
              status: Number(scenario),
              contentType: "application/json",
              body:
                scenario === "204"
                  ? ""
                  : JSON.stringify({ error: { code: "controlled_response" } }),
            });
            return;
          }
        }
        await route.fulfill({ response });
      });
      const submitted = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === startPath,
      );
      await start.click();
      expect((await submitted).status()).toBe(
        scenario === "valid" ? 200 : Number(scenario),
      );
      if (scenario === "403") {
        await expect(plan.getByRole("alert")).toBeVisible();
        await expect(start).toBeEnabled();
        await expect(
          plan.getByText(
            "The result is unconfirmed. Keep this page open and do not repeat the change.",
          ),
        ).toHaveCount(0);
        expect(pageMutations).toBe(1);
        return;
      }
      await expect.poll(() => observed.session?.state).toBe("repair_fit_open");
      expect(observed.receipt?.idempotencyStatus).toBe("created");
      const independent = await daniel.request.get(designPath);
      expect(independent.status()).toBe(200);
      const readback = (await independent.json()).data.currentSession;
      expect(readback.id).toBe(observed.session?.id);
      expect(readback.version).toBe(observed.session?.version);
      expect(readback.state).toBe("repair_fit_open");
      if (scenario === "valid") {
        await expect(
          plan.getByRole("heading", { name: "Choose your private fit" }),
        ).toBeVisible();
        expect(pageMutations).toBe(1);
      } else {
        await expect(
          plan.getByText(
            "The result is unconfirmed. Keep this page open and do not repeat the change.",
          ),
        ).toBeVisible();
        await expect(
          plan.getByRole("button", { name: "Check current planning state" }),
        ).toHaveCount(0);
        await expect(start).toBeDisabled();
        await start.evaluate((button: HTMLButtonElement) => {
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
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        await expect(
          plan.getByText(
            "The result is unconfirmed. Keep this page open and do not repeat the change.",
          ),
        ).toBeVisible();
        await expect(
          plan.getByRole("button", { name: "Check current planning state" }),
        ).toHaveCount(0);
        expect(pageMutations).toBe(1);
      }
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
