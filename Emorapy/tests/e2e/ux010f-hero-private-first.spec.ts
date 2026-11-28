import { expect, test, type APIRequestContext } from "@playwright/test";

import { ensureLinked, startSession } from "./support/active-room";

type Envelope<T> = Readonly<{ data: T }>;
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

test("[EMO-TASK-UX-010][O4][D6] a Room invitation can be talked through privately first, without its topic", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("An isolated loopback test URL is required.");
  const identity = `ux010f_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  let invitation: { id: string; version: number } | null = null;
  try {
    const danielPage = await daniel.newPage();
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(maya, daniel, identity);
    const created = (
      (await (
        await maya.request.post("/api/cases", {
          headers: { "Idempotency-Key": `${identity}_case` },
          data: {
            privateTitle: "Maya private note",
            neutralTopic: "A plan that changed",
            incidentPrompt: "MAYA_PRIVATE_UX010F_CANARY",
            desiredOutcome: "Talk it through.",
            readiness: "ready_for_structure",
          },
        })
      ).json()) as Envelope<{ id: string; version: number }>
    ).data;
    const sent = await maya.request.post(
      `/api/cases/${created.id}/invitations`,
      {
        headers: { "Idempotency-Key": `${identity}_invite` },
        data: {
          expectedCaseVersion: created.version,
          expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
        },
      },
    );
    expect(sent.status()).toBe(200);
    invitation = (
      (await sent.json()) as Envelope<{ id: string; version: number }>
    ).data;
    await daniel.request.post("/api/private/threads", {
      headers: { "Idempotency-Key": `${identity}_thread` },
    });
    const before = await newestThreadIds(daniel.request);

    await danielPage.goto("/home");
    const hero = danielPage.getByRole("region", { name: "Needs you" });
    const privateFirst = hero.getByRole("link", {
      name: "Talk it through privately first",
    });
    await expect(privateFirst).toBeVisible();
    await expect(
      hero.getByRole("link", { name: "Open invitation" }),
    ).toBeVisible();

    // With text in the launcher, Home asks before leaving; cancelling stays.
    await danielPage
      .getByRole("textbox", { name: "Start a private chat" })
      .fill("Something else I started.");
    const questions: string[] = [];
    danielPage.once("dialog", (dialog) => {
      questions.push(dialog.message());
      void dialog.dismiss();
    });
    await privateFirst.click();
    await expect(danielPage).toHaveURL(/\/home$/);
    expect(questions).toHaveLength(1);
    await danielPage
      .getByRole("textbox", { name: "Start a private chat" })
      .fill("");

    await privateFirst.click();
    await expect(danielPage).toHaveURL(/\/private#new-conversation$/);
    const draft = "Help me think about Maya's Room invitation.";
    const composer = danielPage.getByLabel("Message your companion", {
      exact: true,
    });
    await expect(composer).toHaveValue(draft);
    await expect(
      danielPage.getByText("From Home. Nothing is sent until you press Send."),
    ).toBeVisible();
    expect(danielPage.url()).not.toContain("Help");
    const stored = await danielPage.evaluate(() =>
      JSON.stringify({
        local: { ...window.localStorage },
        session: { ...window.sessionStorage },
      }),
    );
    expect(stored).not.toContain("Help me think");
    expect(await newestThreadIds(daniel.request)).toEqual(before);

    // Nothing about the invitation was decided.
    const pending = await daniel.request.get(
      `/api/invitations/${invitation.id}`,
    );
    expect(pending.ok()).toBe(true);
    expect(
      ((await pending.json()) as Envelope<{ status: string }>).data.status,
    ).toBe("sent");
  } finally {
    if (invitation) {
      await daniel.request.post(`/api/invitations/${invitation.id}/decisions`, {
        headers: { "Idempotency-Key": `${identity}_decline` },
        data: { invitationVersion: invitation.version, decision: "decline" },
      });
    }
    await Promise.all([maya.close(), daniel.close()]);
  }
});
