import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

import { PATCH, POST } from "@/app/api/private/threads/[threadId]/avatar-playback/route";

const { mint, readReply, principal } = vi.hoisted(() => ({
  mint: vi.fn<typeof import("@/features/avatar-playback/anam-session-token").mintAnamAvatarToken>(),
  readReply: vi.fn(),
  principal: { id: "a9dd8826-f3e9-4ad1-abb6-7ac91fb68bd4" },
}));

vi.mock("@/features/avatar-playback/anam-session-token", async (original) => ({
  ...(await original<typeof import("@/features/avatar-playback/anam-session-token")>()),
  mintAnamAvatarToken: mint,
}));
vi.mock("@/features/avatar-playback/personal-simulation-access", () => ({
  canPlayPersonalAvatar: () => true,
  canRunLocalOpenAIPersonalTurn: () => true,
}));
vi.mock("@/server/config/database-environment", () => ({
  getDatabaseEnvironment: () => ({ DEMO_FIXTURE_NAMESPACE: "personal-avatar-test" }),
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: () => ({ database: {} }),
}));
vi.mock("@/server/http/authenticated-route", () => ({
  authenticatedRoutePrincipal: async () => principal,
}));
vi.mock("@/server/domain/private/private-current-personal-reply", () => ({
  readCurrentPersonalReplyUsing: readReply,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function chat() {
  const origin = "http://localhost:57017";
  vi.stubEnv("APP_BASE_URL", origin);
  vi.stubEnv("PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID", principal.id);
  vi.stubEnv("ANAM_AVATAR_PLAYBACK_DEV_API_KEY", "fictional-key");
  const threadId = randomUUID();
  const segmentId = randomUUID();
  const context = { params: Promise.resolve({ threadId }) };
  const headers = {
    Origin: origin,
    "Sec-Fetch-Site": "same-origin",
    "X-Emorapy-Expected-Principal": principal.id,
  };
  return (threadVersion: number) => {
    const messageId = randomUUID();
    const query = new URLSearchParams({
      threadVersion: String(threadVersion), segmentId, messageId, messageVersion: "1",
    });
    const url = origin + "/api/private/threads/" + threadId + "/avatar-playback?" + query;
    return {
      messageId,
      mint: () => POST(new NextRequest(url, { method: "POST", headers }), context),
      claim: (attemptId: string) => PATCH(new NextRequest(url, {
        method: "PATCH",
        headers: { ...headers, "X-Emorapy-Avatar-Attempt": attemptId },
      }), context),
    };
  };
}

it("mints and claims each new current reply once, including across concurrent requests", async () => {
  const select = chat();
  const first = select(6);
  const second = select(8);
  const replyOne = { content: "First fictional reply.", receiptId: randomUUID() };
  const replyTwo = { content: "Second fictional reply.", receiptId: randomUUID() };
  let latest = { ...first, reply: replyOne };
  readReply.mockImplementation((_db, _namespace, selection) =>
    selection.messageId === latest.messageId ? latest.reply : undefined,
  );
  const deliveryGate = Promise.withResolvers<string>();
  mint.mockImplementationOnce(() => deliveryGate.promise).mockResolvedValue("test-token");

  const delivery = first.mint();
  await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(1));
  expect((await first.mint()).status).toBe(429);
  deliveryGate.resolve("test-token");
  const firstGrant = await delivery;
  expect(firstGrant.status).toBe(200);
  const firstId = (await firstGrant.json()).attemptId;
  expect((await first.claim(randomUUID())).status).toBe(404);
  expect(await (await first.claim(firstId)).json()).toEqual({ text: replyOne.content });
  expect((await first.claim(firstId)).status).toBe(404);

  latest = { ...second, reply: replyTwo };
  const secondGrant = await second.mint();
  expect(secondGrant.status).toBe(200);
  const secondId = (await secondGrant.json()).attemptId;
  expect((await first.mint()).status).toBe(404);
  expect((await second.claim(firstId)).status).toBe(404);
  expect(await (await second.claim(secondId)).json()).toEqual({ text: replyTwo.content });
  expect((await second.mint()).status).toBe(429);
  expect(mint).toHaveBeenCalledTimes(2);
});

it("consumes an uncertain mint for that reply and leaves the next reply eligible", async () => {
  const select = chat();
  readReply.mockResolvedValue({ content: "Reply.", receiptId: randomUUID() });
  mint.mockResolvedValueOnce(null).mockResolvedValueOnce("test-token");
  const failed = select(4);
  expect((await failed.mint()).status).toBe(502);
  expect((await failed.mint()).status).toBe(429);
  expect((await select(6).mint()).status).toBe(200);
  // Even if a lookup races with a newer publication, it cannot reserve an older version.
  expect((await failed.mint()).status).toBe(429);
  expect(mint).toHaveBeenCalledTimes(2);
});
