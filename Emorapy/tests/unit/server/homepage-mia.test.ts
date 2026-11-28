import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { POST } from "@/app/dev/homepage-mia/session/route";
import { homepageMiaSessionPath } from "@/features/mental-support/homepage-mia-access";
import {
  productQuestions,
  readHomepageMiaBrief,
} from "@/features/mental-support/homepage-mia-brief";
import { proxy } from "@/proxy";

const origin = "http://127.0.0.1:3917";
const host = new URL(origin).host;
const providerFetch = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("APP_ENV", "local");
  vi.stubEnv("APP_BASE_URL", origin);
  vi.stubEnv("HOMEPAGE_MIA_DEMO", "1");
  vi.stubEnv("ANAM_AVATAR_PLAYBACK_DEV_API_KEY", "fixture-dev-key");
  vi.stubGlobal("fetch", providerFetch);
});

afterEach(() => {
  providerFetch.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function request(headers: Record<string, string> = {}, body?: string) {
  return new Request(origin + homepageMiaSessionPath, {
    method: "POST",
    headers: { host, origin, "sec-fetch-site": "same-origin", ...headers },
    ...(body === undefined ? {} : { body }),
  });
}

it("keeps the microphone permission on the opted-in local homepage document", () => {
  const policy = (path: string, requestHost = host) =>
    proxy(
      new NextRequest(origin + path, { headers: { host: requestHost } }),
    ).headers.get("permissions-policy");

  expect(policy("/?mia=1")).toBe(
    "camera=(), microphone=(self), geolocation=()",
  );
  expect(policy("/")).toBeNull();
  expect(policy("/?mia=1&mia=1")).toBeNull();
  expect(policy("/about?mia=1")).toBeNull();
  expect(policy("/?mia=1", "example.test")).toBeNull();
  vi.stubEnv("NODE_ENV", "production");
  expect(policy("/?mia=1")).toBeNull();
});

it("refuses non-local, cross-origin, and browser-configured requests before minting", async () => {
  expect((await POST(request({ origin: "https://other.test" }))).status).toBe(
    404,
  );
  expect(
    (await POST(request({ "x-forwarded-for": "203.0.113.3" }))).status,
  ).toBe(404);
  expect(
    (await POST(request({}, '{"systemPrompt":"visitor supplied"}'))).status,
  ).toBe(400);
  vi.stubEnv("HOMEPAGE_MIA_DEMO", "0");
  expect((await POST(request())).status).toBe(404);
  expect(providerFetch).not.toHaveBeenCalled();
});

it("derives the homepage answers from the public product facts only", async () => {
  const brief = await readHomepageMiaBrief();
  expect(brief).not.toBeNull();
  const questions = productQuestions(brief!.productFacts);
  expect(questions[0]).toMatchObject({
    question: "What is Feeling Good?",
    answer: expect.stringContaining("non-clinical emotional support"),
  });
  expect(questions).toContainEqual({
    question: "How much does it cost, and how do you know it helps?",
    answer: expect.stringContaining("has not announced pricing"),
  });
  expect(JSON.stringify(questions)).not.toMatch(
    /Presenter behavior|Suggested greeting|Maintenance|docs\.google\.com/,
  );
  expect(providerFetch).not.toHaveBeenCalled();
});

it("mints one bounded turnkey session using only the approved brief sections", async () => {
  providerFetch.mockResolvedValueOnce(
    Response.json({ sessionToken: "fixture-token" }),
  );
  const headers = request().headers;
  const emptyStream = new ReadableStream({
    start(controller) {
      controller.close();
    },
  });
  const result = await POST(
    new Request(origin + homepageMiaSessionPath, {
      method: "POST",
      headers,
      body: emptyStream,
      ...{ duplex: "half" },
    }),
  );
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(await result.json()).toEqual({ sessionToken: "fixture-token" });
  expect(providerFetch).toHaveBeenCalledOnce();

  const [url, init] = providerFetch.mock.calls[0]!;
  expect(url).toBe("https://api.anam.ai/v1/auth/session-token");
  const payload = JSON.parse(String(init?.body));
  expect(payload).toMatchObject({
    clientLabel: expect.stringMatching(/^Feeling Good homepage Mia [\da-f-]+$/),
    maxSessions: 1,
    expiresInSeconds: 120,
    personaConfig: {
      name: "Mia",
      maxSessionLengthSeconds: 120,
      initialMessage:
        "Hi, I’m Mia, the AI guide for Feeling Good. Ask me what we built, who it’s for, or how to try the demo.",
    },
    sessionOptions: { dataRetention: { recording: false, transcripts: false } },
  });
  expect(payload.personaConfig.systemPrompt).toMatch(
    /^## Product facts for the avatar/,
  );
  expect(payload.personaConfig.systemPrompt).toContain("## Presenter behavior");
  expect(payload.personaConfig.systemPrompt).toContain(
    "### What is Feeling Good?",
  );
  expect(payload.personaConfig.systemPrompt).toContain(
    "audience hypothesis is adults in Thailand",
  );
  expect(payload.personaConfig.systemPrompt).toContain(
    "The current demo uses an England resource directory and an illustrative London map.",
  );
  expect(payload.personaConfig.systemPrompt).toContain(
    "Thailand-specific listings still need verification.",
  );
  expect(payload.personaConfig.systemPrompt).toContain(
    "The homepage Mia demo has been verified locally in English and is currently local-only.",
  );
  expect(payload.personaConfig.systemPrompt).toContain(
    "Mia’s product Q&A runs separately from Chat Room",
  );
  expect(payload.personaConfig.systemPrompt).toContain(
    "The team has not announced pricing or established cost savings or clinical outcomes.",
  );
  expect(payload.personaConfig.systemPrompt).not.toMatch(
    /Mental Support|Homepage Avatar Product Brief|## Maintenance|docs\.google\.com/,
  );
  expect(payload.personaConfig).not.toHaveProperty("tools");
});
