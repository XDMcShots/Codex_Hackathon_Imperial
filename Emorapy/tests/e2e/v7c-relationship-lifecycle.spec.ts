import { test } from "./support/isolated-fictional-app";
import AxeBuilder from "@axe-core/playwright";
import { expect, type BrowserContext, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;

async function currentRelationship(context: BrowserContext) {
  const response = await context.request.get("/api/relationships");
  expect(response.status()).toBe(200);
  return (await response.json()) as Envelope<{
    lifecycle: {
      id: string;
      version: number;
      status: "linked" | "paused" | "unlinked";
    } | null;
  }>;
}

async function createPendingInvitation(
  ownerContext: BrowserContext,
  identity: string,
) {
  const createdResponse = await ownerContext.request.post("/api/cases", {
    headers: { "Idempotency-Key": `${identity}_historical_case` },
    data: {
      privateTitle: "V8B7_PRIVATE_TITLE_CANARY",
      neutralTopic: "A communication difficulty",
      incidentPrompt: "V8B7_PRIVATE_INCIDENT_CANARY",
      desiredOutcome: "V8B7_PRIVATE_OUTCOME_CANARY",
      readiness: "ready_for_structure",
    },
  });
  expect(createdResponse.status()).toBe(200);
  const created = (await createdResponse.json()) as Envelope<{
    id: string;
    version: number;
  }>;
  const sentResponse = await ownerContext.request.post(
    `/api/cases/${created.data.id}/invitations`,
    {
      headers: { "Idempotency-Key": `${identity}_historical_invitation` },
      data: {
        expectedCaseVersion: created.data.version,
        expiresAt: new Date(
          Date.now() + 6 * 24 * 60 * 60 * 1_000,
        ).toISOString(),
      },
    },
  );
  expect(sentResponse.status()).toBe(200);
  const sent = (await sentResponse.json()) as Envelope<{
    id: string;
    caseId: string;
    version: number;
  }>;
  return sent.data;
}

async function createCurrentFrame(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
  caseId: string,
  identity: string,
) {
  const initialResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  expect(initialResponse.status()).toBe(200);
  const initial = (await initialResponse.json()) as Envelope<{
    relationshipId: string;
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
        expectedRoomVersion: initial.data.roomVersion,
        expectedEffectiveCharterVersion: initial.data.charter.version,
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
  const generated = await mayaContext.request.post(
    `/api/cases/${caseId}/frames/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_initial_frame` },
      data: {
        expectedRoomVersion: approved.data.roomVersion,
        expectedCharterVersion: approved.data.charter.version,
      },
    },
  );
  expect(generated.status()).toBe(200);
  const framedResponse = await mayaContext.request.get(
    `/api/cases/${caseId}/room`,
  );
  const framed = (await framedResponse.json()) as Envelope<{
    sharedFrame: { id: string };
  }>;
  return {
    relationshipId: initial.data.relationshipId,
    frameId: framed.data.sharedFrame.id,
  };
}

async function openLifecycle(page: Page) {
  await page.bringToFront();
  // Confirmed pause can render the lifecycle panel inline. A reloaded
  // read-only Room presents the same controls in its tools sheet instead.
  const inlineConnection = page
    .locator("section[aria-labelledby='access-title']")
    .getByText("Connection", { exact: true });
  await expect(
    inlineConnection
      .or(page.getByRole("button", { name: "Open Room tools" }))
      .first(),
  ).toBeVisible();
  if (await inlineConnection.isVisible()) {
    const card = inlineConnection.locator(
      "xpath=ancestor-or-self::summary[1]/..",
    );
    if ((await card.getAttribute("open")) === null)
      await card.locator(":scope > summary").click();
    return;
  }
  await openDetailsPath(
    page,
    "Room settings",
    "Relationship controls",
    "Connection",
  );
}

async function readPausedRoom(page: Page) {
  const paused = page.getByRole("heading", {
    name: "Shared activity is paused.",
  });
  const reload = page.getByRole("link", { name: "Reload room", exact: true });
  await expect(paused.or(reload).first()).toBeVisible();
  await expect(page.getByLabel("Message the room")).toBeHidden();
  // The pause acknowledgement can precede the old stream's connection hold.
  // Resume controls require a fresh read-only mount in either event ordering.
  await page.reload();
  await expect(paused).toBeVisible();
  await expect(page.getByLabel("Message the room")).toBeHidden();
  await expect(page.getByRole("button", { name: "Send message" })).toBeHidden();
}

test("[EMO-REL-PAUSE-008][EMO-REL-UNLINK-006][FR-REL-003][FR-REL-004][NFR-A11Y-001] preserves local recovery while old shared authority stays closed", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v7c_lifecycle_${Date.now()}`;
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  let releaseAuthorityRead = () => {};
  const authorityReadGate = new Promise<void>((resolve) => {
    releaseAuthorityRead = resolve;
  });
  let resumeCommitted = false;
  let heldAuthorityReads = 0;
  let delayResumedRoom = false;
  let holdUnlinkRoomReads = false;
  let releaseUnlinkRoomReads = () => {};
  const unlinkRoomGate = new Promise<void>((resolve) => {
    releaseUnlinkRoomReads = resolve;
  });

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
    const original = await createCurrentFrame(
      mayaContext,
      danielContext,
      caseId,
      identity,
    );
    const historicalInvitation = await createPendingInvitation(
      mayaContext,
      identity,
    );
    const resolvedRoom = (
      await (await mayaContext.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    mayaPage.on("response", (response) => {
      if (
        response.ok() &&
        response.request().method() === "POST" &&
        response.url().includes("/resume-proposals/") &&
        response.url().endsWith("/decisions")
      )
        resumeCommitted = true;
    });
    await mayaPage.route(
      `**/api/relationships/${original.relationshipId}/lifecycle`,
      async (route) => {
        if (resumeCommitted && route.request().method() === "GET") {
          heldAuthorityReads += 1;
          await authorityReadGate;
        }
        await route.continue();
      },
    );
    await mayaPage.route(
      `**/api/rooms/${resolvedRoom.roomId}`,
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        if (
          resumeCommitted &&
          !delayResumedRoom &&
          route.request().method() === "GET"
        ) {
          delayResumedRoom = true;
          await expect.poll(() => heldAuthorityReads).toBeGreaterThan(0);
        }
        if (holdUnlinkRoomReads && response.status() === 410)
          await unlinkRoomGate;
        await route.fulfill({ response });
      },
    );

    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    const localDraft = "MAYA_LOCAL_DRAFT_NEVER_SENT";
    await mayaPage.getByLabel("Message the room").fill(localDraft);
    await openLifecycle(danielPage);
    await danielPage
      .getByRole("button", { name: "Pause shared activity" })
      .click();

    await Promise.all([readPausedRoom(mayaPage), readPausedRoom(danielPage)]);
    await expect(mayaPage.getByLabel("Preserved unsent draft")).toHaveValue(
      localDraft,
    );
    await expect(mayaPage.locator("body")).not.toContainText(
      "DANIEL_PRIVATE_V5A_SETUP_CANARY",
    );

    const mayaInvitationPage = await mayaContext.newPage();
    const danielInvitationPage = await danielContext.newPage();
    await Promise.all([
      mayaInvitationPage.goto(`/cases/${historicalInvitation.caseId}/invite`),
      danielInvitationPage.goto(`/invites/${historicalInvitation.id}`),
    ]);
    await expect(
      mayaInvitationPage.getByRole("heading", {
        name: "Invitation history is available.",
      }),
    ).toBeVisible();
    await expect(
      mayaInvitationPage.getByText("Shared activity is paused.", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(
      mayaInvitationPage.getByRole("button", { name: "Withdraw invitation" }),
    ).toBeVisible();
    await expect(
      mayaInvitationPage.getByRole("button", {
        name: "Send one neutral reminder",
      }),
    ).toHaveCount(0);
    await expect(
      danielInvitationPage.getByText(
        "Shared activity is paused. This invitation is available only as history until both people resume the relationship.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      danielInvitationPage.getByRole("button", { name: "Join this process" }),
    ).toHaveCount(0);
    await expect(
      danielInvitationPage.getByRole("button", {
        name: "Decline without a reason",
      }),
    ).toHaveCount(0);
    expect(
      (
        await mayaContext.request.post(
          `/api/invitations/${historicalInvitation.id}/reminder`,
          {
            headers: { "Idempotency-Key": `${identity}_paused_reminder` },
            data: { expectedVersion: historicalInvitation.version },
          },
        )
      ).status(),
    ).toBe(423);
    expect(
      (
        await danielContext.request.post(
          `/api/invitations/${historicalInvitation.id}/decisions`,
          {
            headers: { "Idempotency-Key": `${identity}_paused_join` },
            data: {
              invitationVersion: historicalInvitation.version,
              decision: "join",
            },
          },
        )
      ).status(),
    ).toBe(423);
    await mayaInvitationPage
      .getByRole("button", { name: "Withdraw invitation" })
      .click();
    await mayaInvitationPage
      .getByRole("button", { name: "Confirm action" })
      .click();
    await expect(
      mayaInvitationPage.getByText("Withdrawn", { exact: true }),
    ).toBeVisible();
    await expect(
      mayaInvitationPage.getByRole("button", { name: "Renew invitation" }),
    ).toHaveCount(0);

    await openLifecycle(danielPage);
    await danielPage.getByRole("button", { name: "Propose resuming" }).click();
    await danielPage
      .getByRole("button", { name: "Accept", exact: true })
      .click();

    await openLifecycle(mayaPage);
    await mayaPage.getByRole("button", { name: "Refresh status" }).click();
    await mayaPage.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      localDraft,
    );

    const resumedResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(resumedResponse.status()).toBe(200);
    const resumed = (await resumedResponse.json()) as Envelope<{
      roomVersion: number;
      charter: { version: number };
      sharedFrame: null;
    }>;
    expect(resumed.data.sharedFrame).toBeNull();
    const regeneratedResponse = await mayaContext.request.post(
      `/api/cases/${caseId}/frames/runs`,
      {
        headers: { "Idempotency-Key": `${identity}_fresh_frame` },
        data: {
          expectedRoomVersion: resumed.data.roomVersion,
          expectedCharterVersion: resumed.data.charter.version,
        },
      },
    );
    expect(regeneratedResponse.status()).toBe(200);
    const freshRoomResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    const freshRoom = (await freshRoomResponse.json()) as Envelope<{
      sharedFrame: { id: string };
    }>;
    expect(freshRoom.data.sharedFrame.id).not.toBe(original.frameId);

    // Finish the partner's resume recovery before testing a subsequent unlink.
    // Holding all reads here would also hold its valid resumed 200 snapshot.
    await danielPage.bringToFront();
    await danielPage.reload();
    await expect(
      danielPage.locator('[role="status"][data-state="live"]'),
    ).toHaveCount(1);
    await expect(danielPage.getByLabel("Message the room")).toBeEnabled();
    await openLifecycle(mayaPage);
    const unlinkTrigger = mayaPage.getByRole("button", {
      name: "End relationship link",
    });
    await expect(unlinkTrigger).toBeVisible();
    await expect(
      mayaPage.getByText("Refreshing status…", { exact: true }),
    ).toBeHidden();
    expect(heldAuthorityReads).toBeGreaterThan(0);
    // Maya has the authenticated command acknowledgement. Daniel instead learns
    // the boundary through a native Room denial and must enter a neutral view.
    const danielDeniedRoom = danielPage.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname ===
          `/api/rooms/${resolvedRoom.roomId}` &&
        response.status() === 410,
    );
    await mayaPage.route(
      `**/api/relationships/${original.relationshipId}/unlink`,
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await expect(
          mayaPage.getByText("Checking shared authority", { exact: true }),
        ).toBeVisible();
        await route.fulfill({ response });
      },
    );
    holdUnlinkRoomReads = true;
    releaseAuthorityRead();
    await unlinkTrigger.focus();
    await mayaPage.keyboard.press("Enter");
    const confirmUnlink = mayaPage.getByRole("button", {
      name: "Confirm end link",
    });
    await expect(confirmUnlink).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    await expect(
      mayaPage.getByRole("heading", { name: "Shared activity is ended." }),
    ).toBeVisible();
    expect(await (await danielDeniedRoom).json()).toMatchObject({
      error: { code: "relationship_unlinked" },
    });
    await expect(
      danielPage.getByRole("heading", {
        name: "Reload this room to continue.",
      }),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Room messages")).toBeHidden();
    await expect(danielPage.getByLabel("Message the room")).toBeHidden();
    await expect(mayaPage.getByLabel("Preserved unsent draft")).toHaveValue(
      localDraft,
    );
    await expect(danielPage.locator("body")).not.toContainText(localDraft);
    const mayaId = (await (await mayaContext.request.get("/api/me")).json())
      .data.id;
    await expect
      .poll(() =>
        mayaPage.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          `emorapy:room-draft:v1:${mayaId}:${resolvedRoom.roomId}`,
        ),
      )
      .toBe(localDraft);
    await mayaPage.goto("/relationship");
    await danielPage.goto("/relationship");
    releaseUnlinkRoomReads();
    await mayaPage.getByRole("button", { name: "Create proposal" }).click();
    await mayaPage.getByRole("button", { name: "Confirm request" }).click();
    await danielPage.goto("/relationship");
    await danielPage.getByRole("button", { name: "Confirm request" }).click();
    await expect(
      danielPage.getByRole("heading", { name: "You and Maya are linked." }),
    ).toBeVisible();
    const relinked = await currentRelationship(danielContext);
    expect(relinked.data.lifecycle?.id).not.toBe(original.relationshipId);

    const oldRoomResponse = await danielContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(oldRoomResponse.status()).toBe(410);
    const oldRoomError = (await oldRoomResponse.json()) as {
      error: { code: string };
    };
    expect(oldRoomError.error.code).toBe("relationship_unlinked");

    const [oldOwnerInvitation, oldRecipientInvitation] = await Promise.all([
      mayaContext.request.get(
        `/api/cases/${historicalInvitation.caseId}/invitation`,
      ),
      danielContext.request.get(`/api/invitations/${historicalInvitation.id}`),
    ]);
    expect(oldOwnerInvitation.status()).toBe(410);
    expect(oldRecipientInvitation.status()).toBe(410);
    await Promise.all([
      mayaInvitationPage.goto(`/cases/${historicalInvitation.caseId}/invite`),
      danielInvitationPage.goto(`/invites/${historicalInvitation.id}`),
    ]);
    await expect(mayaInvitationPage).toHaveURL(/\/home$/);
    await expect(danielInvitationPage).toHaveURL(/\/home$/);

    await danielPage.setViewportSize({ width: 320, height: 720 });
    expect(
      await danielPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const accessibility = await new AxeBuilder({ page: danielPage })
      .include("main")
      .analyze();
    expect(accessibility.violations).toEqual([]);
  } finally {
    releaseAuthorityRead();
    releaseUnlinkRoomReads();
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-ACTIVE-053][EMO-REL-UNLINK-006] classifies a current room denial after an older resume snapshot", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(60_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  let releaseResume = () => {};
  const resumeGate = new Promise<void>((resolve) => {
    releaseResume = resolve;
  });
  let releaseLaterLifecycle = () => {};
  const laterLifecycleGate = new Promise<void>((resolve) => {
    releaseLaterLifecycle = resolve;
  });
  let releaseRoom = () => {};
  const roomGate = new Promise<void>((resolve) => {
    releaseRoom = resolve;
  });
  let lifecycleReads = 0;
  let resumedStatus: string | null = null;
  let roomReads = 0;
  let deniedStatus: number | null = null;
  let deniedCode: string | null = null;

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      `active053_${Date.now()}`,
    );
    const roomResponse = await mayaContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(roomResponse.status()).toBe(200);
    const { data: room } = (await roomResponse.json()) as Envelope<{
      roomId: string;
      relationshipId: string;
    }>;
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);
    const localDraft = "DANIEL_ACTIVE053_UNSENT_DRAFT";
    await danielPage.getByLabel("Message the room").fill(localDraft);
    await openLifecycle(danielPage);
    await danielPage
      .getByRole("button", { name: "Pause shared activity" })
      .click();
    await Promise.all([readPausedRoom(mayaPage), readPausedRoom(danielPage)]);
    await expect(danielPage.getByLabel("Preserved unsent draft")).toHaveValue(
      localDraft,
    );
    await openLifecycle(danielPage);
    await danielPage.getByRole("button", { name: "Propose resuming" }).click();
    await danielPage
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    await openLifecycle(mayaPage);
    await mayaPage.getByRole("button", { name: "Refresh status" }).click();
    await expect(
      mayaPage.getByRole("button", { name: "Accept", exact: true }),
    ).toBeVisible();

    // Hold the real linked snapshot, then its Room read across the actual unlink.
    // Later lifecycle polls cannot independently repair the UI under test.
    await danielPage.route(
      `**/api/relationships/${room.relationshipId}/lifecycle`,
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        lifecycleReads += 1;
        if (lifecycleReads === 1) {
          await resumeGate;
          const response = await route.fetch();
          resumedStatus = (await response.json()).data.status;
          await route.fulfill({ response });
        } else {
          await laterLifecycleGate;
          await route.continue();
        }
      },
    );
    await danielPage.route(`**/api/rooms/${room.roomId}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      roomReads += 1;
      await roomGate;
      const response = await route.fetch();
      deniedCode = (await response.json()).error?.code ?? null;
      deniedStatus = response.status();
      await route.fulfill({ response });
    });
    await expect.poll(() => lifecycleReads).toBe(1);
    const [resumeResponse] = await Promise.all([
      mayaPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().includes("/resume-proposals/") &&
          response.url().endsWith("/decisions"),
      ),
      mayaPage.getByRole("button", { name: "Accept", exact: true }).click(),
    ]);
    expect(resumeResponse.status()).toBe(200);
    releaseResume();
    await expect.poll(() => resumedStatus).toBe("linked");
    await expect.poll(() => roomReads).toBe(1);
    await expect(mayaPage.getByLabel("Message the room")).toBeVisible();
    await openLifecycle(mayaPage);
    await mayaPage
      .getByRole("button", { name: "End relationship link" })
      .click();
    const [unlinkResponse] = await Promise.all([
      mayaPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/unlink"),
      ),
      mayaPage.getByRole("button", { name: "Confirm end link" }).click(),
    ]);
    expect(unlinkResponse.status()).toBe(200);
    await expect(
      mayaPage.getByRole("heading", { name: "Shared activity is ended." }),
    ).toBeVisible();
    releaseRoom();
    await expect.poll(() => deniedStatus).toBe(410);
    expect(deniedCode).toBe("relationship_unlinked");
    await expect(
      danielPage.getByRole("heading", {
        name: "Reload this room to continue.",
      }),
    ).toBeVisible();
    await expect(danielPage.getByLabel("Message the room")).toHaveCount(0);
    await expect(danielPage.getByLabel("Room messages")).toBeHidden();
    // A denied authority read cannot authenticate the mounted view. Preserve
    // this actor's text locally, but do not expose a draft in the neutral view.
    const danielId = (await (await danielContext.request.get("/api/me")).json())
      .data.id;
    await expect
      .poll(() =>
        danielPage.evaluate(
          (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
          `emorapy:room-draft:v1:${danielId}:${room.roomId}`,
        ),
      )
      .toBe(localDraft);
    await expect(danielPage.getByLabel("Preserved unsent draft")).toBeHidden();
    await expect(mayaPage.locator("body")).not.toContainText(localDraft);

    releaseLaterLifecycle();
    await danielPage.unrouteAll({ behavior: "wait" });
    // A new mutual link supports later fixtures without reviving the old Room.
    await mayaPage.goto("/relationship");
    await mayaPage.getByRole("button", { name: "Create proposal" }).click();
    await mayaPage.getByRole("button", { name: "Confirm request" }).click();
    await danielPage.goto("/relationship");
    await danielPage.getByRole("button", { name: "Confirm request" }).click();
    await expect(
      danielPage.getByRole("heading", { name: "You and Maya are linked." }),
    ).toBeVisible();
    const oldRoom = await danielContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(oldRoom.status()).toBe(410);
    expect((await oldRoom.json()).error.code).toBe("relationship_unlinked");
  } finally {
    releaseResume();
    releaseRoom();
    releaseLaterLifecycle();
    try {
      await danielPage.unrouteAll({ behavior: "wait" });
    } finally {
      await mayaContext.close();
      await danielContext.close();
    }
  }
});
