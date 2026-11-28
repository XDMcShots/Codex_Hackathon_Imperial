import {
  expect,
  test,
  type APIRequestContext,
  type Dialog,
  type Page,
} from "@playwright/test";

import { startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;
type Thread = Readonly<{ id: string; version: number }>;
type ThreadList = Readonly<{ threads: readonly Readonly<{ id: string }>[] }>;

async function newestThreadIds(request: APIRequestContext) {
  const ids: (string | null)[] = [];
  for (const status of ["active", "archived"]) {
    const response = await request.get(`/api/private/threads?status=${status}`);
    expect(response.ok()).toBe(true);
    const list = ((await response.json()) as Envelope<ThreadList>).data;
    ids.push(list.threads[0]?.id ?? null);
  }
  return ids;
}

// The current active thread exists before each test, so Private offers its
// New conversation step as the top-bar New private chat does.
async function ensureActiveThread(request: APIRequestContext) {
  const response = await request.post("/api/private/threads", {
    headers: { "Idempotency-Key": `ux010c-current-${Date.now()}` },
  });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as Envelope<Thread>).data;
}

async function expectTextOnlyInMemory(page: Page, text: string) {
  expect(page.url()).not.toContain(encodeURIComponent(text.slice(0, 12)));
  expect(page.url()).not.toContain(text.slice(0, 12));
  const stored = await page.evaluate(() =>
    JSON.stringify({
      local: { ...window.localStorage },
      session: { ...window.sessionStorage },
    }),
  );
  expect(stored).not.toContain(text.slice(0, 12));
}

function launcher(page: Page) {
  return page.getByRole("region", { name: "Start a private chat" });
}

test("[EMO-TASK-UX-010][D4][D6] the Home launcher carries text to Private, where nothing is sent until Send", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await startSession(page, "Maya");
  await ensureActiveThread(context.request);
  const before = await newestThreadIds(context.request);
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  await page.goto("/home");
  const box = launcher(page);
  const field = box.getByLabel("Start a private chat", { exact: true });
  const open = box.getByRole("button", { name: "Open private chat" });
  await expect(box.getByText("Only you", { exact: true })).toBeVisible();
  await expect(field).toHaveAttribute("placeholder", "What's on your mind?");
  await expect(open).toBeDisabled();
  await expect(box.getByRole("status")).toBeEmpty();

  await box.getByRole("button", { name: "Prepare for a hard talk" }).click();
  await expect(field).toHaveValue("I want to prepare for a hard talk about ");
  await expect(field).toBeFocused();
  await expect(
    box.getByRole("button", { name: "Something keeps coming up" }),
  ).toHaveCount(0);
  await page.keyboard.type("the weekend plans.");
  const text = "I want to prepare for a hard talk about the weekend plans.";
  await expect(field).toHaveValue(text);
  await expect(box.getByRole("status")).toHaveText(
    "Nothing is sent yet. You'll check it and press Send in the chat.",
  );
  await expect(open).toBeEnabled();

  await open.click();
  await expect(page).toHaveURL(/\/private#new-conversation$/);
  await expectTextOnlyInMemory(page, text);
  const composer = page.getByLabel("Message your companion", { exact: true });
  await expect(composer).toHaveValue(text);
  await expect(
    page.getByText("From Home. Nothing is sent until you press Send."),
  ).toBeVisible();
  expect(await newestThreadIds(context.request)).toEqual(before);

  // The text stays through Private's New conversation confirmation.
  const newConversation = page.getByRole("button", {
    name: "New conversation",
    exact: true,
  });
  await expect(newConversation).toBeFocused();
  await newConversation.click();
  await page
    .getByRole("button", { name: "Start new conversation", exact: true })
    .click();
  await expect(composer).toHaveValue(text);
  await expect(composer).toBeFocused();
  expect(dialogs).toEqual([]);
  await expectTextOnlyInMemory(page, text);

  await page
    .getByRole("button", { name: "Send privately", exact: true })
    .click();
  await expect(
    page.getByLabel("Private messages").getByText(text, { exact: true }),
  ).toBeVisible();
  await expect(composer).toHaveValue("");
  await expect(
    page.getByText("From Home. Nothing is sent until you press Send."),
  ).toHaveCount(0);
});

test("[EMO-TASK-UX-010][D6] carried text can be discarded, is lost on reload, and Home asks before it is left behind", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await startSession(page, "Maya");
  await ensureActiveThread(context.request);
  const composer = page.getByLabel("Message your companion", { exact: true });
  const notice = page.getByText(
    "From Home. Nothing is sent until you press Send.",
  );

  // Cmd or Ctrl+Enter opens; Discard clears the text and the line.
  await page.goto("/home");
  await launcher(page)
    .getByLabel("Start a private chat", { exact: true })
    .fill("Something small I keep noticing.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page).toHaveURL(/\/private#new-conversation$/);
  await expect(composer).toHaveValue("Something small I keep noticing.");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(composer).toHaveValue("");
  await expect(notice).toHaveCount(0);

  // A reload loses the carried text.
  await page.goto("/home");
  await launcher(page)
    .getByLabel("Start a private chat", { exact: true })
    .fill("Gone after a reload.");
  await launcher(page)
    .getByRole("button", { name: "Open private chat" })
    .click();
  await expect(composer).toHaveValue("Gone after a reload.");
  const acceptReload = (dialog: Dialog) => void dialog.accept();
  page.once("dialog", acceptReload);
  try {
    await page.reload();
  } finally {
    // Browsers need not show beforeunload here; never let that listener
    // consume the independent Home navigation confirmation below.
    page.off("dialog", acceptReload);
  }
  await expect(composer).toHaveValue("");
  await expect(notice).toHaveCount(0);

  // Leaving Home with text asks first; cancelling keeps the text.
  await page.goto("/home");
  const field = launcher(page).getByLabel("Start a private chat", {
    exact: true,
  });
  await field.fill("Not ready to leave this.");
  const messages: string[] = [];
  page.once("dialog", (dialog) => {
    messages.push(dialog.message());
    void dialog.dismiss();
  });
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Chats", exact: true })
    .click();
  await expect(page).toHaveURL(/\/home$/);
  expect(messages).toHaveLength(1);
  await expect(field).toHaveValue("Not ready to leave this.");
  page.once("dialog", (dialog) => void dialog.accept());
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Chats", exact: true })
    .click();
  await expect(page).toHaveURL(/\/chats$/);
});

test("[EMO-TASK-UX-010] the launcher sits between the hero and the lists and fits a phone", async ({
  page,
}) => {
  await startSession(page, "Maya");
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/home");
    const box = launcher(page);
    await expect(box).toBeVisible();
    const launcherTop = (await box.boundingBox())!.y;
    const listsTop = (await page
      .getByRole("heading", { level: 2, name: "Just you" })
      .boundingBox())!.y;
    expect(launcherTop).toBeLessThan(listsTop);
    const open = box.getByRole("button", { name: "Open private chat" });
    expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
});
