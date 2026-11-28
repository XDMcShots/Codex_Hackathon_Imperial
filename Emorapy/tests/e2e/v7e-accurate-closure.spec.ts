import { test } from "./support/isolated-fictional-app";
import AxeBuilder from "@axe-core/playwright";
import { expect, type BrowserContext } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

type Envelope<T> = Readonly<{ data: T }>;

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
  const generatedResponse = await mayaContext.request.post(
    `/api/cases/${caseId}/frames/runs`,
    {
      headers: { "Idempotency-Key": `${identity}_frame` },
      data: {
        expectedRoomVersion: approved.data.roomVersion,
        expectedCharterVersion: approved.data.charter.version,
      },
    },
  );
  expect(generatedResponse.status()).toBe(200);
}

test("[EMO-OUT-CLOSE-001,003,004,005][FR-OUT-005][NFR-A11Y-001] closes one shared room without losing local drafts or exposing private truth", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `v7e_closure_${Date.now()}`;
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
    await createCurrentFrame(mayaContext, danielContext, caseId, identity);
    await Promise.all([
      mayaPage.goto(`/cases/${caseId}/room`),
      danielPage.goto(`/cases/${caseId}/room`),
    ]);

    const mayaIdentityResponse = await mayaContext.request.get("/api/me");
    expect(mayaIdentityResponse.status()).toBe(200);
    const mayaActorId = (await mayaIdentityResponse.json()).data.id as string;
    const canonicalRoomId = new URL(mayaPage.url()).pathname.match(
      /^\/rooms\/([0-9a-f-]{36})$/u,
    )?.[1];
    expect(canonicalRoomId).toBeTruthy();
    if (!canonicalRoomId) {
      throw new Error("Expected the current canonical Room URL.");
    }
    const draftKey = `emorapy:room-draft:v1:${mayaActorId}:${canonicalRoomId}`;
    const storedDraft = () =>
      mayaPage.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        draftKey,
      );
    const localDraft = "MAYA_LOCAL_CLOSURE_DRAFT_NEVER_SENT";
    await mayaPage.getByLabel("Message the room").fill(localDraft);
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      localDraft,
    );
    await expect.poll(storedDraft).toBe(localDraft);
    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );
    const closeButton = mayaPage.getByRole("button", {
      name: "Close shared case",
    });
    await closeButton.focus();
    await expect(closeButton).toBeFocused();
    await mayaPage.keyboard.press("Enter");
    const confirmClose = mayaPage.getByRole("button", {
      name: "Close for both of us",
    });
    await confirmClose.focus();
    await expect(confirmClose).toBeFocused();
    await mayaPage.keyboard.press("Enter");

    await expect(
      mayaPage.getByRole("heading", { name: "A plan that changed" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("heading", { name: "A plan that changed" }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(mayaPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
    await expect(danielPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
    const closedHeading = mayaPage.getByRole("heading", {
      name: "This Room is closed.",
    });
    const revalidateHeading = mayaPage.getByRole("heading", {
      name: "Reload this room to continue.",
    });
    await expect
      .poll(
        async () =>
          (await closedHeading.isVisible()) ||
          (await revalidateHeading.isVisible()),
      )
      .toBe(true);
    await expect(mayaPage.getByLabel("Message the room")).toBeHidden();
    await expect.poll(storedDraft).toBe(localDraft);
    await mayaPage.reload();
    await expect(closedHeading).toBeVisible();
    await expect(mayaPage.getByText("Read-only history")).toBeVisible();
    await expect(mayaPage.getByLabel("Preserved unsent draft")).toHaveValue(
      localDraft,
    );
    await expect.poll(storedDraft).toBe(localDraft);
    await expect(
      mayaPage.getByRole("button", { name: "Export unavailable" }),
    ).toBeDisabled();
    await expect(
      // UX-009R (CL-07): "case" reads "Room" in user-facing copy.
      mayaPage.getByRole("link", { name: "Start a new Room" }),
    ).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText(
      "DANIEL_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_PRIVATE_V5A_SETUP_CANARY",
    );
    await expect(mayaPage.getByText(/relationship was repaired/i)).toHaveCount(
      1,
    );

    const [mayaClosureResponse, danielClosureResponse] = await Promise.all([
      mayaContext.request.get(`/api/cases/${caseId}/closure`),
      danielContext.request.get(`/api/cases/${caseId}/closure`),
    ]);
    expect(mayaClosureResponse.status()).toBe(200);
    expect(danielClosureResponse.status()).toBe(200);
    const mayaClosure = (await mayaClosureResponse.json()) as Envelope<{
      reason: string;
      lineageStatus: "complete" | "legacy_incomplete";
      shared: {
        stageManifest: { room: string; sharedFrame: string };
        sharedFrames: readonly unknown[];
      };
    }>;
    const danielClosure =
      (await danielClosureResponse.json()) as typeof mayaClosure;
    expect(mayaClosure.data.reason).toBe("administrative_close");
    expect(mayaClosure.data.lineageStatus).toBe("complete");
    expect(mayaClosure.data.shared.stageManifest).toMatchObject({
      room: "present",
      sharedFrame: "present",
    });
    expect(mayaClosure.data.shared.sharedFrames).toHaveLength(1);
    expect(danielClosure.data.shared).toEqual(mayaClosure.data.shared);
    expect(JSON.stringify([mayaClosure, danielClosure])).not.toMatch(
      /privateOutcome|partnerOutcome|privateReflection|internalClassification/i,
    );

    const historicalRoomResponse = await danielContext.request.get(
      `/api/cases/${caseId}/room`,
    );
    expect(historicalRoomResponse.status()).toBe(200);
    const historicalRoom = (await historicalRoomResponse.json()) as Envelope<{
      interaction: "read_only";
      readOnlyReason: "case_closed";
    }>;
    expect(historicalRoom.data).toMatchObject({
      interaction: "read_only",
      readOnlyReason: "case_closed",
    });

    await danielPage.goto(`/cases/${caseId}/room`);
    await expect(danielPage).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
    await expect(
      danielPage.getByRole("heading", { name: "A plan that changed" }),
    ).toBeVisible();
    await expect(
      danielPage.getByText(
        /predates complete shared-memory dependency capture/i,
      ),
    ).toHaveCount(0);

    await mayaPage.setViewportSize({ width: 320, height: 720 });
    expect(
      await mayaPage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const accessibility = await new AxeBuilder({ page: mayaPage })
      .include("main")
      .analyze();
    expect(accessibility.violations).toEqual([]);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-OUT-CLOSE-004] reloads one committed closure after the browser loses its response", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(60_000);
  if (
    !baseURL ||
    process.env.APP_ENV !== "test" ||
    process.env.MODEL_PROVIDER !== "fake"
  )
    throw new Error("Isolated fake test profile required.");
  const identity = `v7e_readback_${Date.now()}`;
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
    const actor = (await (await mayaContext.request.get("/api/me")).json()).data
      .id as string;
    const room = (
      await (await mayaContext.request.get(`/api/cases/${caseId}/room`)).json()
    ).data as { roomId: string; roomVersion: number };
    const message = await mayaContext.request.post(
      `/api/rooms/${room.roomId}/messages`,
      {
        headers: {
          "Idempotency-Key": `${identity}_message`,
          "X-Emorapy-Expected-Principal": actor,
        },
        data: {
          text: "Fictional shared history before closure.",
          clientMessageId: crypto.randomUUID(),
          expectedRoomVersion: room.roomVersion,
          facilitatorRequested: false,
        },
      },
    );
    expect(message.status()).toBe(200);
    await mayaPage.addInitScript(() => {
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
      Object.defineProperty(window, "EventSource", { value: OpenEventSource });
    });
    await mayaPage.goto(`/rooms/${room.roomId}`);
    const draft = "Fictional unsent draft before lost closure response.";
    await mayaPage.getByLabel("Message the room").fill(draft);
    const draftKey = `emorapy:room-draft:v1:${actor}:${room.roomId}`;
    const stored = () =>
      mayaPage.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.text,
        draftKey,
      );
    await expect.poll(stored).toBe(draft);
    let interceptedCommitStatus: number | null = null;
    let postCount = 0;
    await mayaPage.route(`**/api/cases/${caseId}/closure`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      postCount++;
      expect(route.request().headers()["x-emorapy-expected-principal"]).toBe(
        actor,
      );
      const committedResponse = await route.fetch();
      interceptedCommitStatus = committedResponse.status();
      await route.abort("failed");
    });
    await openDetailsPath(
      mayaPage,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );
    await mayaPage.getByRole("button", { name: "Close shared case" }).click();
    await mayaPage
      .getByRole("button", { name: "Close for both of us" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Closure status could not be confirmed.",
      }),
    ).toBeVisible();
    expect(interceptedCommitStatus).toBe(200);
    expect(postCount).toBe(1);
    await expect(
      mayaPage.getByText(/unsaved room tool drafts may be lost/i),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Preserved unsent draft")).toHaveValue(
      draft,
    );
    await expect(mayaPage.getByLabel("Message the room")).toHaveCount(0);
    await expect(
      mayaPage.getByRole("button", { name: "Close for both of us" }),
    ).toHaveCount(0);
    const authoritativeClosure = await mayaContext.request.get(
      `/api/cases/${caseId}/closure`,
    );
    expect(authoritativeClosure.status()).toBe(200);
    expect((await authoritativeClosure.json()).data).toMatchObject({
      caseId,
      publicCaseStatus: "closed",
    });
    await expect.poll(stored).toBe(draft);
    await mayaPage.getByRole("link", { name: "Reload Room" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "This Room is closed." }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("region", { name: "Closure controls" }),
    ).toBeVisible();
    await expect.poll(stored).toBe(draft);
    expect(postCount).toBe(1);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
