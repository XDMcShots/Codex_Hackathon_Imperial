import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

export const sessionCookieName = "emorapy_session";

const sessionIdSchema = z.uuid();
const signatureSchema = z
  .string()
  .min(43)
  .max(43)
  .regex(/^[A-Za-z0-9_-]+$/);

function signatureFor(
  sessionId: string,
  environment: string,
  signingSecret: string,
) {
  return createHmac("sha256", signingSecret)
    .update(`v1:${environment}:${sessionId}`, "utf8")
    .digest("base64url");
}

export function signSessionReference(
  sessionId: string,
  environment: string,
  signingSecret: string,
) {
  const validSessionId = sessionIdSchema.parse(sessionId);
  const signature = signatureFor(validSessionId, environment, signingSecret);
  return `${validSessionId}.${signature}`;
}

export function verifySessionReference(
  cookieValue: string | undefined,
  environment: string,
  signingSecret: string,
) {
  if (!cookieValue) {
    return null;
  }

  const [sessionId, providedSignature, extraPart] = cookieValue.split(".");
  const parsedSessionId = sessionIdSchema.safeParse(sessionId);
  const parsedSignature = signatureSchema.safeParse(providedSignature);

  if (!parsedSessionId.success || !parsedSignature.success || extraPart) {
    return null;
  }

  const expectedSignature = signatureFor(
    parsedSessionId.data,
    environment,
    signingSecret,
  );
  const providedBytes = Buffer.from(parsedSignature.data, "utf8");
  const expectedBytes = Buffer.from(expectedSignature, "utf8");

  if (
    providedBytes.length !== expectedBytes.length ||
    !timingSafeEqual(providedBytes, expectedBytes)
  ) {
    return null;
  }

  return parsedSessionId.data;
}

export function sessionCookieOptions(environment: string, expires: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure:
      environment === "preview" ||
      environment === "hosted_demo" ||
      environment === "production",
    path: "/",
    expires,
  };
}
