import { expect, test } from "@playwright/test";

import { startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;
type Thread = Readonly<{ id: string; version: number; updatedAt: string }>;

// Between them these zones differ from the UTC calendar day at every hour.
const zones = ["Pacific/Kiritimati", "Pacific/Pago_Pago"] as const;

function viewerDay(value: string, timeZone: string) {
  const parts = (date: Date) =>
    new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone,
    })
      .formatToParts(date)
      .reduce<Record<string, string>>(
        (all, part) => ({ ...all, [part.type]: part.value }),
        {},
      );
  const day = parts(new Date(value));
  const today = parts(new Date());
  return day.year === today.year
    ? `${day.day} ${day.month}`
    : `${day.day} ${day.month} ${day.year}`;
}

test("[EMO-TASK-UX-009][X3-14][C-04][P-09][X3-15] lists and Private messages show the viewer's own day and time", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const setup = await browser.newContext({ baseURL });
  let threadId: string;
  try {
    const page = await setup.newPage();
    await startSession(page, "Maya");
    const current = (
      (await (
        await setup.request.post("/api/private/threads", {
          headers: { "Idempotency-Key": `ux009g-current-${Date.now()}` },
        })
      ).json()) as Envelope<Thread>
    ).data;
    const created = await setup.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `ux009g-fresh-${Date.now()}` },
      data: {
        command: "new_conversation",
        expectedActiveThreadId: current.id,
        expectedActiveThreadVersion: current.version,
      },
    });
    expect(created.ok()).toBe(true);
    threadId = ((await created.json()) as Envelope<Thread>).data.id;
    await page.goto(`/private?thread=${threadId}`);
    await page
      .getByLabel("Message your companion", { exact: true })
      .fill("I want to note what changed today.");
    await page
      .getByRole("button", { name: "Send privately", exact: true })
      .click();
    await expect(
      page.getByText("It sounds like the impact matters most right now.", {
        exact: false,
      }),
    ).toBeVisible();
  } finally {
    await setup.close();
  }

  for (const timezoneId of zones) {
    const context = await browser.newContext({ baseURL, timezoneId });
    try {
      const page = await context.newPage();
      await startSession(page, "Maya");
      const list = (
        (await (
          await context.request.get("/api/private/threads")
        ).json()) as Envelope<{ threads: readonly Thread[] }>
      ).data;
      const thread = list.threads.find((item) => item.id === threadId)!;
      const expected = viewerDay(thread.updatedAt, timezoneId);

      await page.goto("/chats");
      const chatsRow = page.locator(`[data-thread-id="${threadId}"]`).first();
      await expect(chatsRow).toContainText(expected);

      await page.goto("/home");
      await expect(
        page.getByRole("listitem").filter({
          has: page.locator(`a[href="/private?thread=${threadId}"]`),
        }),
      ).toContainText(expected);

      await page.goto(`/private?thread=${threadId}`);
      const times = page.locator("[data-message-id] time");
      await expect(times).toHaveCount(2);
      for (const time of await times.all()) {
        await expect(time).toBeVisible();
        await expect(time).toHaveAttribute("datetime", /Z$/);
        await expect(time).toHaveText(/^\d{1,2}:\d{2}\s?[AP]M$/);
      }
    } finally {
      await context.close();
    }
  }
});
