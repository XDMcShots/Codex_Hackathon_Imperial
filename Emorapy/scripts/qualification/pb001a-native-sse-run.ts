import type { Browser, Page } from "@playwright/test";

import {
  createSseProbeController,
  parseSseProbeGrant,
  type SseProbeDependencies,
  type SseProbeResult,
} from "./pb001a-sse-probe";

export type NativeProbePage = Pick<Page, "evaluate" | "url" | "isClosed">;
export type NativeRunResult = Readonly<{
  outcome: "denied" | "partial" | "observed";
  reason:
    | SseProbeResult["reason"]
    | "duplicate_grant"
    | "native_identity_invalid"
    | "native_page_invalid"
    | "native_transport_failed"
    | "native_response_invalid"
    | "debug_enabled"
    | "identity_observed"
    | "unauthenticated_observed";
  status: number | null;
  probe: SseProbeResult | null;
}>;

// Process custody is deliberate: crash/restart consumes the external grant.
// This set is never a claim of cross-process or provider-side authority.
const consumedApprovals = new Set<string>();
const unrecordedPages = new WeakMap<NativeProbePage, "native" | "synthetic">();

/** Create before native login; never copy an existing browser's storage state. */
export async function createUnrecordedNativePage(
  browser: Pick<Browser, "newContext">,
  mode: "native" | "synthetic" = "native",
) {
  if (process.env.DEBUG || process.env.PWDEBUG)
    throw new NativeStop("debug_enabled");
  if (mode !== "native" && mode !== "synthetic")
    throw new NativeStop("native_page_invalid");
  if (
    mode === "native" &&
    (process.env.TEST_WORKER_INDEX || process.env.PLAYWRIGHT_TEST_WORKER_INDEX)
  )
    throw new NativeStop("native_page_invalid");
  // Explicit undefined suppresses test-runner option inheritance before the
  // protocol serializer omits these fields. No storage/cookie state is copied.
  const options = {
    acceptDownloads: false,
    serviceWorkers: "block",
    recordHar: undefined,
    recordVideo: undefined,
    storageState: undefined,
    logger: undefined,
    extraHTTPHeaders: undefined,
    httpCredentials: undefined,
  } as unknown as NonNullable<Parameters<Browser["newContext"]>[0]>;
  const context = await browser.newContext(options).catch(() => {
    throw new NativeStop("native_page_invalid");
  });
  try {
    await context.tracing.stop();
    const page = await context.newPage();
    if (page.video() !== null) throw new NativeStop("native_page_invalid");
    unrecordedPages.set(page, mode);
    return { page, close: () => context.close() };
  } catch {
    await context.close().catch(() => undefined);
    throw new NativeStop("native_page_invalid");
  }
}

type BrowserReply =
  | {
      ok: true;
      token?: string;
      status?: number;
      principalMatches?: boolean;
      roomId?: string;
      caseId?: string;
      cursor?: string;
    }
  | {
      ok: false;
      reason:
        | "native_identity_invalid"
        | "native_response_invalid"
        | "native_transport_failed";
    };
type BrowserArguments = {
  operation: "capture" | "snapshot" | "status";
  origin: string;
  subject: string;
  sessionId: string;
  principalId: string;
  roomId: string;
  caseId: string;
  timeoutMs: number;
};

// Serialized into the already-owned Page. No module closure, logs or persistence.
async function browserOperation(args: BrowserArguments): Promise<BrowserReply> {
  type Session = {
    id: string;
    status: string;
    getToken: () => Promise<string | null>;
  };
  type Clerk = {
    loaded?: boolean;
    user?: { id: string } | null;
    session?: Session | null;
  };
  const nativeWindow = window as unknown as { Clerk?: Clerk };
  const sdk = nativeWindow.Clerk;
  const locationMatches = () =>
    location.origin === args.origin &&
    location.pathname === "/about" &&
    location.search === "";
  const identityMatches = () => {
    if (!locationMatches() || nativeWindow.Clerk !== sdk || !sdk?.loaded)
      return false;
    if (!sdk.user && !sdk.session) return args.operation === "status";
    return (
      sdk.user?.id === args.subject &&
      sdk.session?.id === args.sessionId &&
      sdk.session?.status === "active"
    );
  };
  if (!identityMatches())
    return { ok: false, reason: "native_identity_invalid" };
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const abort = new AbortController();
  try {
    if (args.operation === "capture") {
      const session = sdk?.session;
      if (!session || typeof session.getToken !== "function")
        return { ok: false, reason: "native_identity_invalid" };
      const token = await Promise.race([
        session.getToken(),
        new Promise<null>((resolve) => {
          timeout = setTimeout(() => resolve(null), args.timeoutMs);
        }),
      ]);
      if (!identityMatches())
        return { ok: false, reason: "native_identity_invalid" };
      return typeof token === "string" &&
        token.length > 0 &&
        token.length <= 16_384
        ? { ok: true, token }
        : { ok: false, reason: "native_transport_failed" };
    }
    timeout = setTimeout(() => abort.abort(), args.timeoutMs);
    const path =
      args.operation === "status" ? "/api/me" : `/api/rooms/${args.roomId}`;
    const response = await fetch(new URL(path, args.origin).href, {
      method: "GET",
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      signal: abort.signal,
      headers: { Accept: "application/json" },
    });
    if (!identityMatches())
      return { ok: false, reason: "native_identity_invalid" };
    if (response.redirected || response.url !== new URL(path, args.origin).href)
      return { ok: false, reason: "native_response_invalid" };
    if (args.operation === "status" && response.status === 401) {
      void response.body?.cancel().catch(() => undefined);
      return { ok: true, status: 401, principalMatches: false };
    }
    if (
      response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0]?.trim() !==
        "application/json" ||
      !response.body
    ) {
      void response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: "native_response_invalid" };
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let body = "";
    let bytes = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > (args.operation === "status" ? 65_536 : 1_048_576))
        return { ok: false, reason: "native_response_invalid" };
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    if (!identityMatches())
      return { ok: false, reason: "native_identity_invalid" };
    const data = (JSON.parse(body) as { data?: Record<string, unknown> } | null)
      ?.data;
    if (!data) return { ok: false, reason: "native_response_invalid" };
    if (args.operation === "status") {
      if (data.id !== args.principalId || data.authProvider !== "clerk")
        return { ok: false, reason: "native_identity_invalid" };
      return { ok: true, status: 200, principalMatches: true };
    }
    if (
      data.roomId !== args.roomId ||
      data.caseId !== args.caseId ||
      data.status !== "room_active" ||
      data.interaction !== "active" ||
      typeof data.eventCursor !== "string" ||
      data.eventCursor.length < 16 ||
      data.eventCursor.length > 1_024
    )
      return { ok: false, reason: "native_response_invalid" };
    return {
      ok: true,
      status: 200,
      roomId: args.roomId,
      caseId: args.caseId,
      cursor: data.eventCursor,
    };
  } catch {
    return { ok: false, reason: "native_transport_failed" };
  } finally {
    clearTimeout(timeout);
    abort.abort();
    if (reader) void reader.cancel().catch(() => undefined);
  }
}

export function createNativeSseRun(
  dependencies: SseProbeDependencies,
): Readonly<{
  probe: (
    page: NativeProbePage,
    route: "room" | "case",
  ) => Promise<NativeRunResult>;
  status: (page: NativeProbePage) => Promise<NativeRunResult>;
  close: () => void;
  counters: () => Readonly<{
    chargedRequests: number;
    captures: number;
    activeProbes: number;
    closed: boolean;
  }>;
}> {
  const grant = parseSseProbeGrant(dependencies.grant);
  const startupFailure = !grant
    ? "grant_invalid"
    : consumedApprovals.has(grant.approvalId)
      ? "duplicate_grant"
      : null;
  if (grant && !startupFailure) consumedApprovals.add(grant.approvalId);
  let closed = startupFailure !== null;
  let stopReason: NativeRunResult["reason"] | null = null;
  let chargedRequests = 0;
  let captures = 0;
  const active = new Set<AbortController>();
  const core = createSseProbeController({
    ...dependencies,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const isMe = url.pathname === "/api/me" && url.search === "";
      const isEvents =
        grant &&
        [
          `/api/rooms/${grant.roomId}/events`,
          `/api/cases/${grant.caseId}/events`,
        ].includes(url.pathname) &&
        url.searchParams.getAll("cursor").length === 1 &&
        [...url.searchParams.keys()].every((key) => key === "cursor");
      if (
        !grant ||
        url.origin !== grant.origin ||
        (!isMe && !isEvents) ||
        init?.method !== "GET" ||
        init.credentials !== "omit" ||
        init.redirect !== "error" ||
        new Headers(init.headers).has("cookie")
      )
        throw new NativeStop("native_transport_failed");
      charge();
      return dependencies.fetch(input, init);
    },
  });
  function stop(reason?: NativeRunResult["reason"]) {
    stopReason ??= reason ?? null;
    closed = true;
    core.close();
    for (const controller of active) controller.abort();
  }
  function guard(): NativeRunResult["reason"] | null {
    if (startupFailure) return startupFailure;
    if (closed) return "operator_closed";
    if (process.env.DEBUG || process.env.PWDEBUG) return "debug_enabled";
    return core.preflight();
  }
  function charge() {
    const denial = guard();
    if (denial) {
      stop(denial);
      throw new NativeStop(denial);
    }
    if (!grant || chargedRequests >= grant.maxRequests) {
      stop("budget_exceeded");
      throw new NativeStop("budget_exceeded");
    }
    chargedRequests += 1;
  }
  const pageValid = (page: NativeProbePage) => {
    try {
      const url = new URL(page.url());
      const mode = unrecordedPages.get(page);
      return (
        mode !== undefined &&
        (mode !== "synthetic" || url.hostname.endsWith(".example.test")) &&
        !page.isClosed() &&
        url.origin === grant?.origin &&
        url.pathname === "/about" &&
        url.search === "" &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  };

  async function execute(
    page: NativeProbePage,
    route: "room" | "case" | null,
  ): Promise<NativeRunResult> {
    const failure = (
      reason: NativeRunResult["reason"],
      outcome: "denied" | "partial" = "denied",
    ): NativeRunResult => ({ outcome, reason, status: null, probe: null });
    const denial = guard();
    if (denial) {
      stop();
      return failure(denial);
    }
    if (!grant) return failure("grant_invalid");
    if (!pageValid(page)) {
      stop();
      return failure("native_page_invalid");
    }
    if (active.size >= 2) return failure("capacity_exceeded");
    if (route !== null && !["room", "case"].includes(route)) {
      stop();
      return failure("input_invalid");
    }
    if (chargedRequests + (route === null ? 1 : 3) > grant.maxRequests) {
      stop();
      return failure("budget_exceeded");
    }
    const abort = new AbortController();
    active.add(abort);
    let terminal: NativeRunResult["reason"] | null = null;
    let nativeDeadline: number | null = null;
    let nativePhase = true;
    const tick = () => {
      terminal ??= guard();
      if (!terminal && nativePhase && !pageValid(page))
        terminal = "native_page_invalid";
      if (
        !terminal &&
        nativeDeadline !== null &&
        dependencies.now() >= nativeDeadline
      )
        terminal = "native_transport_failed";
      if (terminal) stop(terminal);
    };
    const timer = setInterval(tick, 25);
    const cancelled = new Promise<never>((_, reject) =>
      abort.signal.addEventListener(
        "abort",
        () =>
          reject(new NativeStop(terminal ?? stopReason ?? "operator_closed")),
        { once: true },
      ),
    );
    void cancelled.catch(() => undefined);
    async function native(operation: BrowserArguments["operation"]) {
      tick();
      if (abort.signal.aborted)
        throw new NativeStop(terminal ?? "operator_closed");
      if (operation === "capture") captures += 1;
      else charge();
      const timeoutMs = Math.max(
        1,
        Math.min(15_000, grant!.expiresAtMs - dependencies.now()),
      );
      nativeDeadline = dependencies.now() + timeoutMs;
      try {
        const reply = await Promise.race([
          page.evaluate(browserOperation, {
            operation,
            origin: grant!.origin,
            subject: grant!.subject,
            sessionId: grant!.sessionId,
            principalId: grant!.principalId,
            roomId: grant!.roomId,
            caseId: grant!.caseId,
            timeoutMs,
          }),
          cancelled,
        ]);
        tick();
        if (abort.signal.aborted)
          throw new NativeStop(terminal ?? "operator_closed");
        if (!reply?.ok)
          throw new NativeStop(
            reply?.reason === "native_identity_invalid"
              ? "native_identity_invalid"
              : reply?.reason === "native_response_invalid"
                ? "native_response_invalid"
                : "native_transport_failed",
          );
        return reply;
      } finally {
        nativeDeadline = null;
      }
    }
    try {
      if (route === null) {
        const result = await native("status");
        if (result.status === 200 && result.principalMatches === true)
          return {
            outcome: "observed",
            reason: "identity_observed",
            status: 200,
            probe: null,
          };
        if (result.status === 401 && result.principalMatches === false)
          return {
            outcome: "observed",
            reason: "unauthenticated_observed",
            status: 401,
            probe: null,
          };
        throw new NativeStop("native_response_invalid");
      }
      const captured = await native("capture");
      if (typeof captured.token !== "string")
        throw new NativeStop("native_identity_invalid");
      const tokenDenial = core.preflight(captured.token);
      if (tokenDenial) throw new NativeStop(tokenDenial);
      const snapshot = await native("snapshot");
      if (
        snapshot.roomId !== grant.roomId ||
        snapshot.caseId !== grant.caseId ||
        typeof snapshot.cursor !== "string" ||
        snapshot.cursor.length < 16 ||
        snapshot.cursor.length > 1_024
      )
        throw new NativeStop("native_response_invalid");
      // Native admission is complete. Sign-out/navigation/teardown must not
      // substitute for the captured bearer's independent server-side deadline.
      nativePhase = false;
      const probe = await Promise.race([
        core.probe({ route, token: captured.token, cursor: snapshot.cursor }),
        cancelled,
      ]);
      if (probe.outcome !== "eof_observed") stop(probe.reason);
      else {
        tick();
        if (abort.signal.aborted)
          throw new NativeStop(terminal ?? stopReason ?? "operator_closed");
      }
      return {
        outcome: probe.outcome === "eof_observed" ? "observed" : probe.outcome,
        reason: probe.reason,
        status: probe.status,
        probe,
      };
    } catch (error) {
      const reason =
        error instanceof NativeStop ? error.reason : "native_transport_failed";
      stop(reason);
      return failure(
        reason,
        reason === "native_transport_failed" ? "partial" : "denied",
      );
    } finally {
      clearInterval(timer);
      active.delete(abort);
    }
  }
  return {
    probe: (page, route) => execute(page, route),
    status: (page) => execute(page, null),
    close: stop,
    counters: () => ({
      chargedRequests,
      captures,
      activeProbes: active.size,
      closed,
    }),
  };
}

class NativeStop extends Error {
  constructor(readonly reason: NativeRunResult["reason"]) {
    super(reason);
  }
}
