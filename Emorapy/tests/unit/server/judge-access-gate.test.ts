import { describe, expect, it } from "vitest";

import { isJudgeAccessAuthorized } from "@/server/auth/judge-access-gate";

const environment = {
  enabled: true,
  username: "build-week-judge",
  password: "a-private-password-with-24-chars",
} as const;

function basicAuthorization(username: string, password: string) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

describe("isJudgeAccessAuthorized", () => {
  it("bypasses the gate when hosted judge access is disabled", () => {
    expect(isJudgeAccessAuthorized(null, { enabled: false })).toBe(true);
  });

  it("accepts only the exact hosted judge credentials", () => {
    expect(
      isJudgeAccessAuthorized(
        basicAuthorization(environment.username, environment.password),
        environment,
      ),
    ).toBe(true);
    expect(
      isJudgeAccessAuthorized(
        basicAuthorization(
          environment.username,
          "wrong-private-password-value",
        ),
        environment,
      ),
    ).toBe(false);
  });

  it.each([null, "Bearer token", "Basic !!!", "Basic dXNlcm5hbWU="])(
    "rejects malformed authorization without throwing",
    (authorization) => {
      expect(isJudgeAccessAuthorized(authorization, environment)).toBe(false);
    },
  );
});
