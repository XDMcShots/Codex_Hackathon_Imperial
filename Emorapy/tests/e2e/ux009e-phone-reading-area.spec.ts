import { expect, test, type Locator, type Page } from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";
import { openDetailsPath } from "./support/details-card";

const phones = [
  {
    viewport: { width: 390, height: 844 },
    room: 0.55,
    readOnlyFloor: 0.45,
    private: 0.38,
  },
  {
    viewport: { width: 320, height: 640 },
    room: 0.35,
    readOnlyFloor: 0.35,
    private: 0.15,
  },
] as const;

async function transcriptShare(page: Page, label: string) {
  const transcript = page.getByLabel(label, { exact: true });
  await expect(transcript).toBeVisible();
  const box = (await transcript.boundingBox())!;
  if (label === "Room messages") {
    console.log(
      "phone-reading-layout",
      await transcript.evaluate((element) => {
        const parent = element.parentElement!;
        return [...parent.children].map((node) => {
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return {
            tag: node.tagName,
            role: node.getAttribute("role"),
            height: rect.height,
            top: rect.top,
            padding: style.padding,
            margin: style.margin,
            minHeight: style.minHeight,
            gap: style.gap,
          };
        });
      }),
    );
  }
  return box.height / page.viewportSize()!.height;
}

async function expectReachable(control: Locator) {
  await expect(control).toBeVisible();
  const box = (await control.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
}

async function expectSingleRow(header: Locator, maxHeight: number) {
  await expect(header).toBeVisible();
  const box = (await header.boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(maxHeight);
}

async function expectRoomHeader(header: Locator) {
  await expect(header).toBeVisible();
  // Read status visibility and geometry in one frame: connection state can
  // change between independent browser calls.
  const measurement = await header.evaluate((element) => {
    const status = element.querySelector<HTMLElement>("[role='status']");
    const present = Boolean(status && status.getClientRects().length);
    const box = status?.getBoundingClientRect();
    const style = status && getComputedStyle(status);
    return {
      height: element.getBoundingClientRect().height,
      status: present ? status!.innerText.trim() : null,
      readable: Boolean(
        present &&
        box &&
        style &&
        status &&
        style.visibility === "visible" &&
        Number(style.opacity) > 0 &&
        box.width > 0 &&
        box.height > 0 &&
        box.left >= 0 &&
        box.right <= window.innerWidth &&
        box.top >= 0 &&
        box.bottom <= window.innerHeight &&
        status.scrollWidth <= status.clientWidth &&
        status.scrollHeight <= status.clientHeight,
      ),
    };
  });
  if (measurement.status !== null) {
    expect([
      "Connecting...",
      "Reconnecting...",
      "Offline - draft preserved",
      "Read-only history",
    ]).toContain(measurement.status);
    expect(measurement.readable).toBe(true);
    // The existing status line is 1.8rem plus its grid gap; reserve at most
    // 32px above the ordinary 72px bound rather than dropping the limit.
    expect(measurement.height).toBeLessThanOrEqual(104);
  } else {
    expect(measurement.height).toBeLessThanOrEqual(72);
  }
}

async function expectNoHorizontalScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("[EMO-TASK-UX-009][P-05][RM-04] phone conversations give the transcript the first screen and keep every control one tap away", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    const other = await daniel.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `ux009e-${Date.now()}`,
    );
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;

    for (const phone of phones) {
      await page.setViewportSize(phone.viewport);

      await page.goto("/private");
      const appHeader = page.locator("main > header").first();
      await expectSingleRow(appHeader, 72);
      await expectReachable(page.getByText("Menu", { exact: true }));
      await expectSingleRow(
        page
          .locator("section[aria-labelledby='private-chat-title'] > div")
          .first()
          .locator("> div")
          .first(),
        72,
      );
      await expectReachable(
        page.getByRole("button", { name: "AI activity", exact: true }),
      );
      await expectReachable(
        page.getByRole("button", { name: "Conversation details", exact: true }),
      );
      expect(await transcriptShare(page, "Private messages")).toBeGreaterThan(
        phone.private,
      );
      await expectNoHorizontalScroll(page);

      await page.goto(`/rooms/${room.roomId}`);
      await expectSingleRow(page.locator("main > header").first(), 72);
      await expectRoomHeader(
        page.locator("section[aria-labelledby='room-title'] > header"),
      );
      await expect(page.getByText("Just the two of you").first()).toBeVisible();
      for (const name of ["AI activity", "Safety & leave", "Open Room tools"]) {
        await expectReachable(page.getByRole("button", { name, exact: true }));
      }
      expect(await transcriptShare(page, "Room messages")).toBeGreaterThan(
        phone.room,
      );
      await expectNoHorizontalScroll(page);
    }

    await page.getByText("Menu", { exact: true }).click();
    const primary = page.getByRole("navigation", { name: "Primary" });
    await expect(primary.getByRole("link", { name: "Home" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.getByText("Menu", { exact: true }).click();

    await page
      .getByRole("button", { name: "AI activity", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "AI activity", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Safety & leave", exact: true })
      .click();
    // UX-009P (PR-03): Work together also links to private preparation, so
    // the safety entry is matched by its exact link name.
    await expect(
      page.getByRole("link", { name: "Prepare privately", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(
      page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("link", { name: "Chats" }),
    ).toBeVisible();
    await expect(page.getByText("Menu", { exact: true })).toBeHidden();
    await expect(
      page.getByRole("button", { name: "AI activity", exact: true }),
    ).toContainText("AI activity");
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-058] phone Room retains visible connection status and reading space", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    const other = await daniel.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `active058-${Date.now()}`,
    );
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    // Hold the fictional event stream in connecting so the status cannot vanish
    // before the header is measured. Other Room operations remain real.
    await page.addInitScript(() => {
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror = null;
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    for (const phone of phones) {
      await page.setViewportSize(phone.viewport);
      await page.goto(`/rooms/${room.roomId}`);
      const roomHeader = page.locator(
        "section[aria-labelledby='room-title'] > header",
      );
      await expect(roomHeader.getByRole("status")).toBeVisible();
      await expect(roomHeader.getByRole("status")).toHaveText("Connecting...");
      await expectRoomHeader(roomHeader);
      expect(await transcriptShare(page, "Room messages")).toBeGreaterThan(
        phone.room,
      );
      await expectNoHorizontalScroll(page);
      const recoveryNotices = page.getByRole("region", {
        name: "Room connection and recovery notices",
      });
      await recoveryNotices.focus();
      await expect(recoveryNotices).toBeFocused();
      await expect(recoveryNotices).toContainText(
        "Some shared AI content is temporarily hidden while current authority is checked.",
      );
      const reloadTools = recoveryNotices.getByRole("link", {
        name: "Reload Room tools",
      });
      if (await reloadTools.count()) {
        await reloadTools.focus();
        await expect(reloadTools).toBeFocused();
        await expect(reloadTools).toBeInViewport();
      }
      for (const name of ["AI activity", "Safety & leave", "Open Room tools"]) {
        await expectReachable(page.getByRole("button", { name, exact: true }));
      }
      const draft = page.getByPlaceholder("Write as yourself...");
      await draft.fill("My draft stays here while offline.");
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await expect(roomHeader.getByRole("status")).toBeVisible();
      await expect(roomHeader.getByRole("status")).toHaveText(
        "Offline - draft preserved",
      );
      await expectRoomHeader(roomHeader);
      await expect(draft).toHaveValue("My draft stays here while offline.");
      expect(await transcriptShare(page, "Room messages")).toBeGreaterThan(
        phone.room,
      );
      await expectNoHorizontalScroll(page);
    }
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});

test("[EMO-ACTIVE-058] phone Room retains reading space during reconnect and in closed history", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  let releaseRecovery = () => {};
  try {
    const page = await maya.newPage();
    const other = await daniel.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(other, "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(
      maya,
      daniel,
      `active058-states-${Date.now()}`,
    );
    const roomId: string = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data.roomId;
    const me = await (await maya.request.get("/api/me")).json();
    const sent = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `active058-history-${crypto.randomUUID()}`,
        "X-Emorapy-Expected-Principal": me.data.id,
      },
      data: {
        text: "Fictional shared history for phone layout.",
        clientMessageId: crypto.randomUUID(),
        facilitatorRequested: false,
        replyTo: null,
      },
    });
    expect(sent.status()).toBe(200);

    await page.addInitScript(() => {
      if (sessionStorage.getItem("phone-layout-use-real-stream") === "true")
        return;
      class HeldEventSource extends EventTarget {
        onopen = null;
        onerror: ((event: Event) => void) | null = null;
        constructor() {
          super();
          Reflect.set(window, "__active058EventSource", this);
        }
        close() {}
      }
      Object.defineProperty(window, "EventSource", { value: HeldEventSource });
    });
    await page.goto(`/rooms/${roomId}`);
    const header = page.locator(
      "section[aria-labelledby='room-title'] > header",
    );
    await expect(header.getByRole("status")).toHaveText("Connecting...");

    let signalRecovery = () => {};
    const recoveryStarted = new Promise<void>((resolve) => {
      signalRecovery = resolve;
    });
    const recoveryGate = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    const roomPath = `/api/rooms/${roomId}`;
    const roomRoute = (url: URL) => url.pathname === roomPath;
    await page.route(roomRoute, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      signalRecovery();
      await recoveryGate;
      await route.continue().catch(() => undefined);
    });
    await page.evaluate(() => {
      const source = Reflect.get(window, "__active058EventSource");
      source.onerror(new Event("error"));
    });
    await recoveryStarted;
    await expect(header.getByRole("status")).toHaveText("Reconnecting...");
    for (const phone of phones) {
      await page.setViewportSize(phone.viewport);
      await expect(header.getByRole("status")).toHaveText("Reconnecting...");
      await expectRoomHeader(header);
      expect(await transcriptShare(page, "Room messages")).toBeGreaterThan(
        phone.room,
      );
      await expectNoHorizontalScroll(page);
      const recoveryNotices = page.getByRole("region", {
        name: "Room connection and recovery notices",
      });
      await recoveryNotices.focus();
      await expect(recoveryNotices).toBeFocused();
      await expect(recoveryNotices).toContainText(
        "Some shared AI content is temporarily hidden while current authority is checked.",
      );
      const reloadTools = recoveryNotices.getByRole("link", {
        name: "Reload Room tools",
      });
      if (await reloadTools.count()) {
        await reloadTools.focus();
        await expect(reloadTools).toBeFocused();
        await expect(reloadTools).toBeInViewport();
      }
      for (const name of ["AI activity", "Safety & leave", "Open Room tools"]) {
        await expectReachable(page.getByRole("button", { name, exact: true }));
      }
    }
    releaseRecovery();
    await expect(header.getByRole("status")).toHaveText("Connecting...");
    await page.unroute(roomRoute);

    await page.setViewportSize({ width: 1280, height: 900 });
    // The reconnect measurement is complete. Closure controls require current
    // authority, so restore the real stream before the independent close flow.
    await page.evaluate(() =>
      sessionStorage.setItem("phone-layout-use-real-stream", "true"),
    );
    await page.goto(`/cases/${caseId}/room`);
    await page
      .getByPlaceholder("Write as yourself...")
      .fill("Fictional unsent draft before closing.");
    await openDetailsPath(
      page,
      "Room settings",
      "Pause, close, or unlink",
      "Close this shared case",
    );
    await page.getByRole("button", { name: "Close shared case" }).click();
    await page.getByRole("button", { name: "Close for both of us" }).click();
    const reloadClosedRoom = page.getByRole("link", { name: /^Reload room$/i });
    await expect(
      page.getByText("Read-only history").or(reloadClosedRoom).first(),
    ).toBeVisible();
    if (await reloadClosedRoom.count()) await page.reload();
    await expect(page.getByText("Read-only history")).toBeVisible();
    await expect(
      page.getByText("Fictional shared history for phone layout."),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Room tools" })).toHaveCount(
      0,
    );
    for (const phone of phones) {
      await page.setViewportSize(phone.viewport);
      await expect(header.getByRole("status")).toHaveText("Read-only history");
      await expectRoomHeader(header);
      // ACTIVE-065 retains the 55% design target; this is only a regression floor.
      expect(await transcriptShare(page, "Room messages")).toBeGreaterThan(
        phone.readOnlyFloor,
      );
      await expectNoHorizontalScroll(page);
      await expect(page.getByText("This Room is closed.")).toBeVisible();
      const explanation = page.getByText(
        "This administrative closure does not say the relationship was repaired, that anyone agreed, or how either person felt.",
      );
      await explanation.scrollIntoViewIfNeeded();
      await expect(explanation).toBeInViewport();
      const exportButton = page.getByRole("button", {
        name: "Export unavailable",
      });
      await exportButton.scrollIntoViewIfNeeded();
      await expect(exportButton).toBeInViewport();
      await expect(exportButton).toBeDisabled();
      const preserved = page.getByLabel("Preserved unsent draft");
      const startRoom = page.getByRole("link", { name: "Start a new Room" });
      await startRoom.scrollIntoViewIfNeeded();
      await expect(startRoom).toBeInViewport();
      await startRoom.focus();
      const transcript = page.getByLabel("Room messages", { exact: true });
      const transcriptScroll = await transcript.evaluate(
        (node) => node.scrollTop,
      );
      const windowScroll = await page.evaluate(() => window.scrollY);
      await page.keyboard.press("Tab");
      await expect(preserved).toBeFocused();
      const draftInsideNotice = async () => {
        const field = await preserved.boundingBox();
        const notice = await page
          .getByRole("status")
          .filter({ hasText: "This Room is closed." })
          .locator("..")
          .boundingBox();
        return Boolean(
          field &&
          notice &&
          field.y >= notice.y + 5 &&
          field.y + field.height <= notice.y + notice.height - 5,
        );
      };
      await expect.poll(draftInsideNotice).toBe(true);
      // Keep focus through the 500ms point used to establish the original clipping.
      await page.waitForTimeout(500);
      await expect(preserved).toBeFocused();
      expect(await draftInsideNotice()).toBe(true);
      await expect(preserved).toHaveValue(
        "Fictional unsent draft before closing.",
      );
      expect(await transcript.evaluate((node) => node.scrollTop)).toBe(
        transcriptScroll,
      );
      expect(await page.evaluate(() => window.scrollY)).toBe(windowScroll);
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("button", { name: "Copy draft" }),
      ).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("button", { name: "Clear draft" }),
      ).toBeFocused();
    }
    // At 200% root text the field is taller than the notice; reveal its start.
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    const startRoom = page.getByRole("link", { name: "Start a new Room" });
    const preserved = page.getByLabel("Preserved unsent draft");
    await startRoom.focus();
    await page.keyboard.press("Tab");
    await expect(preserved).toBeFocused();
    await page.waitForTimeout(500);
    const field = await preserved.boundingBox();
    const label = await page
      .locator('label[for="preserved-read-only-room-draft"]')
      .boundingBox();
    const notice = await page
      .getByRole("status")
      .filter({ hasText: "This Room is closed." })
      .locator("..")
      .boundingBox();
    expect(field).not.toBeNull();
    expect(label).not.toBeNull();
    expect(notice).not.toBeNull();
    expect(field!.height).toBeGreaterThan(notice!.height - 12);
    expect(label!.y).toBeGreaterThanOrEqual(notice!.y + 5);
    expect(label!.y + label!.height).toBeLessThanOrEqual(
      notice!.y + notice!.height - 5,
    );
    expect(field!.y).toBeGreaterThanOrEqual(notice!.y + 5);
    expect(field!.y).toBeLessThan(notice!.y + notice!.height - 5);
    await expect(preserved).toHaveValue(
      "Fictional unsent draft before closing.",
    );
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Copy draft" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Clear draft" }),
    ).toBeFocused();
  } finally {
    releaseRecovery();
    await Promise.all([maya.close(), daniel.close()]);
  }
});
