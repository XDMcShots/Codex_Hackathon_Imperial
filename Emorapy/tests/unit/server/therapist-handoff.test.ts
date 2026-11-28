import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { HEAD, POST } from "@/app/api/therapist-handoff/route";
import { renderTherapistHandoffHtml } from "@/features/therapist-handoff/handoff-document";
import type { CurrentSession } from "@/server/auth/current-principal-contract";
import { getSupportWorkspace } from "@/server/domain/support-workspace/support-workspace";
import { therapistHandoffSessionBinding } from "@/server/domain/therapist-handoff/session-binding";
import { ApplicationError } from "@/shared/contracts/application-error";
import type {
  PrivateMessageReadModel,
  PrivateThreadReadModel,
  PrivateThreadSummaryReadModel,
} from "@/shared/contracts/private-conversation";
import {
  therapistHandoffConsent,
  therapistHandoffSessionHeader,
  type TherapistHandoff,
} from "@/shared/contracts/therapist-handoff";

const deps = vi.hoisted(() => ({
  requireSession: vi.fn(),
  openChat: vi.fn(),
  listThreads: vi.fn(),
  readPage: vi.fn(),
}));

vi.mock("@/server/auth/current-principal", () => ({
  requireCurrentSession: deps.requireSession,
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: () => ({ database: {} }),
}));
vi.mock("@/server/domain/private/private-conversation-read-service", () => ({
  createPrivateConversationReadService: deps.openChat,
}));

const origin = "http://127.0.0.1:3000";
const actor = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const session: CurrentSession = {
  sessionId: "test-session-first",
  authenticationExpiresAt: null,
  principal: {
    id: actor,
    displayName: "Fictional person",
    avatarKey: "fictional-person",
    fictional: true,
    authProvider: "demo",
    connectionCode: null,
    sessionExpiresAt: null,
    availableActions: ["sign_out"],
  },
};

function request(
  options: {
    method?: "POST" | "HEAD";
    expected?: string;
    origin?: string | null;
    body?: unknown;
  } = {},
) {
  const method = options.method ?? "POST";
  const headers = new Headers({
    "Content-Type": "application/json",
    "Sec-Fetch-Site": "same-origin",
    "X-Emorapy-Expected-Principal": options.expected ?? actor,
    [therapistHandoffSessionHeader]: therapistHandoffSessionBinding(session),
  });
  if (method === "POST" && options.origin !== null)
    headers.set("Origin", options.origin ?? origin);
  return new NextRequest(`${origin}/api/therapist-handoff`, {
    method,
    headers,
    ...(method === "POST"
      ? { body: JSON.stringify(options.body ?? therapistHandoffConsent) }
      : {}),
  });
}

const day = "2026-11-27T10:20:30.000Z";

function thread(
  id: string,
  status: PrivateThreadSummaryReadModel["status"] = "active",
): PrivateThreadSummaryReadModel {
  return {
    id,
    purpose: "daily_reflection",
    status,
    version: 1,
    createdAt: day,
    updatedAt: day,
  };
}

function message(
  content: string,
  overrides: Partial<PrivateMessageReadModel> = {},
): PrivateMessageReadModel {
  return {
    id: content,
    version: 1,
    authorType: "human",
    createdAt: day,
    content,
    rememberedContext: [],
    futureModelUseState: "eligible",
    futureModelUseVersion: 1,
    canStructure: false,
    canWithdrawFutureUse: false,
    ...overrides,
  };
}

function page(
  id: string,
  messages: PrivateMessageReadModel[],
  olderMessagesCursor?: string,
): PrivateThreadReadModel {
  return {
    id,
    purpose: "daily_reflection",
    status: "active",
    version: 1,
    continuityEpoch: 1,
    eligibilityEpoch: 1,
    currentContextSegmentId: "fictional-segment",
    contextMode: "ordinary",
    contextModeVersion: 1,
    lifecycleCapabilities: {
      canStartNewConversation: false,
      canArchive: false,
      canReopen: false,
      canResetContinuity: false,
      canEnterCurrentSegmentOnly: false,
    },
    messages,
    olderMessagesCursor: olderMessagesCursor ?? null,
    latestRun: null,
  };
}

let workspaceRoot: Awaited<ReturnType<typeof mkdtempDisposable>>;

beforeEach(async () => {
  workspaceRoot = await mkdtempDisposable(
    path.join(tmpdir(), "handoff-fixture-"),
  );
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("APP_BASE_URL", origin);
  vi.stubEnv("LOG_LEVEL", "warn");
  vi.stubEnv(
    "DATABASE_URL",
    "postgresql://fictional:fictional@127.0.0.1/emorapy_test",
  );
  vi.stubEnv("DEMO_FIXTURE_NAMESPACE", "fictional-handoff-test");
  vi.stubEnv("SESSION_SIGNING_SECRET", "fictional-handoff-test-signing-value");
  vi.stubEnv("AUTH_PROVIDER", "demo");
  vi.stubEnv("SUPPORT_WORKSPACE_ROOT", workspaceRoot.path);
  deps.requireSession.mockReset().mockResolvedValue(session);
  deps.listThreads
    .mockReset()
    .mockResolvedValue({ threads: [], olderCursor: null });
  deps.readPage.mockReset();
  deps.openChat.mockReset().mockReturnValue({
    listThreads: deps.listThreads,
    readTranscriptPage: deps.readPage,
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await workspaceRoot.remove();
});

it("requires a verified signed-in session, even with affirmative consent", async () => {
  deps.requireSession.mockRejectedValue(
    new ApplicationError("unauthenticated"),
  );
  const response = await POST(request());
  expect(response.status).toBe(401);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(deps.openChat).not.toHaveBeenCalled();
});

it.each([
  { body: {}, expected: 400 },
  { body: { ...therapistHandoffConsent, consent: false }, expected: 400 },
  {
    body: { ...therapistHandoffConsent, scope: "all_account_data" },
    expected: 400,
  },
  { body: { ...therapistHandoffConsent, ownerId: other }, expected: 400 },
])(
  "requires the exact affirmative consent contract ($body)",
  async ({ body, expected }) => {
    expect((await POST(request({ body }))).status).toBe(expected);
    expect(deps.openChat).not.toHaveBeenCalled();
  },
);

it("rejects cross-origin requests and a different principal before collecting sources", async () => {
  expect(
    (await POST(request({ origin: "https://other.example" }))).status,
  ).toBe(403);
  expect((await POST(request({ origin: null }))).status).toBe(403);
  expect((await POST(request({ expected: other }))).status).toBe(401);
  expect(deps.openChat).not.toHaveBeenCalled();
});

it("only checks the same active session on HEAD and rechecks after preparation", async () => {
  expect((await HEAD(request({ method: "HEAD" }))).status).toBe(204);
  expect(deps.openChat).not.toHaveBeenCalled();
  deps.requireSession.mockResolvedValueOnce(session).mockResolvedValueOnce({
    ...session,
    sessionId: "different-same-account-session",
  });
  expect((await POST(request())).status).toBe(401);
  deps.requireSession.mockResolvedValueOnce({
    ...session,
    sessionId: "different-same-account-session",
  });
  expect((await HEAD(request({ method: "HEAD" }))).status).toBe(401);
});

it("compiles only owner Markdown and eligible personal messages across result pages", async () => {
  const workspace = getSupportWorkspace(session.principal);
  const otherWorkspace = getSupportWorkspace({
    ...session.principal,
    id: other,
  });
  await workspace.changeMemory({
    operation: "save",
    ref: { kind: "profile" },
    revision: "missing",
    markdown: "## Personal interview\n\nI prefer a quiet start.",
  });
  await workspace.changeMemory({
    operation: "save",
    ref: { kind: "memory" },
    revision: "missing",
    markdown: "I moved twice last year.",
  });
  await otherWorkspace.changeMemory({
    operation: "save",
    ref: { kind: "profile" },
    revision: "missing",
    markdown: "Other profile must stay private.",
  });
  await workspace.changeMemory({
    operation: "create_case",
    title: "First appointment",
    revision: (await workspace.listMemory()).revision,
  });
  await otherWorkspace.changeMemory({
    operation: "create_case",
    title: "Other brief must stay private",
    revision: (await otherWorkspace.listMemory()).revision,
  });

  deps.listThreads.mockImplementation(async (owner, status, cursor) => {
    if (owner !== actor)
      return { threads: [thread("other-private-thread")], olderCursor: null };
    expect(status).toBe("all");
    return cursor
      ? { threads: [thread("archived-thread", "archived")], olderCursor: null }
      : { threads: [thread("active-thread")], olderCursor: "older-list" };
  });
  deps.readPage.mockImplementation(async (owner, id, cursor) => {
    if (owner !== actor || id === "other-private-thread")
      return page(id, [message("Other chat must stay private")]);
    if (id === "archived-thread")
      return page(id, [
        message("Archived self-report", {
          createdAt: "2026-11-26T09:00:00.000Z",
        }),
        message("Could you share a fun fact?", {
          id: "earlier-shortcut-message",
          createdAt: "2026-11-26T10:00:00.000Z",
        }),
      ]);
    if (cursor === "older-chat")
      return page(id, [
        message("Earlier self-report", {
          createdAt: "2026-11-25T09:00:00.000Z",
        }),
      ]);
    return page(
      id,
      [
        message("I want to talk about sleep & stress."),
        message("Could you share a fun fact?", {
          id: "typed-message",
          createdAt: "2026-11-27T10:21:00.000Z",
        }),
        message("Assistant response", { authorType: "private_ai" }),
        message("Withdrawn statement", { futureModelUseState: "withdrawn" }),
        message("Unknown statement", { futureModelUseState: "legacy_unknown" }),
        message("Ineligible statement", {
          futureModelUseState: "deleted_or_ineligible",
        }),
      ],
      "older-chat",
    );
  });

  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  const { data } = (await response.json()) as { data: TherapistHandoff };
  expect(data.sections).toEqual([
    {
      source: "profile",
      text: expect.stringContaining("I prefer a quiet start."),
      scope: expect.stringContaining("approved and saved"),
    },
    {
      source: "memory",
      text: "I moved twice last year.",
      scope: expect.stringContaining("long-term"),
    },
    {
      source: "cases",
      text: "First appointment",
      scope: expect.stringContaining("1 of 1"),
    },
    {
      source: "chat",
      text: [
        "2026-11-25 09:00 UTC\nEarlier self-report",
        "2026-11-26 09:00 UTC\nArchived self-report",
        "2026-11-26 10:00 UTC\nCould you share a fun fact?",
        "2026-11-27 10:20 UTC\nI want to talk about sleep & stress.",
        "2026-11-27 10:21 UTC\nCould you share a fun fact?",
      ].join("\n\n"),
      scope: expect.stringContaining(
        "Captured 5 eligible Chat messages. Read 2 complete Chat threads (active or archived). These excerpts may include preset text from earlier Chat shortcuts.",
      ),
    },
  ]);
  expect(deps.listThreads).toHaveBeenCalledWith(actor, "all", "older-list");
  expect(deps.readPage).toHaveBeenCalledWith(
    actor,
    "active-thread",
    "older-chat",
  );
  expect(JSON.stringify(data)).not.toMatch(
    /must stay private|Assistant response|statement/,
  );

  const html = renderTherapistHandoffHtml({
    ...data,
    sections: data.sections.map((section) =>
      section.source === "profile"
        ? {
            ...section,
            text: '<script>alert("modified")</script><img src="https://external.example">',
          }
        : section,
    ),
  });
  expect(html).toContain(
    "&lt;script&gt;alert(&quot;modified&quot;)&lt;/script&gt;",
  );
  expect(html).toContain("sleep &amp; stress");
  expect(html).toContain("<h2>Chat excerpts</h2>");
  expect(html).toContain("preset text from earlier Chat shortcuts");
  expect(html).toContain("@media print");
  expect(html).toContain("default-src 'none'");
  expect(html).not.toMatch(/<(script|img)\b|quiet start/);
});

it("reports bounded history and withholds Chat text if eligibility changes", async () => {
  deps.listThreads.mockResolvedValue({
    threads: [thread("long-thread")],
    olderCursor: null,
  });
  deps.readPage.mockImplementation(async (_owner, id) =>
    page(id, [message("a".repeat(75_000))], "older-chat"),
  );
  const bounded = await POST(request());
  expect((await bounded.json()).data.sections.at(-1).scope).toContain(
    "preparation limit was reached",
  );

  deps.readPage
    .mockReset()
    .mockResolvedValueOnce(
      page("long-thread", [message("Withdrawn during compilation")]),
    )
    .mockResolvedValueOnce({ ...page("long-thread", []), eligibilityEpoch: 2 });
  const changed = await POST(request());
  const { data } = await changed.json();
  expect(data.sections.at(-1)).toEqual({
    source: "chat",
    text: "",
    scope: expect.stringContaining("could not be captured"),
  });
  expect(JSON.stringify(data)).not.toContain("Withdrawn during compilation");
});
