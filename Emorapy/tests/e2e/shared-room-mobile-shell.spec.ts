import { test } from "./support/isolated-fictional-app";
import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  type APIRequestContext,
  type Response,
} from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;

async function resolveRoomId(request: APIRequestContext, caseId: string) {
  const response = await request.get(`/api/cases/${caseId}/room`);
  expect(response.status()).toBe(200);
  const result = (await response.json()) as Envelope<{ roomId: string }>;
  return result.data.roomId;
}

async function seedHumanMessage(
  request: APIRequestContext,
  roomId: string,
  identity: string,
  text: string,
) {
  const principalResponse = await request.get("/api/me");
  expect(principalResponse.status()).toBe(200);
  const principal = (await principalResponse.json()) as Envelope<{
    id: string;
  }>;
  const response = await request.post(`/api/rooms/${roomId}/messages`, {
    headers: {
      "Idempotency-Key": `${identity}_message`,
      "X-Emorapy-Expected-Principal": principal.data.id,
    },
    data: {
      text,
      clientMessageId: crypto.randomUUID(),
      facilitatorRequested: false,
      replyTo: null,
    },
  });
  expect(response.status()).toBe(200);
}

test("[UX-003C4][NFR-A11Y-001] keeps mobile conversation primary and moves governed support into one focus-safe sheet", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const identity = `ux003c4_${Date.now()}`;
  const mayaContext = await browser.newContext({
    baseURL,
    timezoneId: "Europe/London",
    viewport: { width: 390, height: 844 },
  });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  const consoleErrors: { text: string; url: string }[] = [];
  const pageErrors: string[] = [];
  mayaPage.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push({ text: message.text(), url: message.location().url });
    }
  });
  mayaPage.on("pageerror", (error) => pageErrors.push(error.message));

  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      mayaContext,
      danielContext,
      identity,
      { neutralTopic: "A communication difficulty" },
    );
    const roomId = await resolveRoomId(mayaContext.request, caseId);
    for (let index = 0; index < 8; index += 1) {
      const author = index % 2 === 0 ? mayaContext : danielContext;
      await seedHumanMessage(
        author.request,
        roomId,
        `${identity}_${index}`,
        `A bounded mobile conversation message ${index + 1}.`,
      );
    }

    // Select this actor before mounting the Room. Focusing its first input
    // while EventSource is still connecting correctly enters a recovery hold,
    // which opens the Room tab instead of the normal Work together tab.
    await mayaPage.bringToFront();
    await mayaPage.goto(`/rooms/${roomId}`);
    await expect(
      mayaPage.getByRole("heading", { name: "A communication difficulty" }),
    ).toBeVisible();
    await expect(
      mayaPage.locator('[role="status"][data-state="live"]'),
    ).toHaveCount(1);
    const composer = mayaPage.locator("#room-composer");
    const timeline = mayaPage.getByLabel("Room messages");
    const roomToolsTrigger = mayaPage.getByRole("button", {
      name: "Open Room tools",
    });
    await expect(composer).toBeVisible();
    await expect(timeline).toBeVisible();
    await expect(roomToolsTrigger).toBeVisible();
    await expect(
      mayaPage.getByRole("complementary", { name: "Room support" }),
    ).toHaveCount(0);

    const shellMetrics = await mayaPage.evaluate(() => {
      const composerElement = document.querySelector("#room-composer");
      const timelineElement = document.querySelector(
        '[aria-label="Room messages"]',
      );
      if (!composerElement || !timelineElement) return null;
      const composerBounds = composerElement.getBoundingClientRect();
      const timelineBounds = timelineElement.getBoundingClientRect();
      return {
        bodyHeight: document.body.scrollHeight,
        composerBottom: composerBounds.bottom,
        timelineHeight: timelineBounds.height,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
        widthOverflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      };
    });
    expect(shellMetrics).not.toBeNull();
    expect(shellMetrics!.bodyHeight).toBeLessThanOrEqual(
      shellMetrics!.viewportHeight + 1,
    );
    expect(shellMetrics!.composerBottom).toBeLessThanOrEqual(
      shellMetrics!.viewportHeight,
    );
    expect(shellMetrics!.composerBottom).toBeGreaterThan(
      shellMetrics!.viewportHeight - 180,
    );
    expect(shellMetrics!.timelineHeight).toBeGreaterThan(180);
    expect(shellMetrics!.widthOverflow).toBeLessThanOrEqual(0);
    expect(
      await timeline.evaluate(
        (element) => element.scrollTop + element.clientHeight,
      ),
    ).toBeGreaterThanOrEqual(
      (await timeline.evaluate((element) => element.scrollHeight)) - 2,
    );

    await mayaPage
      .getByLabel("Message the room")
      .fill("This draft stays private while support is open.");
    await roomToolsTrigger.click();
    const supportDialog = mayaPage.getByRole("dialog", {
      name: "Room tools",
    });
    await expect(supportDialog).toBeVisible();
    await expect(
      mayaPage.getByRole("complementary", { name: "Room support" }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("tab", { name: "Work together" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      mayaPage.getByRole("button", { name: /Safety & private exit/ }),
    ).toBeVisible();
    await expect(
      mayaPage.getByRole("button", { name: "Close Room tools" }),
    ).toBeFocused();

    await mayaPage.keyboard.press("Shift+Tab");
    await expect(
      mayaPage.getByRole("button", { name: /Safety & private exit/ }),
    ).toBeFocused();
    await mayaPage.keyboard.press("Tab");
    await expect(
      mayaPage.getByRole("button", { name: "Close Room tools" }),
    ).toBeFocused();

    await mayaPage.getByRole("tab", { name: "Work together" }).focus();
    await mayaPage.keyboard.press("ArrowRight");
    await expect(mayaPage.getByRole("tab", { name: "Context" })).toBeFocused();
    await expect(
      mayaPage.getByRole("tab", { name: "Context" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      mayaPage.getByText("Emorapy in this Room", { exact: true }),
    ).toBeVisible();
    await mayaPage.getByRole("tab", { name: "Room" }).click();
    await mayaPage
      .getByRole("button", { name: /Safety & private exit/ })
      .click();
    // UX-009P (PR-03): Work together also links to private preparation, so
    // the safety entry is matched by its exact link name.
    await expect(
      mayaPage.getByRole("link", { name: "Prepare privately", exact: true }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(
      "This draft stays private while support is open.",
    );

    const sheetAxe = await new AxeBuilder({ page: mayaPage }).analyze();
    expect(
      sheetAxe.violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);

    await mayaPage.keyboard.press("Escape");
    await expect(supportDialog).toBeHidden();
    await expect(roomToolsTrigger).toBeFocused();
    await roomToolsTrigger.click();
    const dialogBounds = await supportDialog.boundingBox();
    if (!dialogBounds) throw new Error("Expected mobile support bounds.");
    await mayaPage.mouse.click(4, 4);
    await expect(supportDialog).toBeHidden();
    await expect(roomToolsTrigger).toBeFocused();

    await roomToolsTrigger.click();
    await mayaPage.getByRole("tab", { name: "Work together" }).click();
    await mayaPage
      .getByText("Perspective Exchange", { exact: true })
      .first()
      .click();
    await mayaPage.getByRole("button", { name: "Propose exchange" }).click();
    await expect(
      mayaPage.getByText("Waiting for separate decisions", { exact: true }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Close Room tools" }).click();
    const activeWork = mayaPage.getByLabel("Current Room work");
    await expect(activeWork).toContainText("Perspective Exchange");
    await activeWork.getByRole("button", { name: "Review" }).click();
    await expect(supportDialog).toBeVisible();
    await expect(
      mayaPage.getByText("Waiting for separate decisions", { exact: true }),
    ).toBeVisible();
    await mayaPage.keyboard.press("Escape");
    await expect(supportDialog).toBeHidden();
    await expect(
      activeWork.getByRole("button", { name: "Review" }),
    ).toBeFocused();
    await roomToolsTrigger.click();
    await expect(mayaPage.getByText("Active", { exact: true })).toBeVisible();
    if (process.env.UX003C4_CAPTURE_PATH) {
      await mayaPage.waitForTimeout(200);
      await mayaPage.screenshot({
        path: process.env.UX003C4_CAPTURE_PATH,
        fullPage: false,
      });
    }
    await mayaPage.keyboard.press("Escape");
    await expect(supportDialog).toBeHidden();
    await expect(roomToolsTrigger).toBeFocused();

    await mayaPage.setViewportSize({ width: 360, height: 800 });
    await expect(roomToolsTrigger).toBeVisible();
    await expect(composer).toBeVisible();
    expect(
      await mayaPage.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await roomToolsTrigger.click();
    await expect(
      mayaPage.getByRole("button", { name: /Safety & private exit/ }),
    ).toBeVisible();
    await mayaPage.keyboard.press("Escape");
    await expect(supportDialog).toBeHidden();

    await mayaPage.setViewportSize({ width: 1024, height: 768 });
    await expect(roomToolsTrigger).toBeVisible();
    await expect(supportDialog).toBeHidden();
    await roomToolsTrigger.click();
    await expect(
      mayaPage.getByRole("complementary", { name: "Room support" }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: "Close Room tools", exact: true })
      .click();
    await mayaPage.setViewportSize({ width: 720, height: 512 });
    await mayaPage.reload();
    await expect(
      mayaPage.getByRole("heading", { name: "A communication difficulty" }),
    ).toBeVisible();
    await expect(roomToolsTrigger).toBeVisible();
    await expect(composer).toBeVisible();
    await expect(supportDialog).toBeHidden();
    expect(
      await mayaPage.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await roomToolsTrigger.click();
    await expect(
      mayaPage.getByRole("button", { name: /Safety & private exit/ }),
    ).toBeVisible();
    await mayaPage
      .getByRole("button", { name: /Safety & private exit/ })
      .click();
    await mayaPage
      .getByText("Private support and shared safety", { exact: true })
      .click();
    await mayaPage.getByRole("button", { name: "Open private check" }).click();
    await expect(
      mayaPage.getByRole("button", { name: "Stop shared activity" }),
    ).toBeVisible();
    expect(consoleErrors).toEqual([]);
    const safetyDenials: Response[] = [];
    const roomReadPath = `/api/rooms/${roomId}`;
    const repairReadPath = `/api/cases/${caseId}/repair-plan-design`;
    mayaPage.on("response", (response) => {
      const path = new URL(response.url()).pathname;
      if (
        response.status() === 423 &&
        (path === roomReadPath ||
          (process.env.REPAIR_PLAN_CO_DESIGN_V1 === "contextual" &&
            path === repairReadPath))
      ) {
        safetyDenials.push(response);
      }
    });
    // Keep the UI response pending after the real hold commits so Room recovery
    // deterministically observes the existing safety_hold denial.
    let markHoldCommitted!: () => void;
    const holdCommitted = new Promise<void>((resolve) => {
      markHoldCommitted = resolve;
    });
    let releaseHoldResponse!: () => void;
    const holdResponseReleased = new Promise<void>((resolve) => {
      releaseHoldResponse = resolve;
    });
    await mayaPage.route(
      `**/api/cases/${caseId}/safety/checks/*/actions`,
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        markHoldCommitted();
        await holdResponseReleased;
        await route.fulfill({ response });
      },
    );
    const deliveredHold = mayaPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.startsWith(
          `/api/cases/${caseId}/safety/checks/`,
        ) &&
        new URL(response.url()).pathname.endsWith("/actions"),
    );
    const deniedRoom = mayaPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/rooms/${roomId}` &&
        response.status() === 423,
    );
    try {
      await mayaPage
        .getByRole("button", { name: "Stop shared activity" })
        .click();
      await holdCommitted;
      await mayaPage.evaluate(() => window.dispatchEvent(new Event("focus")));
      const denial = await deniedRoom;
      expect(denial.request().method()).toBe("GET");
      expect(await denial.json()).toMatchObject({
        error: { code: "safety_hold" },
      });
    } finally {
      releaseHoldResponse();
    }
    expect((await deliveredHold).status()).toBe(200);
    await expect(
      mayaPage.getByRole("heading", {
        name: "Reload this room to continue.",
      }),
    ).toBeVisible();
    await expect(mayaPage.getByLabel("Room messages")).toBeHidden();
    await expect(mayaPage.getByLabel("Message the room")).toBeHidden();
    await expect
      .poll(() => mayaPage.evaluate(() => document.body.style.overflow))
      .not.toBe("hidden");
    expect(pageErrors).toEqual([]);
    const roomDenials = safetyDenials.filter(
      (response) => new URL(response.url()).pathname === roomReadPath,
    );
    // Focus recovery and the stream may both have an in-flight verifier.
    // Every allowed console entry must correspond to a real bounded GET denial.
    expect(roomDenials.length).toBeGreaterThanOrEqual(1);
    expect(roomDenials.length).toBeLessThanOrEqual(2);
    expect(safetyDenials.length - roomDenials.length).toBeLessThanOrEqual(1);
    const expectedDenials = [];
    for (const response of safetyDenials) {
      expect(response.request().method()).toBe("GET");
      expect(await response.json()).toMatchObject({
        error: { code: "safety_hold" },
      });
      expectedDenials.push({
        text: "Failed to load resource: the server responded with a status of 423 (Locked)",
        url: response.url(),
      });
    }
    expect(consoleErrors.sort((a, b) => a.url.localeCompare(b.url))).toEqual(
      expectedDenials.sort((a, b) => a.url.localeCompare(b.url)),
    );
  } finally {
    await Promise.all([mayaContext.close(), danielContext.close()]);
  }
});
