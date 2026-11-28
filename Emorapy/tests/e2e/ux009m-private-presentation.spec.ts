import { expect, test } from "@playwright/test";

import { startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;
type Thread = Readonly<{ id: string; version: number }>;

test("[EMO-TASK-UX-009][P-03][P-06][P-07][P-08][P-10][P-12] Private reads plainly and keeps actions quiet", async ({
  page,
  context,
}) => {
  await startSession(page, "Maya");
  const current = (
    (await (
      await context.request.post("/api/private/threads", {
        headers: { "Idempotency-Key": `ux009m-current-${Date.now()}` },
      })
    ).json()) as Envelope<Thread>
  ).data;
  const created = await context.request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `ux009m-fresh-${Date.now()}` },
    data: {
      command: "new_conversation",
      expectedActiveThreadId: current.id,
      expectedActiveThreadVersion: current.version,
    },
  });
  expect(created.ok()).toBe(true);
  const thread = ((await created.json()) as Envelope<Thread>).data;

  await page.goto(`/private?thread=${thread.id}`);
  const header = page.locator("section[aria-labelledby='private-chat-title']");
  await expect(header.getByText("Only you", { exact: true })).toBeVisible();
  await expect(page.getByText("Only you · Maya")).toHaveCount(0);
  await expect(page.getByText("How your messages reach the AI")).toBeVisible();
  await expect(page.getByText("AI processing boundary")).toHaveCount(0);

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

  const actions = page.locator('summary[aria-label="Message actions"]').first();
  await expect(actions).toBeVisible();
  await expect(actions).not.toHaveText(/More/);

  await page.getByRole("button", { name: "AI activity", exact: true }).click();
  await expect(page.getByText("Reply to your message").first()).toBeVisible();
  await page.keyboard.press("Escape");

  await page
    .getByRole("button", { name: "Conversation details", exact: true })
    .click();
  await page
    .getByRole("button", { name: "New conversation", exact: true })
    .click();
  await expect(
    page.getByText("You can open it anytime from Chats, under Archived.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Conversation history.", { exact: false }),
  ).toHaveCount(0);
});
