import { expect, test } from "@playwright/test";

import type { RoomReadModel } from "@/shared/contracts/room";

import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

test("[EMO-ACTIVE-070] a rejected stale source correction retains the owner's exact edit", async ({
  baseURL,
  browser,
}) => {
  test.fixme(
    true,
    "Resolve the ACTIVE-068 stale identity race before restoring a correction draft across readback.",
  );
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");

  const identity = `source_draft_stale_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  const partnerPage = await daniel.newPage();
  let releaseRejection = () => {};
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(partnerPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const roomId = await enableMention(maya, daniel, caseId, identity);
    const actorResponse = await maya.request.get("/api/me");
    const partnerResponse = await daniel.request.get("/api/me");
    expect(actorResponse.status()).toBe(200);
    expect(partnerResponse.status()).toBe(200);
    const actorId = (await actorResponse.json()).data.id as string;
    const partnerId = (await partnerResponse.json()).data.id as string;
    const initialResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(initialResponse.status()).toBe(200);
    const initial = (await initialResponse.json()).data as RoomReadModel;
    const frameResponse = await maya.request.post(
      `/api/cases/${caseId}/frames/runs`,
      {
        headers: { "Idempotency-Key": `${identity}_frame` },
        data: {
          expectedRoomVersion: initial.roomVersion,
          expectedCharterVersion: initial.charter.version,
        },
      },
    );
    expect(frameResponse.status()).toBe(200);
    const roomResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(roomResponse.status()).toBe(200);
    const room = (await roomResponse.json()).data as RoomReadModel;
    const ownerSource = room.sharedFrame?.sources.find(
      (source) => source.sourceUserId === actorId,
    );
    if (!ownerSource) throw new Error("Expected Maya's shared Frame source.");

    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        constructor() {
          super();
          (
            window as unknown as { testRoomStreamReady: boolean }
          ).testRoomStreamReady = true;
        }
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { testRoomStreamReady?: boolean })
              .testRoomStreamReady,
          ),
        ),
      )
      .toBe(true);

    const frame = await openDetailsPath(page, "Shared summary");
    await frame
      .getByText("See where each point came from", { exact: true })
      .click();
    const sourceArticle = frame
      .locator("article")
      .filter({ hasText: ownerSource.text })
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) });
    await expect(sourceArticle).toHaveCount(1);
    await sourceArticle
      .getByRole("button", { name: "Correct my source" })
      .click();
    const editedText = "A fictional exact correction the owner wants to keep.";
    await sourceArticle.getByLabel("Exact corrected wording").fill(editedText);
    await sourceArticle.getByLabel("Source label").selectOption("need");

    // The event stream is held, so the mounted Room still has the old version.
    // A real partner message makes the following source command stale.
    const partnerMessage = await daniel.request.post(
      `/api/rooms/${roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_partner_message`,
          "X-Emorapy-Expected-Principal": partnerId,
        },
        data: {
          text: "A fictional partner message that advances the Room.",
          clientMessageId: crypto.randomUUID(),
          expectedRoomVersion: room.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(partnerMessage.status()).toBe(200);
    const advanced = (await partnerMessage.json()).data as RoomReadModel;
    expect(advanced.roomVersion).toBeGreaterThan(room.roomVersion);

    let correctionPosts = 0;
    let errorCode: string | null = null;
    const rejectionGate = new Promise<void>((resolve) => {
      releaseRejection = resolve;
    });
    await page.route(
      (url) =>
        url.pathname.startsWith(`/api/cases/${caseId}/shared-claims/`) &&
        url.pathname.endsWith("/corrections"),
      async (route) => {
        correctionPosts += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(409);
        const payload = await response.json();
        errorCode = payload.error?.code ?? null;
        await rejectionGate;
        return route.fulfill({ response, json: payload });
      },
    );
    await sourceArticle
      .getByRole("button", { name: "Save exact correction" })
      .click();
    await expect.poll(() => errorCode).toBe("stale_version");
    await expect(page.locator("[data-source-reconciliation]")).toBeVisible();
    releaseRejection();
    await expect(page.locator("[data-source-reconciliation]")).toHaveCount(0, {
      timeout: 10_000,
    });

    const latestResponse = await maya.request.get(`/api/rooms/${roomId}`);
    expect(latestResponse.status()).toBe(200);
    const latest = (await latestResponse.json()).data as RoomReadModel;
    expect(latest.roomVersion).toBeGreaterThan(room.roomVersion);
    expect(latest.sharedFrame?.id).toBe(room.sharedFrame?.id);
    expect(
      latest.sharedFrame?.sources.find(
        (source) => source.claimId === ownerSource.claimId,
      ),
    ).toMatchObject({
      sourceVersion: ownerSource.sourceVersion,
      sourceCapsuleVersion: ownerSource.sourceCapsuleVersion,
      text: ownerSource.text,
    });

    const refreshedFrame = await openDetailsPath(page, "Shared summary");
    await refreshedFrame
      .getByText("See where each point came from", { exact: true })
      .click();
    const refreshedArticle = refreshedFrame
      .locator("article")
      .filter({ hasText: ownerSource.text })
      .filter({ has: page.getByRole("button", { name: "Correct my source" }) });
    await expect(refreshedArticle).toHaveCount(1);
    const input = refreshedArticle.getByLabel("Exact corrected wording");
    if ((await input.count()) === 0) {
      await refreshedArticle
        .getByRole("button", { name: "Correct my source" })
        .click();
    }
    await expect(input).toHaveValue(editedText);
    await expect(refreshedArticle.getByLabel("Source label")).toHaveValue(
      "need",
    );
    expect(correctionPosts).toBe(1);
  } finally {
    releaseRejection();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
