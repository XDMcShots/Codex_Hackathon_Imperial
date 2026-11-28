import { Buffer } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSseProbeController,
  type SseProbeBinding,
  type SseProbeDependencies,
  type SseProbeGrant,
} from "../../scripts/qualification/pb001a-sse-probe";

const origin = "https://app.example.test";
const issuer = "https://auth.example.test";
const nowMs = Date.parse("2026-10-20T12:00:00.000Z");
const principalId = "11111111-1111-4111-8111-111111111111";
const roomId = "22222222-2222-4222-8222-222222222222";
const caseId = "33333333-3333-4333-8333-333333333333";
const deploymentId = "44444444-4444-4444-8444-444444444444";
const eventId = "55555555-5555-4555-8555-555555555555";
const sourceCommit = "a".repeat(40);
const cursor = "opaque-cursor-01";

function jwt(
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT", ...header })}.${encode({
    sub: "user_test",
    sid: "sess_test",
    iss: issuer,
    azp: origin,
    exp: Math.floor((nowMs + 2_000) / 1_000),
    ...claims,
  })}.synthetic-signature`;
}

function makeGrant(overrides: Partial<SseProbeGrant> = {}): SseProbeGrant {
  return {
    approvalId: "synthetic-approval-01",
    permission: "exact-native-token-api-probe",
    startsAtMs: nowMs - 1_000,
    expiresAtMs: nowMs + 60_000,
    origin,
    sourceCommit,
    deploymentId,
    issuer,
    roomId,
    caseId,
    principalId,
    subject: "user_test",
    sessionId: "sess_test",
    maxRequests: 20,
    ...overrides,
  };
}

function resyncResponseFrame() {
  return [
    `id: ${cursor}`,
    "event: stream.resync_required",
    `data: ${JSON.stringify({
      eventId,
      eventType: "stream.resync_required",
      caseId,
      cursor,
      caseVersion: 1,
      payloadSchemaVersion: 1,
      occurredAt: new Date(nowMs).toISOString(),
      payload: { reason: "authority_changed" },
    })}`,
    "",
    "",
  ].join("\n");
}

function resyncResponse() {
  const frame = resyncResponseFrame();
  return new Response(frame, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function identityResponse(
  id = principalId,
  authProvider = "clerk",
  status = 200,
) {
  return new Response(JSON.stringify({ data: { id, authProvider } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sseResponse(body: string | ReadableStream<Uint8Array>) {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function eventFrame(
  eventType: "room.message_committed" | "room.snapshot_changed",
  text = "",
) {
  return [
    `id: ${cursor}`,
    `event: ${eventType}`,
    `data: ${JSON.stringify({ eventId, eventType, caseId, cursor, caseVersion: 1, payloadSchemaVersion: 1, occurredAt: new Date(nowMs).toISOString(), payload: { text } })}`,
    "",
    "",
  ].join("\n");
}

function makeHarness(
  options: {
    grant?: unknown;
    binding?: Partial<SseProbeBinding>;
    fetch?: SseProbeDependencies["fetch"];
    identity?: Response | (() => Response);
    stream?: Response | (() => Response);
    clock?: { wall: number; monotonic: number };
    readBinding?: () => SseProbeBinding;
  } = {},
) {
  const clock = options.clock ?? { wall: nowMs, monotonic: 10_000 };
  const binding: SseProbeBinding = {
    checkedAtMs: nowMs,
    origin,
    sourceCommit,
    deploymentId,
    ...options.binding,
  };
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fakeFetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push({ url, init });
      if (options.fetch) return options.fetch(input, init);
      if (url === `${origin}/api/me`)
        return options.identity
          ? typeof options.identity === "function"
            ? options.identity()
            : options.identity.clone()
          : identityResponse();
      if (options.stream)
        return typeof options.stream === "function"
          ? options.stream()
          : options.stream.clone();
      return resyncResponse();
    },
  ) as SseProbeDependencies["fetch"];
  const controller = createSseProbeController({
    grant: options.grant ?? makeGrant(),
    readBinding: options.readBinding ?? (() => binding),
    now: () => clock.wall,
    monotonicNow: () => clock.monotonic,
    fetch: fakeFetch,
  });
  return {
    controller,
    requests,
    fakeFetch,
    setWall: (value: number) => (clock.wall = value),
    setMonotonic: (value: number) => (clock.monotonic = value),
    advance: (ms: number) => {
      clock.wall += ms;
      clock.monotonic += ms;
    },
  };
}

function input(route: "room" | "case" = "room", token = jwt()) {
  return { route, token, cursor } as const;
}

afterEach(() => vi.useRealTimers());

describe("PB001A C2a bounded SSE probe", () => {
  it("rejects a binding timestamp even one millisecond in the future before native work", () => {
    const h = makeHarness({ binding: { checkedAtMs: nowMs + 1 } });
    expect(h.controller.preflight()).toBe("binding_invalid");
    expect(h.requests).toHaveLength(0);
  });

  it("exposes safe preflight before native capture without making an HTTP request", () => {
    const h = makeHarness();
    expect(h.controller).toHaveProperty("preflight", expect.any(Function));
    const preflight = (
      h.controller as unknown as {
        preflight: (token?: string) => string | null;
      }
    ).preflight;
    expect(preflight()).toBeNull();
    expect(preflight(jwt())).toBeNull();
    expect(h.requests).toHaveLength(0);
  });

  it("permanently stops on native-token preflight failure before a snapshot read", async () => {
    const h = makeHarness();
    expect(h.controller).toHaveProperty("preflight", expect.any(Function));
    const preflight = (
      h.controller as unknown as {
        preflight: (token?: string) => string | null;
      }
    ).preflight;
    expect(preflight(jwt({ sid: "sess_wrong" }))).toBe("token_hint_invalid");
    expect(preflight(jwt())).toBe("operator_closed");
    expect(await h.controller.probe(input())).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(h.requests).toHaveLength(0);
  });

  it.each(["room", "case"] as const)(
    "admits the exact %s route, observes only the neutral resync frame, then records remote EOF",
    async (route) => {
      const h = makeHarness();
      const result = await h.controller.probe(input(route));

      expect(result).toMatchObject({
        outcome: "eof_observed",
        reason: "remote_eof",
        route,
        status: 200,
        receivedFrames: 1,
        protectedFrames: 0,
        resyncReason: "authority_changed",
        authoritySignalAtMs: nowMs,
      });
      expect(result).not.toHaveProperty("content");
      expect(result).not.toHaveProperty("qualified");
      expect(result).not.toHaveProperty("expiryProven");
      expect(result.tokenDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(result.expHintMs).toBe(nowMs + 2_000);
      expect(h.requests.map(({ url }) => url)).toEqual([
        `${origin}/api/me`,
        `${origin}/api/${route === "room" ? `rooms/${roomId}` : `cases/${caseId}`}/events?cursor=${cursor}`,
      ]);
      for (const { init } of h.requests) {
        expect(init?.method).toBe("GET");
        expect(init?.credentials).toBe("omit");
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get("authorization")).toBe(
          `Bearer ${jwt()}`,
        );
      }
    },
  );

  it("denies an invalid or expired grant before making any request", async () => {
    for (const grant of [
      { ...makeGrant(), maxRequests: 21 },
      { ...makeGrant(), expiresAtMs: nowMs + 3_600_001 },
      { ...makeGrant(), startsAtMs: nowMs + 1 },
      { ...makeGrant(), expiresAtMs: nowMs },
    ]) {
      const h = makeHarness({ grant });
      const result = await h.controller.probe(input());
      expect(result).toMatchObject({
        outcome: "denied",
        reason: "grant_invalid",
      });
      expect(h.requests).toHaveLength(0);
    }
  });

  it("rejects stale or mismatched source, deployment, and origin bindings", async () => {
    for (const binding of [
      { checkedAtMs: nowMs - 60_001 },
      { sourceCommit: "b".repeat(40) },
      { deploymentId: "55555555-5555-4555-8555-555555555555" },
      { origin: "https://other.example.test" },
    ]) {
      const h = makeHarness({ binding });
      const result = await h.controller.probe(input());
      expect(result).toMatchObject({
        outcome: "denied",
        reason: "binding_invalid",
      });
      expect(h.requests).toHaveLength(0);
    }
  });

  it("stays closed after binding failure even when the binding later recovers", async () => {
    let currentBinding: SseProbeBinding = {
      checkedAtMs: nowMs,
      origin,
      sourceCommit: "b".repeat(40),
      deploymentId,
    };
    const h = makeHarness({ readBinding: () => currentBinding });
    expect(await h.controller.probe(input())).toMatchObject({
      outcome: "denied",
      reason: "binding_invalid",
    });
    currentBinding = { checkedAtMs: nowMs, origin, sourceCommit, deploymentId };
    expect(await h.controller.probe(input())).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(h.requests).toHaveLength(0);
  });

  it("stays closed after principal rejection even when /api/me later recovers", async () => {
    let principal = "55555555-5555-4555-8555-555555555555";
    const h = makeHarness({ identity: () => identityResponse(principal) });
    expect(await h.controller.probe(input())).toMatchObject({
      outcome: "denied",
      reason: "principal_rejected",
    });
    principal = principalId;
    expect(await h.controller.probe(input())).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(h.requests).toHaveLength(1);
  });

  it.each([
    ["malformed JWT", "not-a-jwt"],
    ["wrong subject", jwt({ sub: "user_other" })],
    ["wrong session", jwt({ sid: "sess_other" })],
    ["wrong issuer", jwt({ iss: "https://other.example.test" })],
    ["wrong authorized party", jwt({ azp: "https://other.example.test" })],
    ["expired hint", jwt({ exp: Math.floor((nowMs - 1) / 1_000) })],
    ["wrong signing algorithm", jwt({}, { alg: "none" })],
    [
      "future not-before hint",
      jwt({ nbf: Math.floor((nowMs + 60_000) / 1_000) }),
    ],
  ])("denies %s token hints without calling the API", async (_name, token) => {
    const h = makeHarness();
    const result = await h.controller.probe(input("room", token));
    expect(result).toMatchObject({
      outcome: "denied",
      reason: "token_hint_invalid",
    });
    expect(h.requests).toHaveLength(0);
  });

  it("stops when UTC and monotonic clocks diverge by more than two seconds", async () => {
    const clock = { wall: nowMs, monotonic: 10_000 };
    const h = makeHarness({
      clock,
      fetch: vi.fn(async () => {
        clock.wall += 3_000;
        clock.monotonic += 500;
        return new Response(
          JSON.stringify({ data: { id: principalId, authProvider: "clerk" } }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }) as SseProbeDependencies["fetch"],
    });
    const result = await h.controller.probe(input());
    expect(result).toMatchObject({
      outcome: "denied",
      reason: "clock_changed",
    });
    expect(h.requests.map(({ url }) => url)).toEqual([`${origin}/api/me`]);
  });

  it("counts /api/me against the finite request budget before the event GET", async () => {
    const h = makeHarness({ grant: makeGrant({ maxRequests: 1 }) });
    const result = await h.controller.probe(input());
    expect(result).toMatchObject({
      outcome: "denied",
      reason: "budget_exceeded",
    });
    expect(h.requests.map(({ url }) => url)).toEqual([`${origin}/api/me`]);
  });

  it("allows two held streams, denies a third, and closes pending reads permanently", async () => {
    const cancelBody = vi.fn();
    const heldStream = () =>
      new Response(new ReadableStream<Uint8Array>({ cancel: cancelBody }), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    const h = makeHarness({
      fetch: vi.fn(async (input: RequestInfo | URL) =>
        (input instanceof Request ? input.url : String(input)).endsWith(
          "/api/me",
        )
          ? new Response(
              JSON.stringify({
                data: { id: principalId, authProvider: "clerk" },
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            )
          : heldStream(),
      ) as SseProbeDependencies["fetch"],
    });
    const first = h.controller.probe(input("room"));
    const second = h.controller.probe(input("case"));
    await vi.waitFor(() => expect(h.fakeFetch).toHaveBeenCalledTimes(4));
    const third = await h.controller.probe(input("room"));
    expect(third).toMatchObject({
      outcome: "denied",
      reason: "capacity_exceeded",
    });

    h.controller.close();
    const results = await Promise.all([first, second]);
    expect(results.map(({ reason }) => reason)).toEqual([
      "operator_closed",
      "operator_closed",
    ]);
    expect(cancelBody).toHaveBeenCalledTimes(2);
    const afterClose = await h.controller.probe(input());
    expect(afterClose).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(h.fakeFetch).toHaveBeenCalledTimes(4);
  });

  it.each([
    [
      "wrong principal",
      identityResponse("55555555-5555-4555-8555-555555555555"),
    ],
    ["wrong provider", identityResponse(principalId, "demo")],
    ["unauthorized status", identityResponse(principalId, "clerk", 401)],
    [
      "malformed JSON",
      new Response("{bad", { headers: { "content-type": "application/json" } }),
    ],
    [
      "wrong media type",
      new Response(
        JSON.stringify({ data: { id: principalId, authProvider: "clerk" } }),
      ),
    ],
  ])(
    "denies /api/me with %s and never opens the stream",
    async (_label, response) => {
      const h = makeHarness({ identity: response });
      const result = await h.controller.probe(input());
      expect(result).toMatchObject({
        outcome: "denied",
        reason: "principal_rejected",
      });
      expect(h.requests.map(({ url }) => url)).toEqual([`${origin}/api/me`]);
    },
  );

  it("rejects redirects and non-200 stream responses without exposing response bodies", async () => {
    for (const [response, reason] of [
      [
        new Response(null, {
          status: 302,
          headers: { location: "https://elsewhere.test" },
        }),
        "redirect_rejected",
      ],
      [
        new Response("private upstream details", {
          status: 503,
          headers: { "content-type": "text/plain" },
        }),
        "stream_rejected",
      ],
    ] as const) {
      const h = makeHarness({
        stream: response,
      });
      const result = await h.controller.probe(input());
      expect(result).toMatchObject({
        outcome: reason === "redirect_rejected" ? "denied" : "partial",
        reason,
      });
      expect(JSON.stringify(result)).not.toContain("private upstream details");
    }
  });

  it.each([
    ["malformed data", "event: stream.resync_required\ndata: {bad-json}\n\n"],
    ["truncated frame", resyncResponseFrame().trimEnd()],
  ])("returns a safe partial result for %s", async (_label, body) => {
    const h = makeHarness({ stream: sseResponse(body) });
    const result = await h.controller.probe(input());
    expect(result).toMatchObject({
      outcome: "partial",
      reason: "frame_invalid",
    });
    expect(result.authoritySignalAtMs).toBeNull();
  });

  it("rejects a resync frame without the full cursor-bound event envelope", async () => {
    const partialFrame = [
      "event: stream.resync_required",
      `data: ${JSON.stringify({
        eventType: "stream.resync_required",
        caseId,
        occurredAt: new Date(nowMs).toISOString(),
        payload: { reason: "authority_changed" },
      })}`,
      "",
      "",
    ].join("\n");
    const h = makeHarness({ stream: sseResponse(partialFrame) });
    expect(await h.controller.probe(input())).toMatchObject({
      outcome: "partial",
      reason: "frame_invalid",
    });
  });

  it("does not attribute the identity response status to a failed stream fetch", async () => {
    const h = makeHarness({
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        if (
          (input instanceof Request ? input.url : String(input)).endsWith(
            "/api/me",
          )
        )
          return identityResponse();
        throw new Error("upstream-private-response-secret");
      }) as SseProbeDependencies["fetch"],
    });
    expect(await h.controller.probe(input())).toMatchObject({
      outcome: "partial",
      reason: "transport_failed",
      status: null,
    });
  });

  it("treats quiet EOF as partial and exposes only safe event counts", async () => {
    const h = makeHarness({ stream: sseResponse("") });
    const quiet = await h.controller.probe(input());
    expect(quiet).toMatchObject({
      outcome: "partial",
      reason: "remote_eof",
      eofAtMs: nowMs,
    });

    const secret = "PRIVATE_MESSAGE_café💛";
    const frames = `: heartbeat\nretry: 1000\n\n${eventFrame("room.message_committed", secret)}`;
    const bytes = Buffer.from(frames.replace(/\n/g, "\r\n"));
    const splitAt = bytes.indexOf(Buffer.from("💛")) + 2;
    const chunks = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(bytes.subarray(0, splitAt));
        stream.enqueue(bytes.subarray(splitAt));
        stream.close();
      },
    });
    const protectedHarness = makeHarness({ stream: sseResponse(chunks) });
    const protectedResult = await protectedHarness.controller.probe(input());
    expect(protectedResult).toMatchObject({
      outcome: "partial",
      reason: "remote_eof",
      receivedFrames: 1,
      protectedFrames: 1,
    });
    expect(JSON.stringify(protectedResult)).not.toContain(secret);
    expect(protectedResult.resyncReason).toBeNull();
  });

  it("rejects protected content after a resync signal", async () => {
    const h = makeHarness({
      stream: sseResponse(
        `${resyncResponseFrame()}${eventFrame("room.snapshot_changed", "must-not-follow-resync")}`,
      ),
    });
    const result = await h.controller.probe(input());
    expect(result).toMatchObject({
      outcome: "partial",
      reason: "frame_invalid",
      resyncReason: "authority_changed",
      receivedFrames: 1,
      protectedFrames: 0,
    });
  });

  it.each([
    ["a frame over 64 KiB", `:${"x".repeat(65_537)}\n\n`],
    [
      "a body over 1 MiB",
      Array.from({ length: 18 }, () => `:${"x".repeat(60_000)}\n\n`).join(""),
    ],
    [
      "more than 200 frames",
      Array.from({ length: 201 }, () =>
        eventFrame("room.snapshot_changed"),
      ).join(""),
    ],
  ])("bounds %s", async (_label, body) => {
    const h = makeHarness({ stream: sseResponse(body) });
    const result = await h.controller.probe(input());
    expect(result).toMatchObject({ outcome: "partial", reason: "body_limit" });
  });

  it("stops after the twentieth GET across probes", async () => {
    const h = makeHarness();
    for (let index = 0; index < 10; index += 1)
      expect((await h.controller.probe(input())).outcome).toBe("eof_observed");
    const denied = await h.controller.probe(input());
    expect(denied).toMatchObject({
      outcome: "denied",
      reason: "budget_exceeded",
    });
    expect(h.requests).toHaveLength(20);
  });

  it("closes a pending fetch, cancels a late body, and remains closed", async () => {
    let finishFetch!: (response: Response) => void;
    let requestSignal: AbortSignal | null | undefined;
    const pendingFetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        requestSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          finishFetch = resolve;
        });
      },
    ) as SseProbeDependencies["fetch"];
    const h = makeHarness({ fetch: pendingFetch });
    const pending = h.controller.probe(input());
    await vi.waitFor(() => expect(pendingFetch).toHaveBeenCalledOnce());
    h.controller.close();
    const result = await pending;
    expect(result).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(requestSignal?.aborted).toBe(true);

    const cancelLateBody = vi.fn();
    finishFetch(
      new Response(new ReadableStream<Uint8Array>({ cancel: cancelLateBody }), {
        status: 200,
      }),
    );
    await vi.waitFor(() => expect(cancelLateBody).toHaveBeenCalledOnce());
    expect(h.fakeFetch).toHaveBeenCalledOnce();
  });

  it("uses a partial local deadline for grant expiry and aborts on clock drift while held", async () => {
    vi.useFakeTimers();
    const clock = { wall: nowMs, monotonic: 10_000 };
    const held = () => sseResponse(new ReadableStream<Uint8Array>());
    const h = makeHarness({
      clock,
      grant: makeGrant({ expiresAtMs: nowMs + 1_000 }),
      stream: held,
    });
    const pending = h.controller.probe(input());
    await vi.waitFor(() => expect(h.requests).toHaveLength(2));
    h.advance(1_000);
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toMatchObject({
      outcome: "partial",
      reason: "observation_deadline",
    });

    const driftClock = { wall: nowMs, monotonic: 10_000 };
    const drift = makeHarness({
      clock: driftClock,
      stream: held,
    });
    const driftPending = drift.controller.probe(input());
    await vi.waitFor(() => expect(drift.requests).toHaveLength(2));
    driftClock.wall += 3_000;
    driftClock.monotonic += 500;
    await vi.advanceTimersByTimeAsync(25);
    expect(await driftPending).toMatchObject({
      outcome: "denied",
      reason: "clock_changed",
    });
    vi.useRealTimers();
  });

  it("applies the 15-second admission timeout to a pending identity fetch", async () => {
    vi.useFakeTimers();
    const clock = { wall: nowMs, monotonic: 10_000 };
    const pendingFetch = vi.fn(
      () => new Promise<Response>(() => undefined),
    ) as SseProbeDependencies["fetch"];
    const h = makeHarness({ clock, fetch: pendingFetch });
    const pending = h.controller.probe(input());
    await vi.waitFor(() => expect(pendingFetch).toHaveBeenCalledOnce());
    h.advance(15_000);
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toMatchObject({
      outcome: "partial",
      reason: "observation_deadline",
    });
    vi.useRealTimers();
  });
});
