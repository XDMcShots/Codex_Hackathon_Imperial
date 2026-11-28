import { expect, test } from "@playwright/test";
import type { RoomReadModel } from "@/shared/contracts/room";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";
import { relationshipOverview } from "./support/relationship-state";

for (const mode of [
  "real_late_pause",
  "controlled_action_forbidden",
] as const) {
  test(`[ACTIVE-081] Agreement ${mode}`, async ({ baseURL, browser }) => {
    test.setTimeout(120_000);
    if (
      !baseURL ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake"
    ) {
      throw new Error("An isolated fictional fake environment is required.");
    }
    const identity = `agreement_late_denial_${mode}_${Date.now()}`;
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    const page = await maya.newPage();
    let pausedRelationshipId: string | null = null;
    let release = () => {};
    let startRequest = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requestGate = new Promise<void>((resolve) => {
      startRequest = resolve;
    });
    try {
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      const { caseId } = await createActiveRoom(maya, daniel, identity);
      await enableMention(maya, daniel, caseId, identity);
      const frameInput = (
        await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
      ).data as RoomReadModel;
      const generated = await maya.request.post(
        `/api/cases/${caseId}/frames/runs`,
        {
          headers: { "Idempotency-Key": `${identity}_frame` },
          data: {
            expectedRoomVersion: frameInput.roomVersion,
            expectedCharterVersion: frameInput.charter.version,
          },
        },
      );
      expect(generated.status()).toBe(200);
      const roomResponse = await maya.request.get(`/api/cases/${caseId}/room`);
      expect(roomResponse.status()).toBe(200);
      const room = (await roomResponse.json()).data as RoomReadModel;
      if (!room.sharedFrame) throw new Error("Expected fictional frame.");
      const proposed = await maya.request.post(
        `/api/cases/${caseId}/agreements`,
        {
          headers: { "Idempotency-Key": `${identity}_proposal` },
          data: {
            expectedRoomVersion: room.roomVersion,
            expectedLatestAgreementVersion: 0,
            expectedPendingAgreementVersion: null,
            expectedActiveAgreementVersion: null,
            exactText: "Send a short update if plans change.",
            purpose: "Coordinate changes.",
            responsibilityKind: "both",
            responsibleUserId: null,
            responsibilities: ["Both share updates."],
            expectedAction: "Send an update.",
            trigger: "Plans change.",
            exceptions: [],
            fallback: "Return later.",
            reviewCondition: "Either asks to review.",
            unresolvedItems: [],
            sourceFrameId: room.sharedFrame.id,
            sourceFrameVersion: room.sharedFrame.version,
            sourceManifestHash: room.sharedFrame.manifestHash,
            aiRunId: null,
          },
        },
      );
      expect(proposed.status()).toBe(200);
      const agreement = (await proposed.json()).data as NonNullable<
        RoomReadModel["agreement"]
      >;
      if (!agreement.id || !agreement.pending)
        throw new Error("Expected pending agreement.");
      const mayaId = (await (await maya.request.get("/api/me")).json()).data
        .id as string;
      const storageKey = `emorapy:room-draft:v1:${mayaId}:${room.roomId}`;
      const { lifecycle } = await relationshipOverview(maya);
      expect(lifecycle).toBeTruthy();
      await page.addInitScript(() => {
        class OpenEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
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
          value: OpenEventSource,
        });
      });
      await page.goto(`/rooms/${room.roomId}`);
      const humanDraft = "FICTIONAL_HUMAN_DRAFT_LATE_AGREEMENT_DENIAL";
      await page.getByLabel("Message the room").fill(humanDraft);
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const value = sessionStorage.getItem(key);
            return value ? JSON.parse(value).text : null;
          }, storageKey),
        )
        .toBe(humanDraft);
      await openDetailsPath(page, "Agreement", "Working accord");
      let receivedStatus = 0;
      let receivedCode = "";
      let intercepted = false;
      await page.route(
        `**/api/cases/${caseId}/agreements/${agreement.id}/versions/${agreement.pending.version}/decisions`,
        async (route) => {
          intercepted = true;
          await requestGate;
          if (mode === "real_late_pause") {
            const response = await route.fetch();
            receivedCode = (await response.json()).error?.code ?? "";
            receivedStatus = response.status();
            await gate;
            await route.fulfill({ response });
          } else {
            receivedStatus = 403;
            receivedCode = "forbidden";
            await gate;
            await route.fulfill({
              status: 403,
              json: {
                error: {
                  code: "forbidden",
                  message: "This action is unavailable.",
                },
              },
            });
          }
        },
      );
      await page
        .getByRole("button", {
          name: `Accept exact v${agreement.pending.version}`,
        })
        .click();
      await expect.poll(() => intercepted).toBe(true);
      if (mode === "real_late_pause") {
        const paused = await daniel.request.post(
          `/api/relationships/${lifecycle!.id}/pause`,
          {
            headers: { "Idempotency-Key": `${identity}_pause` },
            data: { expectedVersion: lifecycle!.version },
          },
        );
        expect(paused.status()).toBe(200);
        pausedRelationshipId = lifecycle!.id;
      }
      startRequest();
      await expect.poll(() => receivedStatus).not.toBe(0);
      if (mode === "real_late_pause") {
        expect(receivedStatus).toBe(423);
        expect(receivedCode).toBe("relationship_paused");
        // Connection loss invalidates the command token before the genuine server denial arrives.
        await page.evaluate(() => window.dispatchEvent(new Event("offline")));
        await expect(
          page.getByText(/offline\. your draft stays on this device/i),
        ).toBeVisible();
      } else {
        expect(receivedCode).toBe("forbidden");
      }
      release();
      if (mode === "real_late_pause") {
        await expect
          .soft(
            page.getByRole("heading", {
              name: "Reload this room to continue.",
            }),
          )
          .toBeVisible({ timeout: 3_000 });
        await expect.soft(page.getByLabel("Message the room")).toHaveCount(0);
        await expect
          .poll(() =>
            page.evaluate((key) => {
              const value = sessionStorage.getItem(key);
              return value ? JSON.parse(value).text : null;
            }, storageKey),
          )
          .toBe(humanDraft);
      } else {
        await expect(
          page.getByText("This action is unavailable."),
        ).toBeVisible();
        await expect(page.getByLabel("Message the room")).toHaveValue(
          humanDraft,
        );
        await expect(
          page.getByRole("heading", { name: "Reload this room to continue." }),
        ).toHaveCount(0);
      }
    } finally {
      startRequest();
      release();
      await page.close();
      if (pausedRelationshipId) {
        const { lifecycle: paused } = await relationshipOverview(maya);
        if (
          !paused ||
          paused.id !== pausedRelationshipId ||
          paused.status !== "paused"
        ) {
          throw new Error("Expected the test relationship to remain paused.");
        }
        const proposal = await maya.request.post(
          `/api/relationships/${paused.id}/resume-proposals`,
          {
            headers: { "Idempotency-Key": `${identity}_resume_proposal` },
            data: {
              expectedRelationshipVersion: paused.version,
              expiresAt: new Date(
                Date.now() + 6 * 24 * 60 * 60 * 1_000,
              ).toISOString(),
            },
          },
        );
        expect(proposal.status()).toBe(200);
        const resume = (await proposal.json()).data.resumeProposal as {
          id: string;
          version: number;
        };
        for (const [context, actor] of [
          [maya, "maya"],
          [daniel, "daniel"],
        ] as const) {
          const decision = await context.request.post(
            `/api/relationships/${paused.id}/resume-proposals/${resume.id}/decisions`,
            {
              headers: { "Idempotency-Key": `${identity}_resume_${actor}` },
              data: {
                proposalVersion: resume.version,
                expectedRelationshipVersion: paused.version,
                decision: "accept",
              },
            },
          );
          expect(decision.status()).toBe(200);
        }
      }
      await Promise.all([maya.close(), daniel.close()]);
    }
  });
}
