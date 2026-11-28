import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

import { PATCH, POST, PUT } from "@/app/api/interview/route";

const { principal, mint, question } = vi.hoisted(() => ({
  principal: {
    id: "c7afca53-d2b5-40f8-83be-6464bde70bca",
    fictional: true,
    authProvider: "demo",
  },
  mint: vi.fn(async () => "fictional-local-token"),
  question: "What support helps after a difficult workday?",
}));
vi.mock("@/features/avatar-playback/anam-session-token", async (original) => ({
  ...(await original<
    typeof import("@/features/avatar-playback/anam-session-token")
  >()),
  mintAnamAvatarToken: mint,
}));
vi.mock("@/features/avatar-playback/interview-voice-access", () => ({
  canPlayInterviewVoice: () => true,
}));
vi.mock("@/server/domain/private/interview/personal-interview-policy", () => ({
  localInterviewAccess: () => ({ mode: "openai" }),
  localInterviewAccessForPrincipal: () => ({ mode: "openai" }),
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRouteSession: async () => ({
    principal,
    sessionId: "fictional-auth-session",
    authenticationExpiresAt: null,
  }),
}));
vi.mock("@/server/domain/private/interview/personal-interview-harness", () => ({
  createInterviewHarness: () => async () => ({
    kind: "ask",
    topic: "support",
    question,
  }),
}));
vi.mock("@/server/config/application-runtime-environment", () => ({
  getApplicationRuntimeEnvironment: () => ({
    DEMO_FIXTURE_NAMESPACE: "interview-voice-fixture",
  }),
}));
vi.mock("@/server/data/database", () => ({
  getDatabaseConnection: () => ({ database: {} }),
}));
vi.mock("@/server/domain/support-workspace/support-workspace", () => ({
  getSupportWorkspace: () => ({}),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("runs a separate voice claim per current question without a process-wide mint ceiling", async () => {
  const origin = "http://localhost:57017";
  vi.stubEnv("APP_BASE_URL", origin);
  vi.stubEnv("EMORAPY_INTERVIEW_ANAM_VOICE", "1");
  vi.stubEnv("ANAM_AVATAR_PLAYBACK_DEV_API_KEY", "fictional-local-key");
  vi.stubGlobal(
    "mentalSupportRunLocalOpenAI",
    (_id: string, run: () => unknown) => run(),
  );

  const headers = {
    Origin: origin,
    "Sec-Fetch-Site": "same-origin",
    "X-Emorapy-Expected-Principal": principal.id,
  };
  const endpoint = origin + "/api/interview";
  const command = (input: object) =>
    POST(
      new NextRequest(endpoint, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, requestId: randomUUID() }),
      }),
    );

  for (let round = 0; round < 5; round += 1) {
    const sessionId = randomUUID();
    const started = await command({ operation: "start", goal: "", sessionId });
    expect(started.status).toBe(200);
    const { data: view } = await started.json();
    const url =
      endpoint +
      "?" +
      new URLSearchParams({
        sessionId,
        version: String(view.version),
        questionNumber: "1",
      });
    const put = () => PUT(new NextRequest(url, { method: "PUT", headers }));
    const minted = await put();
    expect(minted.status).toBe(200);
    const { attemptId } = await minted.json();
    expect((await put()).status).toBe(429);
    const claim = () =>
      PATCH(
        new NextRequest(url, {
          method: "PATCH",
          headers: { ...headers, "X-Emorapy-Avatar-Attempt": attemptId },
        }),
      );
    expect(await (await claim()).json()).toEqual({ text: question });
    expect((await claim()).status).toBe(404);
    expect(
      (
        await command({
          operation: "discard",
          sessionId,
          version: view.version,
        })
      ).status,
    ).toBe(200);
    expect((await put()).status).toBe(404);
    expect((await claim()).status).toBe(404);
  }
  expect(mint).toHaveBeenCalledTimes(5);
});
