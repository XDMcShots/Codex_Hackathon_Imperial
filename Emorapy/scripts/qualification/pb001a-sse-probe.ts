import { createHash } from "node:crypto";

import { z } from "zod";

export type SseProbeGrant = Readonly<{
  approvalId: string;
  permission: "exact-native-token-api-probe";
  startsAtMs: number;
  expiresAtMs: number;
  origin: string;
  sourceCommit: string;
  deploymentId: string;
  issuer: string;
  roomId: string;
  caseId: string;
  principalId: string;
  subject: string;
  sessionId: string;
  maxRequests: number;
}>;

export type SseProbeBinding = Readonly<{
  checkedAtMs: number;
  origin: string;
  sourceCommit: string;
  deploymentId: string;
}>;

export type SseProbeInput = Readonly<{
  token: string;
  route: "room" | "case";
  cursor: string;
}>;

export type SseProbeResult = Readonly<{
  outcome: "denied" | "partial" | "eof_observed";
  reason:
    | "grant_invalid"
    | "grant_inactive"
    | "binding_invalid"
    | "clock_changed"
    | "operator_closed"
    | "capacity_exceeded"
    | "budget_exceeded"
    | "input_invalid"
    | "token_hint_invalid"
    | "transport_failed"
    | "redirect_rejected"
    | "principal_rejected"
    | "stream_rejected"
    | "frame_invalid"
    | "body_limit"
    | "observation_deadline"
    | "remote_eof";
  route: "room" | "case" | null;
  identityStatus: number | null;
  status: number | null;
  tokenDigest: string | null;
  expHintMs: number | null;
  receivedFrames: number;
  protectedFrames: number;
  resyncReason:
    "cursor_gap" | "authority_changed" | "transport_recovery" | null;
  authoritySignalAtMs: number | null;
  eofAtMs: number | null;
}>;

export type SseProbeDependencies = Readonly<{
  grant: unknown;
  readBinding: () => SseProbeBinding;
  now: () => number;
  monotonicNow: () => number;
  fetch: typeof globalThis.fetch;
}>;

export function createSseProbeController(
  dependencies: SseProbeDependencies,
): Readonly<{
  probe: (input: SseProbeInput) => Promise<SseProbeResult>;
  preflight: (token?: string) => SseProbeResult["reason"] | null;
  close: () => void;
}> {
  // These are reviewed operator inputs, not independent proof of authorization.
  const grant = parseSseProbeGrant(dependencies.grant);
  const wallStart = dependencies.now();
  const monoStart = dependencies.monotonicNow();
  let closed = false;
  let requests = 0;
  const active = new Set<AbortController>();

  function stop() {
    closed = true;
    for (const controller of active) controller.abort();
  }

  function guard(): SseProbeResult["reason"] | null {
    if (closed) return "operator_closed";
    const now = dependencies.now();
    const mono = dependencies.monotonicNow();
    if (
      !Number.isFinite(now) ||
      !Number.isFinite(mono) ||
      !Number.isFinite(wallStart) ||
      !Number.isFinite(monoStart) ||
      mono < monoStart ||
      Math.abs(now - wallStart - (mono - monoStart)) > 2_000
    )
      return "clock_changed";
    if (
      !grant ||
      grant.startsAtMs > wallStart ||
      grant.expiresAtMs <= wallStart
    )
      return "grant_invalid";
    if (now < grant.startsAtMs || now >= grant.expiresAtMs)
      return "grant_inactive";
    try {
      const binding = dependencies.readBinding();
      if (
        binding.origin !== grant.origin ||
        binding.sourceCommit !== grant.sourceCommit ||
        binding.deploymentId !== grant.deploymentId ||
        !Number.isFinite(binding.checkedAtMs) ||
        binding.checkedAtMs > now ||
        now - binding.checkedAtMs > 60_000
      )
        return "binding_invalid";
    } catch {
      return "binding_invalid";
    }
    return null;
  }

  async function probe(input: SseProbeInput): Promise<SseProbeResult> {
    const result: MutableResult = {
      outcome: "denied",
      reason: "input_invalid",
      route: null,
      identityStatus: null,
      status: null,
      tokenDigest: null,
      expHintMs: null,
      receivedFrames: 0,
      protectedFrames: 0,
      resyncReason: null,
      authoritySignalAtMs: null,
      eofAtMs: null,
    };
    const initialDenial = guard();
    if (initialDenial) {
      stop();
      return { ...result, reason: initialDenial };
    }
    if (!grant) return { ...result, reason: "grant_invalid" };
    if (active.size >= 2) return { ...result, reason: "capacity_exceeded" };
    if (
      !input ||
      !["room", "case"].includes(input.route) ||
      typeof input.cursor !== "string" ||
      input.cursor.length < 16 ||
      input.cursor.length > 1_024 ||
      /[\r\n\x00]/.test(input.cursor)
    ) {
      stop();
      return result;
    }
    result.route = input.route;
    const expHintMs = tokenExpiryHint(input.token, grant, dependencies.now());
    if (expHintMs === null) {
      stop();
      return { ...result, reason: "token_hint_invalid" };
    }
    result.tokenDigest = createHash("sha256").update(input.token).digest("hex");
    result.expHintMs = expHintMs;
    const abort = new AbortController();
    active.add(abort);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let terminal: SseProbeResult["reason"] | null = null;
    let deadline = Math.min(
      grant.expiresAtMs,
      expHintMs + 15_000,
      dependencies.now() + 15_000,
    );
    const check = () => {
      if (!terminal && dependencies.now() >= deadline)
        terminal = "observation_deadline";
      terminal ??= guard();
      if (terminal) abort.abort();
    };
    const timer = setInterval(check, 25);
    const cancelled = new Promise<never>((_, reject) => {
      abort.signal.addEventListener(
        "abort",
        () => reject(new ProbeStop(terminal ?? "operator_closed")),
        { once: true },
      );
    });
    // It may reject before the next await when close() races an in-memory parse.
    void cancelled.catch(() => undefined);
    const wait = <T>(pending: Promise<T>) => Promise.race([pending, cancelled]);

    async function request(path: string) {
      check();
      if (abort.signal.aborted)
        throw new ProbeStop(terminal ?? "operator_closed");
      if (requests >= grant!.maxRequests)
        throw new ProbeStop("budget_exceeded");
      requests += 1;
      const url = new URL(path, grant!.origin).href;
      const pendingResponse = dependencies.fetch(url, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${input.token}`,
          Accept: "text/event-stream, application/json",
        },
        signal: abort.signal,
      });
      // A transport adapter may settle after the operator has already stopped.
      void pendingResponse.then(
        (late) => {
          if (abort.signal.aborted)
            void late.body?.cancel().catch(() => undefined);
        },
        () => undefined,
      );
      const response = await wait(pendingResponse);
      if (path === "/api/me") result.identityStatus = response.status;
      else result.status = response.status;
      if (
        response.redirected ||
        (response.status >= 300 && response.status < 400) ||
        (response.url && response.url !== url)
      ) {
        void response.body?.cancel().catch(() => undefined);
        throw new ProbeStop("redirect_rejected");
      }
      check();
      if (abort.signal.aborted) {
        void response.body?.cancel().catch(() => undefined);
        throw new ProbeStop(terminal ?? "operator_closed");
      }
      return response;
    }

    try {
      const identity = await request("/api/me");
      if (
        identity.status !== 200 ||
        !isMediaType(identity, "application/json") ||
        !identity.body
      ) {
        void identity.body?.cancel().catch(() => undefined);
        throw new ProbeStop("principal_rejected");
      }
      reader = identity.body.getReader();
      const identityBytes = await readBounded(reader, wait, 65_536);
      reader.releaseLock();
      reader = undefined;
      let principal: unknown;
      try {
        principal = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(identityBytes),
        );
      } catch {
        throw new ProbeStop("principal_rejected");
      }
      const principalRecord = z
        .object({
          data: z.object({
            id: z.literal(grant.principalId),
            authProvider: z.literal("clerk"),
          }),
        })
        .safeParse(principal);
      if (!principalRecord.success) throw new ProbeStop("principal_rejected");
      check();
      if (abort.signal.aborted)
        throw new ProbeStop(terminal ?? "operator_closed");
      if (dependencies.now() >= expHintMs)
        throw new ProbeStop("token_hint_invalid");
      const id = input.route === "room" ? grant.roomId : grant.caseId;
      const path = `/api/${input.route === "room" ? "rooms" : "cases"}/${id}/events?${new URLSearchParams({ cursor: input.cursor })}`;
      const response = await request(path);
      if (
        response.status !== 200 ||
        !isMediaType(response, "text/event-stream") ||
        !response.body
      ) {
        void response.body?.cancel().catch(() => undefined);
        throw new ProbeStop("stream_rejected");
      }
      reader = response.body.getReader();
      deadline = Math.min(grant.expiresAtMs, expHintMs + 15_000);
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let buffer = "";
      let totalBytes = 0;
      while (true) {
        const chunk = await wait(reader.read());
        check();
        if (abort.signal.aborted)
          throw new ProbeStop(terminal ?? "operator_closed");
        if (chunk.done) {
          buffer += decoder.decode();
          if (buffer.trim()) throw new ProbeStop("frame_invalid");
          result.eofAtMs = dependencies.now();
          result.outcome =
            result.authoritySignalAtMs === null ? "partial" : "eof_observed";
          result.reason = "remote_eof";
          if (result.outcome === "partial") stop();
          return result;
        }
        totalBytes += chunk.value.byteLength;
        if (totalBytes > 1_048_576) throw new ProbeStop("body_limit");
        buffer += decoder.decode(chunk.value, { stream: true });
        let match: RegExpExecArray | null;
        while ((match = /\r?\n\r?\n/.exec(buffer))) {
          const frame = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          if (Buffer.byteLength(frame) > 65_536)
            throw new ProbeStop("body_limit");
          observeFrame(frame, grant.caseId, result);
        }
        if (Buffer.byteLength(buffer) > 65_536)
          throw new ProbeStop("body_limit");
      }
    } catch (error) {
      result.reason =
        error instanceof ProbeStop ? error.reason : "transport_failed";
      result.outcome = [
        "grant_invalid",
        "grant_inactive",
        "binding_invalid",
        "clock_changed",
        "operator_closed",
        "budget_exceeded",
        "principal_rejected",
        "token_hint_invalid",
        "redirect_rejected",
      ].includes(result.reason)
        ? "denied"
        : "partial";
      // No generic transport failure has been identified as safely retryable.
      stop();
      return result;
    } finally {
      clearInterval(timer);
      // Request cancellation is not proof of server lease release or physical EOF.
      abort.abort();
      if (reader) void reader.cancel().catch(() => undefined);
      active.delete(abort);
    }
  }

  return {
    probe,
    preflight(token?: string) {
      const reason =
        guard() ??
        (token !== undefined &&
        grant &&
        tokenExpiryHint(token, grant, dependencies.now()) === null
          ? "token_hint_invalid"
          : null);
      if (reason) stop();
      return reason;
    },
    close: stop,
  };
}

type MutableResult = {
  -readonly [Key in keyof SseProbeResult]: SseProbeResult[Key];
};
class ProbeStop extends Error {
  constructor(readonly reason: SseProbeResult["reason"]) {
    super(reason);
  }
}

const canonicalOrigin = z.string().refine((text) => {
  try {
    const url = new URL(text);
    return (
      url.protocol === "https:" &&
      url.origin === text &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
});
const grantSchema = z
  .object({
    approvalId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    permission: z.literal("exact-native-token-api-probe"),
    startsAtMs: z.number().int().nonnegative().safe(),
    expiresAtMs: z.number().int().nonnegative().safe(),
    origin: canonicalOrigin,
    issuer: canonicalOrigin,
    sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
    deploymentId: z.uuid(),
    roomId: z.uuid(),
    caseId: z.uuid(),
    principalId: z.uuid(),
    subject: z.string().regex(/^user_[A-Za-z0-9]+$/),
    sessionId: z.string().regex(/^sess_[A-Za-z0-9]+$/),
    maxRequests: z.number().int().min(1).max(20),
  })
  .strict()
  .refine(
    (grant) =>
      grant.expiresAtMs > grant.startsAtMs &&
      grant.expiresAtMs - grant.startsAtMs <= 3_600_000,
  );

export function parseSseProbeGrant(value: unknown): SseProbeGrant | null {
  const parsed = grantSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function tokenExpiryHint(
  token: string,
  grant: SseProbeGrant,
  now: number,
): number | null {
  if (
    typeof token !== "string" ||
    token.length > 16_384 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
  )
    return null;
  try {
    const [headerPart, payloadPart] = token.split(".");
    const header = JSON.parse(
      Buffer.from(headerPart!, "base64url").toString("utf8"),
    );
    const payload = JSON.parse(
      Buffer.from(payloadPart!, "base64url").toString("utf8"),
    );
    if (
      header.alg !== "RS256" ||
      payload.sub !== grant.subject ||
      payload.sid !== grant.sessionId ||
      payload.iss !== grant.issuer ||
      payload.azp !== grant.origin ||
      !Number.isSafeInteger(payload.exp) ||
      !Number.isSafeInteger(payload.exp * 1_000) ||
      payload.exp * 1_000 <= now ||
      (payload.nbf !== undefined &&
        (!Number.isSafeInteger(payload.nbf) || payload.nbf * 1_000 > now))
    )
      return null;
    // Signature/claims authority belongs to Clerk's server verifier, never this decoder.
    return payload.exp * 1_000;
  } catch {
    return null;
  }
}

function isMediaType(response: Response, type: string) {
  return (
    response.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase() === type
  );
}

async function readBounded(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  wait: <T>(pending: Promise<T>) => Promise<T>,
  max: number,
) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const chunk = await wait(reader.read());
    if (chunk.done) return Buffer.concat(chunks, length);
    length += chunk.value.byteLength;
    if (length > max) throw new ProbeStop("body_limit");
    chunks.push(chunk.value);
  }
}

function observeFrame(frame: string, caseId: string, result: MutableResult) {
  let eventType: string | undefined;
  let eventCursor: string | undefined;
  const data: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") {
      if (eventType !== undefined) throw new ProbeStop("frame_invalid");
      eventType = value;
    } else if (field === "id") {
      if (eventCursor !== undefined) throw new ProbeStop("frame_invalid");
      eventCursor = value;
    } else if (field === "data") data.push(value);
    else if (!(field === "retry" && /^\d+$/.test(value)))
      throw new ProbeStop("frame_invalid");
  }
  if (!eventType && !data.length) return;
  if (!eventType || !data.length || !eventCursor)
    throw new ProbeStop("frame_invalid");
  if (result.resyncReason !== null) throw new ProbeStop("frame_invalid");
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(data.join("\n"));
  } catch {
    throw new ProbeStop("frame_invalid");
  }
  const envelope = eventEnvelopeSchema.safeParse(event);
  if (
    !envelope.success ||
    envelope.data.eventType !== eventType ||
    envelope.data.caseId !== caseId ||
    envelope.data.cursor !== eventCursor
  )
    throw new ProbeStop("frame_invalid");
  result.receivedFrames += 1;
  if (result.receivedFrames > 200) throw new ProbeStop("body_limit");
  if (eventType === "stream.resync_required") {
    const parsed = z
      .object({
        occurredAt: z.iso.datetime(),
        payload: z.object({
          reason: z.enum([
            "cursor_gap",
            "authority_changed",
            "transport_recovery",
          ]),
        }),
      })
      .safeParse(event);
    if (!parsed.success) throw new ProbeStop("frame_invalid");
    result.resyncReason = parsed.data.payload.reason;
    if (parsed.data.payload.reason === "authority_changed")
      result.authoritySignalAtMs = Date.parse(parsed.data.occurredAt);
  } else if (
    ["room.message_committed", "room.snapshot_changed"].includes(eventType)
  )
    result.protectedFrames += 1;
  else throw new ProbeStop("frame_invalid");
}

const eventEnvelopeSchema = z.object({
  eventId: z.uuid(),
  eventType: z.enum([
    "stream.resync_required",
    "room.message_committed",
    "room.snapshot_changed",
  ]),
  occurredAt: z.iso.datetime(),
  caseId: z.uuid(),
  caseVersion: z.number().int().nonnegative().safe(),
  cursor: z.string().min(16).max(1_024),
  payloadSchemaVersion: z.literal(1),
  payload: z.record(z.string(), z.unknown()),
});
