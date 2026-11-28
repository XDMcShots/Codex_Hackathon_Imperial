import { createHash } from "node:crypto";
import { z } from "zod";
import {
  add,
  canonical,
  compare,
  fraction,
  fractionSchema,
  nonnegative,
  percentage,
  subtract,
  type Fraction,
} from "./exact";
import {
  id,
  instant,
  normalize,
  observationSchema,
  type Observation,
} from "./observation";
import {
  cost,
  policySchema,
  rateSchema,
  usage,
  type RateCard,
  type UsagePolicy,
  type Valuation,
} from "./valuation";
import {
  capacityState,
  type EntitlementsProjection,
  type PoolProjection,
  type ProjectionClaims,
  type UsageState,
} from "./projection";

const grantSchema = z
  .object({
    id,
    accountId: id,
    cycleId: id,
    poolId: id,
    kind: z.enum(["private", "shared"]),
    actors: z.array(id).min(1),
    start: instant,
    end: instant,
    amount: fractionSchema,
    policyVersion: id,
  })
  .strict();
type Grant = z.infer<typeof grantSchema>;
const base = { eventId: id };
const commandSchema = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("rate"), rate: rateSchema }).strict(),
  z
    .object({ ...base, type: z.literal("policy"), policy: policySchema })
    .strict(),
  z.object({ ...base, type: z.literal("grant"), grant: grantSchema }).strict(),
  z
    .object({
      ...base,
      type: z.literal("reserve"),
      operationId: id,
      grantId: id,
      actorId: id,
      amount: fractionSchema,
      at: instant,
      expiresAt: instant,
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal("observe"),
      observation: observationSchema,
      correctionOf: id.optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal("reconcile"),
      provider: id,
      attemptId: id,
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal("settle"),
      operationId: id,
      at: instant,
      latePolicy: z.enum(["original-cycle", "pending"]),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal("release"),
      operationId: id,
      at: instant,
      reason: id,
    })
    .strict(),
  z.object({ ...base, type: z.literal("expire"), at: instant }).strict(),
  z
    .object({
      ...base,
      type: z.literal("adjust"),
      operationId: id,
      reference: id,
      authorityRef: id,
      reason: id,
      delta: fractionSchema,
      at: instant,
    })
    .strict(),
]);
export type Command = z.infer<typeof commandSchema>;
type Result = { status: string; amount?: Fraction; error?: string };
type Operation = {
  id: string;
  grantId: string;
  actorId: string;
  reserved: Fraction;
  startedAt: string;
  lastAt: string;
  expiresAt: string;
  status: "reserved" | "unknown" | "over_reservation" | "released" | "settled";
  held: boolean;
  needsReview: boolean;
  terminalEvent: string | null;
};
type ObservationEvent = {
  id: string;
  observation: Observation;
  correctionOf: string | null;
};
type Attempt = { current: string; valuationIndex: number };
type Entry = {
  id: string;
  operationId: string;
  grantId: string;
  amount: Fraction;
  kind: "settlement" | "adjustment";
  reference: string | null;
  authorityRef: string | null;
  reason: string | null;
  observations: string[];
  policyVersion: string;
  at: string;
};
export type State = {
  revision: number;
  events: Map<
    string,
    { fingerprint: string; command: Command; result: Result }
  >;
  rates: Map<string, RateCard>;
  policies: Map<string, UsagePolicy>;
  grants: Map<string, Grant>;
  operations: Map<string, Operation>;
  observations: Map<string, ObservationEvent>;
  attempts: Map<string, Attempt>;
  valuations: {
    eventId: string;
    observationId: string;
    result: Valuation;
    previousIndex: number | null;
    deltaNanoUsd: Fraction | null;
  }[];
  entries: Entry[];
};
function empty(): State {
  return {
    revision: 0,
    events: new Map(),
    rates: new Map(),
    policies: new Map(),
    grants: new Map(),
    operations: new Map(),
    observations: new Map(),
    attempts: new Map(),
    valuations: [],
    entries: [],
  };
}
// A DB implementation must satisfy the atomic/CAS contract in the scoped 03 document.
export interface Repository {
  read(): State;
  transact<T>(work: (draft: State) => T): T;
}
export class MemoryRepository implements Repository {
  #state: State = empty();
  #busy = false;
  read(): State {
    return structuredClone(this.#state);
  }
  transact<T>(work: (draft: State) => T): T {
    if (this.#busy) throw new Error("Nested transaction");
    this.#busy = true;
    try {
      const draft = this.read();
      const result = work(draft);
      if (result && typeof result === "object" && "then" in result)
        throw new Error("Async transaction callback forbidden");
      // Do not leak the committed object through a callback return/reference.
      this.#state = structuredClone(draft);
      return structuredClone(result);
    } finally {
      this.#busy = false;
    }
  }
}
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
function immutable<T>(map: Map<string, T>, key: string, value: T): void {
  const old = map.get(key);
  if (old && fingerprint(old) !== fingerprint(value))
    throw new Error("Immutable identity conflict");
  if (!old) map.set(key, structuredClone(value));
}
function required<T>(value: T | undefined): T {
  if (!value) throw new Error("Missing identity");
  return value;
}
function time(value: string): number {
  return Date.parse(value);
}
function touch(op: Operation, at: string): void {
  if (time(at) < time(op.lastAt)) throw new Error("Operation time regression");
  op.lastAt = at;
}
function net(s: State, grantId: string, operationId?: string): Fraction {
  return s.entries
    .filter(
      (e) =>
        e.grantId === grantId &&
        (!operationId || e.operationId === operationId),
    )
    .reduce((a, e) => add(a, e.amount), fraction(0));
}
function balances(s: State, g: Grant) {
  const settled = net(s, g.id);
  const reserved = [...s.operations.values()]
    .filter((op) => op.grantId === g.id && op.held)
    .reduce((a, op) => add(a, op.reserved), fraction(0));
  const remaining = subtract(g.amount, settled);
  const available = subtract(remaining, reserved);
  if (compare(available, fraction(0)) < 0)
    throw new Error("Negative balance invariant");
  return { settled, reserved, remaining, available };
}
function usageState(s: State, grantId: string, at: string): UsageState {
  const policy = s.policies.get(required(s.grants.get(grantId)).policyVersion);
  const operations = [...s.operations.values()].filter(
    (op) => op.grantId === grantId,
  );
  const review = operations.some((op) => {
    if (
      op.needsReview ||
      op.status === "unknown" ||
      op.status === "over_reservation"
    )
      return true;
    if (op.held) return time(at) >= time(op.expiresAt);
    return [...s.attempts.values()].some((a) => {
      const observation = required(s.observations.get(a.current)).observation;
      if (observation.operationId !== op.id) return false;
      if (s.valuations[a.valuationIndex]!.result.status === "unresolved")
        return true;
      try {
        return usage(normalize(observation), policy).status === "unresolved";
      } catch {
        // An unrepresentable pending valuation remains reviewable, never zero.
        return true;
      }
    });
  });
  if (review) return "reconciliation_required";
  return operations.some((op) => op.held) ? "updating" : "current";
}
function attemptKey(o: Pick<Observation, "provider" | "attemptId">): string {
  return `${o.provider}/${o.attemptId}`;
}
function currentObservations(
  s: State,
  operationId: string,
): ObservationEvent[] {
  return [...s.attempts.values()]
    .map((a) => required(s.observations.get(a.current)))
    .filter((e) => e.observation.operationId === operationId)
    .sort((a, b) => a.id.localeCompare(b.id));
}
function release(op: Operation, eventId: string): void {
  op.held = false;
  op.status = "released";
  op.terminalEvent = eventId;
}
function expire(s: State, at: string, eventId: string): void {
  for (const op of s.operations.values()) {
    if (op.held && time(at) >= time(op.expiresAt)) {
      touch(op, at);
      release(op, eventId);
    }
  }
}
function validateProgress(
  previous: Observation,
  next: Observation,
  correction: boolean,
): void {
  for (const key of [
    "version",
    "operationId",
    "provider",
    "attemptId",
    "classification",
  ] as const) {
    if (previous[key] !== next[key])
      throw new Error("Attempt binding conflict");
  }
  for (const key of ["requestId", "model", "tier"] as const) {
    if (previous[key] !== null && previous[key] !== next[key])
      throw new Error("Attempt identity conflict");
  }
  if (!correction && previous.rateVersion !== next.rateVersion)
    throw new Error("Rate binding conflict");
}
function monotonic(previous: Observation, next: Observation): void {
  for (const key of [
    "input",
    "cachedRead",
    "output",
    "reasoning",
    "total",
  ] as const) {
    if (
      previous[key] !== null &&
      (next[key] === null || next[key]! < previous[key]!)
    )
      throw new Error("Cumulative usage regression");
  }
  for (const key of ["cacheWrites", "tools"] as const) {
    if (previous[key] !== null) {
      if (next[key] === null) throw new Error("Cumulative usage regression");
      for (const [k, value] of Object.entries(previous[key]!)) {
        if ((next[key]![k] ?? 0) < value)
          throw new Error("Cumulative usage regression");
      }
    }
  }
  if (time(next.sourceAt) < time(previous.sourceAt))
    throw new Error("Source time regression");
}
function valueAttempt(
  s: State,
  eventId: string,
  observationId: string,
  previousIndex: number | null,
): number {
  const o = required(s.observations.get(observationId)).observation;
  const index = s.valuations.length;
  const result = cost(normalize(o), s.rates.get(o.rateVersion));
  const previous =
    previousIndex === null ? undefined : s.valuations[previousIndex]!.result;
  const deltaNanoUsd =
    result.status === "known" && previous?.status === "known"
      ? subtract(result.amount, previous.amount)
      : null;
  s.valuations.push({
    eventId,
    observationId,
    result,
    previousIndex,
    deltaNanoUsd,
  });
  return index;
}
function apply(s: State, c: Command): Result {
  switch (c.type) {
    case "rate": {
      for (const v of Object.values(c.rate.nanoUsd)) nonnegative(v);
      immutable(s.rates, c.rate.version, c.rate);
      return { status: "registered" };
    }
    case "policy": {
      for (const values of Object.values(c.policy.weights))
        for (const v of Object.values(values)) nonnegative(v);
      immutable(s.policies, c.policy.version, c.policy);
      return { status: "registered" };
    }
    case "grant": {
      const g = c.grant;
      nonnegative(g.amount);
      if (
        time(g.start) >= time(g.end) ||
        new Set(g.actors).size !== g.actors.length ||
        (g.kind === "private" && g.actors.length !== 1)
      )
        throw new Error("Invalid grant");
      for (const old of s.grants.values()) {
        if (
          old.poolId === g.poolId &&
          (old.accountId !== g.accountId ||
            old.kind !== g.kind ||
            (g.kind === "private" && old.actors[0] !== g.actors[0]))
        )
          throw new Error("Pool ownership conflict");
        if (
          old.accountId === g.accountId &&
          old.cycleId === g.cycleId &&
          (old.start !== g.start ||
            old.end !== g.end ||
            old.policyVersion !== g.policyVersion)
        )
          throw new Error("Cycle binding conflict");
        if (
          old.id !== g.id &&
          old.accountId === g.accountId &&
          old.poolId === g.poolId &&
          time(old.start) < time(g.end) &&
          time(g.start) < time(old.end)
        )
          throw new Error("Overlapping pool grants");
      }
      immutable(s.grants, g.id, g);
      return { status: "registered" };
    }
    case "reserve": {
      if (s.operations.has(c.operationId))
        throw new Error("Operation binding conflict");
      const g = required(s.grants.get(c.grantId));
      const amount = nonnegative(c.amount);
      if (!g.actors.includes(c.actorId))
        throw new Error("Actor not authorized");
      if (
        time(c.at) < time(g.start) ||
        time(c.at) >= time(g.end) ||
        time(c.expiresAt) <= time(c.at)
      )
        throw new Error("Invalid cycle or expiry");
      expire(s, c.at, c.eventId);
      if (compare(amount, balances(s, g).available) > 0)
        throw new Error("Insufficient available balance");
      s.operations.set(c.operationId, {
        id: c.operationId,
        grantId: g.id,
        actorId: c.actorId,
        reserved: amount,
        startedAt: c.at,
        lastAt: c.at,
        expiresAt: c.expiresAt,
        status: "reserved",
        held: true,
        needsReview: false,
        terminalEvent: null,
      });
      return { status: "reserved", amount };
    }
    case "observe": {
      const o = normalize(c.observation).observation;
      const key = attemptKey(o);
      const a = s.attempts.get(key);
      const previous = a ? required(s.observations.get(a.current)) : undefined;
      if (previous) {
        if (o.sequence < previous.observation.sequence)
          validateProgress(o, previous.observation, false);
        else validateProgress(previous.observation, o, Boolean(c.correctionOf));
      }
      const sameSequence = [...s.observations.values()].find(
        (e) =>
          attemptKey(e.observation) === key &&
          e.observation.sequence === o.sequence,
      );
      if (sameSequence) {
        if (
          fingerprint(sameSequence.observation) !== fingerprint(o) ||
          (c.correctionOf ?? null) !== sameSequence.correctionOf
        )
          throw new Error("Observation sequence conflict");
        return { status: "duplicate_observation" };
      }
      if (
        c.correctionOf &&
        (!previous ||
          c.correctionOf !== previous.id ||
          o.sequence <= previous.observation.sequence)
      )
        throw new Error("Invalid correction reference");
      const stale = previous && o.sequence < previous.observation.sequence;
      if (previous && !stale && !c.correctionOf) {
        if (previous.observation.final)
          throw new Error("Final observation requires correction");
        monotonic(previous.observation, o);
      }
      if (stale) {
        if (o.final) throw new Error("Conflicting stale final");
        monotonic(o, previous.observation);
      }
      s.observations.set(c.eventId, {
        id: c.eventId,
        observation: o,
        correctionOf: c.correctionOf ?? null,
      });
      if (stale) return { status: "stale_observation" };
      const valuationIndex = valueAttempt(
        s,
        c.eventId,
        c.eventId,
        a?.valuationIndex ?? null,
      );
      s.attempts.set(key, { current: c.eventId, valuationIndex });
      const op = s.operations.get(o.operationId);
      if (op && (op.status === "released" || op.status === "settled"))
        op.needsReview = true;
      return { status: "observed" };
    }
    case "reconcile": {
      const a = required(s.attempts.get(attemptKey(c)));
      a.valuationIndex = valueAttempt(
        s,
        c.eventId,
        a.current,
        a.valuationIndex,
      );
      return { status: s.valuations[a.valuationIndex]!.result.status };
    }
    case "settle": {
      const op = required(s.operations.get(c.operationId));
      touch(op, c.at);
      if (op.status === "settled") return { status: "already_settled" };
      if (op.held && time(c.at) >= time(op.expiresAt)) release(op, c.eventId);
      if (op.status === "released") {
        op.needsReview = true;
        return { status: "released_needs_review" };
      }
      const g = required(s.grants.get(op.grantId));
      if (time(c.at) >= time(g.end) && c.latePolicy === "pending") {
        op.needsReview = true;
        return { status: "late_cycle_pending" };
      }
      const observations = currentObservations(s, op.id);
      const policy = s.policies.get(g.policyVersion);
      const values = observations.map((e) => {
        const n = normalize(e.observation);
        const value = usage(n, policy);
        if (
          value.status === "known" &&
          compare(value.amount, fraction(0)) > 0 &&
          policy?.unknownCost !== "allow" &&
          cost(n, s.rates.get(e.observation.rateVersion)).status ===
            "unresolved"
        ) {
          return {
            status: "unresolved",
            reasons: ["unknown_cost_requires_policy"],
          } as const;
        }
        return value;
      });
      if (!values.length || values.some((v) => v.status === "unresolved")) {
        op.status = "unknown";
        op.needsReview = true;
        return { status: "unknown" };
      }
      const amount = values.reduce(
        (a, v) => add(a, v.status === "known" ? v.amount : fraction(0)),
        fraction(0),
      );
      if (compare(amount, op.reserved) > 0) {
        op.status = "over_reservation";
        op.needsReview = true;
        return { status: "over_reservation", amount };
      }
      s.entries.push({
        id: c.eventId,
        operationId: op.id,
        grantId: g.id,
        amount,
        kind: "settlement",
        reference: null,
        authorityRef: null,
        reason: null,
        observations: observations.map((e) => e.id),
        policyVersion: g.policyVersion,
        at: c.at,
      });
      op.status = "settled";
      op.held = false;
      op.terminalEvent = c.eventId;
      op.needsReview = false;
      return { status: "settled", amount };
    }
    case "release": {
      const op = required(s.operations.get(c.operationId));
      touch(op, c.at);
      if (op.status === "settled")
        throw new Error("Settled operations require adjustment");
      if (op.status !== "released") release(op, c.eventId);
      return { status: "released" };
    }
    case "expire":
      expire(s, c.at, c.eventId);
      return { status: "expired" };
    case "adjust": {
      const op = required(s.operations.get(c.operationId));
      touch(op, c.at);
      if (op.held || c.reference !== op.terminalEvent)
        throw new Error("Adjustment requires original terminal reference");
      const g = required(s.grants.get(op.grantId));
      const delta = canonical(c.delta);
      if (compare(add(net(s, g.id, op.id), delta), fraction(0)) < 0)
        throw new Error("Adjustment over-credit");
      if (compare(delta, balances(s, g).available) > 0)
        throw new Error("Adjustment over-debit");
      s.entries.push({
        id: c.eventId,
        operationId: op.id,
        grantId: g.id,
        amount: delta,
        kind: "adjustment",
        reference: c.reference,
        authorityRef: c.authorityRef,
        reason: c.reason,
        observations: currentObservations(s, op.id).map((e) => e.id),
        policyVersion: g.policyVersion,
        at: c.at,
      });
      return { status: "adjusted", amount: delta };
    }
  }
}
export class Meter {
  constructor(private readonly repository: Repository) {}
  execute(raw: unknown, expectedRevision?: number): Result {
    const c = commandSchema.parse(raw);
    const hash = fingerprint(c);
    const outcome = this.repository.transact((s) => {
      const old = s.events.get(c.eventId);
      if (old) {
        if (old.fingerprint !== hash)
          throw new Error("Idempotency key conflict");
        return old.result;
      }
      if (expectedRevision !== undefined && expectedRevision !== s.revision)
        throw new Error("Revision conflict");
      let result: Result;
      const draft = structuredClone(s);
      try {
        result = apply(draft, c);
        for (const g of draft.grants.values()) balances(draft, g);
        Object.assign(s, draft);
      } catch (error) {
        result = {
          status: "rejected",
          error: error instanceof Error ? error.message : "Domain rejection",
        };
      }
      s.events.set(c.eventId, { fingerprint: hash, command: c, result });
      s.revision++;
      return result;
    });
    if (outcome.error) throw new Error(outcome.error);
    return outcome;
  }
  // Privileged audit surface; never expose State to a participant or payer.
  snapshot(): State {
    return this.repository.read();
  }
  entitlements(claims: ProjectionClaims, at: string): EntitlementsProjection {
    const pools = this.project(claims, at);
    return { status: pools.length ? "subscribed" : "unsubscribed", pools };
  }
  costSummary() {
    const s = this.repository.read();
    let knownNanoUsd = fraction(0);
    const unresolvedAttempts: string[] = [];
    for (const [key, a] of s.attempts) {
      const v = s.valuations[a.valuationIndex]!.result;
      if (v.status === "known") knownNanoUsd = add(knownNanoUsd, v.amount);
      else unresolvedAttempts.push(key);
    }
    return {
      knownNanoUsd,
      unresolvedAttempts: unresolvedAttempts.sort(),
      complete: unresolvedAttempts.length === 0,
    };
  }
  // Claims must be server-derived; payer identity is intentionally not accepted.
  project(claims: ProjectionClaims, at: string): PoolProjection[] {
    id.parse(claims.actorId);
    instant.parse(at);
    z.array(id).parse(claims.sharedPoolIds);
    const s = this.repository.read();
    return [...s.grants.values()]
      .filter(
        (g) =>
          g.actors.includes(claims.actorId) &&
          (g.kind === "private" || claims.sharedPoolIds.includes(g.poolId)) &&
          time(g.start) <= time(at) &&
          time(at) < time(g.end),
      )
      .map((g) => {
        const b = balances(s, g);
        return {
          projectionVersion: "2",
          poolId: g.poolId,
          cycleId: g.cycleId,
          kind: g.kind,
          resetAt: g.end,
          grant: g.amount,
          ...b,
          remainingPercent: percentage(b.remaining, g.amount),
          usageState: usageState(s, g.id, at),
          capacityState: capacityState(g.amount, b.remaining, b.available),
          status:
            compare(g.amount, fraction(0)) === 0 ? "zero_grant" : "active",
        };
      });
  }
}
