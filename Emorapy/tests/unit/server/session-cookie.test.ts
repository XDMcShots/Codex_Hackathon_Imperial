import { describe, expect, it } from "vitest";

import {
  signSessionReference,
  verifySessionReference,
  sessionCookieOptions,
} from "@/server/auth/session-cookie";

const sessionId = "00000000-0000-4000-8000-000000000201";
const secret = "test-signing-secret-with-32-characters";

describe("session cookie references", () => {
  it("uses secure cookie attributes for Production without accepting another environment's session", () => {
    expect(sessionCookieOptions("production", new Date()).secure).toBe(true);
    expect(
      verifySessionReference(
        signSessionReference(sessionId, "local", secret),
        "production",
        secret,
      ),
    ).toBeNull();
  });
  it("[EMO-SEC-SESSION-001][FR-REL-001][NFR-PRIV-001] round-trips one opaque session reference", () => {
    const value = signSessionReference(sessionId, "test", secret);

    expect(value).not.toContain("maya");
    expect(verifySessionReference(value, "test", secret)).toBe(sessionId);
  });

  it("[EMO-SEC-SESSION-002][FR-REL-001][NFR-SEC-001] rejects tampering, wrong environment, wrong secret, and malformed input", () => {
    const value = signSessionReference(sessionId, "test", secret);

    expect(verifySessionReference(`${value}x`, "test", secret)).toBeNull();
    expect(verifySessionReference(value, "local", secret)).toBeNull();
    expect(
      verifySessionReference(value, "test", `${secret}-different`),
    ).toBeNull();
    expect(verifySessionReference("not-a-session", "test", secret)).toBeNull();
  });
});
