import { beforeEach, describe, expect, it, vi } from "vitest";

import InterviewPage from "@/app/interview/page";
import { isPersonalInterviewRequest } from "@/server/domain/private/interview/personal-interview-request";

const { resolveCurrentPrincipal, localInterviewAccessForPrincipal } =
  vi.hoisted(() => ({
    resolveCurrentPrincipal: vi.fn(),
    localInterviewAccessForPrincipal:
      vi.fn<
        (
          headers: Headers,
          principal: { fictional: boolean; authProvider: string },
        ) => { mode: "synthetic" } | null
      >(),
  }));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (path: string) => {
    throw new Error(`redirect to ${path}`);
  },
}));
vi.mock("@/server/auth/current-principal", () => ({ resolveCurrentPrincipal }));
vi.mock("@/server/domain/private/interview/personal-interview-policy", () => ({
  localInterviewAccessForPrincipal,
}));

describe("Personal Chat Interview requests", () => {
  it.each([
    "Could you interview me about my support preferences?",
    "Can you get to know my support preferences?",
    "Please start a personal interview.",
    "可唔可以同我做個訪談？",
    "可以問我幾條問題，了解下我嘅支援偏好嗎？",
  ])("accepts a direct request: %s", (message) => {
    expect(isPersonalInterviewRequest(message)).toBe(true);
  });

  it.each([
    "I have an interview tomorrow.",
    "“Can you interview me?”",
    "Could you not interview me?",
    "Not now.",
    "Please interview me, but not today.",
    "Please interview me.\nJust listen today.",
    "I want to talk about my support preferences.",
  ])("requires a clear request: %s", (message) => {
    expect(isPersonalInterviewRequest(message)).toBe(false);
  });
});

describe("Interview entry from Chat", () => {
  const chatEntry = () =>
    InterviewPage({ searchParams: Promise.resolve({ from: "chat" }) });

  beforeEach(() => {
    localInterviewAccessForPrincipal.mockReturnValue(null);
    resolveCurrentPrincipal.mockResolvedValue({
      id: "fictional-owner",
      fictional: true,
      authProvider: "demo",
    });
  });

  it("keeps a Chat entry out of the fixed questionnaire when adaptive Interview is disabled", async () => {
    await expect(chatEntry()).rejects.toThrow("not found");
    await expect(
      InterviewPage({ searchParams: Promise.resolve({}) }),
    ).resolves.toBeDefined();
  });

  it("requires the signed-in fictional demo account and enabled adaptive Interview", async () => {
    localInterviewAccessForPrincipal.mockImplementation(
      (_headers, principal) =>
        principal.fictional && principal.authProvider === "demo"
          ? { mode: "synthetic" }
          : null,
    );
    await expect(chatEntry()).resolves.toBeDefined();
    resolveCurrentPrincipal.mockResolvedValueOnce({
      id: "hosted-owner",
      fictional: true,
      authProvider: "clerk",
    });
    await expect(chatEntry()).rejects.toThrow("not found");
    resolveCurrentPrincipal.mockResolvedValueOnce(null);
    await expect(chatEntry()).rejects.toThrow("redirect to /start");
  });
});
