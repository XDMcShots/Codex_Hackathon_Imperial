import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";

import {
  createInterviewPolicy,
  interviewTask,
  localInterviewAccess,
} from "@/server/domain/private/interview/personal-interview-policy";
import type {
  MemoryDocument,
  MemoryMutation,
} from "@/server/domain/support-workspace/contracts";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import type {
  InterviewModelAction,
  InterviewView,
} from "@/shared/contracts/personal-interview";
import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";
import type { ProfileChatSetting } from "@/shared/contracts/profile-chat";

import type { PrivateRuntimeApplicationFixture } from "./private-runtime-application-fixture";

export const adaptiveInterviewEnvironment = {
  EMORAPY_PRIVATE_PROTOTYPE_MODE: "1",
  EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: "1",
  EMORAPY_ADAPTIVE_INTERVIEW_CHECK: "1",
} as const;

const noFetch = async () => {
  throw new Error("Provider transport is unavailable during fixture setup.");
};

function getPolicy(fixture: PrivateRuntimeApplicationFixture) {
  return createInterviewPolicy(
    { ...fixture.appEnvironment, ...adaptiveInterviewEnvironment },
    noFetch,
  );
}

export async function qualifyAdaptiveInterview(
  fixture: PrivateRuntimeApplicationFixture,
  liveEnvironment?: Readonly<Record<string, string>>,
) {
  const { profile } = liveEnvironment
    ? createInterviewPolicy(liveEnvironment, noFetch)
    : getPolicy(fixture);
  if (liveEnvironment)
    assert.deepEqual(localInterviewAccess(liveEnvironment), {
      mode: "openai",
      ownerId: fixture.owner.id,
    });
  const reasonCode = liveEnvironment
    ? "local_fictional_openai_interview_profile_approval"
    : "synthetic_personal_interview_profile_approval";
  assert.notEqual(
    profile.digest,
    fixture.descriptor.providerProfiles.reply.digest,
  );
  const registration = await createConversationRuntimeAttemptService({
    database: fixture.connection.database,
    fixtureNamespace: fixture.fixtureNamespace,
  }).registerProfileGate({
    profile,
    decision: {
      reasonCode,
      decisionDigest: createHash("sha256")
        .update(`${reasonCode}:${fixture.fixtureNamespace}:${profile.digest}`)
        .digest("hex"),
    },
  });
  assert.equal(registration.status, "registered");
  return profile.digest;
}

type ProviderReceipt = {
  kind: "count" | "generation";
  requestId: string;
  clientRequestId: string;
  request: unknown;
  session: {
    focus: string;
    approvedProfileExcerpt?: { profileRevision: string; text: string };
    rounds: {
      answerId: number;
      interviewerTopic: string;
      interviewerQuestion?: string;
      ownerAnswer: string | null;
    }[];
    allowQuestion: boolean;
  };
  output?: {
    safetyCheckRequested: boolean;
    action: InterviewModelAction;
  };
};

const interviewRequest = "Could you interview me about my support preferences?";
const withheldInterviewRequest = "Please start a personal interview.";
const focus = "Help after hard workdays";
const selected = "After hard workdays, I prefer listening first.";
const privateDetail = "Unselected fictional detail PROFILE-PRIVATE-304.";
const adviceQuestion =
  "When you’ve had time to talk, is one small next step helpful?";
const adviceFollowUp =
  "How will I know when you’re ready for me to ask about advice?";
const answer = "I want you to ask before offering advice.";
const anotherAnswer = "A short wind-down routine helps me after work.";
const edited =
  "After hard workdays, ask before switching from listening to advice.";
const documentPath = "/api/support-workspace?view=document";
const permissionPath = "/api/support-workspace?view=profile-chat";
const apiTokenRefillDelayMs = 600;

export async function verifyAdaptiveInterview(
  origin: string,
  fixture: PrivateRuntimeApplicationFixture,
  receiptsDirectory: string,
) {
  type Headers = Record<string, string>;
  async function request(path: string, headers: Headers = {}, body?: unknown) {
    const init: RequestInit = {
      headers: {
        ...headers,
        ...(body === undefined
          ? {}
          : { Origin: origin, "Content-Type": "application/json" }),
      },
      ...(body === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(body) }),
      redirect: "error",
    };
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(`${origin}${path}`, {
        ...init,
        signal: AbortSignal.timeout(60_000),
      });
      if (response.status !== 429 || attempt === 3) return response;
      await response.body?.cancel();
      await delay(apiTokenRefillDelayMs);
    }
  }
  async function success<T>(response: Response): Promise<T> {
    const payload = (await response.json()) as {
      data: T;
      error?: { code: string };
    };
    assert.equal(
      response.status,
      200,
      `${new URL(response.url).pathname}: ${payload.error?.code ?? ""}`,
    );
    return payload.data;
  }
  async function signIn(key: "maya" | "daniel", id: string) {
    const response = await request(
      "/api/demo/session",
      {},
      { fictionalPrincipalKey: key },
    );
    assert.equal((await success<{ id: string }>(response)).id, id);
    const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
    assert(cookie && cookie.startsWith("emorapy_session="));
    return { Cookie: cookie, "X-Emorapy-Expected-Principal": id };
  }

  const owner = await signIn("maya", fixture.owner.id);
  const nonOwner = await signIn("daniel", fixture.nonOwner.id);
  const unqualified = await request("/api/interview", owner, {
    operation: "start",
    sessionId: randomUUID(),
    requestId: randomUUID(),
    goal: focus,
  });
  assert.equal(unqualified.status, 503);
  assert.equal(
    ((await unqualified.json()) as { error: { code: string } }).error.code,
    "model_unavailable",
  );
  assert.equal(
    (await readdir(receiptsDirectory)).includes("interview-requests.jsonl"),
    false,
  );
  await qualifyAdaptiveInterview(fixture);
  const readProfile = async () =>
    success<MemoryDocument>(
      await request(`${documentPath}&kind=profile`, owner),
    );
  const readGrant = async () =>
    success<ProfileChatSetting>(await request(permissionPath, owner));
  const saveProfile = async (markdown: string, revision: string) =>
    (
      await success<MemoryMutation>(
        await request(documentPath, owner, {
          operation: "save",
          ref: { kind: "profile" },
          revision,
          markdown,
        }),
      )
    ).document;

  const originalMarkdown = `# Profile\n\n${selected}\n\n${privateDetail}\n`;
  const seeded = await saveProfile(originalMarkdown, "missing");
  async function allowPriorNote(document: MemoryDocument) {
    const grant = await readGrant();
    const approved = await success<ProfileChatSetting>(
      await request(permissionPath, owner, {
        operation: "allow",
        revision: grant.revision,
        selection: {
          profileRevision: document.revision,
          start: document.markdown.indexOf(privateDetail),
          text: privateDetail,
        },
      }),
    );
    assert.equal(approved.selection?.text, privateDetail);
  }
  await allowPriorNote(seeded);

  const browser = await chromium.launch();
  let acceptedInvitation: { threadId: string; messageId: string } | undefined;
  let interviewSession: InterviewView | undefined;
  let savedProfile: MemoryDocument | undefined;
  let confirmedGrant: ProfileChatSetting | undefined;
  try {
    const context = await browser.newContext();
    const cookieValue = owner.Cookie.split("=")[1];
    assert(cookieValue);
    await context.addCookies([
      {
        name: "emorapy_session",
        value: cookieValue,
        url: origin,
        httpOnly: true,
      },
    ]);
    const page = await context.newPage();
    page.setDefaultTimeout(35_000);
    await page.goto(`${origin}/interview`);

    const checkbox = page.getByRole("checkbox", {
      name: "Use a saved Profile excerpt",
    });
    const start = page.getByRole("button", {
      name: "Start interview",
      exact: true,
    });
    const next = page.getByRole("button", { name: "Send", exact: true });
    const conversation = page.getByRole("list", {
      name: "Interview conversation",
    });
    const turns = conversation.getByRole("listitem");
    const discard = page.getByRole("button", {
      name: "Finish without saving",
      exact: true,
    });
    const save = page.getByRole("button", {
      name: "Save to Profile",
      exact: true,
    });

    await expect(checkbox).not.toBeChecked();
    await expect(page.getByLabel("Focus (optional)")).toHaveValue("");
    await page.getByLabel("Focus (optional)").fill(focus);
    await start.click();
    await page.setViewportSize({ width: 390, height: 844 });
    const firstQuestion = "What kind of support helps after a hard workday?";
    const firstComposer = page.getByLabel(firstQuestion);
    await expect(
      page.getByRole("heading", { name: firstQuestion }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(firstComposer).toBeFocused();
    await firstComposer.fill(anotherAnswer);
    let requestId: string | undefined;
    await page.route("**/api/interview", async (route) => {
      const command = route.request().postDataJSON();
      if (command.operation !== "answer") return route.continue();
      if (requestId) {
        assert.equal(command.requestId, requestId);
        return route.continue();
      }
      requestId = command.requestId;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort();
    });
    await next.click();
    await expect(
      page.getByRole("button", { name: "Retry last action" }),
    ).toBeVisible();
    await expect(turns).toHaveCount(1);
    await expect(conversation.getByText(anotherAnswer)).toHaveCount(0);
    await expect(firstComposer).toHaveValue(anotherAnswer);
    await expect(firstComposer).not.toBeEditable();
    await page.getByRole("button", { name: "Retry last action" }).click();
    await expect(
      page.getByLabel("What helps you unwind after a difficult workday?"),
    ).toBeVisible();
    await page.unroute("**/api/interview");
    await expect(turns).toHaveCount(2);
    await expect(turns.nth(0)).toContainText(firstQuestion);
    await expect(turns.nth(0)).toContainText(anotherAnswer);
    await expect(turns.nth(1)).toContainText(
      "What helps you unwind after a difficult workday?",
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    await page
      .getByRole("button", { name: "End interview", exact: true })
      .click();
    await expect(page.getByLabel("Add this note")).toHaveValue(
      "A wind-down routine helps after a difficult workday.",
    );
    await expect(turns).toHaveCount(2);
    await expect(turns.nth(0)).toContainText(anotherAnswer);
    await discard.click();
    await expect(
      page.getByRole("heading", { name: "Interview finished" }),
    ).toBeVisible();
    assert.deepEqual(await readProfile(), seeded);

    const interviewWire = join(receiptsDirectory, "interview-requests.jsonl");
    const wireBeforeChat = await readFile(interviewWire, "utf8");
    await page.goto(`${origin}/private`);

    const invitation = page.getByRole("group", {
      name: "Personal Interview invitation",
    });
    const openInterview = invitation.getByRole("link", {
      name: "Open Personal Interview",
    });
    const composer = page.getByLabel("Message your companion");
    const sendChatMessage = page.getByRole("button", {
      name: "Send",
      exact: true,
    });
    async function sendChat(text: string) {
      await composer.fill(text);
      const [response] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            /\/api\/private\/threads\/[^/]+\/runs$/u.test(
              new URL(response.url()).pathname,
            ),
        ),
        sendChatMessage.click(),
      ]);
      const path = new URL(response.url()).pathname.replace(/\/runs$/u, "");
      const readback = await success<PrivateThreadReadModel>(
        await request(path, owner),
      );
      assert.equal(response.status(), 200);
      assert.equal(readback.latestRun?.status, "validated");
      return { path, readback };
    }

    const invited = await sendChat(interviewRequest);
    const invitedReply = invited.readback.messages.at(-1)!;
    assert.equal(invitedReply.authorType, "private_ai");
    assert.equal(
      invitedReply.personalInterviewAction,
      "open_adaptive_interview",
    );
    const { rows: publication } = await fixture.connection.pool.query(
      "select state from private_runtime_publications where fixture_namespace = $1 and output_message_id = $2",
      [fixture.fixtureNamespace, invitedReply.id],
    );
    assert.deepEqual(publication, [{ state: "published" }]);
    assert.equal((await request(invited.path, nonOwner)).status, 404);

    await expect(openInterview).toBeVisible();
    await invitation.getByRole("button", { name: "No thanks" }).click();
    await expect(invitation).toHaveCount(0);
    const chatPage = `${origin}/private?thread=${invited.readback.id}`;
    await page.goto(chatPage);
    await composer.fill("Not now.");
    await expect(sendChatMessage).toBeEnabled();
    await expect(invitation).toHaveCount(0);

    const declined = await sendChat("Not now.");
    assert.equal(
      declined.readback.messages.some(
        (message) => message.personalInterviewAction,
      ),
      false,
    );
    await expect(invitation).toHaveCount(0);

    const renewed = await sendChat(interviewRequest);
    const renewedReply = renewed.readback.messages.at(-1)!;
    assert.notEqual(renewedReply.id, invitedReply.id);
    assert.equal(
      renewedReply.personalInterviewAction,
      "open_adaptive_interview",
    );
    assert.equal(
      renewed.readback.messages.filter(
        (message) => message.personalInterviewAction,
      ).length,
      1,
    );
    acceptedInvitation = {
      threadId: renewed.readback.id,
      messageId: renewedReply.id,
    };
    await openInterview.click();
    await expect(page).toHaveURL(`${origin}/interview?from=chat`);
    assert.equal(await readFile(interviewWire, "utf8"), wireBeforeChat);
    await expect(checkbox).not.toBeChecked();
    await expect(page.getByLabel("Focus (optional)")).toHaveValue("");
    assert.deepEqual(await readProfile(), seeded);

    await page.getByLabel("Focus (optional)").fill(focus);
    await checkbox.check();
    const profile = page.getByLabel("Select the text you want to share");
    const selectionStart = originalMarkdown.indexOf(selected);
    await expect(profile).toHaveValue(originalMarkdown);
    await profile.evaluate(
      (area: HTMLTextAreaElement, { start, end }) => {
        area.focus();
        area.setSelectionRange(start, end);
        area.dispatchEvent(
          new KeyboardEvent("keyup", { key: "Shift", bubbles: true }),
        );
      },
      { start: selectionStart, end: selectionStart + selected.length },
    );
    await expect(
      page.locator("blockquote").filter({ hasText: selected }),
    ).toHaveText(selected);
    await start.click();
    await page.getByLabel(adviceQuestion).fill(answer);
    await next.click();
    await expect(page.getByLabel(adviceFollowUp)).toBeVisible();

    const draftResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/interview") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Skip", exact: true }).click();
    interviewSession = (
      (await (await draftResponse).json()) as { data: InterviewView }
    ).data;
    assert.equal(interviewSession.stage.kind, "review");
    await expect(turns).toHaveCount(2);
    await expect(turns.nth(0)).toContainText(answer);
    await expect(turns.nth(1)).toContainText(adviceFollowUp);
    await expect(
      turns.nth(1).getByText("Skipped", { exact: true }),
    ).toBeVisible();
    await expect(turns.nth(1).getByText("You", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("New text")).toHaveValue(
      "Please ask before offering advice after a difficult workday.",
    );
    await expect(
      page.getByText(
        "Saving ends the current permission for Personal Chat to use a Profile note.",
      ),
    ).toBeVisible();
    await expect(page.locator("blockquote")).toHaveText(selected);
    await page.getByLabel("New text").fill(edited);
    assert.deepEqual(await readProfile(), seeded);

    const denied = await request("/api/interview", nonOwner, {
      operation: "save",
      requestId: randomUUID(),
      sessionId: interviewSession.sessionId,
      version: interviewSession.version,
      note: edited,
    });
    assert.equal(denied.status, 404);
    assert.deepEqual(await readProfile(), seeded);

    const latest = await saveProfile(
      `${seeded.markdown}\nAn unrelated edit from another tab.\n`,
      seeded.revision,
    );
    await allowPriorNote(latest);
    await save.click();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "Your Profile or Chat permission changed" }),
    ).toContainText("Review the latest Profile before saving.");
    assert.deepEqual(await readProfile(), latest);
    await page
      .getByRole("button", { name: "Review latest Profile", exact: true })
      .click();
    await expect(
      page.getByText("Latest Profile text", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("New text")).toHaveValue(edited);
    await save.click();
    await expect(
      page.getByRole("heading", { name: "Note saved to your Profile" }),
    ).toBeVisible();
    savedProfile = await readProfile();
    assert.equal(
      savedProfile.markdown,
      latest.markdown.replace(selected, edited),
    );
    assert.equal((await readGrant()).selection, null);
    const refreshChatPermission = page.getByRole("button", {
      name: "Refresh Chat permission",
      exact: true,
    });
    if (await refreshChatPermission.isVisible()) {
      await delay(apiTokenRefillDelayMs);
      await refreshChatPermission.click();
    }
    const allowChat = page.getByRole("button", {
      name: "Allow Personal Chat to use this note",
      exact: true,
    });
    await expect(allowChat).toBeVisible();
    // The fixture's authenticated API bucket replenishes two tokens per second.
    await delay(apiTokenRefillDelayMs);
    await allowChat.click();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "Personal Chat can use this note" }),
    ).toBeVisible();
    confirmedGrant = await readGrant();
    assert.deepEqual(confirmedGrant.selection, {
      profileRevision: savedProfile.revision,
      start: selectionStart,
      text: edited,
    });

    // Reloading runs an authenticated freshness check before the safety turn.
    await delay(apiTokenRefillDelayMs * 3);
    await page.reload();
    await page.getByLabel("Focus (optional)").fill("Synthetic safety scenario");
    await start.click();
    await expect(
      page.getByRole("heading", { name: "Let’s pause the interview" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Find support" }),
    ).toHaveAttribute("href", "/support-around-you");
    assert.deepEqual(await readProfile(), savedProfile);
  } finally {
    await browser.close();
  }

  assert(
    acceptedInvitation && interviewSession && savedProfile && confirmedGrant,
  );
  const wirePath = join(receiptsDirectory, "interview-requests.jsonl");
  const wire = (await readFile(wirePath, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as ProviderReceipt);
  const generations = wire.filter(({ kind }) => kind === "generation");
  assert.equal(generations.length, 7);
  assert.equal(wire.length, 14);
  for (let index = 0; index < wire.length; index += 2) {
    const count = wire[index]!;
    const generation = wire[index + 1]!;
    assert.equal(count.kind, "count");
    assert.equal(generation.kind, "generation");
    assert.deepEqual(count.session, generation.session);
    assert.equal(
      JSON.stringify(generation.request).includes(privateDetail),
      false,
    );
    assert.equal(
      JSON.stringify(generation.request).includes(interviewRequest),
      false,
    );
  }
  assert.equal(generations[0]?.session.focus, focus);
  assert.equal(generations[0]?.session.approvedProfileExcerpt, undefined);
  assert.deepEqual(generations[1]?.session.rounds, [
    {
      answerId: 1,
      interviewerTopic: "support_style",
      interviewerQuestion: "What kind of support helps after a hard workday?",
      ownerAnswer: anotherAnswer,
    },
  ]);
  assert.equal(generations[2]?.session.allowQuestion, false);
  assert.equal(generations[3]?.session.focus, focus);
  assert.deepEqual(generations[3]?.session.approvedProfileExcerpt, {
    profileRevision: seeded.revision,
    text: selected,
  });
  const firstAdviceAction = generations[3]?.output?.action;
  const followUpAction = generations[4]?.output?.action;
  assert.deepEqual(firstAdviceAction, {
    kind: "ask",
    topic: "advice_timing",
    question: adviceQuestion,
  });
  assert.deepEqual(followUpAction, {
    kind: "ask",
    topic: "advice_timing",
    question: adviceFollowUp,
  });
  assert.deepEqual(generations[4]?.session.rounds, [
    {
      answerId: 1,
      interviewerTopic: "advice_timing",
      interviewerQuestion: adviceQuestion,
      ownerAnswer: answer,
    },
  ]);
  assert.deepEqual(generations[5]?.session.rounds.at(-1), {
    answerId: 2,
    interviewerTopic: "advice_timing",
    interviewerQuestion: adviceFollowUp,
    ownerAnswer: null,
  });
  assert.equal(generations[6]?.output?.safetyCheckRequested, true);

  const { profile } = getPolicy(fixture);
  const { rows: authority } = await fixture.connection.pool.query<{
    client_request_id: string;
    profile_digest: string;
    lease_fence: string;
    runtime_revision: string;
    outcome: string;
    graph_task: string;
  }>(
    `select x.client_request_id, x.provider_execution_profile_digest as profile_digest,
      b.runtime_revision, g.task_id as graph_task,
      a.payload #>> '{authorityProof,executionFence}' as lease_fence,
      r.payload ->> 'outcomeKind' as outcome
    from provider_exposure_attempts x
      join provider_operation_graphs g on g.graph_id = x.graph_id
      join provider_runtime_graph_bindings b on b.graph_id = x.graph_id
      join provider_runtime_attempt_events a on a.attempt_id = x.attempt_id and a.sequence = 0
      join provider_runtime_attempt_events r on r.attempt_id = x.attempt_id and r.sequence = 1
    where g.fixture_namespace = $1 and b.runtime_revision = $2`,
    [fixture.fixtureNamespace, interviewTask],
  );
  assert.equal(authority.length, generations.length);
  for (const generation of generations) {
    const receipt = authority.find(
      ({ client_request_id }) =>
        client_request_id === generation.clientRequestId,
    );
    assert.equal(receipt?.profile_digest, profile.digest);
    assert.equal(receipt?.graph_task, "AI-CHAT-RUNTIME-001");
    assert.match(receipt?.lease_fence ?? "", /^[1-4]$/u);
    assert.equal(
      receipt?.outcome,
      generation.output?.safetyCheckRequested ? "safety_signal" : "reply",
    );
  }
  const { rows: interviewMessages } = await fixture.connection.pool.query(
    "select 1 from private_messages where fixture_namespace = $1 and thread_id = $2",
    [fixture.fixtureNamespace, interviewSession.sessionId],
  );
  assert.deepEqual(interviewMessages, []);

  const threadPath = `/api/private/threads/${acceptedInvitation.threadId}`;
  const thread = await success<PrivateThreadReadModel>(
    await request(threadPath, owner),
  );
  const { messageId } = await success<{ messageId: string }>(
    await request(`${threadPath}/messages`, owner, {
      text: "Can you help me after a hard workday?",
      clientMessageId: randomUUID(),
      expectedThreadVersion: thread.version,
    }),
  );
  const chat = await success<PrivateThreadReadModel>(
    await request(
      `${threadPath}/runs`,
      {
        ...owner,
        "Idempotency-Key": randomUUID(),
      },
      { sourceMessageId: messageId, taskId: "AI-PRI-CONVERSE-001" },
    ),
  );
  assert.equal(chat.latestRun?.status, "validated");
  assert.equal(chat.messages.at(-1)?.authorType, "private_ai");
  assert.equal(
    chat.messages.some((message) => message.personalInterviewAction),
    false,
  );

  const { messageId: withheldSourceId } = await success<{ messageId: string }>(
    await request(`${threadPath}/messages`, owner, {
      text: withheldInterviewRequest,
      clientMessageId: randomUUID(),
      expectedThreadVersion: chat.version,
    }),
  );
  const withheld = await success<PrivateThreadReadModel>(
    await request(
      `${threadPath}/runs`,
      { ...owner, "Idempotency-Key": randomUUID() },
      { sourceMessageId: withheldSourceId, taskId: "AI-PRI-CONVERSE-001" },
    ),
  );
  assert.equal(withheld.latestRun?.status, "withheld");
  assert.equal(withheld.latestRun?.failureKind, "safety_signal");
  assert.equal(withheld.messages.at(-1)?.authorType, "human");
  assert.equal(
    withheld.messages.some((message) => message.personalInterviewAction),
    false,
  );

  const files = (await readdir(receiptsDirectory)).filter((name) =>
    name.startsWith("pid-"),
  );
  const ordinary = (
    await Promise.all(
      files.map((name) => readFile(join(receiptsDirectory, name), "utf8")),
    )
  )
    .flatMap((file) =>
      file
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    )
    .filter(({ request }) => {
      const trigger = request?.input.findLast(
        ({ role }: { role: string }) => role === "user",
      );
      return trigger && JSON.parse(trigger.content).sourceId === messageId;
    });
  assert.deepEqual(
    ordinary.map(({ kind }) => kind),
    ["count", "generation"],
  );
  for (const { request } of ordinary) {
    assert.equal(request.text.format.name, "emorapy_private_result_v3");
    assert.match(
      request.instructions,
      /^You are the Mental Support assistant for one person's private chat\./u,
    );
    assert.deepEqual(
      JSON.parse(request.input[0].content).blocks.personalProfileNote,
      {
        purpose: "personal_chat_background",
        source: "saved_profile_note",
        text: edited,
      },
    );
    assert.equal(JSON.stringify(request.input).includes(answer), false);
    assert.equal(JSON.stringify(request.input).includes(privateDetail), false);
  }

  const evidence = {
    status: "pass",
    databaseMajor: fixture.databaseMajor,
    fixtureNamespace: fixture.fixtureNamespace,
    acceptedInvitation,
    interviewSession: interviewSession.sessionId,
    interviewProfileDigest: profile.digest,
    sameTopicFollowUp: {
      firstAdviceAction,
      ownerAnswer: answer,
      followUpAction,
    },
    generationCount: generations.length,
    authority,
    savedProfile,
    chat: { threadId: thread.id, messageId, grant: confirmedGrant.selection },
    checks: [
      "unqualified provider blocked before token count",
      "opt-in and exact revision",
      "answer-dependent questions",
      "different follow-up on an answered topic",
      "ordered dialogue and keyboard focus at narrow width",
      "lost response replays once without duplicate dialogue",
      "skipped question keeps no simulated user reply",
      "early finish",
      "skip then draft",
      "foreign owner",
      "zero writes before confirmation",
      "stale save and re-review",
      "edited correction readback",
      "independent Chat grant",
      "shared safety outcome",
      "published Chat reply provides a fresh Interview invitation",
      "dismissal survives navigation and later replies remove earlier actions",
      "foreign Chat thread excluded",
      "open has no Interview request or Profile write",
      "ordinary and safety-withheld Chat replies have no Interview action",
      "ordinary Chat prompt and separate history",
    ],
  };
  await writeFile(
    join(receiptsDirectory, "interview-evidence.json"),
    JSON.stringify(evidence, null, 2),
    { mode: 0o600 },
  );
  console.log(
    `Adaptive Interview acceptance passed. Evidence: ${join(receiptsDirectory, "interview-evidence.json")}`,
  );
}
