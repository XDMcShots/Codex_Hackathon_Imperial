import { Buffer } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createNativeSseRun,
  createUnrecordedNativePage,
  type NativeProbePage,
} from "../../scripts/qualification/pb001a-native-sse-run";
import type {
  SseProbeDependencies,
  SseProbeGrant,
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
const cursor = "opaque-event-cursor-01";
let approvalSequence = 0;

type NativeOperation = "capture" | "snapshot" | "status";
type NativeEvaluationInput = Readonly<{
  operation?: NativeOperation;
  roomId?: string;
  caseId?: string;
}>;

function token() {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    sub: "user_test",
    sid: "sess_test",
    iss: issuer,
    azp: origin,
    exp: Math.floor((nowMs + 120_000) / 1_000),
  })}.synthetic-signature`;
}

function grant(overrides: Partial<SseProbeGrant> = {}): SseProbeGrant {
  return {
    approvalId: `native-approval-${++approvalSequence}`,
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

function resyncResponse() {
  const frame = [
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
  return new Response(frame, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function identityResponse() {
  return new Response(
    JSON.stringify({ data: { id: principalId, authProvider: "clerk" } }),
    {
      status: 200,
      headers: { "content-type": "application/json" },
    },
  );
}

function makeFakeBrowser(
  options: {
    token?: string;
    url?: string;
    closed?: boolean;
    video?: unknown;
    capture?: unknown;
    snapshot?: unknown;
    status?: unknown;
  } = {},
) {
  const capturedToken = options.token ?? token();
  const calls: NativeEvaluationInput[] = [];
  const replies: Record<NativeOperation, unknown> = {
    capture: { ok: true, token: capturedToken },
    snapshot: { ok: true, status: 200, roomId, caseId, cursor },
    status: { ok: true, status: 200, principalMatches: true },
  };
  if (options.capture !== undefined) replies.capture = options.capture;
  if (options.snapshot !== undefined) replies.snapshot = options.snapshot;
  if (options.status !== undefined) replies.status = options.status;
  let currentUrl = options.url ?? `${origin}/about`;
  let currentClosed = options.closed ?? false;

  const evaluate = vi.fn(
    async (_expression: unknown, input?: NativeEvaluationInput) => {
      const operation = input?.operation;
      if (operation) calls.push(input);
      return operation ? replies[operation] : undefined;
    },
  );
  const page = {
    evaluate: evaluate as unknown as NativeProbePage["evaluate"],
    url: () => currentUrl,
    isClosed: () => currentClosed,
    video: () => options.video ?? null,
  } as unknown as NativeProbePage;
  const order: string[] = [];
  const tracingStop = vi.fn(async () => {
    order.push("tracing.stop");
  });
  const newPage = vi.fn(async () => {
    order.push("newPage");
    return page;
  });
  const contextClose = vi.fn(async () => undefined);
  const context = {
    tracing: { stop: tracingStop },
    newPage,
    close: contextClose,
  };
  const newContext = vi.fn(async (_contextOptions: unknown) => {
    void _contextOptions; // Retain the spy argument type for option assertions.
    return context;
  });
  const browser = {
    newContext,
  } as unknown as Parameters<typeof createUnrecordedNativePage>[0];

  return {
    page: page as unknown as NativeProbePage,
    calls,
    evaluate,
    token: capturedToken,
    browser,
    order,
    tracingStop,
    newPage,
    contextClose,
    newContext,
    setUrl: (value: string) => {
      currentUrl = value;
    },
    setClosed: (value: boolean) => {
      currentClosed = value;
    },
  };
}

async function makePage(options: Parameters<typeof makeFakeBrowser>[0] = {}) {
  const fake = makeFakeBrowser(options);
  const native = await createUnrecordedNativePage(fake.browser, "synthetic");
  return { ...fake, page: native.page, close: native.close };
}

function makeHarness(
  options: {
    grant?: unknown;
    clock?: { wall: number; monotonic: number };
    binding?: Partial<{
      checkedAtMs: number;
      origin: string;
      sourceCommit: string;
      deploymentId: string;
    }>;
    fetch?: SseProbeDependencies["fetch"];
  } = {},
) {
  const suppliedGrant = options.grant ?? grant();
  const clock = options.clock ?? { wall: nowMs, monotonic: 10_000 };
  const binding = {
    checkedAtMs: nowMs,
    origin,
    sourceCommit,
    deploymentId,
    ...options.binding,
  };
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push({ url, init });
    if (options.fetch) return options.fetch(input, init);
    if (url === `${origin}/api/me`) return identityResponse();
    if (
      url.startsWith(`${origin}/api/rooms/${roomId}/events?`) ||
      url.startsWith(`${origin}/api/cases/${caseId}/events?`)
    )
      return resyncResponse();
    return new Response(null, { status: 404 });
  }) as unknown as SseProbeDependencies["fetch"];
  const dependencies: SseProbeDependencies = {
    grant: suppliedGrant,
    readBinding: () => binding,
    now: () => clock.wall,
    monotonicNow: () => clock.monotonic,
    fetch,
  };
  return {
    run: createNativeSseRun(dependencies),
    fetch,
    requests,
    binding,
    clock,
    grant: suppliedGrant,
  };
}

function makeHeldStreamHarness() {
  let eventController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let signalEventStarted!: () => void;
  const eventStarted = new Promise<void>((resolve) => {
    signalEventStarted = resolve;
  });
  const bodyCancelled = vi.fn();
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${origin}/api/me`) return identityResponse();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          eventController = controller;
          signalEventStarted();
        },
        cancel: bodyCancelled,
      }),
      {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      },
    );
  }) as unknown as SseProbeDependencies["fetch"];
  return {
    ...makeHarness({ fetch }),
    eventStarted,
    eventController: () => eventController,
    bodyCancelled,
  };
}

async function assertHeldStreamSurvivesPageTeardown(
  teardown: (page: Awaited<ReturnType<typeof makePage>>) => void,
) {
  vi.useFakeTimers();
  const h = makeHeldStreamHarness();
  const native = await makePage();
  let settled = false;
  const pending = h.run.probe(native.page, "room").then((result) => {
    settled = true;
    return result;
  });

  try {
    await h.eventStarted;
    expect(h.requests).toHaveLength(2);
    expect(h.run.counters()).toMatchObject({ activeProbes: 1 });
    teardown(native);
    await vi.advanceTimersByTimeAsync(25);
    expect(settled).toBe(false);
    expect(h.bodyCancelled).not.toHaveBeenCalled();

    const frame = await resyncResponse().text();
    h.eventController()?.enqueue(new TextEncoder().encode(frame));
    h.eventController()?.close();
    const result = await pending;
    expect(result).toMatchObject({
      outcome: "observed",
      reason: "remote_eof",
      probe: { outcome: "eof_observed", reason: "remote_eof" },
    });
    expect(h.bodyCancelled).not.toHaveBeenCalled();
  } finally {
    h.run.close();
    await pending.catch(() => undefined);
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("PB001A C2b native SSE run adapter", () => {
  it("starts tracing shutdown before page creation and explicitly disables inherited capture state", async () => {
    const fake = makeFakeBrowser();
    const native = await createUnrecordedNativePage(fake.browser, "synthetic");

    expect(native.page).toBe(fake.page);
    expect(fake.tracingStop).toHaveBeenCalledOnce();
    expect(fake.order).toEqual(["tracing.stop", "newPage"]);
    const contextOptions = fake.newContext.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(contextOptions).toMatchObject({
      acceptDownloads: false,
      serviceWorkers: "block",
    });
    for (const key of [
      "recordHar",
      "recordVideo",
      "storageState",
      "logger",
      "extraHTTPHeaders",
      "httpCredentials",
    ]) {
      expect(Object.prototype.hasOwnProperty.call(contextOptions, key)).toBe(
        true,
      );
      expect(contextOptions[key]).toBeUndefined();
    }
    await native.close();
    expect(fake.contextClose).toHaveBeenCalledOnce();
  });

  it("rejects a video-enabled factory page and closes its new context", async () => {
    const fake = makeFakeBrowser({ video: { path: "synthetic-video.webm" } });

    await expect(
      createUnrecordedNativePage(fake.browser, "synthetic"),
    ).rejects.toThrow();
    expect(fake.tracingStop).toHaveBeenCalledOnce();
    expect(fake.newPage).toHaveBeenCalledOnce();
    expect(fake.contextClose).toHaveBeenCalledOnce();
  });

  it("denies a structurally identical but unregistered page before SDK or API work", async () => {
    const h = makeHarness();
    const registered = await makePage();
    const unregistered = { ...registered.page } as NativeProbePage;
    const result = await h.run.probe(unregistered, "room");

    expect(result).toMatchObject({
      outcome: "denied",
      reason: "native_page_invalid",
    });
    expect(registered.evaluate).not.toHaveBeenCalled();
    expect(h.requests).toHaveLength(0);
  });

  it("keeps an already-held bearer stream alive after the native Page closes", async () => {
    await assertHeldStreamSurvivesPageTeardown((page) => page.setClosed(true));
  });

  it("keeps an already-held bearer stream alive after the native Page navigates away", async () => {
    await assertHeldStreamSurvivesPageTeardown((page) =>
      page.setUrl(`${origin}/signed-out`),
    );
  });

  it("captures the native token and bound Room cursor, then returns only the safe probe result", async () => {
    const h = makeHarness();
    const native = await makePage();
    const result = await h.run.probe(native.page, "room");

    expect(result).toMatchObject({
      outcome: "observed",
      reason: "remote_eof",
      status: 200,
      probe: {
        outcome: "eof_observed",
        reason: "remote_eof",
        route: "room",
        identityStatus: 200,
        status: 200,
        receivedFrames: 1,
        protectedFrames: 0,
        resyncReason: "authority_changed",
      },
    });
    expect(native.calls.map(({ operation }) => operation)).toEqual([
      "capture",
      "snapshot",
    ]);
    expect(h.requests.map(({ url }) => url)).toEqual([
      `${origin}/api/me`,
      `${origin}/api/rooms/${roomId}/events?cursor=${cursor}`,
    ]);
    expect(JSON.stringify(result)).not.toContain(native.token);
    expect(result).not.toHaveProperty("token");
    expect(h.run.counters()).toMatchObject({
      chargedRequests: 3,
      captures: 1,
      activeProbes: 0,
      closed: false,
    });
  });

  it("reports native-cookie status as a safe identity classification only", async () => {
    const scenarios = [
      {
        reply: {
          ok: true,
          status: 200,
          principalMatches: true,
          body: "private response body must not escape",
        },
        reason: "identity_observed",
        bodyMarker: "private response body",
      },
      {
        reply: {
          ok: true,
          status: 401,
          principalMatches: false,
          body: "private error response must not escape",
        },
        reason: "unauthenticated_observed",
        bodyMarker: "private error response",
      },
    ] as const;

    for (const scenario of scenarios) {
      const h = makeHarness();
      const native = await makePage({ status: scenario.reply });
      const result = await h.run.status(native.page);

      expect(result).toMatchObject({
        outcome: "observed",
        reason: scenario.reason,
        status: scenario.reply.status,
        probe: null,
      });
      expect(native.calls.map(({ operation }) => operation)).toEqual([
        "status",
      ]);
      expect(h.requests).toHaveLength(0);
      expect(JSON.stringify(result)).not.toContain(scenario.bodyMarker);
      expect(JSON.stringify(result)).not.toContain(native.token);
      expect(h.run.counters()).toMatchObject({ chargedRequests: 1 });
    }
  });

  it("denies malformed grants and stale source bindings before native evaluation", async () => {
    const scenarios = [
      {
        options: { grant: grant({ maxRequests: 21 }) },
        reason: "grant_invalid",
      },
      {
        options: { binding: { checkedAtMs: nowMs - 60_001 } },
        reason: "binding_invalid",
      },
    ] as const;

    for (const scenario of scenarios) {
      const h = makeHarness(scenario.options);
      const native = await makePage();
      const result = await h.run.probe(native.page, "room");
      expect(result).toMatchObject({
        outcome: "denied",
        reason: scenario.reason,
      });
      expect(native.calls).toHaveLength(0);
      expect(h.requests).toHaveLength(0);
    }
  });

  it("denies a closed page, wrong origin, or non-about path before evaluation", async () => {
    const scenarios = [
      { closed: true },
      { url: "https://other.example.test/about" },
      { url: `${origin}/app` },
    ];

    for (const pageOptions of scenarios) {
      const h = makeHarness();
      const native = await makePage(pageOptions);
      const result = await h.run.probe(native.page, "room");
      expect(result).toMatchObject({
        outcome: "denied",
        reason: "native_page_invalid",
      });
      expect(native.calls).toHaveLength(0);
      expect(h.requests).toHaveLength(0);
    }
  });

  it("sticky-stops on native identity failure without exposing the captured token", async () => {
    const h = makeHarness();
    const native = await makePage({
      capture: { ok: false, reason: "native_identity_invalid", token: token() },
    });
    const result = await h.run.probe(native.page, "room");

    expect(result).toMatchObject({
      outcome: "denied",
      reason: "native_identity_invalid",
      status: null,
      probe: null,
    });
    expect(h.run.counters()).toMatchObject({ closed: true });
    expect(JSON.stringify(result)).not.toContain("synthetic-signature");
    expect(h.requests).toHaveLength(0);
    const callsBefore = native.calls.length;
    const later = await h.run.status(native.page);
    expect(later).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(native.calls).toHaveLength(callsBefore);
  });

  it("closes a pending SDK capture and ignores its late token without making a GET", async () => {
    let resolveCapture!: (value: unknown) => void;
    const pendingCapture = new Promise<unknown>((resolve) => {
      resolveCapture = resolve;
    });
    const h = makeHarness();
    const native = await makePage({ capture: pendingCapture });
    const pending = h.run.probe(native.page, "room");

    await vi.waitFor(() =>
      expect(native.calls.map(({ operation }) => operation)).toEqual([
        "capture",
      ]),
    );
    h.run.close();
    const result = await pending;
    expect(result).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
      status: null,
      probe: null,
    });
    resolveCapture({ ok: true, token: native.token });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.requests).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain(native.token);
    expect(h.run.counters()).toMatchObject({
      chargedRequests: 0,
      captures: 1,
      activeProbes: 0,
      closed: true,
    });
  });

  it.each(
    (["native-first", "core-first"] as const).flatMap((watchdogOrder) =>
      (["binding", "clock", "grant-expiry"] as const).map((change) => ({
        watchdogOrder,
        change,
      })),
    ),
  )(
    "stops the shared run when $change changes during a held stream ($watchdogOrder)",
    async ({ change, watchdogOrder }) => {
      vi.useFakeTimers();
      const clock = { wall: nowMs, monotonic: 10_000 };
      const approvedGrant = grant();
      const signals: AbortSignal[] = [];
      const heldFetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = input instanceof Request ? input.url : String(input);
          if (init?.signal) signals.push(init.signal);
          if (url === `${origin}/api/me`) return identityResponse();
          return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        },
      ) as unknown as SseProbeDependencies["fetch"];
      const h = makeHarness({
        grant: approvedGrant,
        clock,
        fetch: heldFetch,
      });
      const native = await makePage();
      // Offset the core watchdog from the native guard by 5ms. Real event-loop
      // scheduling can let either watchdog observe the changed grant first.
      native.evaluate.mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ ok: true, token: native.token }), 5),
          ),
      );
      const pending = h.run.probe(native.page, "room");
      await vi.advanceTimersByTimeAsync(
        watchdogOrder === "native-first" ? 5 : 26,
      );

      expect(h.requests).toHaveLength(2);
      expect(h.run.counters()).toMatchObject({ activeProbes: 1 });
      if (change === "binding") {
        h.binding.sourceCommit = "b".repeat(40);
      } else if (change === "clock") {
        clock.wall += 3_000;
        clock.monotonic += 500;
      } else {
        const elapsed = approvedGrant.expiresAtMs - clock.wall;
        clock.wall += elapsed;
        clock.monotonic += elapsed;
      }

      const expectedReason =
        change === "binding"
          ? "binding_invalid"
          : change === "clock"
            ? "clock_changed"
            : "grant_inactive";
      await vi.advanceTimersByTimeAsync(
        watchdogOrder === "native-first" ? 20 : 4,
      );
      const result = await pending;
      if (change === "grant-expiry" && watchdogOrder === "core-first") {
        // The core's bounded observation deadline also ends at grant expiry.
        // This is partial local evidence, never proof of remote authority/EOF.
        expect(result).toMatchObject({
          outcome: "partial",
          reason: "observation_deadline",
          probe: { outcome: "partial", reason: "observation_deadline" },
        });
      } else {
        expect(result).toMatchObject({
          outcome: "denied",
          reason: expectedReason,
        });
      }
      expect(h.requests).toHaveLength(2);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect(h.run.counters()).toMatchObject({ activeProbes: 0, closed: true });
      const later = await h.run.status(native.page);
      expect(later).toMatchObject({
        outcome: "denied",
        reason: "operator_closed",
      });
      expect(h.requests).toHaveLength(2);
    },
  );

  it("sanitizes a token-bearing native helper exception and stops the run", async () => {
    let rejectCapture!: (error: Error) => void;
    const leakedToken = token();
    const failedCapture = new Promise<unknown>((_resolve, reject) => {
      rejectCapture = reject;
    });
    const h = makeHarness();
    const native = await makePage({ capture: failedCapture });
    const pending = h.run.probe(native.page, "room");

    await vi.waitFor(() =>
      expect(native.calls.map(({ operation }) => operation)).toEqual([
        "capture",
      ]),
    );
    rejectCapture(new Error(`native helper failed: ${leakedToken}`));
    const result = await pending;

    expect(result).toMatchObject({
      outcome: "partial",
      reason: "native_transport_failed",
      status: null,
      probe: null,
    });
    expect(JSON.stringify(result)).not.toContain(leakedToken);
    expect(h.requests).toHaveLength(0);
    expect(h.run.counters()).toMatchObject({ closed: true, activeProbes: 0 });
  });

  it("stops when native status cannot bind the observed principal", async () => {
    const h = makeHarness();
    const native = await makePage({
      status: { ok: false, reason: "native_identity_invalid" },
    });
    const result = await h.run.status(native.page);

    expect(result).toMatchObject({
      outcome: "denied",
      reason: "native_identity_invalid",
      status: null,
      probe: null,
    });
    expect(h.run.counters()).toMatchObject({
      chargedRequests: 1,
      closed: true,
    });
    expect(h.requests).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain("principalId");
  });

  it("preflights the captured token before snapshot and rejects a mismatched Room cursor", async () => {
    const invalidSnapshots = [
      {
        ok: true,
        status: 200,
        roomId: "66666666-6666-4666-8666-666666666666",
        caseId,
        cursor,
      },
      {
        ok: true,
        status: 200,
        roomId,
        caseId: "77777777-7777-4777-8777-777777777777",
        cursor,
      },
      { ok: true, status: 200, roomId, caseId, cursor: "short" },
    ];
    const scenarios = [
      {
        options: { capture: { ok: true, token: "not-a-jwt" } },
        reason: "token_hint_invalid",
        operations: ["capture"],
      },
      ...invalidSnapshots.map((snapshot) => ({
        options: { snapshot },
        reason: "native_response_invalid",
        operations: ["capture", "snapshot"],
      })),
    ] as const;

    for (const scenario of scenarios) {
      const h = makeHarness();
      const native = await makePage(scenario.options);
      const result = await h.run.probe(native.page, "room");
      expect(result).toMatchObject({
        outcome: "denied",
        reason: scenario.reason,
      });
      expect(native.calls.map(({ operation }) => operation)).toEqual([
        ...scenario.operations,
      ]);
      expect(h.requests).toHaveLength(0);
    }
  });

  it("consumes an approvalId once per process and rejects a duplicate handle", async () => {
    const approvedGrant = grant({ maxRequests: 3 });
    const first = makeHarness({ grant: approvedGrant });
    const firstPage = await makePage();
    expect(await first.run.probe(firstPage.page, "room")).toMatchObject({
      outcome: "observed",
      reason: "remote_eof",
    });
    expect(first.run.counters()).toMatchObject({ chargedRequests: 3 });

    const duplicate = makeHarness({ grant: approvedGrant });
    const duplicatePage = await makePage();
    const result = await duplicate.run.status(duplicatePage.page);

    expect(result).toMatchObject({
      outcome: "denied",
      reason: "duplicate_grant",
    });
    expect(duplicatePage.calls).toHaveLength(0);
    expect(duplicate.requests).toHaveLength(0);
    expect(duplicate.run.counters()).toMatchObject({ chargedRequests: 0 });
    expect(first.run.counters()).toMatchObject({ chargedRequests: 3 });
    expect(first.requests).toHaveLength(2);
    first.run.close();
  });

  it("shares the 20-GET budget across snapshots, status reads, and core requests", async () => {
    const h = makeHarness();
    const native = await makePage();

    for (let index = 0; index < 6; index += 1) {
      expect(await h.run.probe(native.page, "room")).toMatchObject({
        outcome: "observed",
        reason: "remote_eof",
      });
    }
    expect(h.run.counters()).toMatchObject({ chargedRequests: 18 });
    expect(await h.run.status(native.page)).toMatchObject({
      outcome: "observed",
      reason: "identity_observed",
    });
    expect(await h.run.status(native.page)).toMatchObject({
      outcome: "observed",
      reason: "identity_observed",
    });
    expect(h.run.counters()).toMatchObject({ chargedRequests: 20 });

    const nativeCallsBefore = native.calls.length;
    const requestsBefore = h.requests.length;
    const denied = await h.run.probe(native.page, "room");
    expect(denied).toMatchObject({
      outcome: "denied",
      reason: "budget_exceeded",
    });
    expect(native.calls).toHaveLength(nativeCallsBefore);
    expect(h.requests).toHaveLength(requestsBefore);
    expect(h.run.counters()).toMatchObject({
      chargedRequests: 20,
      closed: true,
    });
  });

  it("does not overspend when concurrent probes begin with three GETs remaining", async () => {
    const h = makeHarness();
    const native = await makePage();
    for (let index = 0; index < 5; index += 1)
      expect(await h.run.probe(native.page, "room")).toMatchObject({
        outcome: "observed",
        reason: "remote_eof",
      });
    await h.run.status(native.page);
    await h.run.status(native.page);
    expect(h.run.counters()).toMatchObject({ chargedRequests: 17 });

    const callsBefore = native.calls.length;
    const first = h.run
      .probe(native.page, "room")
      .catch((error: unknown) => error);
    const second = h.run
      .probe(native.page, "case")
      .catch((error: unknown) => error);
    await Promise.all([first, second]);

    expect(native.calls.length - callsBefore).toBe(4);
    expect(h.run.counters().chargedRequests).toBeLessThanOrEqual(20);
    expect(h.run.counters()).toMatchObject({
      chargedRequests: 20,
      closed: true,
    });
    const callsAfterStop = native.calls.length;
    const requestsAfterStop = h.requests.length;
    expect(await h.run.status(native.page)).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(native.calls).toHaveLength(callsAfterStop);
    expect(h.requests).toHaveLength(requestsAfterStop);
  });

  it("holds two grant-wide probe slots through stream termination and denies a third before capture", async () => {
    const signals: AbortSignal[] = [];
    const heldFetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        const url = _input instanceof Request ? _input.url : String(_input);
        if (url === `${origin}/api/me`) return identityResponse();
        return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      },
    ) as unknown as SseProbeDependencies["fetch"];
    const h = makeHarness({ fetch: heldFetch });
    const native = await makePage();
    const first = h.run
      .probe(native.page, "room")
      .catch((error: unknown) => error);
    const second = h.run
      .probe(native.page, "case")
      .catch((error: unknown) => error);

    await vi.waitFor(() => expect(h.requests).toHaveLength(4));
    expect(h.run.counters()).toMatchObject({ activeProbes: 2 });
    const nativeCallsBeforeThird = native.calls.length;
    const third = await h.run.probe(native.page, "room");
    expect(third).toMatchObject({
      outcome: "denied",
      reason: "capacity_exceeded",
    });
    expect(native.calls).toHaveLength(nativeCallsBeforeThird);
    expect(h.requests).toHaveLength(4);

    h.run.close();
    const results = await Promise.all([first, second]);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          outcome: "denied",
          reason: "operator_closed",
        }),
        expect.objectContaining({
          outcome: "denied",
          reason: "operator_closed",
        }),
      ]),
    );
    expect(signals.length).toBeGreaterThanOrEqual(4);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(h.run.counters()).toMatchObject({ activeProbes: 0, closed: true });
  });

  it("preserves the failing probe reason and closes its other held probe", async () => {
    const streams = new Map<
      "room" | "case",
      ReadableStreamDefaultController<Uint8Array>
    >();
    const heldFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === `${origin}/api/me`) return identityResponse();
      const route = url.includes(`/rooms/${roomId}/events`) ? "room" : "case";
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streams.set(route, controller);
          },
        }),
        {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        },
      );
    }) as unknown as SseProbeDependencies["fetch"];
    const h = makeHarness({ fetch: heldFetch });
    const native = await makePage();
    const first = h.run
      .probe(native.page, "room")
      .catch((error: unknown) => error);
    const second = h.run
      .probe(native.page, "case")
      .catch((error: unknown) => error);

    await vi.waitFor(() => expect(streams.size).toBe(2));
    expect(h.requests).toHaveLength(4);
    streams.get("room")?.error(new Error("synthetic stream failure"));
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult).toMatchObject({
      outcome: "partial",
      reason: "transport_failed",
    });
    expect(secondResult).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(h.run.counters()).toMatchObject({ activeProbes: 0, closed: true });
    const callsAfterStop = native.calls.length;
    const requestsAfterStop = h.requests.length;
    expect(await h.run.probe(native.page, "room")).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(native.calls).toHaveLength(callsAfterStop);
    expect(h.requests).toHaveLength(requestsAfterStop);
  });

  it("remains closed after explicit close and performs no later native or API work", async () => {
    const h = makeHarness();
    const native = await makePage();
    h.run.close();

    const result = await h.run.probe(native.page, "room");
    expect(result).toMatchObject({
      outcome: "denied",
      reason: "operator_closed",
    });
    expect(native.calls).toHaveLength(0);
    expect(h.requests).toHaveLength(0);
    expect(h.run.counters()).toMatchObject({
      chargedRequests: 0,
      closed: true,
    });
  });

  it.each(["DEBUG", "PWDEBUG"] as const)(
    "denies native work when %s enables browser debugging",
    async (variable) => {
      const h = makeHarness();
      const native = await makePage();
      vi.stubEnv(variable, "1");
      const result = await h.run.probe(native.page, "room");

      expect(result).toMatchObject({
        outcome: "denied",
        reason: "debug_enabled",
      });
      expect(native.calls).toHaveLength(0);
      expect(h.requests).toHaveLength(0);
    },
  );
});
