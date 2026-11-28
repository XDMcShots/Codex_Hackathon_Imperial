import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
  type Response as BrowserResponse,
} from "@playwright/test";

import { createActiveRoom, startSession } from "./support/active-room";

type Message = Readonly<{ id: string; text: string; createdAt: string }>;
type MessageResponse = Readonly<{ data: { messages: readonly Message[] } }>;

async function savedMessage(
  response: APIResponse | BrowserResponse,
  text: string,
): Promise<Message> {
  expect(response.status()).toBe(200);
  const messages = ((await response.json()) as MessageResponse).data.messages;
  const matches = messages.filter((message) => message.text === text);
  expect(matches).toHaveLength(1);
  const message = matches[0];
  if (!message) throw new Error("Expected the exact saved fixture message.");
  return message;
}

function expectedTime(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(new Date(instant));
}

async function seedMessage(
  request: APIRequestContext,
  roomId: string,
  text: string,
) {
  const principal = await (await request.get("/api/me")).json();
  const response = await request.post(`/api/rooms/${roomId}/messages`, {
    headers: {
      "Idempotency-Key": `ux007d-seed-${crypto.randomUUID()}`,
      "X-Emorapy-Expected-Principal": principal.data.id,
    },
    data: {
      text,
      clientMessageId: crypto.randomUUID(),
      facilitatorRequested: false,
      replyTo: null,
    },
  });
  return savedMessage(response, text);
}

async function sendMessage(page: Page, roomId: string, text: string) {
  await page.getByLabel("Message the room").fill(text);
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/rooms/${roomId}/messages`,
  );
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const response = await responsePromise;
  return savedMessage(response, text);
}

async function expectLocalTime(page: Page, message: Message, zone: string) {
  await page.bringToFront();
  const element = page
    .getByLabel("Room messages")
    .locator("article")
    .filter({ hasText: message.text })
    .locator("time");
  await expect(element).toHaveAttribute("datetime", message.createdAt);
  await expect(element).toHaveText(expectedTime(message.createdAt, zone));
  await expect(element).toHaveAttribute("title", new RegExp(zone));
  await expect(element).toHaveAttribute("aria-label", new RegExp(zone));
}

test("[EMO-UX-007D] keeps viewer-local message times through hydration, reciprocal sends, reload and soft return", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("A loopback test URL is required.");
  const maya = await browser.newContext({
    baseURL,
    timezoneId: "Europe/London",
  });
  const daniel = await browser.newContext({
    baseURL,
    timezoneId: "America/Los_Angeles",
  });
  const first = await maya.newPage();
  const second = await daniel.newPage();
  const errors: string[] = [];
  for (const page of [first, second]) {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        /hydrat|server rendered/i.test(message.text())
      ) {
        errors.push(message.text());
      }
    });
  }
  try {
    await startSession(first, "Maya");
    await startSession(second, "Daniel");
    const identity = `ux007d-${Date.now()}`;
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    const roomId: string = room.roomId;
    const seeded = await seedMessage(
      maya.request,
      roomId,
      `Earlier message ${identity}`,
    );
    let interventionRequests = 0;
    for (const page of [first, second]) {
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          /\/interventions(?:\/|$)/.test(new URL(request.url()).pathname)
        ) {
          interventionRequests += 1;
        }
      });
      await page.goto(`/rooms/${roomId}`);
      await page.bringToFront();
      await expect(page.getByLabel("Message the room")).toBeEnabled();
    }
    await expectLocalTime(first, seeded, "Europe/London");
    await expectLocalTime(second, seeded, "America/Los_Angeles");

    const sentByMaya = await sendMessage(
      first,
      roomId,
      `New Maya message ${identity}`,
    );
    await expectLocalTime(first, sentByMaya, "Europe/London");
    await expectLocalTime(second, sentByMaya, "America/Los_Angeles");
    const sentByDaniel = await sendMessage(
      second,
      roomId,
      `New Daniel message ${identity}`,
    );
    await expectLocalTime(first, sentByDaniel, "Europe/London");
    await expectLocalTime(second, sentByDaniel, "America/Los_Angeles");

    for (const [page, zone] of [
      [first, "Europe/London"],
      [second, "America/Los_Angeles"],
    ] as const) {
      await page.reload();
      await page.bringToFront();
      await expect(page.getByLabel("Message the room")).toBeEnabled();
      for (const message of [seeded, sentByMaya, sentByDaniel]) {
        await expectLocalTime(page, message, zone);
      }
      await page.goto("/chats");
      await page.bringToFront();
      await page.locator(`a[href="/rooms/${roomId}"]`).click();
      await expect(page.getByLabel("Message the room")).toBeEnabled();
      for (const message of [seeded, sentByMaya, sentByDaniel]) {
        await expectLocalTime(page, message, zone);
      }
    }

    const serverOnly = await browser.newContext({
      baseURL,
      javaScriptEnabled: false,
      timezoneId: "Asia/Kolkata",
      storageState: await maya.storageState(),
    });
    try {
      const serverPage = await serverOnly.newPage();
      await serverPage.goto(`/rooms/${roomId}`);
      const time = serverPage.locator(`time[datetime="${seeded.createdAt}"]`);
      await expect(time).toHaveText(
        `${expectedTime(seeded.createdAt, "UTC")} UTC`,
      );
      await expect(time).toHaveAttribute("title", /\(UTC\)/);
    } finally {
      await serverOnly.close();
    }

    const persisted = (
      await (await maya.request.get(`/api/rooms/${roomId}`)).json()
    ).data;
    for (const original of [seeded, sentByMaya, sentByDaniel]) {
      const current = persisted.messages.find(
        (message: Message) => message.id === original.id,
      );
      expect(current.createdAt).toBe(original.createdAt);
      expect(current.text).toBe(original.text);
      expect(current.facilitatorRequested).toBe(false);
    }
    expect(interventionRequests).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await maya.close();
    await daniel.close();
  }
});
