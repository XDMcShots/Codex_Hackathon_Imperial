import { describe, expect, it } from "vitest";

import { canDictatePrivateDraft } from "@/features/private-conversation/private-dictation-access";
import { readPrivateDictationAudio } from "@/server/ai/openai/local-private-transcription";
import { privateDictationMaxBytes } from "@/shared/contracts/private-dictation";

const owner = {
  id: "fictional-maya",
  displayName: "Maya",
  avatarKey: "maya",
  connectionCode: null,
  sessionExpiresAt: null,
  availableActions: ["sign_out"],
  authProvider: "demo",
  fictional: true,
} as const;
const environment = {
  NODE_ENV: "development",
  APP_ENV: "test",
  AUTH_PROVIDER: "demo",
  MODEL_PROVIDER: "openai",
  PRIVATE_CONVERSATION_RUNTIME_MODE: "ecr_v1",
  EMORAPY_PRIVATE_PROTOTYPE_MODE: "1",
  EMORAPY_PRIVATE_OPENAI_LIVE: "1",
  EMORAPY_PRIVATE_DICTATION: "1",
  PERSONAL_CHAT_AVATAR_LIVE_PRINCIPAL_ID: owner.id,
  APP_BASE_URL: "http://localhost:3928",
  OPENAI_API_KEY: "test-credential",
  OPENAI_ATTESTED_ORGANIZATION: "test-org",
  OPENAI_ATTESTED_PROJECT: "test-project",
};

describe("local Chat Room dictation", () => {
  it("requires the intended fictional owner, loopback scope and explicit live opt-in", () => {
    const headers = new Headers({ host: "localhost:3928" });
    expect(canDictatePrivateDraft(headers, owner, environment)).toBe(true);
    expect(canDictatePrivateDraft(headers, { ...owner, id: "someone-else" }, environment)).toBe(false);
    expect(canDictatePrivateDraft(headers, owner, { ...environment, EMORAPY_PRIVATE_DICTATION: "0" })).toBe(false);
    expect(canDictatePrivateDraft(headers, owner, { ...environment, EMORAPY_PRIVATE_BROWSER_PROVIDER_PRELOAD: "1" })).toBe(false);
    headers.set("x-forwarded-for", "192.0.2.1");
    expect(canDictatePrivateDraft(headers, owner, environment)).toBe(false);
  });

  it("requires a supported audio container", async () => {
    const request = (type: string, bytes: Uint8Array<ArrayBuffer>) =>
      new Request(environment.APP_BASE_URL, {
        method: "POST",
        headers: { "Content-Type": type },
        body: bytes,
      });
    const webm = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4);
    await expect(readPrivateDictationAudio(request("audio/webm;codecs=opus", webm)))
      .resolves.toMatchObject({ name: "dictation.webm", type: "audio/webm", size: 8 });
    await expect(readPrivateDictationAudio(request("application/json", webm)))
      .rejects.toMatchObject({ code: "invalid_request" });
    await expect(readPrivateDictationAudio(request("audio/webm", Uint8Array.of(1, 2, 3))))
      .rejects.toMatchObject({ code: "invalid_request" });
  });

  it("bounds the upload when no Content-Length is provided", async () => {
    const request = new Request(environment.APP_BASE_URL, {
      method: "POST",
      headers: { "Content-Type": "audio/webm" },
      body: new Uint8Array(privateDictationMaxBytes + 1),
    });
    expect(request.headers.has("content-length")).toBe(false);
    await expect(readPrivateDictationAudio(request)).rejects.toMatchObject({ code: "request_too_large" });
  });
});
