import { expect, test } from "@playwright/test";

const expectedHeaders = {
  "content-security-policy":
    "base-uri 'self'; frame-ancestors 'none'; object-src 'none'",
  "strict-transport-security": "max-age=31536000",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
} as const;

test("[EMO-ACTIVE-018] separates liveness from dependency readiness and applies browser headers", async ({
  request,
}) => {
  const liveness = await request.get("/api/health");
  const readiness = await request.get("/api/ready");

  expect(liveness.status()).toBe(200);
  expect(await liveness.json()).toMatchObject({
    data: { status: "ok", environment: "test" },
  });
  expect(readiness.status()).toBe(200);
  expect(await readiness.json()).toEqual({
    status: "ready",
    environment: "test",
  });
  expect(readiness.headers()["cache-control"]).toBe("no-store");

  for (const [name, value] of Object.entries(expectedHeaders)) {
    expect(readiness.headers()[name]).toBe(value);
  }
});

test("[EMO-ACTIVE-018] rejects an oversized JSON request before session mutation", async ({
  request,
}) => {
  const response = await request.post("/api/demo/session", {
    data: {
      fictionalPrincipalKey: "maya",
      padding: "x".repeat(64 * 1024),
    },
  });

  expect(response.status()).toBe(413);
  expect(await response.json()).toMatchObject({
    error: {
      code: "request_too_large",
      retryable: false,
    },
  });
});
