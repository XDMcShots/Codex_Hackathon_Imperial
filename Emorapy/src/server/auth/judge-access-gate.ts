import { timingSafeEqual } from "node:crypto";

import type { JudgeAccessEnvironment } from "@/server/config/judge-access-environment";

function constantTimeEqual(left: string, right: string) {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");

  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

function parseBasicAuthorization(authorization: string | null) {
  if (!authorization?.startsWith("Basic ")) {
    return undefined;
  }

  try {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString(
      "utf8",
    );
    const separator = decoded.indexOf(":");

    if (separator < 1) {
      return undefined;
    }

    return {
      username: decoded.slice(0, separator),
      password: decoded.slice(separator + 1),
    };
  } catch {
    return undefined;
  }
}

export function isJudgeAccessAuthorized(
  authorization: string | null,
  environment: JudgeAccessEnvironment,
) {
  if (!environment.enabled) {
    return true;
  }

  const credentials = parseBasicAuthorization(authorization);

  return (
    credentials !== undefined &&
    constantTimeEqual(credentials.username, environment.username) &&
    constantTimeEqual(credentials.password, environment.password)
  );
}
