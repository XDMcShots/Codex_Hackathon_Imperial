import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import {
  createNativeSseRun,
  createUnrecordedNativePage,
} from "../../scripts/qualification/pb001a-native-sse-run";

test.use({ trace: "off", screenshot: "off", video: "off" });

const origin = "https://native-fixture.example.test";
const roomId = "22222222-2222-4222-8222-222222222222";
const caseId = "33333333-3333-4333-8333-333333333333";
const principalId = "11111111-1111-4111-8111-111111111111";
const cursor = "synthetic-event-cursor";

async function fixture(
  page: Page,
  options: {
    status?: number;
    foreignRoom?: boolean;
    switchDuringCapture?: boolean;
    wrongIdentity?: boolean;
    signedOut?: boolean;
    oversizedSnapshot?: boolean;
    heldStream?: boolean;
  } = {},
) {
  const owned = await createUnrecordedNativePage(
    page.context().browser()!,
    "synthetic",
  );
  page = owned.page;
  const jwtPart = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${jwtPart({ alg: "RS256" })}.${jwtPart({ sub: "user_test", sid: "sess_test", iss: "https://auth.example.test", azp: origin, exp: Math.floor(Date.now() / 1_000) + 60 })}.synthetic-signature`;
  let browserRequests = 0;
  let bearerRequests = 0;
  let cookieObserved = false;
  let finishStream: (() => void) | null = null;
  await page.context().addCookies([
    {
      name: "synthetic_session",
      value: "fictional-cookie",
      domain: "native-fixture.example.test",
      path: "/",
      secure: true,
    },
  ]);
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/about")
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><html lang='en'><title>Synthetic native probe fixture</title><body>Fictional fixture</body></html>",
      });
    browserRequests += 1;
    cookieObserved ||=
      (await route.request().allHeaders()).cookie?.includes(
        "synthetic_session=fictional-cookie",
      ) ?? false;
    if (url.pathname === "/api/me")
      return route.fulfill({
        status: options.status ?? 200,
        json: {
          data: {
            id: principalId,
            authProvider: "clerk",
            connectionCode: "DO_NOT_RETAIN",
          },
        },
      });
    if (url.pathname === `/api/rooms/${roomId}`)
      return route.fulfill({
        json: {
          data: {
            roomId: options.foreignRoom ? principalId : roomId,
            caseId,
            status: "room_active",
            interaction: "active",
            eventCursor: cursor,
            nextCursor: "wrong-message-pagination-cursor",
            messages: [
              {
                text: options.oversizedSnapshot
                  ? "x".repeat(1_048_577)
                  : "FICTIONAL_ROOM_CONTENT_MUST_NOT_ESCAPE",
              },
            ],
          },
        },
      });
    return route.abort();
  });
  await page.goto(`${origin}/about`);
  await page.evaluate(
    ({ token, options }) => {
      const state = window as unknown as {
        Clerk: {
          loaded: boolean;
          user: { id: string } | null;
          session: {
            id: string;
            status: string;
            getToken: (...args: unknown[]) => Promise<string>;
          } | null;
        };
        captureArguments: number | null;
      };
      state.captureArguments = null;
      state.Clerk = {
        loaded: true,
        user: options.signedOut
          ? null
          : { id: options.wrongIdentity ? "user_other" : "user_test" },
        session: options.signedOut
          ? null
          : {
              id: "sess_test",
              status: "active",
              getToken: async (...args) => {
                state.captureArguments = args.length;
                await Promise.resolve();
                if (options.switchDuringCapture)
                  state.Clerk.user = { id: "user_other" };
                return token;
              },
            },
      };
    },
    { token, options },
  );
  // Evidence time is captured at observation, never minted by readBinding.
  const bindingObservedAt = Date.now();
  const run = createNativeSseRun({
    grant: {
      approvalId: randomUUID(),
      permission: "exact-native-token-api-probe",
      startsAtMs: Date.now() - 1_000,
      expiresAtMs: Date.now() + 60_000,
      origin,
      sourceCommit: "a".repeat(40),
      deploymentId: "44444444-4444-4444-8444-444444444444",
      issuer: "https://auth.example.test",
      roomId,
      caseId,
      principalId,
      subject: "user_test",
      sessionId: "sess_test",
      maxRequests: 20,
    },
    readBinding: () => ({
      origin,
      sourceCommit: "a".repeat(40),
      deploymentId: "44444444-4444-4444-8444-444444444444",
      checkedAtMs: bindingObservedAt,
    }),
    now: Date.now,
    monotonicNow: () => performance.now(),
    fetch: async (input, init) => {
      bearerRequests += 1;
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${token}`);
      expect(headers.has("cookie")).toBe(false);
      const url = new URL(String(input));
      if (url.pathname === "/api/me")
        return new Response(
          JSON.stringify({ data: { id: principalId, authProvider: "clerk" } }),
          { headers: { "content-type": "application/json" } },
        );
      expect(url.searchParams.get("cursor")).toBe(cursor);
      const event = {
        eventId: randomUUID(),
        eventType: "stream.resync_required",
        caseId,
        caseVersion: 1,
        payloadSchemaVersion: 1,
        cursor,
        occurredAt: new Date().toISOString(),
        payload: { reason: "authority_changed" },
      };
      const frame = `id: ${cursor}\nevent: stream.resync_required\ndata: ${JSON.stringify(event)}\n\n`;
      const body = options.heldStream
        ? new ReadableStream<Uint8Array>({
            start(controller) {
              finishStream = () => {
                controller.enqueue(new TextEncoder().encode(frame));
                controller.close();
              };
            },
          })
        : frame;
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  return {
    run,
    page,
    close: owned.close,
    token,
    finishStream: () => {
      if (!finishStream) throw new Error("synthetic_stream_not_held");
      finishStream();
    },
    counts: () => ({ browserRequests, bearerRequests, cookieObserved }),
  };
}

test("[PB001A-C2b] actual Chromium bridges default SDK token and eventCursor without retaining native content", async ({
  page,
}) => {
  const f = await fixture(page);
  try {
    const result = await f.run.probe(f.page, "case");
    expect(result).toMatchObject({ outcome: "observed", reason: "remote_eof" });
    expect(f.run.counters()).toMatchObject({
      chargedRequests: 3,
      captures: 1,
      activeProbes: 0,
    });
    expect(f.counts()).toEqual({
      browserRequests: 1,
      bearerRequests: 2,
      cookieObserved: true,
    });
    expect(
      await f.page.evaluate(
        () =>
          (window as unknown as { captureArguments: number }).captureArguments,
      ),
    ).toBe(0);
    expect(JSON.stringify(result)).not.toContain(f.token);
    expect(JSON.stringify(result)).not.toContain(
      "FICTIONAL_ROOM_CONTENT_MUST_NOT_ESCAPE",
    );
  } finally {
    f.run.close();
    await f.close();
  }
});

test("[PB001A-C2b] a user change during getToken blocks snapshot and bearer traffic", async ({
  page,
}) => {
  const f = await fixture(page, { switchDuringCapture: true });
  try {
    expect(await f.run.probe(f.page, "room")).toMatchObject({
      outcome: "denied",
      reason: "native_identity_invalid",
    });
    expect(f.counts().browserRequests + f.counts().bearerRequests).toBe(0);
  } finally {
    f.run.close();
    await f.close();
  }
});

test("[PB001A-C2b] foreign snapshot scope stops before bearer admission", async ({
  page,
}) => {
  const f = await fixture(page, { foreignRoom: true });
  try {
    expect(await f.run.probe(f.page, "room")).toMatchObject({
      outcome: "denied",
      reason: "native_response_invalid",
    });
    expect(f.counts().bearerRequests).toBe(0);
  } finally {
    f.run.close();
    await f.close();
  }
});

test("[PB001A-C2b] native cookie status projects only authenticated principal classification", async ({
  page,
}) => {
  const f = await fixture(page);
  try {
    const result = await f.run.status(f.page);
    expect(result).toMatchObject({
      outcome: "observed",
      reason: "identity_observed",
      status: 200,
    });
    expect(f.counts()).toEqual({
      browserRequests: 1,
      bearerRequests: 0,
      cookieObserved: true,
    });
    expect(f.run.counters().captures).toBe(0);
    expect(JSON.stringify(result)).not.toContain("DO_NOT_RETAIN");
  } finally {
    f.run.close();
    await f.close();
  }
});

test("[PB001A-C2b] signed-out native status observes 401 without minting a token", async ({
  page,
}) => {
  const f = await fixture(page, { signedOut: true, status: 401 });
  try {
    expect(await f.run.status(f.page)).toMatchObject({
      outcome: "observed",
      reason: "unauthenticated_observed",
      status: 401,
    });
    expect(f.run.counters().captures).toBe(0);
  } finally {
    f.run.close();
    await f.close();
  }
});

test("[PB001A-C2b] wrong native subject is denied before calling getToken or reading Room", async ({
  page,
}) => {
  const f = await fixture(page, { wrongIdentity: true });
  try {
    expect(await f.run.probe(f.page, "room")).toMatchObject({
      outcome: "denied",
      reason: "native_identity_invalid",
    });
    expect(
      await f.page.evaluate(
        () =>
          (window as unknown as { captureArguments: number | null })
            .captureArguments,
      ),
    ).toBeNull();
    expect(f.counts().browserRequests + f.counts().bearerRequests).toBe(0);
  } finally {
    f.run.close();
    await f.close();
  }
});

test("[PB001A-C2b] actual browser bounds the snapshot body before bearer admission", async ({
  page,
}) => {
  const f = await fixture(page, { oversizedSnapshot: true });
  try {
    expect(await f.run.probe(f.page, "room")).toMatchObject({
      outcome: "denied",
      reason: "native_response_invalid",
    });
    expect(f.counts().bearerRequests).toBe(0);
  } finally {
    f.run.close();
    await f.close();
  }
});

test("[PB001A-C2b] native Page teardown cannot terminate the handed-off bearer probe", async ({
  page,
}) => {
  const f = await fixture(page, { heldStream: true });
  let settled = false;
  const pending = f.run.probe(f.page, "room");
  void pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  try {
    await expect.poll(() => f.counts().bearerRequests).toBe(2);
    await f.page.close();
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(settled).toBe(false);
    f.finishStream();
    expect(await pending).toMatchObject({
      outcome: "observed",
      reason: "remote_eof",
    });
  } finally {
    f.run.close();
    await f.close();
  }
});
