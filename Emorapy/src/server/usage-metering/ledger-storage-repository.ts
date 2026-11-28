import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import { z } from "zod";

import type { ConversationRuntimeTransaction } from "../runtime/conversation-runtime-authority-port";
import {
  beginUsageLedgerWriteUsing,
  requireUsageLedgerReaderUsing,
} from "./ledger-storage-authority";
import { Meter, type State } from "./ledger";
import { canonical, fractionSchema, nonnegative } from "./exact";
import { id, instant, observationSchema } from "./observation";
import { usageDisplay, type UsageDisplay } from "./projection";
import {
  readEventId,
  readRevision,
  createTransactionCapturedMeter,
  readUsageLedgerJournalUsing,
} from "./ledger-storage-journal";
import { policySchema, rateSchema } from "./valuation";
import {
  decodePortableOrLegacyUsageFactPayload,
  decodePortableOrLegacyUsageJournalEntry,
  encodePortableUsageFactPayload,
  encodePortableUsageJournalEntry,
  eventIdentitySchema,
  type JournalEntry,
} from "./ledger-storage-codec";

const operationSchema = z
  .object({
    id,
    grantId: id,
    actorId: id,
    reserved: fractionSchema,
    startedAt: instant,
    lastAt: instant,
    expiresAt: instant,
    status: z.enum([
      "reserved",
      "unknown",
      "over_reservation",
      "released",
      "settled",
    ]),
    held: z.boolean(),
    needsReview: z.boolean(),
    terminalEvent: id.nullable(),
  })
  .strict();
const operationPayloadSchema = z
  .object({ record: operationSchema, attemptKeys: z.array(z.string()) })
  .strict()
  .refine(
    ({ attemptKeys }) => new Set(attemptKeys).size === attemptKeys.length,
    "Duplicate operation attempt key",
  );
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
const attemptSchema = z
  .object({ current: id, valuationIndex: z.number().int().nonnegative() })
  .strict();
const observationEventSchema = z
  .object({
    id,
    observation: observationSchema,
    correctionOf: id.nullable(),
  })
  .strict();
const entrySchema = z
  .object({
    id,
    operationId: id,
    grantId: id,
    amount: fractionSchema,
    kind: z.enum(["settlement", "adjustment"]),
    reference: id.nullable(),
    authorityRef: id.nullable(),
    reason: id.nullable(),
    observations: z.array(id),
    policyVersion: id,
    at: instant,
  })
  .strict();
const reserveCommandInputSchema = z
  .object({
    eventId: id,
    type: z.literal("reserve"),
    operationId: id,
    grantId: id,
    actorId: id,
    amount: fractionSchema,
    at: instant,
    expiresAt: instant,
  })
  .strict();
const expireCommandInputSchema = z
  .object({ eventId: id, type: z.literal("expire"), at: instant })
  .strict();
const rateCommandInputSchema = z
  .object({ eventId: id, type: z.literal("rate"), rate: rateSchema })
  .strict();
const policyCommandInputSchema = z
  .object({ eventId: id, type: z.literal("policy"), policy: policySchema })
  .strict();
const grantCommandInputSchema = z
  .object({ eventId: id, type: z.literal("grant"), grant: grantSchema })
  .strict();
const releaseCommandInputSchema = z
  .object({
    eventId: id,
    type: z.literal("release"),
    operationId: id,
    at: instant,
    reason: id,
  })
  .strict();
const settleCommandInputSchema = z
  .object({
    eventId: id,
    type: z.literal("settle"),
    operationId: id,
    at: instant,
    latePolicy: z.enum(["original-cycle", "pending"]),
  })
  .strict();
const reconcileCommandInputSchema = z
  .object({
    eventId: id,
    type: z.literal("reconcile"),
    provider: id,
    attemptId: id,
  })
  .strict();
const adjustCommandInputSchema = z
  .object({
    eventId: id,
    type: z.literal("adjust"),
    operationId: id,
    reference: id,
    authorityRef: id,
    reason: id,
    delta: fractionSchema,
    at: instant,
  })
  .strict();
const observeCommandInputSchema = z
  .object({
    eventId: id,
    type: z.literal("observe"),
    observation: observationSchema,
    correctionOf: id.optional(),
  })
  .strict();
const valuationResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("known"), amount: fractionSchema }).strict(),
  z
    .object({ status: z.literal("unresolved"), reasons: z.array(z.string()) })
    .strict(),
]);
const valuationPayloadSchema = z
  .object({
    eventId: id,
    observationId: id,
    result: valuationResultSchema,
    previousIndex: z.number().int().nonnegative().nullable(),
    deltaNanoUsd: fractionSchema.nullable(),
  })
  .strict();

type StateMapValue<T> = T extends Map<string, infer Value> ? Value : never;
type StateOperation = StateMapValue<State["operations"]>;
type StateGrant = StateMapValue<State["grants"]>;
type StateAttempt = StateMapValue<State["attempts"]>;
type StateObservation = StateMapValue<State["observations"]>;
type StatePolicy = StateMapValue<State["policies"]>;
type StateRate = StateMapValue<State["rates"]>;
type StateEntry = State["entries"][number];
type StateValuation = State["valuations"][number];

type SliceFactRow = Readonly<{
  ledger_id: unknown;
  kind: unknown;
  fact_id: unknown;
  association: unknown;
  ordinal: unknown;
  expires_at_ms: unknown;
  payload: unknown;
}>;
type GrantFactRow = SliceFactRow &
  Readonly<{
    grant_pool_id: unknown;
    grant_account_id: unknown;
    grant_cycle_id: unknown;
  }>;
type LedgerRow = Readonly<{ ledger_id: unknown; revision: unknown }>;
type HeadRow = Readonly<{
  ledger_id: unknown;
  revision: unknown;
  valuation_count: unknown;
  grant_index_ready: unknown;
}>;
type EventRow = Readonly<{
  ledger_id: unknown;
  ordinal: unknown;
  event_id: unknown;
  entry: unknown;
}>;

type OperationFact = Readonly<{
  factId: string;
  ordinal: number;
  expiresAtMs: number;
  record: StateOperation;
  attemptKeys: string[];
}>;

type OperationChange = Readonly<{
  operationId: string;
  grantId: string;
  record: StateOperation;
  attemptKeys: readonly string[];
  isNew: boolean;
}>;

type AttemptChange = Readonly<{
  attemptKey: string;
  operationId: string;
  current: StateAttempt;
  observation: StateObservation;
  isNew: boolean;
}>;

type FactInsert = Readonly<{
  kind: string;
  factId: string;
  association: string;
  ordinal: number;
  payload: unknown;
}>;

type SliceHead = Readonly<{
  revision: number;
  valuationCount: number;
  grantIndexReady: boolean;
}>;

type SliceRead = Readonly<{
  state: State;
  grantId?: string;
  attemptKeys: readonly string[];
  operationAttemptKeys: ReadonlyMap<string, readonly string[]>;
}>;

type ObserveSliceRead = SliceRead &
  Readonly<{
    attemptKey: string;
    sequenceFactExisted: boolean;
    previousGlobalValuationIndex?: number;
  }>;

type ReconcileSliceRead = SliceRead &
  Readonly<{
    attemptKey: string;
    currentObservation?: StateObservation;
    previousGlobalValuationIndex?: number;
  }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readMilliseconds(value: unknown, label: string): number {
  let milliseconds: bigint;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error(`Invalid ${label}`);
    milliseconds = BigInt(value);
  } else if (typeof value === "string" && /^-?(0|[1-9][0-9]*)$/.test(value)) {
    milliseconds = BigInt(value);
  } else {
    throw new Error(`Invalid ${label}`);
  }
  if (
    milliseconds > BigInt(Number.MAX_SAFE_INTEGER) ||
    milliseconds < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    throw new Error(`Invalid ${label}`);
  }
  return Number(milliseconds);
}

function expiresAtMilliseconds(expiresAt: string): number {
  const milliseconds = Date.parse(expiresAt);
  if (!Number.isSafeInteger(milliseconds)) {
    throw new Error("Invalid operation expiry");
  }
  return milliseconds;
}

function emptyState(revision: number): State {
  return {
    revision,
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

function parseFactRow(
  row: SliceFactRow,
  ledgerId: string,
  kind: string,
  revision: number,
): Readonly<{ factId: string; association: string; ordinal: number }> {
  if (
    row.ledger_id !== ledgerId ||
    row.kind !== kind ||
    typeof row.fact_id !== "string" ||
    typeof row.association !== "string"
  ) {
    throw new Error("Usage settlement slice fact identity mismatch");
  }
  if (kind !== "operation" && row.expires_at_ms !== null) {
    throw new Error("Usage settlement unexpected expiry column");
  }
  const ordinal = readRevision(row.ordinal, "slice fact ordinal");
  if (ordinal < 1 || ordinal > revision) {
    throw new Error("Usage settlement slice fact ordinal mismatch");
  }
  return { factId: row.fact_id, association: row.association, ordinal };
}

function readOperationPayload(
  row: SliceFactRow,
  ledgerId: string,
  revision: number,
  association?: string,
): Readonly<{
  factId: string;
  ordinal: number;
  expiresAtMs: number;
  record: StateOperation;
  attemptKeys: string[];
}> {
  const identity = parseFactRow(row, ledgerId, "operation", revision);
  if (association !== undefined && identity.association !== association) {
    throw new Error("Usage settlement operation association mismatch");
  }
  const parsed = operationPayloadSchema.parse(structuredClone(row.payload));
  if (
    parsed.record.id !== identity.factId ||
    parsed.record.grantId !== identity.association
  ) {
    throw new Error("Usage settlement operation payload mismatch");
  }
  const expiresAtMs = readMilliseconds(
    row.expires_at_ms,
    "operation expiry milliseconds",
  );
  if (expiresAtMilliseconds(parsed.record.expiresAt) !== expiresAtMs) {
    throw new Error("Usage settlement operation expiry mismatch");
  }
  return {
    factId: identity.factId,
    ordinal: identity.ordinal,
    expiresAtMs,
    record: parsed.record as StateOperation,
    attemptKeys: parsed.attemptKeys,
  };
}

async function lockLedgerUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
): Promise<number> {
  const result = await transaction.execute<LedgerRow>(sql`
    select ledger_id, revision::text as revision
    from usage_ledger.scopes
    where ledger_id = ${ledgerId}
    for update
  `);
  const row = result.rows[0];
  if (!row || row.ledger_id !== ledgerId) {
    throw new Error("Usage ledger not found");
  }
  return readRevision(row.revision, "ledger revision");
}

async function lockSliceHeadUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
): Promise<SliceHead> {
  const result = await transaction.execute<HeadRow>(sql`
    select ledger_id, revision::text as revision,
           valuation_count::text as valuation_count, grant_index_ready
    from usage_ledger.projection_heads
    where ledger_id = ${ledgerId}
    for update
  `);
  const row = result.rows[0];
  if (
    !row ||
    row.ledger_id !== ledgerId ||
    typeof row.grant_index_ready !== "boolean"
  ) {
    throw new Error("Usage settlement slice head missing");
  }
  return {
    revision: readRevision(row.revision, "slice head revision"),
    valuationCount: readRevision(
      row.valuation_count,
      "slice head valuation count",
    ),
    grantIndexReady: row.grant_index_ready,
  };
}

async function readFactByIdUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  kind: string,
  factId: string,
): Promise<SliceFactRow | undefined> {
  const result = await transaction.execute<SliceFactRow>(sql`
    select ledger_id, kind, fact_id, association,
           ordinal::text as ordinal, expires_at_ms::text as expires_at_ms, payload
    from usage_ledger.facts as fact
    where ledger_id = ${ledgerId}
      and kind = ${kind}
      and fact_id = ${factId}
    limit 1
  `);
  if (result.rows.length > 1) {
    throw new Error("Usage settlement slice fact is ambiguous");
  }
  const row = result.rows[0];
  return row
    ? {
        ...row,
        payload: decodePortableOrLegacyUsageFactPayload(kind, row.payload),
      }
    : undefined;
}

async function readRateFactUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  version: string,
): Promise<StateRate | undefined> {
  const row = await readFactByIdUsing(transaction, ledgerId, "rate", version);
  if (!row) return undefined;
  const identity = parseFactRow(row, ledgerId, "rate", revision);
  const rate = rateSchema.parse(structuredClone(row.payload));
  if (
    identity.factId !== version ||
    identity.association !== "" ||
    rate.version !== version
  ) {
    throw new Error("Usage settlement rate identity mismatch");
  }
  return rate as StateRate;
}

function observationSequenceFactId(
  attemptKey: string,
  sequence: number,
): string {
  return JSON.stringify([attemptKey, sequence]);
}

function parseObservationSequenceFact(
  row: SliceFactRow,
  ledgerId: string,
  revision: number,
  attemptKey: string,
  sequence: number,
): StateObservation {
  const identity = parseFactRow(
    row,
    ledgerId,
    "observation_sequence",
    revision,
  );
  const observation = observationEventSchema.parse(
    structuredClone(row.payload),
  );
  if (
    identity.factId !== observationSequenceFactId(attemptKey, sequence) ||
    identity.association !== attemptKey ||
    attemptKeyForObservation(observation.observation) !== attemptKey ||
    observation.observation.sequence !== sequence
  ) {
    throw new Error("Usage settlement observation sequence binding mismatch");
  }
  return observation as StateObservation;
}

function parseValuationFact(
  row: SliceFactRow,
  ledgerId: string,
  revision: number,
  globalIndex: number,
  attemptKey: string,
  observationId: string,
): StateValuation {
  const identity = parseFactRow(row, ledgerId, "valuation", revision);
  const valuation = valuationPayloadSchema.parse(structuredClone(row.payload));
  if (
    identity.factId !== String(globalIndex) ||
    identity.association !== attemptKey ||
    valuation.observationId !== observationId ||
    (valuation.previousIndex !== null &&
      (!Number.isSafeInteger(valuation.previousIndex) ||
        valuation.previousIndex >= globalIndex))
  ) {
    throw new Error("Usage settlement valuation binding mismatch");
  }
  return valuation as StateValuation;
}

async function readValuationFactUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  valuationCount: number,
  globalIndex: number,
  attemptKey: string,
  observationId: string,
): Promise<StateValuation> {
  if (
    !Number.isSafeInteger(globalIndex) ||
    globalIndex < 0 ||
    globalIndex >= valuationCount
  ) {
    throw new Error("Usage settlement valuation index is outside head");
  }
  const row = await readFactByIdUsing(
    transaction,
    ledgerId,
    "valuation",
    String(globalIndex),
  );
  if (!row) throw new Error("Usage settlement valuation fact missing");
  return parseValuationFact(
    row,
    ledgerId,
    revision,
    globalIndex,
    attemptKey,
    observationId,
  );
}

async function readFactRowsByAssociationUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  kind: string,
  association: string,
): Promise<readonly SliceFactRow[]> {
  if (kind === "operation") {
    const result = await transaction.execute<SliceFactRow>(sql`
      select ledger_id, kind, fact_id, association,
             ordinal::text as ordinal, expires_at_ms::text as expires_at_ms, payload
      from usage_ledger.facts as fact
      where ledger_id = ${ledgerId}
        and kind = 'operation'
        and association = ${association}
        and payload->'record'->>'held' = 'true'
      order by fact.ordinal asc
    `);
    return result.rows.map((row) => ({
      ...row,
      payload: decodePortableOrLegacyUsageFactPayload(kind, row.payload),
    }));
  }
  const result = await transaction.execute<SliceFactRow>(sql`
    select ledger_id, kind, fact_id, association,
           ordinal::text as ordinal, expires_at_ms::text as expires_at_ms, payload
    from usage_ledger.facts as fact
    where ledger_id = ${ledgerId}
      and kind = ${kind}
      and association = ${association}
    order by fact.ordinal asc
  `);
  return result.rows.map((row) => ({
    ...row,
    payload: decodePortableOrLegacyUsageFactPayload(kind, row.payload),
  }));
}

async function readOperationFactUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  operationId: string,
): Promise<OperationFact | undefined> {
  const row = await readFactByIdUsing(
    transaction,
    ledgerId,
    "operation",
    operationId,
  );
  if (!row) return undefined;
  return readOperationPayload(row, ledgerId, revision);
}

async function readRateStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  command: z.infer<typeof rateCommandInputSchema>,
): Promise<SliceRead> {
  const state = emptyState(revision);
  const rate = await readRateFactUsing(
    transaction,
    ledgerId,
    revision,
    command.rate.version,
  );
  if (rate) state.rates.set(rate.version, rate);
  return { state, attemptKeys: [], operationAttemptKeys: new Map() };
}

async function readPolicyStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  command: z.infer<typeof policyCommandInputSchema>,
): Promise<SliceRead> {
  const state = emptyState(revision);
  const row = await readFactByIdUsing(
    transaction,
    ledgerId,
    "policy",
    command.policy.version,
  );
  if (row) {
    const identity = parseFactRow(row, ledgerId, "policy", revision);
    const policy = policySchema.parse(structuredClone(row.payload));
    if (
      identity.factId !== command.policy.version ||
      identity.association !== "" ||
      policy.version !== command.policy.version
    ) {
      throw new Error("Usage settlement policy identity mismatch");
    }
    state.policies.set(policy.version, policy as StatePolicy);
  }
  return { state, attemptKeys: [], operationAttemptKeys: new Map() };
}

function readGrantFactRecord(
  row: GrantFactRow,
  ledgerId: string,
  revision: number,
): Readonly<{ identity: ReturnType<typeof parseFactRow>; grant: StateGrant }> {
  const identity = parseFactRow(row, ledgerId, "grant", revision);
  const grant = grantSchema.parse(
    decodePortableOrLegacyUsageFactPayload("grant", row.payload),
  );
  if (identity.factId !== grant.id || identity.association !== "") {
    throw new Error("Usage settlement grant identity mismatch");
  }
  return { identity, grant: grant as StateGrant };
}

function readGrantFact(
  row: GrantFactRow,
  ledgerId: string,
  revision: number,
): StateGrant {
  const { grant } = readGrantFactRecord(row, ledgerId, revision);
  if (
    row.grant_pool_id !== grant.poolId ||
    row.grant_account_id !== grant.accountId ||
    row.grant_cycle_id !== grant.cycleId
  ) {
    throw new Error("Usage settlement grant index mismatch");
  }
  return grant;
}

async function readGrantStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  command: z.infer<typeof grantCommandInputSchema>,
  grantIndexReady: boolean,
): Promise<SliceRead> {
  if (!grantIndexReady) {
    throw new Error("Usage settlement grant index is not ready");
  }
  const candidate = command.grant;
  const result = await transaction.execute<GrantFactRow>(sql`
    select ledger_id, kind, fact_id, association,
           ordinal::text as ordinal, expires_at_ms::text as expires_at_ms,
           payload, grant_pool_id, grant_account_id, grant_cycle_id
    from usage_ledger.facts as fact
    where ledger_id = ${ledgerId}
      and kind = 'grant'
      and (
        fact_id = ${candidate.id}
        or grant_pool_id = ${candidate.poolId}
        or (
          grant_account_id = ${candidate.accountId}
          and grant_cycle_id = ${candidate.cycleId}
        )
      )
    order by fact.ordinal asc
  `);
  const state = emptyState(revision);
  for (const row of result.rows) {
    const grant = readGrantFact(row, ledgerId, revision);
    if (state.grants.has(grant.id)) {
      throw new Error("Usage settlement duplicate grant identity");
    }
    state.grants.set(grant.id, grant);
  }
  return { state, attemptKeys: [], operationAttemptKeys: new Map() };
}

async function readReleaseStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  command: z.infer<typeof releaseCommandInputSchema>,
): Promise<SliceRead> {
  const state = emptyState(revision);
  const operation = await readOperationFactUsing(
    transaction,
    ledgerId,
    revision,
    command.operationId,
  );
  const operationAttemptKeys = new Map<string, readonly string[]>();
  if (operation) {
    state.operations.set(operation.factId, operation.record);
    operationAttemptKeys.set(operation.factId, operation.attemptKeys);
  }
  return {
    state,
    ...(operation ? { grantId: operation.record.grantId } : {}),
    attemptKeys: operation?.attemptKeys ?? [],
    operationAttemptKeys,
  };
}

async function readDueOperationFactsUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  atMs: number,
): Promise<readonly OperationFact[]> {
  const result = await transaction.execute<SliceFactRow>(sql`
    select ledger_id, kind, fact_id, association,
           ordinal::text as ordinal, expires_at_ms::text as expires_at_ms, payload
    from usage_ledger.facts as fact
    where ledger_id = ${ledgerId}
      and kind = 'operation'
      and payload->'record'->>'held' = 'true'
      and expires_at_ms is not null
      and expires_at_ms <= ${atMs}
    order by fact.ordinal asc
  `);
  const due = result.rows.map((row) =>
    readOperationPayload(
      {
        ...row,
        payload: decodePortableOrLegacyUsageFactPayload(
          "operation",
          row.payload,
        ),
      },
      ledgerId,
      revision,
    ),
  );
  if (due.some((operation) => operation.expiresAtMs > atMs)) {
    throw new Error("Usage settlement due-operation predicate mismatch");
  }
  return due;
}

async function readOperationAttemptKeysUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  operationId: string,
  state: State,
): Promise<readonly string[]> {
  const rows = await readFactRowsByAssociationUsing(
    transaction,
    ledgerId,
    "attempt",
    operationId,
  );
  const keys: string[] = [];
  for (const row of rows) {
    const identity = parseFactRow(row, ledgerId, "attempt", revision);
    const payload = z
      .object({ current: attemptSchema, observation: observationEventSchema })
      .strict()
      .parse(structuredClone(row.payload));
    const observation = payload.observation.observation;
    if (
      identity.association !== operationId ||
      identity.factId !== attemptKeyForObservation(observation) ||
      payload.current.current !== payload.observation.id ||
      observation.operationId !== operationId ||
      state.attempts.has(identity.factId) ||
      state.observations.has(payload.observation.id)
    ) {
      throw new Error("Usage settlement operation attempt binding mismatch");
    }
    keys.push(identity.factId);
    state.attempts.set(identity.factId, payload.current as StateAttempt);
    state.observations.set(
      payload.observation.id,
      payload.observation as StateObservation,
    );
  }
  return keys.sort((left, right) => left.localeCompare(right));
}

async function insertSliceFactUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  kind: string,
  factId: string,
  association: string,
  ordinal: number,
  payload: unknown,
  expiresAtMs: number | null = null,
): Promise<void> {
  const { serialized } = encodePortableUsageFactPayload(kind, payload);
  if (kind === "grant") {
    const grant = grantSchema.parse(structuredClone(payload));
    if (grant.id !== factId || association !== "" || expiresAtMs !== null) {
      throw new Error("Usage settlement grant insert identity mismatch");
    }
    await transaction.execute(sql`
      insert into usage_ledger.facts
        (
          ledger_id, kind, fact_id, association, ordinal, expires_at_ms,
          payload, grant_pool_id, grant_account_id, grant_cycle_id
        )
      values
        (
          ${ledgerId}, ${kind}, ${factId}, ${association}, ${ordinal},
          ${expiresAtMs}, ${serialized}::jsonb, ${grant.poolId},
          ${grant.accountId}, ${grant.cycleId}
        )
    `);
    return;
  }
  await transaction.execute(sql`
    insert into usage_ledger.facts
      (ledger_id, kind, fact_id, association, ordinal, expires_at_ms, payload)
    values
      (
        ${ledgerId}, ${kind}, ${factId}, ${association}, ${ordinal},
        ${expiresAtMs}, ${serialized}::jsonb
      )
  `);
}

function firstEventOrdinalForUsing(
  state: State,
  matches: (command: unknown) => boolean,
): number {
  let ordinal = 0;
  for (const event of state.events.values()) {
    ordinal += 1;
    if (matches(event.command)) return ordinal;
  }
  throw new Error("Usage settlement fact has no journal event");
}

function eventOrdinalById(state: State): Map<string, number> {
  const ordinals = new Map<string, number>();
  let ordinal = 0;
  for (const eventId of state.events.keys()) {
    ordinal += 1;
    ordinals.set(eventId, ordinal);
  }
  if (ordinal !== state.revision) {
    throw new Error("Usage ledger replay event count mismatch");
  }
  return ordinals;
}

function attemptKeyForObservation(observation: {
  provider: string;
  attemptId: string;
}): string {
  return `${observation.provider}/${observation.attemptId}`;
}

async function initializeSliceFactsUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  state: State,
): Promise<void> {
  const eventOrdinals = eventOrdinalById(state);
  const facts: Array<{
    kind: string;
    factId: string;
    association: string;
    ordinal: number;
    payload: unknown;
    expiresAtMs?: number;
  }> = [];

  for (const [version, value] of state.rates) {
    const record = rateSchema.parse(structuredClone(value));
    if (record.version !== version) {
      throw new Error("Usage ledger rate identity mismatch");
    }
    const ordinal = firstEventOrdinalForUsing(
      state,
      (command) =>
        isRecord(command) &&
        command.type === "rate" &&
        isRecord(command.rate) &&
        command.rate.version === version,
    );
    facts.push({
      kind: "rate",
      factId: version,
      association: "",
      ordinal,
      payload: record,
    });
  }

  for (const [version, value] of state.policies) {
    const record = policySchema.parse(structuredClone(value));
    if (record.version !== version) {
      throw new Error("Usage ledger policy identity mismatch");
    }
    const ordinal = firstEventOrdinalForUsing(
      state,
      (command) =>
        isRecord(command) &&
        command.type === "policy" &&
        isRecord(command.policy) &&
        command.policy.version === version,
    );
    facts.push({
      kind: "policy",
      factId: version,
      association: "",
      ordinal,
      payload: record,
    });
  }

  for (const [grantId, value] of state.grants) {
    const record = grantSchema.parse(structuredClone(value));
    if (record.id !== grantId) {
      throw new Error("Usage ledger grant identity mismatch");
    }
    const ordinal = firstEventOrdinalForUsing(
      state,
      (command) =>
        isRecord(command) &&
        command.type === "grant" &&
        isRecord(command.grant) &&
        command.grant.id === grantId,
    );
    facts.push({
      kind: "grant",
      factId: grantId,
      association: "",
      ordinal,
      payload: record,
    });
  }

  const operationAttemptKeys = new Map<string, string[]>();
  for (const [attemptKey, current] of state.attempts) {
    const observationEvent = state.observations.get(current.current);
    if (!observationEvent) {
      throw new Error("Usage ledger current attempt observation missing");
    }
    const observation = observationSchema.parse(
      structuredClone(observationEvent.observation),
    );
    if (attemptKeyForObservation(observation) !== attemptKey) {
      throw new Error("Usage ledger attempt identity mismatch");
    }
    const ordinal = eventOrdinals.get(observationEvent.id);
    if (ordinal === undefined) {
      throw new Error("Usage ledger current observation event missing");
    }
    facts.push({
      kind: "attempt",
      factId: attemptKey,
      association: observation.operationId,
      ordinal,
      payload: {
        current: structuredClone(current),
        observation: structuredClone(observationEvent),
      },
    });
    const attemptKeys = operationAttemptKeys.get(observation.operationId) ?? [];
    attemptKeys.push(attemptKey);
    operationAttemptKeys.set(observation.operationId, attemptKeys);
  }

  for (const value of state.observations.values()) {
    const observationEvent = observationEventSchema.parse(
      structuredClone(value),
    );
    const attemptKey = attemptKeyForObservation(observationEvent.observation);
    const ordinal = eventOrdinals.get(observationEvent.id);
    if (ordinal === undefined) {
      throw new Error("Usage ledger observation sequence event missing");
    }
    facts.push({
      kind: "observation_sequence",
      factId: observationSequenceFactId(
        attemptKey,
        observationEvent.observation.sequence,
      ),
      association: attemptKey,
      ordinal,
      payload: observationEvent,
    });
  }

  for (const [globalIndex, value] of state.valuations.entries()) {
    const valuation = valuationPayloadSchema.parse(structuredClone(value));
    const observationEvent = state.observations.get(valuation.observationId);
    if (!observationEvent) {
      throw new Error("Usage ledger valuation observation missing");
    }
    const attemptKey = attemptKeyForObservation(observationEvent.observation);
    const ordinal = eventOrdinals.get(valuation.eventId);
    if (
      ordinal === undefined ||
      (valuation.previousIndex !== null &&
        valuation.previousIndex >= globalIndex)
    ) {
      throw new Error("Usage ledger valuation journal binding mismatch");
    }
    facts.push({
      kind: "valuation",
      factId: String(globalIndex),
      association: attemptKey,
      ordinal,
      payload: valuation,
    });
  }

  for (const [operationId, value] of state.operations) {
    const record = operationSchema.parse(structuredClone(value));
    if (record.id !== operationId) {
      throw new Error("Usage ledger operation identity mismatch");
    }
    const ordinal = firstEventOrdinalForUsing(
      state,
      (command) =>
        isRecord(command) &&
        command.type === "reserve" &&
        command.operationId === operationId,
    );
    const attemptKeys =
      operationAttemptKeys
        .get(operationId)
        ?.slice()
        .sort((left, right) => left.localeCompare(right)) ?? [];
    facts.push({
      kind: "operation",
      factId: operationId,
      association: record.grantId,
      ordinal,
      payload: { record, attemptKeys },
      expiresAtMs: expiresAtMilliseconds(record.expiresAt),
    });
  }

  for (const value of state.entries) {
    const record = entrySchema.parse(structuredClone(value));
    const ordinal = eventOrdinals.get(record.id);
    if (ordinal === undefined) {
      throw new Error("Usage ledger entry event missing");
    }
    facts.push({
      kind: "entry",
      factId: record.id,
      association: record.grantId,
      ordinal,
      payload: record,
    });
  }

  await transaction.execute(sql`
    insert into usage_ledger.projection_heads
      (ledger_id, revision, valuation_count, grant_index_ready)
    values (${ledgerId}, ${state.revision}, ${state.valuations.length}, true)
  `);
  for (const fact of facts) {
    await insertSliceFactUsing(
      transaction,
      ledgerId,
      fact.kind,
      fact.factId,
      fact.association,
      fact.ordinal,
      fact.payload,
      fact.expiresAtMs ?? null,
    );
  }
}

export async function initializeUsageLedgerProjectionUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    ledgerId: string;
    readerGeneration: number;
    writerGeneration: number;
  }>,
): Promise<Readonly<{ revision: number }>> {
  await beginUsageLedgerWriteUsing(transaction, input);
  const parsedLedgerId = id.parse(input.ledgerId);
  const ledgerRevision = await lockLedgerUsing(transaction, parsedLedgerId);
  const existing = await transaction.execute<HeadRow>(sql`
    select ledger_id, revision::text as revision
    from usage_ledger.projection_heads
    where ledger_id = ${parsedLedgerId}
    for update
  `);
  if (existing.rows[0]) {
    throw new Error("Usage ledger projection already exists");
  }
  const loaded = await readUsageLedgerJournalUsing(transaction, {
    ledgerId: parsedLedgerId,
    readerGeneration: input.readerGeneration,
  });
  if (loaded.revision !== ledgerRevision) {
    throw new Error("Usage ledger scope and journal revision mismatch");
  }
  const state = loaded.meter.snapshot();
  if (state.revision !== loaded.revision) {
    throw new Error("Usage ledger replay revision mismatch");
  }
  await initializeSliceFactsUsing(transaction, parsedLedgerId, state);
  return { revision: loaded.revision };
}

export async function backfillUsageLedgerGrantIndexesUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    ledgerId: string;
    readerGeneration: number;
    writerGeneration: number;
  }>,
): Promise<Readonly<{ revision: number; grantCount: number }>> {
  await beginUsageLedgerWriteUsing(transaction, input);
  const parsedLedgerId = id.parse(input.ledgerId);
  const ledgerRevision = await lockLedgerUsing(transaction, parsedLedgerId);
  const head = await lockSliceHeadUsing(transaction, parsedLedgerId);
  if (head.revision !== ledgerRevision) {
    throw new Error("Usage settlement slice revision is stale");
  }
  const loaded = await readUsageLedgerJournalUsing(transaction, {
    ledgerId: parsedLedgerId,
    readerGeneration: input.readerGeneration,
  });
  if (loaded.revision !== ledgerRevision) {
    throw new Error("Usage ledger scope and journal revision mismatch");
  }
  const state = loaded.meter.snapshot();
  if (state.revision !== loaded.revision) {
    throw new Error("Usage ledger replay revision mismatch");
  }

  const result = await transaction.execute<GrantFactRow>(sql`
    select ledger_id, kind, fact_id, association,
           ordinal::text as ordinal, expires_at_ms::text as expires_at_ms,
           payload, grant_pool_id, grant_account_id, grant_cycle_id
    from usage_ledger.facts as fact
    where ledger_id = ${parsedLedgerId}
      and kind = 'grant'
    order by fact.ordinal asc
  `);
  const found = new Set<string>();
  for (const row of result.rows) {
    const { identity, grant } = readGrantFactRecord(
      row,
      parsedLedgerId,
      loaded.revision,
    );
    const expected = state.grants.get(grant.id);
    const expectedOrdinal = firstEventOrdinalForUsing(
      state,
      (command) =>
        isRecord(command) &&
        command.type === "grant" &&
        isRecord(command.grant) &&
        command.grant.id === grant.id,
    );
    if (
      found.has(grant.id) ||
      !expected ||
      identity.ordinal !== expectedOrdinal ||
      !isDeepStrictEqual(grant, expected)
    ) {
      throw new Error("Usage settlement grant fact does not match journal");
    }
    found.add(grant.id);

    const metadata = [
      row.grant_pool_id,
      row.grant_account_id,
      row.grant_cycle_id,
    ];
    const allNull = metadata.every((value) => value === null);
    const allExact =
      row.grant_pool_id === grant.poolId &&
      row.grant_account_id === grant.accountId &&
      row.grant_cycle_id === grant.cycleId;
    if (!allNull && !allExact) {
      throw new Error(
        "Usage settlement grant index is partially or wrongly set",
      );
    }
    if (head.grantIndexReady && !allExact) {
      throw new Error("Usage settlement ready grant index is incomplete");
    }
    if (allNull) {
      const updated = await transaction.execute<{ fact_id: unknown }>(sql`
        update usage_ledger.facts
        set grant_pool_id = ${grant.poolId},
            grant_account_id = ${grant.accountId},
            grant_cycle_id = ${grant.cycleId}
        where ledger_id = ${parsedLedgerId}
          and kind = 'grant'
          and fact_id = ${grant.id}
          and association = ''
          and grant_pool_id is null
          and grant_account_id is null
          and grant_cycle_id is null
        returning fact_id
      `);
      if (updated.rows.length !== 1 || updated.rows[0]?.fact_id !== grant.id) {
        throw new Error("Usage settlement grant index backfill failed");
      }
    }
  }
  if (
    found.size !== state.grants.size ||
    [...state.grants.keys()].some((grantId) => !found.has(grantId))
  ) {
    throw new Error("Usage settlement grant index coverage mismatch");
  }

  if (!head.grantIndexReady) {
    const marked = await transaction.execute<{ revision: unknown }>(sql`
      update usage_ledger.projection_heads
      set grant_index_ready = true
      where ledger_id = ${parsedLedgerId}
        and revision = ${head.revision}
        and grant_index_ready = false
      returning revision::text as revision
    `);
    if (
      marked.rows.length !== 1 ||
      readRevision(marked.rows[0]?.revision, "updated slice revision") !==
        head.revision
    ) {
      throw new Error("Usage settlement grant index readiness update failed");
    }
  }
  return { revision: loaded.revision, grantCount: found.size };
}

async function readSettlementStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  valuationCount: number,
  operationId: string,
): Promise<SliceRead> {
  const state = emptyState(revision);
  const operationRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "operation",
    operationId,
  );
  if (!operationRow)
    return {
      state,
      attemptKeys: [],
      operationAttemptKeys: new Map(),
    };

  const target = readOperationPayload(operationRow, ledgerId, revision);
  const grantId = target.record.grantId;
  const grantRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "grant",
    grantId,
  );
  if (!grantRow) throw new Error("Usage settlement slice grant missing");
  const grantIdentity = parseFactRow(grantRow, ledgerId, "grant", revision);
  const grant = grantSchema.parse(structuredClone(grantRow.payload));
  if (
    grantIdentity.factId !== grantId ||
    grantIdentity.association !== "" ||
    grant.id !== grantId
  ) {
    throw new Error("Usage settlement slice grant mismatch");
  }
  state.grants.set(grantId, grant as StateGrant);

  const heldOperationRows = await readFactRowsByAssociationUsing(
    transaction,
    ledgerId,
    "operation",
    grantId,
  );
  for (const row of heldOperationRows) {
    const held = readOperationPayload(row, ledgerId, revision, grantId);
    if (!held.record.held) {
      throw new Error("Usage settlement held-operation filter mismatch");
    }
    const prior = state.operations.get(held.factId);
    if (prior && !isDeepStrictEqual(prior, held.record)) {
      throw new Error("Usage settlement duplicate operation mismatch");
    }
    state.operations.set(held.factId, held.record);
  }
  const priorTarget = state.operations.get(operationId);
  if (priorTarget && !isDeepStrictEqual(priorTarget, target.record)) {
    throw new Error("Usage settlement target operation mismatch");
  }
  state.operations.set(operationId, target.record);

  const entryRows = await readFactRowsByAssociationUsing(
    transaction,
    ledgerId,
    "entry",
    grantId,
  );
  let previousEntryOrdinal = 0;
  for (const row of entryRows) {
    const identity = parseFactRow(row, ledgerId, "entry", revision);
    if (
      identity.association !== grantId ||
      identity.ordinal <= previousEntryOrdinal
    ) {
      throw new Error("Usage settlement entry order mismatch");
    }
    previousEntryOrdinal = identity.ordinal;
    const entry = entrySchema.parse(structuredClone(row.payload));
    if (entry.id !== identity.factId || entry.grantId !== grantId) {
      throw new Error("Usage settlement entry identity mismatch");
    }
    state.entries.push(entry as StateEntry);
  }

  const attemptRows = await readFactRowsByAssociationUsing(
    transaction,
    ledgerId,
    "attempt",
    operationId,
  );
  const observedAttemptKeys = new Set<string>();
  const observedValuationIndices = new Set<number>();
  const neededRateVersions = new Set<string>();
  for (const row of attemptRows) {
    const identity = parseFactRow(row, ledgerId, "attempt", revision);
    if (
      identity.association !== operationId ||
      observedAttemptKeys.has(identity.factId)
    ) {
      throw new Error("Usage settlement attempt identity mismatch");
    }
    const payload = z
      .object({ current: attemptSchema, observation: observationEventSchema })
      .strict()
      .parse(structuredClone(row.payload));
    const observation = payload.observation.observation;
    if (
      payload.current.current !== payload.observation.id ||
      observation.operationId !== operationId ||
      identity.factId !== attemptKeyForObservation(observation)
    ) {
      throw new Error("Usage settlement current attempt binding mismatch");
    }
    const globalValuationIndex = readRevision(
      payload.current.valuationIndex,
      "attempt valuation index",
    );
    if (observedValuationIndices.has(globalValuationIndex)) {
      throw new Error("Usage settlement duplicate valuation index");
    }
    const valuation = await readValuationFactUsing(
      transaction,
      ledgerId,
      revision,
      valuationCount,
      globalValuationIndex,
      identity.factId,
      payload.observation.id,
    );
    const localValuationIndex = state.valuations.length;
    state.valuations.push(valuation);
    observedValuationIndices.add(globalValuationIndex);
    observedAttemptKeys.add(identity.factId);
    neededRateVersions.add(observation.rateVersion);
    const existingObservation = state.observations.get(payload.observation.id);
    if (
      existingObservation &&
      !isDeepStrictEqual(existingObservation, payload.observation)
    ) {
      throw new Error("Usage settlement observation identity mismatch");
    }
    state.attempts.set(identity.factId, {
      ...payload.current,
      valuationIndex: localValuationIndex,
    } as StateAttempt);
    state.observations.set(
      payload.observation.id,
      payload.observation as StateObservation,
    );
  }
  const expectedAttemptKeys = new Set(target.attemptKeys);
  if (
    expectedAttemptKeys.size !== target.attemptKeys.length ||
    expectedAttemptKeys.size !== observedAttemptKeys.size ||
    [...expectedAttemptKeys].some(
      (attemptKey) => !observedAttemptKeys.has(attemptKey),
    )
  ) {
    throw new Error("Usage settlement attempt-key closure mismatch");
  }

  const policyRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "policy",
    grant.policyVersion,
  );
  if (policyRow) {
    const policyIdentity = parseFactRow(
      policyRow,
      ledgerId,
      "policy",
      revision,
    );
    const policy = policySchema.parse(structuredClone(policyRow.payload));
    if (
      policyIdentity.association !== "" ||
      policy.version !== grant.policyVersion
    ) {
      throw new Error("Usage settlement policy identity mismatch");
    }
    state.policies.set(policy.version, policy as StatePolicy);
  }

  for (const rateVersion of neededRateVersions) {
    const rateRow = await readFactByIdUsing(
      transaction,
      ledgerId,
      "rate",
      rateVersion,
    );
    if (!rateRow) continue;
    const rateIdentity = parseFactRow(rateRow, ledgerId, "rate", revision);
    const rate = rateSchema.parse(structuredClone(rateRow.payload));
    if (rateIdentity.association !== "" || rate.version !== rateVersion) {
      throw new Error("Usage settlement rate identity mismatch");
    }
    state.rates.set(rate.version, rate as StateRate);
  }

  return {
    state,
    grantId,
    attemptKeys: target.attemptKeys,
    operationAttemptKeys: new Map([[operationId, target.attemptKeys]]),
  };
}

async function readReserveStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  command: z.infer<typeof reserveCommandInputSchema>,
): Promise<SliceRead> {
  const state = emptyState(revision);
  const operationAttemptKeys = new Map<string, readonly string[]>();
  const targetOperation = await readOperationFactUsing(
    transaction,
    ledgerId,
    revision,
    command.operationId,
  );
  if (targetOperation) {
    state.operations.set(command.operationId, targetOperation.record);
    operationAttemptKeys.set(command.operationId, targetOperation.attemptKeys);
    return {
      state,
      attemptKeys: targetOperation.attemptKeys,
      operationAttemptKeys,
    };
  }

  const grantRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "grant",
    command.grantId,
  );
  if (!grantRow) {
    return { state, attemptKeys: [], operationAttemptKeys };
  }
  const grantIdentity = parseFactRow(grantRow, ledgerId, "grant", revision);
  const grant = grantSchema.parse(structuredClone(grantRow.payload));
  if (
    grantIdentity.factId !== command.grantId ||
    grantIdentity.association !== "" ||
    grant.id !== command.grantId
  ) {
    throw new Error("Usage settlement reserve grant mismatch");
  }
  state.grants.set(grant.id, grant as StateGrant);

  const operationFacts = new Map<string, OperationFact>();
  const mergeOperations = (incoming: readonly OperationFact[]) => {
    for (const operation of incoming) {
      const previous = operationFacts.get(operation.factId);
      if (
        previous &&
        (!isDeepStrictEqual(previous.record, operation.record) ||
          !isDeepStrictEqual(previous.attemptKeys, operation.attemptKeys) ||
          previous.expiresAtMs !== operation.expiresAtMs)
      ) {
        throw new Error("Usage settlement duplicate operation mismatch");
      }
      operationFacts.set(operation.factId, operation);
    }
  };
  const heldOperationRows = await readFactRowsByAssociationUsing(
    transaction,
    ledgerId,
    "operation",
    command.grantId,
  );
  mergeOperations(
    heldOperationRows.map((row) => {
      const operation = readOperationPayload(
        row,
        ledgerId,
        revision,
        command.grantId,
      );
      if (!operation.record.held) {
        throw new Error("Usage settlement held-operation filter mismatch");
      }
      return operation;
    }),
  );
  mergeOperations(
    await readDueOperationFactsUsing(
      transaction,
      ledgerId,
      revision,
      expiresAtMilliseconds(command.at),
    ),
  );

  const entryRows = await readFactRowsByAssociationUsing(
    transaction,
    ledgerId,
    "entry",
    command.grantId,
  );
  let previousEntryOrdinal = 0;
  for (const row of entryRows) {
    const identity = parseFactRow(row, ledgerId, "entry", revision);
    if (
      identity.association !== command.grantId ||
      identity.ordinal <= previousEntryOrdinal
    ) {
      throw new Error("Usage settlement reserve entry order mismatch");
    }
    previousEntryOrdinal = identity.ordinal;
    const entry = entrySchema.parse(structuredClone(row.payload));
    if (entry.id !== identity.factId || entry.grantId !== command.grantId) {
      throw new Error("Usage settlement reserve entry identity mismatch");
    }
    state.entries.push(entry as StateEntry);
  }

  const orderedOperations = [...operationFacts.values()].sort(
    (left, right) =>
      left.ordinal - right.ordinal || left.factId.localeCompare(right.factId),
  );
  for (const operation of orderedOperations) {
    state.operations.set(operation.factId, operation.record);
    operationAttemptKeys.set(operation.factId, operation.attemptKeys);
  }

  const attemptKeys = await readOperationAttemptKeysUsing(
    transaction,
    ledgerId,
    revision,
    command.operationId,
    state,
  );
  operationAttemptKeys.set(command.operationId, attemptKeys);
  return { state, grantId: command.grantId, attemptKeys, operationAttemptKeys };
}

async function readObserveStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  valuationCount: number,
  command: z.infer<typeof observeCommandInputSchema>,
): Promise<ObserveSliceRead> {
  const state = emptyState(revision);
  const observation = command.observation;
  const attemptKey = attemptKeyForObservation(observation);
  let previousGlobalValuationIndex: number | undefined;
  let previousAttemptOperationId: string | undefined;
  const operationAttemptKeys = new Map<string, readonly string[]>();

  const currentAttemptRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "attempt",
    attemptKey,
  );
  if (currentAttemptRow) {
    const identity = parseFactRow(
      currentAttemptRow,
      ledgerId,
      "attempt",
      revision,
    );
    const payload = z
      .object({ current: attemptSchema, observation: observationEventSchema })
      .strict()
      .parse(structuredClone(currentAttemptRow.payload));
    if (
      identity.factId !== attemptKey ||
      identity.association !== payload.observation.observation.operationId ||
      attemptKeyForObservation(payload.observation.observation) !==
        attemptKey ||
      payload.current.current !== payload.observation.id
    ) {
      throw new Error("Usage settlement current attempt identity mismatch");
    }
    previousAttemptOperationId = payload.observation.observation.operationId;
    previousGlobalValuationIndex = readRevision(
      payload.current.valuationIndex,
      "attempt valuation index",
    );
    const currentValuation = await readValuationFactUsing(
      transaction,
      ledgerId,
      revision,
      valuationCount,
      previousGlobalValuationIndex,
      attemptKey,
      payload.observation.id,
    );
    state.observations.set(
      payload.observation.id,
      payload.observation as StateObservation,
    );
    state.valuations.push(currentValuation);
    state.attempts.set(attemptKey, {
      ...payload.current,
      valuationIndex: 0,
    } as StateAttempt);
  }

  const sequenceFactId = observationSequenceFactId(
    attemptKey,
    observation.sequence,
  );
  const sequenceRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "observation_sequence",
    sequenceFactId,
  );
  let sequenceObservation: StateObservation | undefined;
  if (sequenceRow) {
    sequenceObservation = parseObservationSequenceFact(
      sequenceRow,
      ledgerId,
      revision,
      attemptKey,
      observation.sequence,
    );
    const existing = state.observations.get(sequenceObservation.id);
    if (existing && !isDeepStrictEqual(existing, sequenceObservation)) {
      throw new Error("Usage settlement sequence observation mismatch");
    }
    state.observations.set(sequenceObservation.id, sequenceObservation);
  }
  if (
    currentAttemptRow &&
    state.observations.get(
      (state.attempts.get(attemptKey) as StateAttempt).current,
    )?.observation.sequence === observation.sequence &&
    !sequenceObservation
  ) {
    throw new Error("Usage settlement current sequence fact missing");
  }
  if (
    sequenceObservation &&
    currentAttemptRow &&
    sequenceObservation.observation.sequence ===
      (
        state.observations.get(
          (state.attempts.get(attemptKey) as StateAttempt).current,
        ) as StateObservation
      ).observation.sequence &&
    sequenceObservation.id !==
      (state.attempts.get(attemptKey) as StateAttempt).current
  ) {
    throw new Error("Usage settlement current sequence identity mismatch");
  }

  const rateRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "rate",
    observation.rateVersion,
  );
  if (rateRow) {
    const identity = parseFactRow(rateRow, ledgerId, "rate", revision);
    const rate = rateSchema.parse(structuredClone(rateRow.payload));
    if (
      identity.association !== "" ||
      rate.version !== observation.rateVersion
    ) {
      throw new Error("Usage settlement observed rate identity mismatch");
    }
    state.rates.set(rate.version, rate as StateRate);
  }

  const operation = await readOperationFactUsing(
    transaction,
    ledgerId,
    revision,
    observation.operationId,
  );
  if (operation) {
    if (
      previousAttemptOperationId === observation.operationId &&
      !operation.attemptKeys.includes(attemptKey)
    ) {
      throw new Error(
        "Usage settlement operation attempt-key closure mismatch",
      );
    }
    state.operations.set(operation.factId, operation.record);
    operationAttemptKeys.set(operation.factId, operation.attemptKeys);
  }

  return {
    state,
    attemptKeys: operation?.attemptKeys ?? [],
    operationAttemptKeys,
    attemptKey,
    sequenceFactExisted: sequenceRow !== undefined,
    ...(previousGlobalValuationIndex !== undefined
      ? { previousGlobalValuationIndex }
      : {}),
  };
}

async function readReconcileStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  valuationCount: number,
  command: z.infer<typeof reconcileCommandInputSchema>,
): Promise<ReconcileSliceRead> {
  const state = emptyState(revision);
  const attemptKey = `${command.provider}/${command.attemptId}`;
  const currentAttemptRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "attempt",
    attemptKey,
  );
  if (!currentAttemptRow) {
    return {
      state,
      attemptKeys: [],
      operationAttemptKeys: new Map(),
      attemptKey,
    };
  }
  const identity = parseFactRow(
    currentAttemptRow,
    ledgerId,
    "attempt",
    revision,
  );
  const payload = z
    .object({ current: attemptSchema, observation: observationEventSchema })
    .strict()
    .parse(structuredClone(currentAttemptRow.payload));
  const observation = payload.observation.observation;
  if (
    identity.factId !== attemptKey ||
    identity.association !== observation.operationId ||
    attemptKeyForObservation(observation) !== attemptKey ||
    payload.current.current !== payload.observation.id
  ) {
    throw new Error("Usage settlement reconcile attempt identity mismatch");
  }
  const previousGlobalValuationIndex = readRevision(
    payload.current.valuationIndex,
    "attempt valuation index",
  );
  const valuation = await readValuationFactUsing(
    transaction,
    ledgerId,
    revision,
    valuationCount,
    previousGlobalValuationIndex,
    attemptKey,
    payload.observation.id,
  );
  const sequenceRow = await readFactByIdUsing(
    transaction,
    ledgerId,
    "observation_sequence",
    observationSequenceFactId(attemptKey, observation.sequence),
  );
  if (!sequenceRow) {
    throw new Error("Usage settlement reconcile observation sequence missing");
  }
  const sequenceObservation = parseObservationSequenceFact(
    sequenceRow,
    ledgerId,
    revision,
    attemptKey,
    observation.sequence,
  );
  if (!isDeepStrictEqual(sequenceObservation, payload.observation)) {
    throw new Error("Usage settlement reconcile observation mismatch");
  }
  state.observations.set(
    payload.observation.id,
    payload.observation as StateObservation,
  );
  state.valuations.push(valuation);
  state.attempts.set(attemptKey, {
    ...payload.current,
    valuationIndex: 0,
  } as StateAttempt);
  const rate = await readRateFactUsing(
    transaction,
    ledgerId,
    revision,
    observation.rateVersion,
  );
  if (rate) state.rates.set(rate.version, rate);

  return {
    state,
    attemptKeys: [],
    operationAttemptKeys: new Map(),
    attemptKey,
    currentObservation: payload.observation as StateObservation,
    previousGlobalValuationIndex,
  };
}

async function readExpireStateUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  revision: number,
  atMs: number,
): Promise<SliceRead> {
  const state = emptyState(revision);
  const operationAttemptKeys = new Map<string, readonly string[]>();
  const dueOperations = await readDueOperationFactsUsing(
    transaction,
    ledgerId,
    revision,
    atMs,
  );
  for (const operation of dueOperations) {
    if (!operation.record.held) {
      throw new Error("Usage settlement due-operation held mismatch");
    }
    state.operations.set(operation.factId, operation.record);
    operationAttemptKeys.set(operation.factId, operation.attemptKeys);
  }
  return { state, attemptKeys: [], operationAttemptKeys };
}

async function appendUsageCommandUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  previousRevision: number,
  nextRevision: number,
  previousValuationCount: number,
  nextValuationCount: number,
  eventId: string,
  entry: JournalEntry,
  operationChanges: readonly OperationChange[],
  attemptChanges: readonly AttemptChange[],
  newFacts: readonly FactInsert[],
  newEntry?: StateEntry,
): Promise<void> {
  const encoded = encodePortableUsageJournalEntry(entry);
  const updatedLedger = await transaction.execute<{ revision: unknown }>(sql`
    update usage_ledger.scopes
    set revision = ${nextRevision}
    where ledger_id = ${ledgerId}
      and revision = ${previousRevision}
    returning revision::text as revision
  `);
  if (
    updatedLedger.rows.length !== 1 ||
    readRevision(updatedLedger.rows[0]?.revision, "updated ledger revision") !==
      nextRevision
  ) {
    throw new Error("Usage ledger revision conflict");
  }

  await transaction.execute(sql`
    insert into usage_ledger.receipts
      (ledger_id, ordinal, event_id, entry)
    values
      (${ledgerId}, ${nextRevision}, ${eventId}, ${encoded.serialized}::jsonb)
  `);

  const operationIds = new Set<string>();
  for (const operationChange of operationChanges) {
    if (operationIds.has(operationChange.operationId)) {
      throw new Error("Usage settlement duplicate operation change");
    }
    operationIds.add(operationChange.operationId);
    const operationPayload = {
      record: operationChange.record,
      attemptKeys: operationChange.attemptKeys,
    };
    const expiresAtMs = expiresAtMilliseconds(operationChange.record.expiresAt);
    if (operationChange.isNew) {
      await insertSliceFactUsing(
        transaction,
        ledgerId,
        "operation",
        operationChange.operationId,
        operationChange.grantId,
        nextRevision,
        {
          record: operationChange.record,
          attemptKeys: operationChange.attemptKeys,
        },
        expiresAtMs,
      );
    } else {
      const { serialized: serializedOperation } =
        encodePortableUsageFactPayload("operation", operationPayload);
      const updatedOperation = await transaction.execute<{
        fact_id: unknown;
      }>(sql`
        update usage_ledger.facts
        set expires_at_ms = ${expiresAtMs},
            payload = ${serializedOperation}::jsonb
        where ledger_id = ${ledgerId}
          and kind = 'operation'
          and fact_id = ${operationChange.operationId}
          and association = ${operationChange.grantId}
        returning fact_id
      `);
      if (
        updatedOperation.rows.length !== 1 ||
        updatedOperation.rows[0]?.fact_id !== operationChange.operationId
      ) {
        throw new Error("Usage settlement operation slice update failed");
      }
    }
  }

  const attemptIds = new Set<string>();
  for (const attemptChange of attemptChanges) {
    if (attemptIds.has(attemptChange.attemptKey)) {
      throw new Error("Usage settlement duplicate attempt change");
    }
    attemptIds.add(attemptChange.attemptKey);
    const payload = {
      current: attemptChange.current,
      observation: attemptChange.observation,
    };
    if (attemptChange.isNew) {
      await insertSliceFactUsing(
        transaction,
        ledgerId,
        "attempt",
        attemptChange.attemptKey,
        attemptChange.operationId,
        nextRevision,
        payload,
      );
    } else {
      const { serialized: serializedPayload } = encodePortableUsageFactPayload(
        "attempt",
        payload,
      );
      const updatedAttempt = await transaction.execute<{ fact_id: unknown }>(
        sql`
          update usage_ledger.facts
          set ordinal = ${nextRevision}, payload = ${serializedPayload}::jsonb
          where ledger_id = ${ledgerId}
            and kind = 'attempt'
            and fact_id = ${attemptChange.attemptKey}
            and association = ${attemptChange.operationId}
          returning fact_id
        `,
      );
      if (
        updatedAttempt.rows.length !== 1 ||
        updatedAttempt.rows[0]?.fact_id !== attemptChange.attemptKey
      ) {
        throw new Error("Usage settlement attempt slice update failed");
      }
    }
  }

  for (const fact of newFacts) {
    await insertSliceFactUsing(
      transaction,
      ledgerId,
      fact.kind,
      fact.factId,
      fact.association,
      fact.ordinal,
      fact.payload,
    );
  }

  if (newEntry) {
    if (
      newEntry.id !== eventId ||
      (newEntry.kind !== "settlement" && newEntry.kind !== "adjustment")
    ) {
      throw new Error("Usage settlement entry identity mismatch");
    }
    await insertSliceFactUsing(
      transaction,
      ledgerId,
      "entry",
      newEntry.id,
      newEntry.grantId,
      nextRevision,
      newEntry,
    );
  }

  const updatedHead = await transaction.execute<{ revision: unknown }>(sql`
    update usage_ledger.projection_heads
    set revision = ${nextRevision}, valuation_count = ${nextValuationCount}
    where ledger_id = ${ledgerId}
      and revision = ${previousRevision}
      and valuation_count = ${previousValuationCount}
    returning revision::text as revision
  `);
  if (
    updatedHead.rows.length !== 1 ||
    readRevision(updatedHead.rows[0]?.revision, "updated slice revision") !==
      nextRevision
  ) {
    throw new Error("Usage settlement slice revision conflict");
  }
}

function assertSettlementOnlyChanges(
  before: State,
  after: State,
  operationId: string,
): Readonly<{
  operationChanged: boolean;
  newEntry?: StateEntry;
}> {
  if (
    !isDeepStrictEqual(after.rates, before.rates) ||
    !isDeepStrictEqual(after.policies, before.policies) ||
    !isDeepStrictEqual(after.grants, before.grants) ||
    !isDeepStrictEqual(after.attempts, before.attempts) ||
    !isDeepStrictEqual(after.observations, before.observations) ||
    !isDeepStrictEqual(after.valuations, before.valuations)
  ) {
    throw new Error("Usage settlement changed unrelated facts");
  }
  const priorOtherOperations = new Map(
    [...before.operations].filter(([id]) => id !== operationId),
  );
  const nextOtherOperations = new Map(
    [...after.operations].filter(([id]) => id !== operationId),
  );
  if (!isDeepStrictEqual(nextOtherOperations, priorOtherOperations)) {
    throw new Error("Usage settlement changed another operation");
  }
  const beforeOperation = before.operations.get(operationId);
  const afterOperation = after.operations.get(operationId);
  if ((beforeOperation === undefined) !== (afterOperation === undefined)) {
    throw new Error("Usage settlement changed target operation identity");
  }
  const operationChanged = !isDeepStrictEqual(beforeOperation, afterOperation);
  if (
    after.entries.length < before.entries.length ||
    after.entries.length > before.entries.length + 1 ||
    !isDeepStrictEqual(
      after.entries.slice(0, before.entries.length),
      before.entries,
    )
  ) {
    throw new Error("Usage settlement changed prior entries");
  }
  const newEntry = after.entries.at(-1);
  if (after.entries.length === before.entries.length) {
    if (!isDeepStrictEqual(after.entries, before.entries)) {
      throw new Error("Usage settlement entry list mismatch");
    }
    return { operationChanged };
  }
  if (
    !newEntry ||
    newEntry.id !== after.events.keys().next().value ||
    newEntry.operationId !== operationId ||
    newEntry.kind !== "settlement"
  ) {
    throw new Error("Usage settlement appended an unexpected entry");
  }
  return { operationChanged, newEntry };
}

function assertObserveOnlyChanges(
  before: State,
  after: State,
  command: z.infer<typeof observeCommandInputSchema>,
  slice: ObserveSliceRead,
  result: unknown,
  eventId: string,
  previousValuationCount: number,
  nextRevision: number,
): Readonly<{
  operationChanges: readonly OperationChange[];
  attemptChanges: readonly AttemptChange[];
  newFacts: readonly FactInsert[];
  nextValuationCount: number;
}> {
  if (
    !isDeepStrictEqual(after.rates, before.rates) ||
    !isDeepStrictEqual(after.policies, before.policies) ||
    !isDeepStrictEqual(after.grants, before.grants) ||
    !isDeepStrictEqual(after.entries, before.entries)
  ) {
    throw new Error("Usage observe changed unrelated facts");
  }

  const attemptKey = slice.attemptKey;
  const otherBeforeAttempts = new Map(
    [...before.attempts].filter(([key]) => key !== attemptKey),
  );
  const otherAfterAttempts = new Map(
    [...after.attempts].filter(([key]) => key !== attemptKey),
  );
  if (!isDeepStrictEqual(otherAfterAttempts, otherBeforeAttempts)) {
    throw new Error("Usage observe changed another attempt");
  }

  const observationsBefore = new Map(before.observations);
  const observationsAfter = new Map(after.observations);
  const newObservation = observationsAfter.get(eventId);
  observationsAfter.delete(eventId);
  if (!isDeepStrictEqual(observationsAfter, observationsBefore)) {
    throw new Error("Usage observe changed a prior observation");
  }
  if (
    newObservation &&
    (newObservation.id !== eventId ||
      newObservation.observation.operationId !==
        command.observation.operationId ||
      attemptKeyForObservation(newObservation.observation) !== attemptKey ||
      newObservation.observation.sequence !== command.observation.sequence)
  ) {
    throw new Error("Usage observe new observation binding mismatch");
  }

  if (
    after.valuations.length < before.valuations.length ||
    after.valuations.length > before.valuations.length + 1 ||
    !isDeepStrictEqual(
      after.valuations.slice(0, before.valuations.length),
      before.valuations,
    )
  ) {
    throw new Error("Usage observe changed prior valuations");
  }
  const valuationAdded =
    after.valuations.length === before.valuations.length + 1;

  const previousAttempt = before.attempts.get(attemptKey);
  const nextAttempt = after.attempts.get(attemptKey);
  const attemptChanged = !isDeepStrictEqual(previousAttempt, nextAttempt);
  const status = isRecord(result) ? result.status : undefined;
  if (
    (status === "observed" &&
      (!newObservation || !attemptChanged || !valuationAdded)) ||
    (status === "stale_observation" &&
      (!newObservation || attemptChanged || valuationAdded)) ||
    (status === "duplicate_observation" &&
      (newObservation || attemptChanged || valuationAdded)) ||
    (status === "rejected" &&
      (newObservation || attemptChanged || valuationAdded)) ||
    ![
      "observed",
      "stale_observation",
      "duplicate_observation",
      "rejected",
    ].includes(String(status))
  ) {
    throw new Error("Usage observe result and state mismatch");
  }

  const previousOperation = before.operations.get(
    command.observation.operationId,
  );
  const nextOperation = after.operations.get(command.observation.operationId);
  const otherBeforeOperations = new Map(
    [...before.operations].filter(
      ([operationId]) => operationId !== command.observation.operationId,
    ),
  );
  const otherAfterOperations = new Map(
    [...after.operations].filter(
      ([operationId]) => operationId !== command.observation.operationId,
    ),
  );
  if (!isDeepStrictEqual(otherBeforeOperations, otherAfterOperations)) {
    throw new Error("Usage observe changed another operation");
  }
  if (
    (previousOperation === undefined) !== (nextOperation === undefined) ||
    (previousOperation &&
      nextOperation &&
      !isDeepStrictEqual(nextOperation, {
        ...previousOperation,
        needsReview:
          previousOperation.needsReview ||
          (status === "observed" &&
            (previousOperation.status === "released" ||
              previousOperation.status === "settled")),
      }))
  ) {
    throw new Error("Usage observe operation update mismatch");
  }

  const operationChanges: OperationChange[] = [];
  const targetAttemptKeys = slice.operationAttemptKeys.get(
    command.observation.operationId,
  );
  if (previousOperation && nextOperation && targetAttemptKeys) {
    const attemptKeys = targetAttemptKeys.slice();
    if (status === "observed" && !attemptKeys.includes(attemptKey)) {
      attemptKeys.push(attemptKey);
      attemptKeys.sort((left, right) => left.localeCompare(right));
    }
    if (
      !isDeepStrictEqual(previousOperation, nextOperation) ||
      !isDeepStrictEqual(targetAttemptKeys, attemptKeys)
    ) {
      operationChanges.push({
        operationId: nextOperation.id,
        grantId: nextOperation.grantId,
        record: nextOperation,
        attemptKeys,
        isNew: false,
      });
    }
  } else if (previousOperation || nextOperation) {
    throw new Error("Usage observe operation attempt binding missing");
  }

  const attemptChanges: AttemptChange[] = [];
  if (attemptChanged) {
    if (!nextAttempt || !newObservation || nextAttempt.current !== eventId) {
      throw new Error("Usage observe current attempt update mismatch");
    }
    const globalValuationIndex = previousValuationCount;
    const payload = {
      current: nextAttempt,
      observation: newObservation,
    };
    attemptChanges.push({
      attemptKey,
      operationId: command.observation.operationId,
      current: {
        ...payload.current,
        valuationIndex: globalValuationIndex,
      } as StateAttempt,
      observation: payload.observation as StateObservation,
      isNew: previousAttempt === undefined,
    });
  }

  const newFacts: FactInsert[] = [];
  if (newObservation) {
    if (slice.sequenceFactExisted) {
      throw new Error("Usage observe overwrote an existing sequence fact");
    }
    newFacts.push({
      kind: "observation_sequence",
      factId: observationSequenceFactId(
        attemptKey,
        newObservation.observation.sequence,
      ),
      association: attemptKey,
      ordinal: nextRevision,
      payload: newObservation,
    });
  }

  let nextValuationCount = previousValuationCount;
  if (valuationAdded) {
    if (!attemptChanged || !newObservation) {
      throw new Error("Usage observe valuation lacks its attempt");
    }
    const localValuation = valuationPayloadSchema.parse(
      structuredClone(after.valuations.at(-1)),
    );
    const expectedPreviousIndex =
      previousAttempt === undefined ? null : slice.previousGlobalValuationIndex;
    if (
      (previousAttempt !== undefined && expectedPreviousIndex === undefined) ||
      localValuation.eventId !== eventId ||
      localValuation.observationId !== eventId ||
      localValuation.previousIndex !==
        (previousAttempt === undefined ? null : 0)
    ) {
      throw new Error("Usage observe valuation binding mismatch");
    }
    const globalValuationIndex = previousValuationCount;
    newFacts.push({
      kind: "valuation",
      factId: String(globalValuationIndex),
      association: attemptKey,
      ordinal: nextRevision,
      payload: {
        ...localValuation,
        previousIndex: expectedPreviousIndex ?? null,
      },
    });
    nextValuationCount += 1;
    if (!Number.isSafeInteger(nextValuationCount)) {
      throw new Error("Usage settlement valuation count is outside safe range");
    }
  }

  return {
    operationChanges,
    attemptChanges,
    newFacts,
    nextValuationCount,
  };
}

function assertRateOnlyChanges(
  before: State,
  after: State,
  command: z.infer<typeof rateCommandInputSchema>,
  result: unknown,
  nextRevision: number,
): readonly FactInsert[] {
  if (
    !isDeepStrictEqual(after.policies, before.policies) ||
    !isDeepStrictEqual(after.grants, before.grants) ||
    !isDeepStrictEqual(after.operations, before.operations) ||
    !isDeepStrictEqual(after.observations, before.observations) ||
    !isDeepStrictEqual(after.attempts, before.attempts) ||
    !isDeepStrictEqual(after.valuations, before.valuations) ||
    !isDeepStrictEqual(after.entries, before.entries)
  ) {
    throw new Error("Usage rate changed unrelated facts");
  }
  const previous = before.rates.get(command.rate.version);
  const next = after.rates.get(command.rate.version);
  const otherBeforeRates = new Map(
    [...before.rates].filter(([version]) => version !== command.rate.version),
  );
  const otherAfterRates = new Map(
    [...after.rates].filter(([version]) => version !== command.rate.version),
  );
  if (!isDeepStrictEqual(otherAfterRates, otherBeforeRates)) {
    throw new Error("Usage rate changed another rate");
  }
  const status = isRecord(result) ? result.status : undefined;
  if (status === "rejected") {
    if (!isDeepStrictEqual(previous, next)) {
      throw new Error("Rejected usage rate changed its version");
    }
    return [];
  }
  if (status !== "registered" || !next) {
    throw new Error("Usage rate registration result mismatch");
  }
  if (previous) {
    if (!isDeepStrictEqual(previous, next)) {
      throw new Error("Usage rate registration changed an immutable version");
    }
    return [];
  }
  if (!isDeepStrictEqual(next, command.rate)) {
    throw new Error("Usage rate registration payload mismatch");
  }
  return [
    {
      kind: "rate",
      factId: command.rate.version,
      association: "",
      ordinal: nextRevision,
      payload: next,
    },
  ];
}

function assertPolicyOnlyChanges(
  before: State,
  after: State,
  command: z.infer<typeof policyCommandInputSchema>,
  result: unknown,
  nextRevision: number,
): readonly FactInsert[] {
  if (
    !isDeepStrictEqual(after.rates, before.rates) ||
    !isDeepStrictEqual(after.grants, before.grants) ||
    !isDeepStrictEqual(after.operations, before.operations) ||
    !isDeepStrictEqual(after.observations, before.observations) ||
    !isDeepStrictEqual(after.attempts, before.attempts) ||
    !isDeepStrictEqual(after.valuations, before.valuations) ||
    !isDeepStrictEqual(after.entries, before.entries)
  ) {
    throw new Error("Usage policy changed unrelated facts");
  }
  const previous = before.policies.get(command.policy.version);
  const next = after.policies.get(command.policy.version);
  const otherBeforePolicies = new Map(
    [...before.policies].filter(
      ([version]) => version !== command.policy.version,
    ),
  );
  const otherAfterPolicies = new Map(
    [...after.policies].filter(
      ([version]) => version !== command.policy.version,
    ),
  );
  if (!isDeepStrictEqual(otherAfterPolicies, otherBeforePolicies)) {
    throw new Error("Usage policy changed another policy");
  }
  const status = isRecord(result) ? result.status : undefined;
  if (status === "rejected") {
    if (!isDeepStrictEqual(previous, next)) {
      throw new Error("Rejected usage policy changed its version");
    }
    return [];
  }
  if (status !== "registered" || !next) {
    throw new Error("Usage policy registration result mismatch");
  }
  if (previous) {
    if (!isDeepStrictEqual(previous, next)) {
      throw new Error("Usage policy registration changed an immutable version");
    }
    return [];
  }
  if (!isDeepStrictEqual(next, command.policy)) {
    throw new Error("Usage policy registration payload mismatch");
  }
  return [
    {
      kind: "policy",
      factId: command.policy.version,
      association: "",
      ordinal: nextRevision,
      payload: next,
    },
  ];
}

function assertGrantOnlyChanges(
  before: State,
  after: State,
  command: z.infer<typeof grantCommandInputSchema>,
  result: unknown,
  nextRevision: number,
): readonly FactInsert[] {
  if (
    !isDeepStrictEqual(after.rates, before.rates) ||
    !isDeepStrictEqual(after.policies, before.policies) ||
    !isDeepStrictEqual(after.operations, before.operations) ||
    !isDeepStrictEqual(after.observations, before.observations) ||
    !isDeepStrictEqual(after.attempts, before.attempts) ||
    !isDeepStrictEqual(after.valuations, before.valuations) ||
    !isDeepStrictEqual(after.entries, before.entries)
  ) {
    throw new Error("Usage grant changed unrelated facts");
  }
  const previous = before.grants.get(command.grant.id);
  const next = after.grants.get(command.grant.id);
  const otherBeforeGrants = new Map(
    [...before.grants].filter(([grantId]) => grantId !== command.grant.id),
  );
  const otherAfterGrants = new Map(
    [...after.grants].filter(([grantId]) => grantId !== command.grant.id),
  );
  if (!isDeepStrictEqual(otherAfterGrants, otherBeforeGrants)) {
    throw new Error("Usage grant changed another grant");
  }
  const status = isRecord(result) ? result.status : undefined;
  if (status === "rejected") {
    if (!isDeepStrictEqual(previous, next)) {
      throw new Error("Rejected usage grant changed its identity");
    }
    return [];
  }
  if (status !== "registered" || !next) {
    throw new Error("Usage grant registration result mismatch");
  }
  if (previous) {
    if (!isDeepStrictEqual(previous, next)) {
      throw new Error("Usage grant registration changed an immutable identity");
    }
    return [];
  }
  if (!isDeepStrictEqual(next, command.grant)) {
    throw new Error("Usage grant registration payload mismatch");
  }
  return [
    {
      kind: "grant",
      factId: command.grant.id,
      association: "",
      ordinal: nextRevision,
      payload: next,
    },
  ];
}

function assertReleaseOnlyChanges(
  before: State,
  after: State,
  slice: SliceRead,
  command: z.infer<typeof releaseCommandInputSchema>,
  result: unknown,
): readonly OperationChange[] {
  if (
    !isDeepStrictEqual(after.rates, before.rates) ||
    !isDeepStrictEqual(after.policies, before.policies) ||
    !isDeepStrictEqual(after.grants, before.grants) ||
    !isDeepStrictEqual(after.observations, before.observations) ||
    !isDeepStrictEqual(after.attempts, before.attempts) ||
    !isDeepStrictEqual(after.valuations, before.valuations) ||
    !isDeepStrictEqual(after.entries, before.entries)
  ) {
    throw new Error("Usage release changed unrelated facts");
  }
  const priorOtherOperations = new Map(
    [...before.operations].filter(([id]) => id !== command.operationId),
  );
  const nextOtherOperations = new Map(
    [...after.operations].filter(([id]) => id !== command.operationId),
  );
  if (!isDeepStrictEqual(nextOtherOperations, priorOtherOperations)) {
    throw new Error("Usage release changed another operation");
  }
  const previous = before.operations.get(command.operationId);
  const next = after.operations.get(command.operationId);
  if ((previous === undefined) !== (next === undefined)) {
    throw new Error("Usage release changed target operation identity");
  }
  const status = isRecord(result) ? result.status : undefined;
  if (status === "rejected") {
    if (!isDeepStrictEqual(previous, next)) {
      throw new Error("Rejected usage release changed its operation");
    }
    return [];
  }
  if (status !== "released" || !previous || !next) {
    throw new Error("Usage release result mismatch");
  }
  const expected: StateOperation =
    previous.status === "released"
      ? { ...previous, lastAt: command.at }
      : {
          ...previous,
          lastAt: command.at,
          status: "released",
          held: false,
          terminalEvent: command.eventId,
        };
  if (!isDeepStrictEqual(next, expected)) {
    throw new Error("Usage release operation update mismatch");
  }
  if (isDeepStrictEqual(previous, next)) return [];
  const attemptKeys = slice.operationAttemptKeys.get(command.operationId);
  if (!attemptKeys || !slice.grantId) {
    throw new Error("Usage release operation binding missing");
  }
  return [
    {
      operationId: command.operationId,
      grantId: slice.grantId,
      record: next,
      attemptKeys,
      isNew: false,
    },
  ];
}

function assertReconcileOnlyChanges(
  before: State,
  after: State,
  slice: ReconcileSliceRead,
  result: unknown,
  eventId: string,
  previousValuationCount: number,
  nextRevision: number,
): Readonly<{
  attemptChanges: readonly AttemptChange[];
  newFacts: readonly FactInsert[];
  nextValuationCount: number;
}> {
  if (
    !isDeepStrictEqual(after.rates, before.rates) ||
    !isDeepStrictEqual(after.policies, before.policies) ||
    !isDeepStrictEqual(after.grants, before.grants) ||
    !isDeepStrictEqual(after.operations, before.operations) ||
    !isDeepStrictEqual(after.observations, before.observations) ||
    !isDeepStrictEqual(after.entries, before.entries)
  ) {
    throw new Error("Usage reconcile changed unrelated facts");
  }
  const otherBeforeAttempts = new Map(
    [...before.attempts].filter(([key]) => key !== slice.attemptKey),
  );
  const otherAfterAttempts = new Map(
    [...after.attempts].filter(([key]) => key !== slice.attemptKey),
  );
  if (!isDeepStrictEqual(otherAfterAttempts, otherBeforeAttempts)) {
    throw new Error("Usage reconcile changed another attempt");
  }
  if (
    after.valuations.length < before.valuations.length ||
    after.valuations.length > before.valuations.length + 1 ||
    !isDeepStrictEqual(
      after.valuations.slice(0, before.valuations.length),
      before.valuations,
    )
  ) {
    throw new Error("Usage reconcile changed prior valuations");
  }
  const valuationAdded =
    after.valuations.length === before.valuations.length + 1;
  const previousAttempt = before.attempts.get(slice.attemptKey);
  const nextAttempt = after.attempts.get(slice.attemptKey);
  const attemptChanged = !isDeepStrictEqual(previousAttempt, nextAttempt);
  const status = isRecord(result) ? result.status : undefined;
  if (status === "rejected") {
    if (attemptChanged || valuationAdded) {
      throw new Error("Rejected usage reconcile changed its attempt");
    }
    return {
      attemptChanges: [],
      newFacts: [],
      nextValuationCount: previousValuationCount,
    };
  }
  if (
    (status !== "known" && status !== "unresolved") ||
    !previousAttempt ||
    !nextAttempt ||
    !slice.currentObservation ||
    slice.previousGlobalValuationIndex === undefined ||
    !attemptChanged ||
    !valuationAdded ||
    previousAttempt.current !== nextAttempt.current ||
    nextAttempt.valuationIndex !== before.valuations.length
  ) {
    throw new Error("Usage reconcile current attempt result mismatch");
  }
  const localValuation = valuationPayloadSchema.parse(
    structuredClone(after.valuations.at(-1)),
  );
  if (
    localValuation.eventId !== eventId ||
    localValuation.observationId !== slice.currentObservation.id ||
    localValuation.previousIndex !== previousAttempt.valuationIndex ||
    localValuation.result.status !== status
  ) {
    throw new Error("Usage reconcile valuation binding mismatch");
  }
  const globalValuationIndex = previousValuationCount;
  const attemptChange: AttemptChange = {
    attemptKey: slice.attemptKey,
    operationId: slice.currentObservation.observation.operationId,
    current: {
      ...nextAttempt,
      valuationIndex: globalValuationIndex,
    } as StateAttempt,
    observation: slice.currentObservation,
    isNew: false,
  };
  const newFact: FactInsert = {
    kind: "valuation",
    factId: String(globalValuationIndex),
    association: slice.attemptKey,
    ordinal: nextRevision,
    payload: {
      ...localValuation,
      previousIndex: slice.previousGlobalValuationIndex,
    },
  };
  const nextValuationCount = previousValuationCount + 1;
  if (!Number.isSafeInteger(nextValuationCount)) {
    throw new Error("Usage settlement valuation count is outside safe range");
  }
  return {
    attemptChanges: [attemptChange],
    newFacts: [newFact],
    nextValuationCount,
  };
}

function assertAdjustmentOnlyChanges(
  before: State,
  after: State,
  slice: SliceRead,
  command: z.infer<typeof adjustCommandInputSchema>,
  result: unknown,
  eventId: string,
): Readonly<{
  operationChanged: boolean;
  newEntry?: StateEntry;
}> {
  if (
    !isDeepStrictEqual(after.rates, before.rates) ||
    !isDeepStrictEqual(after.policies, before.policies) ||
    !isDeepStrictEqual(after.grants, before.grants) ||
    !isDeepStrictEqual(after.attempts, before.attempts) ||
    !isDeepStrictEqual(after.observations, before.observations) ||
    !isDeepStrictEqual(after.valuations, before.valuations)
  ) {
    throw new Error("Usage adjustment changed unrelated facts");
  }
  const otherBeforeOperations = new Map(
    [...before.operations].filter(([id]) => id !== command.operationId),
  );
  const otherAfterOperations = new Map(
    [...after.operations].filter(([id]) => id !== command.operationId),
  );
  if (!isDeepStrictEqual(otherAfterOperations, otherBeforeOperations)) {
    throw new Error("Usage adjustment changed another operation");
  }
  const previousOperation = before.operations.get(command.operationId);
  const nextOperation = after.operations.get(command.operationId);
  const status = isRecord(result) ? result.status : undefined;
  if (status !== "adjusted" && status !== "rejected") {
    throw new Error("Usage adjustment result mismatch");
  }
  const expectedOperation =
    status === "adjusted" && previousOperation
      ? { ...previousOperation, lastAt: command.at }
      : previousOperation;
  if (
    (previousOperation === undefined) !== (nextOperation === undefined) ||
    !isDeepStrictEqual(nextOperation, expectedOperation)
  ) {
    throw new Error("Usage adjustment operation mismatch");
  }

  if (
    after.entries.length < before.entries.length ||
    after.entries.length > before.entries.length + 1 ||
    !isDeepStrictEqual(
      after.entries.slice(0, before.entries.length),
      before.entries,
    )
  ) {
    throw new Error("Usage adjustment changed prior entries");
  }
  const appendedEntry = after.entries.at(-1);
  if (status !== "adjusted") {
    if (
      !isDeepStrictEqual(after.entries, before.entries) ||
      !isDeepStrictEqual(previousOperation, nextOperation)
    ) {
      throw new Error("Rejected usage adjustment changed state");
    }
    return { operationChanged: false };
  }
  const grant = previousOperation
    ? before.grants.get(previousOperation.grantId)
    : undefined;
  if (!previousOperation || !nextOperation || !grant || !appendedEntry) {
    throw new Error("Usage adjustment target binding missing");
  }
  const observations = [...before.attempts.values()]
    .map((attempt) => before.observations.get(attempt.current))
    .filter(
      (observation): observation is StateObservation =>
        observation?.observation.operationId === command.operationId,
    )
    .map((observation) => observation.id)
    .sort((left, right) => left.localeCompare(right));
  const expectedEntry = {
    id: eventId,
    operationId: command.operationId,
    grantId: grant.id,
    amount: canonical(command.delta),
    kind: "adjustment" as const,
    reference: command.reference,
    authorityRef: command.authorityRef,
    reason: command.reason,
    observations,
    policyVersion: grant.policyVersion,
    at: command.at,
  };
  if (
    after.entries.length !== before.entries.length + 1 ||
    !isDeepStrictEqual(appendedEntry, expectedEntry) ||
    !isRecord(result) ||
    !isDeepStrictEqual(result.amount, expectedEntry.amount)
  ) {
    throw new Error("Usage adjustment entry mismatch");
  }
  return {
    operationChanged: !isDeepStrictEqual(previousOperation, nextOperation),
    newEntry: appendedEntry as StateEntry,
  };
}

function assertReserveOrExpireOnlyChanges(
  before: State,
  after: State,
  command:
    | z.infer<typeof reserveCommandInputSchema>
    | z.infer<typeof expireCommandInputSchema>,
  operationAttemptKeys: ReadonlyMap<string, readonly string[]>,
  result: unknown,
): readonly OperationChange[] {
  if (
    !isDeepStrictEqual(after.rates, before.rates) ||
    !isDeepStrictEqual(after.policies, before.policies) ||
    !isDeepStrictEqual(after.grants, before.grants) ||
    !isDeepStrictEqual(after.attempts, before.attempts) ||
    !isDeepStrictEqual(after.observations, before.observations) ||
    !isDeepStrictEqual(after.valuations, before.valuations) ||
    !isDeepStrictEqual(after.entries, before.entries)
  ) {
    throw new Error("Usage reserve/expire changed unrelated facts");
  }

  const operationIds = new Set([
    ...before.operations.keys(),
    ...after.operations.keys(),
  ]);
  const changes: OperationChange[] = [];
  for (const operationId of operationIds) {
    const previous = before.operations.get(operationId);
    const next = after.operations.get(operationId);
    if (isDeepStrictEqual(previous, next)) continue;
    if (!next) {
      throw new Error("Usage reserve/expire removed an operation");
    }
    if (!previous) {
      if (
        command.type !== "reserve" ||
        operationId !== command.operationId ||
        (isRecord(result) && result.status === "rejected")
      ) {
        throw new Error("Usage reserve created an unexpected operation");
      }
      if (
        next.id !== command.operationId ||
        next.grantId !== command.grantId ||
        next.actorId !== command.actorId ||
        !isDeepStrictEqual(next.reserved, nonnegative(command.amount)) ||
        next.startedAt !== command.at ||
        next.lastAt !== command.at ||
        next.expiresAt !== command.expiresAt ||
        next.status !== "reserved" ||
        !next.held ||
        next.needsReview ||
        next.terminalEvent !== null
      ) {
        throw new Error("Usage reserve operation payload mismatch");
      }
      const attemptKeys = operationAttemptKeys.get(operationId);
      if (!attemptKeys) {
        throw new Error("Usage reserve operation attempt binding missing");
      }
      changes.push({
        operationId,
        grantId: next.grantId,
        record: next,
        attemptKeys,
        isNew: true,
      });
      continue;
    }

    const at = command.at;
    if (
      !previous.held ||
      expiresAtMilliseconds(previous.expiresAt) > expiresAtMilliseconds(at) ||
      expiresAtMilliseconds(at) < expiresAtMilliseconds(previous.lastAt)
    ) {
      throw new Error("Usage reserve/expire changed a non-due operation");
    }
    const expected = {
      ...previous,
      lastAt: at,
      status: "released" as const,
      held: false,
      terminalEvent: command.eventId,
    };
    if (!isDeepStrictEqual(next, expected)) {
      throw new Error("Usage reserve/expire release mismatch");
    }
    const attemptKeys = operationAttemptKeys.get(operationId);
    if (!attemptKeys) {
      throw new Error("Usage reserve/expire attempt binding missing");
    }
    changes.push({
      operationId,
      grantId: next.grantId,
      record: next,
      attemptKeys,
      isNew: false,
    });
  }
  if (isRecord(result) && result.status === "rejected" && changes.length > 0) {
    throw new Error("Rejected usage reserve/expire changed slice operations");
  }
  return changes;
}

async function replayExistingEventUsing(
  transaction: ConversationRuntimeTransaction,
  ledgerId: string,
  ledgerRevision: number,
  eventId: string,
  raw: unknown,
  expectedRevision: number | undefined,
  existingRow?: EventRow,
): Promise<Readonly<{
  status: "replayed";
  revision: number;
  result: unknown;
}> | null> {
  let row = existingRow;
  if (!row) {
    const result = await transaction.execute<EventRow>(sql`
      select ledger_id, ordinal::text as ordinal, event_id, entry
      from usage_ledger.receipts
      where ledger_id = ${ledgerId}
        and event_id = ${eventId}
        limit 1
    `);
    if (result.rows.length > 1) {
      throw new Error("Usage ledger event identity is ambiguous");
    }
    row = result.rows[0];
  }
  if (!row) return null;
  const ordinal = readRevision(row.ordinal, "journal ordinal");
  if (
    row.ledger_id !== ledgerId ||
    row.event_id !== eventId ||
    ordinal < 1 ||
    ordinal > ledgerRevision
  ) {
    throw new Error("Usage ledger journal identity mismatch");
  }
  const previousEntry = decodePortableOrLegacyUsageJournalEntry(
    structuredClone(row.entry),
  );
  const commandIdentity = eventIdentitySchema.parse(previousEntry.command);
  if (commandIdentity.eventId !== eventId) {
    throw new Error("Usage ledger journal event mismatch");
  }
  const state = emptyState(ledgerRevision);
  state.events.set(eventId, {
    command: previousEntry.command,
    fingerprint: previousEntry.fingerprint,
    result: previousEntry.result as ReturnType<Meter["execute"]>,
  });
  const { meter, repository } = createTransactionCapturedMeter(state);
  const before = meter.snapshot();
  let executed: ReturnType<Meter["execute"]> | undefined;
  let executeError: unknown;
  try {
    executed = meter.execute(raw, expectedRevision);
  } catch (error) {
    executeError = error;
  }
  const captured = repository.takeCapturedResult();
  if (!captured.captured) {
    throw executeError ?? new Error("Usage ledger replay was not captured");
  }
  const after = meter.snapshot();
  const storedRejection =
    isRecord(previousEntry.result) &&
    previousEntry.result.status === "rejected";
  if (
    (executed === undefined && !storedRejection) ||
    after.revision !== ledgerRevision ||
    after.events.size !== before.events.size ||
    !isDeepStrictEqual(after, before) ||
    !isDeepStrictEqual(captured.value, previousEntry.result)
  ) {
    throw new Error("Usage ledger replay changed its journal");
  }
  return {
    status: "replayed",
    revision: ledgerRevision,
    result: previousEntry.result,
  };
}

export async function applyUsageLedgerCommandUsing(
  transaction: ConversationRuntimeTransaction,
  input: Readonly<{
    ledgerId: string;
    readerGeneration: number;
    writerGeneration: number;
    command: unknown;
    expectedRevision?: number;
  }>,
): Promise<
  Readonly<{
    status: "applied" | "replayed" | "rejected";
    revision: number;
    result: unknown;
  }>
> {
  await beginUsageLedgerWriteUsing(transaction, {
    readerGeneration: input.readerGeneration,
    writerGeneration: input.writerGeneration,
  });
  const raw = input.command;
  const expectedRevision = input.expectedRevision;
  if (
    expectedRevision !== undefined &&
    (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
  ) {
    throw new Error("Invalid expected ledger revision");
  }
  if (
    !isRecord(raw) ||
    (raw.type !== "settle" &&
      raw.type !== "reserve" &&
      raw.type !== "expire" &&
      raw.type !== "observe" &&
      raw.type !== "rate" &&
      raw.type !== "policy" &&
      raw.type !== "grant" &&
      raw.type !== "release" &&
      raw.type !== "reconcile" &&
      raw.type !== "adjust")
  ) {
    throw new Error("Unsupported usage ledger slice command");
  }
  const parsedLedgerId = id.parse(input.ledgerId);
  const eventId = readEventId(raw);
  if (!eventId) throw new Error("Invalid usage ledger command identity");
  const reserveCommand =
    raw.type === "reserve" ? reserveCommandInputSchema.parse(raw) : undefined;
  const expireCommand =
    raw.type === "expire" ? expireCommandInputSchema.parse(raw) : undefined;
  const observeCommand =
    raw.type === "observe" ? observeCommandInputSchema.parse(raw) : undefined;
  const rateCommand =
    raw.type === "rate" ? rateCommandInputSchema.parse(raw) : undefined;
  const policyCommand =
    raw.type === "policy" ? policyCommandInputSchema.parse(raw) : undefined;
  const grantCommand =
    raw.type === "grant" ? grantCommandInputSchema.parse(raw) : undefined;
  const releaseCommand =
    raw.type === "release" ? releaseCommandInputSchema.parse(raw) : undefined;
  const reconcileCommand =
    raw.type === "reconcile"
      ? reconcileCommandInputSchema.parse(raw)
      : undefined;
  const adjustCommand =
    raw.type === "adjust" ? adjustCommandInputSchema.parse(raw) : undefined;
  const operationId =
    raw.type === "settle" ||
    raw.type === "reserve" ||
    raw.type === "adjust" ||
    raw.type === "release"
      ? id.parse(raw.operationId)
      : undefined;
  const dueAtMs =
    reserveCommand !== undefined
      ? expiresAtMilliseconds(reserveCommand.at)
      : expireCommand !== undefined
        ? expiresAtMilliseconds(expireCommand.at)
        : undefined;

  const ledgerRevision = await lockLedgerUsing(transaction, parsedLedgerId);
  const head = await lockSliceHeadUsing(transaction, parsedLedgerId);
  if (head.revision !== ledgerRevision) {
    throw new Error("Usage settlement slice revision is stale");
  }
  if (grantCommand !== undefined && !head.grantIndexReady) {
    throw new Error("Usage settlement grant index is not ready");
  }

  const replayed = await replayExistingEventUsing(
    transaction,
    parsedLedgerId,
    ledgerRevision,
    eventId,
    raw,
    expectedRevision,
  );
  if (replayed) return replayed;

  let observeSlice: ObserveSliceRead | undefined;
  let reconcileSlice: ReconcileSliceRead | undefined;
  let slice: SliceRead;
  if (rateCommand !== undefined) {
    slice = await readRateStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      rateCommand,
    );
  } else if (policyCommand !== undefined) {
    slice = await readPolicyStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      policyCommand,
    );
  } else if (grantCommand !== undefined) {
    slice = await readGrantStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      grantCommand,
      head.grantIndexReady,
    );
  } else if (releaseCommand !== undefined) {
    slice = await readReleaseStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      releaseCommand,
    );
  } else if (reserveCommand !== undefined) {
    slice = await readReserveStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      reserveCommand,
    );
  } else if (expireCommand !== undefined) {
    slice = await readExpireStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      dueAtMs!,
    );
  } else if (observeCommand !== undefined) {
    observeSlice = await readObserveStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      head.valuationCount,
      observeCommand,
    );
    slice = observeSlice;
  } else if (reconcileCommand !== undefined) {
    reconcileSlice = await readReconcileStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      head.valuationCount,
      reconcileCommand,
    );
    slice = reconcileSlice;
  } else {
    slice = await readSettlementStateUsing(
      transaction,
      parsedLedgerId,
      ledgerRevision,
      head.valuationCount,
      operationId!,
    );
  }
  const { meter, repository } = createTransactionCapturedMeter(slice.state);
  const before = meter.snapshot();
  let executed: ReturnType<Meter["execute"]> | undefined;
  let executeError: unknown;
  try {
    executed = meter.execute(raw, expectedRevision);
  } catch (error) {
    executeError = error;
  }
  const captured = repository.takeCapturedResult();
  if (!captured.captured) {
    throw executeError ?? new Error("Usage settlement was not captured");
  }
  const after = meter.snapshot();
  const persisted = after.events.get(eventId);
  if (
    after.revision !== ledgerRevision + 1 ||
    after.events.size !== before.events.size + 1 ||
    !persisted ||
    !isDeepStrictEqual(captured.value, persisted.result)
  ) {
    throw executeError ?? new Error("Usage settlement journal update mismatch");
  }
  if (executed === undefined && persisted.result.status !== "rejected") {
    throw executeError ?? new Error("Usage settlement unexpectedly threw");
  }

  let operationChanges: readonly OperationChange[] = [];
  let attemptChanges: readonly AttemptChange[] = [];
  let newFacts: readonly FactInsert[] = [];
  let nextValuationCount = head.valuationCount;
  let newEntry: StateEntry | undefined;
  if (observeCommand !== undefined) {
    if (!observeSlice) {
      throw new Error("Usage observe slice identity missing");
    }
    const changes = assertObserveOnlyChanges(
      before,
      after,
      observeCommand,
      observeSlice,
      persisted.result,
      eventId,
      head.valuationCount,
      after.revision,
    );
    operationChanges = changes.operationChanges;
    attemptChanges = changes.attemptChanges;
    newFacts = changes.newFacts;
    nextValuationCount = changes.nextValuationCount;
  } else if (rateCommand !== undefined) {
    newFacts = assertRateOnlyChanges(
      before,
      after,
      rateCommand,
      persisted.result,
      after.revision,
    );
  } else if (policyCommand !== undefined) {
    newFacts = assertPolicyOnlyChanges(
      before,
      after,
      policyCommand,
      persisted.result,
      after.revision,
    );
  } else if (grantCommand !== undefined) {
    newFacts = assertGrantOnlyChanges(
      before,
      after,
      grantCommand,
      persisted.result,
      after.revision,
    );
  } else if (releaseCommand !== undefined) {
    operationChanges = assertReleaseOnlyChanges(
      before,
      after,
      slice,
      releaseCommand,
      persisted.result,
    );
  } else if (reconcileCommand !== undefined) {
    if (!reconcileSlice) {
      throw new Error("Usage reconcile slice identity missing");
    }
    const changes = assertReconcileOnlyChanges(
      before,
      after,
      reconcileSlice,
      persisted.result,
      eventId,
      head.valuationCount,
      after.revision,
    );
    attemptChanges = changes.attemptChanges;
    newFacts = changes.newFacts;
    nextValuationCount = changes.nextValuationCount;
  } else if (adjustCommand !== undefined) {
    const changes = assertAdjustmentOnlyChanges(
      before,
      after,
      slice,
      adjustCommand,
      persisted.result,
      eventId,
    );
    const operationRecord = after.operations.get(adjustCommand.operationId);
    const operationChange =
      changes.operationChanged && operationRecord && slice.grantId
        ? {
            operationId: adjustCommand.operationId,
            grantId: slice.grantId,
            record: operationRecord,
            attemptKeys: slice.attemptKeys,
            isNew: false,
          }
        : undefined;
    if (changes.operationChanged && !operationChange) {
      throw new Error("Usage adjustment operation slice binding missing");
    }
    operationChanges = operationChange ? [operationChange] : [];
    newEntry = changes.newEntry;
  } else if (raw.type === "settle") {
    const changes = assertSettlementOnlyChanges(before, after, operationId!);
    const operationRecord = after.operations.get(operationId!);
    const operationChange =
      changes.operationChanged && operationRecord && slice.grantId
        ? {
            operationId: operationId!,
            grantId: slice.grantId,
            record: operationRecord,
            attemptKeys: slice.attemptKeys,
            isNew: false,
          }
        : undefined;
    if (changes.operationChanged && !operationChange) {
      throw new Error("Usage settlement operation slice binding missing");
    }
    operationChanges = operationChange ? [operationChange] : [];
    newEntry = changes.newEntry;
  } else {
    operationChanges = assertReserveOrExpireOnlyChanges(
      before,
      after,
      reserveCommand ?? expireCommand!,
      slice.operationAttemptKeys,
      persisted.result,
    );
  }
  const journalEntry: JournalEntry = {
    command: persisted.command,
    fingerprint: persisted.fingerprint,
    result: persisted.result,
  };
  await appendUsageCommandUsing(
    transaction,
    parsedLedgerId,
    ledgerRevision,
    after.revision,
    head.valuationCount,
    nextValuationCount,
    eventId,
    journalEntry,
    operationChanges,
    attemptChanges,
    newFacts,
    newEntry,
  );

  return {
    status: persisted.result.status === "rejected" ? "rejected" : "applied",
    revision: after.revision,
    result: persisted.result,
  };
}

const usageDisplayInputSchema = z
  .object({
    readerGeneration: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    at: instant,
    binding: z
      .object({
        ledgerId: id,
        grantId: id,
        accountId: id,
        cycleId: id,
        poolId: id,
        kind: z.enum(["private", "shared"]),
        policyVersion: id,
        actorId: id,
      })
      .strict(),
  })
  .strict();

const operationObservationsInputSchema = z
  .object({
    readerGeneration: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    writerGeneration: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    operationId: id,
    binding: usageDisplayInputSchema.shape.binding,
  })
  .strict();

const settlementReplayInputSchema = z
  .object({
    readerGeneration: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    writerGeneration: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    binding: usageDisplayInputSchema.shape.binding,
    command: settleCommandInputSchema,
  })
  .strict();

type UsageDisplayReadRow = Readonly<{
  ledger_id: unknown;
  scope_revision: unknown;
  head_ledger_id: unknown;
  head_revision: unknown;
  valuation_count: unknown;
  grant_facts: unknown;
  policy_facts: unknown;
  operation_facts: unknown;
  entry_facts: unknown;
  attempt_facts: unknown;
  latest_valuation_facts: unknown;
}>;

function readUsageDisplayFactRows(
  value: unknown,
  expectedKind: string,
): SliceFactRow[] {
  if (!Array.isArray(value)) {
    throw new Error(`Usage ledger ${expectedKind} display facts are invalid`);
  }
  return value.map((rawRow) => {
    if (
      !isRecord(rawRow) ||
      rawRow.kind !== expectedKind ||
      typeof rawRow.ledger_id !== "string" ||
      typeof rawRow.fact_id !== "string" ||
      typeof rawRow.association !== "string"
    ) {
      throw new Error(
        `Usage ledger ${expectedKind} display fact identity mismatch`,
      );
    }
    return {
      ...rawRow,
      payload: decodePortableOrLegacyUsageFactPayload(
        expectedKind,
        rawRow.payload,
      ),
    } as SliceFactRow;
  });
}

type LockedOperationBindingResult =
  | Readonly<{
      status: "available";
      revision: number;
      operation: OperationFact;
    }>
  | Readonly<{ status: "unavailable" }>;

async function readLockedOperationBindingUsing(
  transaction: ConversationRuntimeTransaction,
  operationId: string,
  binding: z.infer<typeof usageDisplayInputSchema.shape.binding>,
): Promise<LockedOperationBindingResult> {
  const scopeResult = await transaction.execute<LedgerRow>(sql`
    select ledger_id, revision::text as revision
    from usage_ledger.scopes
    where ledger_id = ${binding.ledgerId}
    for update
  `);
  if (scopeResult.rows.length === 0) return { status: "unavailable" };
  if (scopeResult.rows.length !== 1) {
    throw new Error("Usage ledger operation scope is ambiguous");
  }
  const scopeRow = scopeResult.rows[0];
  if (!scopeRow || scopeRow.ledger_id !== binding.ledgerId) {
    throw new Error("Usage ledger operation scope identity mismatch");
  }
  const revision = readRevision(scopeRow.revision, "ledger revision");
  const head = await lockSliceHeadUsing(transaction, binding.ledgerId);
  if (head.revision !== revision) {
    throw new Error("Usage ledger operation projection head mismatch");
  }

  const operation = await readOperationFactUsing(
    transaction,
    binding.ledgerId,
    revision,
    operationId,
  );
  if (!operation) return { status: "unavailable" };
  if (
    operation.factId !== operationId ||
    operation.record.actorId !== binding.actorId ||
    operation.record.grantId !== binding.grantId
  ) {
    return { status: "unavailable" };
  }

  const grantResult = await transaction.execute<GrantFactRow>(sql`
    select ledger_id, kind, fact_id, association,
           ordinal::text as ordinal, expires_at_ms::text as expires_at_ms,
           payload, grant_pool_id, grant_account_id, grant_cycle_id
    from usage_ledger.facts
    where ledger_id = ${binding.ledgerId}
      and kind = 'grant'
      and fact_id = ${operation.record.grantId}
    limit 2
  `);
  if (grantResult.rows.length === 0) {
    throw new Error("Usage ledger operation grant fact is missing");
  }
  if (grantResult.rows.length !== 1) {
    throw new Error("Usage ledger operation grant fact is ambiguous");
  }
  const grantRow = grantResult.rows[0];
  if (!grantRow) {
    throw new Error("Usage ledger operation grant fact is missing");
  }
  const grant = readGrantFact(grantRow, binding.ledgerId, revision);
  if (
    grant.id !== binding.grantId ||
    grant.accountId !== binding.accountId ||
    grant.cycleId !== binding.cycleId ||
    grant.poolId !== binding.poolId ||
    grant.kind !== binding.kind ||
    grant.policyVersion !== binding.policyVersion ||
    !grant.actors.includes(binding.actorId)
  ) {
    return { status: "unavailable" };
  }

  return { status: "available", revision, operation };
}

export type UsageLedgerDisplayReadResult =
  | Readonly<{
      status: "available";
      displayRevision: string;
      display: UsageDisplay;
    }>
  | Readonly<{ status: "unavailable" }>;

export async function readUsageLedgerDisplayUsing(
  transaction: ConversationRuntimeTransaction,
  rawInput: Readonly<{
    readerGeneration: number;
    at: string;
    binding: Readonly<{
      ledgerId: string;
      grantId: string;
      accountId: string;
      cycleId: string;
      poolId: string;
      kind: "private" | "shared";
      policyVersion: string;
      actorId: string;
    }>;
  }>,
): Promise<UsageLedgerDisplayReadResult> {
  const input = usageDisplayInputSchema.parse(structuredClone(rawInput));
  const binding = input.binding;
  await requireUsageLedgerReaderUsing(transaction, input.readerGeneration);

  const result = await transaction.execute<UsageDisplayReadRow>(sql`
    with ledger_state as materialized (
      select scope.ledger_id,
             scope.revision::text as scope_revision,
             head.ledger_id as head_ledger_id,
             head.revision::text as head_revision,
             head.valuation_count::text as valuation_count
      from usage_ledger.scopes as scope
      left join usage_ledger.projection_heads as head
        on head.ledger_id = scope.ledger_id
      where scope.ledger_id = ${binding.ledgerId}
    ),
    grant_facts as materialized (
      select fact.*
      from usage_ledger.facts as fact
      join ledger_state on ledger_state.ledger_id = fact.ledger_id
      where fact.kind = 'grant'
        and fact.fact_id = ${binding.grantId}
    ),
    policy_facts as materialized (
      select fact.*
      from usage_ledger.facts as fact
      join ledger_state on ledger_state.ledger_id = fact.ledger_id
      where fact.kind = 'policy'
        and fact.fact_id = ${binding.policyVersion}
    ),
    operation_facts as materialized (
      select fact.*
      from usage_ledger.facts as fact
      join ledger_state on ledger_state.ledger_id = fact.ledger_id
      where fact.kind = 'operation'
        and fact.association = ${binding.grantId}
    ),
    entry_facts as materialized (
      select fact.*
      from usage_ledger.facts as fact
      join ledger_state on ledger_state.ledger_id = fact.ledger_id
      where fact.kind = 'entry'
        and fact.association = ${binding.grantId}
    ),
    attempt_facts as materialized (
      select attempt.*
      from usage_ledger.facts as attempt
      join operation_facts as operation
        on operation.ledger_id = attempt.ledger_id
       and operation.fact_id = attempt.association
      where attempt.kind = 'attempt'
    ),
    latest_valuation_facts as materialized (
      select latest.*
      from attempt_facts as attempt
      join lateral (
        select valuation.*
        from usage_ledger.facts as valuation
        where valuation.ledger_id = attempt.ledger_id
          and valuation.kind = 'valuation'
          and valuation.association = attempt.fact_id
        order by valuation.ordinal desc
        limit 1
      ) as latest on true
    )
    select ledger_state.ledger_id,
           ledger_state.scope_revision,
           ledger_state.head_ledger_id,
           ledger_state.head_revision,
           ledger_state.valuation_count,
           coalesce((
             select jsonb_agg(
               to_jsonb(fact) || jsonb_build_object(
                 'ordinal', fact.ordinal::text,
                 'expires_at_ms', fact.expires_at_ms::text
               ) order by fact.ordinal asc
             )
             from grant_facts as fact
           ), '[]'::jsonb) as grant_facts,
           coalesce((
             select jsonb_agg(
               to_jsonb(fact) || jsonb_build_object(
                 'ordinal', fact.ordinal::text,
                 'expires_at_ms', fact.expires_at_ms::text
               ) order by fact.ordinal asc
             )
             from policy_facts as fact
           ), '[]'::jsonb) as policy_facts,
           coalesce((
             select jsonb_agg(
               to_jsonb(fact) || jsonb_build_object(
                 'ordinal', fact.ordinal::text,
                 'expires_at_ms', fact.expires_at_ms::text
               ) order by fact.ordinal asc
             )
             from operation_facts as fact
           ), '[]'::jsonb) as operation_facts,
           coalesce((
             select jsonb_agg(
               to_jsonb(fact) || jsonb_build_object(
                 'ordinal', fact.ordinal::text,
                 'expires_at_ms', fact.expires_at_ms::text
               ) order by fact.ordinal asc
             )
             from entry_facts as fact
           ), '[]'::jsonb) as entry_facts,
           coalesce((
             select jsonb_agg(
               to_jsonb(fact) || jsonb_build_object(
                 'ordinal', fact.ordinal::text,
                 'expires_at_ms', fact.expires_at_ms::text
               ) order by fact.ordinal asc
             )
             from attempt_facts as fact
           ), '[]'::jsonb) as attempt_facts,
           coalesce((
             select jsonb_agg(
               to_jsonb(fact) || jsonb_build_object(
                 'ordinal', fact.ordinal::text,
                 'expires_at_ms', fact.expires_at_ms::text
               ) order by fact.ordinal asc
             )
             from latest_valuation_facts as fact
           ), '[]'::jsonb) as latest_valuation_facts
    from ledger_state
  `);
  if (result.rows.length === 0) return { status: "unavailable" };
  if (result.rows.length !== 1) {
    throw new Error("Usage ledger display scope is ambiguous");
  }
  const row = result.rows[0];
  if (!row || row.ledger_id !== binding.ledgerId) {
    throw new Error("Usage ledger display scope identity mismatch");
  }
  const revision = readRevision(row.scope_revision, "ledger revision");
  if (
    row.head_ledger_id !== binding.ledgerId ||
    readRevision(row.head_revision, "projection head revision") !== revision
  ) {
    throw new Error("Usage ledger display projection head mismatch");
  }
  const valuationCount = readRevision(
    row.valuation_count,
    "projection valuation count",
  );

  const grantRows = readUsageDisplayFactRows(row.grant_facts, "grant");
  if (grantRows.length === 0) return { status: "unavailable" };
  if (grantRows.length !== 1) {
    throw new Error("Usage ledger display grant is ambiguous");
  }
  const grantRow = grantRows[0];
  if (!grantRow) {
    throw new Error("Usage ledger display grant is missing");
  }
  const grant = readGrantFact(
    grantRow as GrantFactRow,
    binding.ledgerId,
    revision,
  );
  if (
    grant.id !== binding.grantId ||
    grant.accountId !== binding.accountId ||
    grant.cycleId !== binding.cycleId ||
    grant.poolId !== binding.poolId ||
    grant.kind !== binding.kind ||
    grant.policyVersion !== binding.policyVersion ||
    !grant.actors.includes(binding.actorId)
  ) {
    return { status: "unavailable" };
  }
  const at = Date.parse(input.at);
  if (at < Date.parse(grant.start) || at >= Date.parse(grant.end)) {
    return { status: "unavailable" };
  }

  const policyRows = readUsageDisplayFactRows(row.policy_facts, "policy");
  if (policyRows.length === 0) return { status: "unavailable" };
  if (policyRows.length !== 1) {
    throw new Error("Usage ledger display policy is ambiguous");
  }
  const policyRow = policyRows[0];
  if (!policyRow) {
    throw new Error("Usage ledger display policy is missing");
  }
  const policyIdentity = parseFactRow(
    policyRow,
    binding.ledgerId,
    "policy",
    revision,
  );
  const policy = policySchema.parse(structuredClone(policyRow.payload));
  if (
    policyIdentity.factId !== binding.policyVersion ||
    policyIdentity.association !== "" ||
    policy.version !== grant.policyVersion
  ) {
    throw new Error("Usage ledger display policy identity mismatch");
  }

  const state = emptyState(revision);
  state.grants.set(grant.id, grant);
  state.policies.set(policy.version, policy as StatePolicy);

  const operationRows = readUsageDisplayFactRows(
    row.operation_facts,
    "operation",
  );
  const operations = new Map<string, OperationFact>();
  let previousOperationOrdinal = 0;
  for (const operationRow of operationRows) {
    const operation = readOperationPayload(
      operationRow,
      binding.ledgerId,
      revision,
      grant.id,
    );
    if (
      operation.ordinal <= previousOperationOrdinal ||
      operations.has(operation.factId)
    ) {
      throw new Error("Usage ledger display operation order mismatch");
    }
    previousOperationOrdinal = operation.ordinal;
    operations.set(operation.factId, operation);
    state.operations.set(operation.factId, operation.record);
  }

  const entryRows = readUsageDisplayFactRows(row.entry_facts, "entry");
  let previousEntryOrdinal = 0;
  const entryIds = new Set<string>();
  for (const entryRow of entryRows) {
    const identity = parseFactRow(
      entryRow,
      binding.ledgerId,
      "entry",
      revision,
    );
    const entry = entrySchema.parse(structuredClone(entryRow.payload));
    if (
      identity.association !== grant.id ||
      identity.ordinal <= previousEntryOrdinal ||
      identity.factId !== entry.id ||
      entry.grantId !== grant.id ||
      !operations.has(entry.operationId) ||
      entryIds.has(entry.id)
    ) {
      throw new Error("Usage ledger display entry identity mismatch");
    }
    previousEntryOrdinal = identity.ordinal;
    entryIds.add(entry.id);
    state.entries.push(entry as StateEntry);
  }

  const attemptRows = readUsageDisplayFactRows(row.attempt_facts, "attempt");
  const latestValuationRows = readUsageDisplayFactRows(
    row.latest_valuation_facts,
    "valuation",
  );
  const valuationRowsByAttempt = new Map<string, SliceFactRow>();
  for (const valuationRow of latestValuationRows) {
    if (valuationRowsByAttempt.has(valuationRow.association as string)) {
      throw new Error("Usage ledger display valuation is ambiguous");
    }
    valuationRowsByAttempt.set(
      valuationRow.association as string,
      valuationRow,
    );
  }

  const seenAttemptsByOperation = new Map<string, Set<string>>();
  const seenAttemptIds = new Set<string>();
  for (const attemptRow of attemptRows) {
    const identity = parseFactRow(
      attemptRow,
      binding.ledgerId,
      "attempt",
      revision,
    );
    const payload = z
      .object({ current: attemptSchema, observation: observationEventSchema })
      .strict()
      .parse(structuredClone(attemptRow.payload));
    const observation = payload.observation.observation;
    const operation = operations.get(identity.association);
    const attemptKey = attemptKeyForObservation(observation);
    if (
      !operation ||
      identity.factId !== attemptKey ||
      seenAttemptIds.has(identity.factId) ||
      observation.operationId !== identity.association ||
      payload.current.current !== payload.observation.id ||
      !operation.attemptKeys.includes(attemptKey)
    ) {
      throw new Error("Usage ledger display attempt identity mismatch");
    }
    const attemptSet =
      seenAttemptsByOperation.get(identity.association) ?? new Set<string>();
    attemptSet.add(attemptKey);
    seenAttemptsByOperation.set(identity.association, attemptSet);
    seenAttemptIds.add(identity.factId);

    const globalValuationIndex = readRevision(
      payload.current.valuationIndex,
      "attempt valuation index",
    );
    if (globalValuationIndex >= valuationCount) {
      throw new Error("Usage ledger display valuation index exceeds head");
    }
    const valuationRow = valuationRowsByAttempt.get(attemptKey);
    if (!valuationRow) {
      throw new Error("Usage ledger display current valuation is missing");
    }
    const valuation = parseValuationFact(
      valuationRow,
      binding.ledgerId,
      revision,
      globalValuationIndex,
      attemptKey,
      payload.observation.id,
    );
    const localValuationIndex = state.valuations.length;
    state.valuations.push(valuation);
    state.attempts.set(identity.factId, {
      current: payload.current.current,
      valuationIndex: localValuationIndex,
    });
    state.observations.set(
      payload.observation.id,
      payload.observation as StateObservation,
    );
    valuationRowsByAttempt.delete(attemptKey);
  }
  if (valuationRowsByAttempt.size !== 0) {
    throw new Error("Usage ledger display valuation has no current attempt");
  }
  for (const operation of operations.values()) {
    const expectedAttemptKeys = new Set(operation.attemptKeys);
    const actualAttemptKeys =
      seenAttemptsByOperation.get(operation.factId) ?? new Set<string>();
    if (
      expectedAttemptKeys.size !== operation.attemptKeys.length ||
      expectedAttemptKeys.size !== actualAttemptKeys.size ||
      [...expectedAttemptKeys].some((key) => !actualAttemptKeys.has(key))
    ) {
      throw new Error(
        "Usage ledger display operation attempt closure mismatch",
      );
    }
  }

  const [pool] = createTransactionCapturedMeter(state).meter.project(
    {
      actorId: binding.actorId,
      sharedPoolIds: binding.kind === "shared" ? [binding.poolId] : [],
    },
    input.at,
  );
  if (!pool) return { status: "unavailable" };
  const display = usageDisplay(pool);
  const displayRevision = createHash("sha256")
    .update(
      JSON.stringify([
        "emorapy.usage_ledger.display.v1",
        display.remainingPercent,
        display.resetAt,
        display.capacityState,
        display.notice,
      ]),
      "utf8",
    )
    .digest("hex");
  return {
    status: "available",
    displayRevision,
    display,
  };
}

export type UsageLedgerOperationObservationsReadResult =
  | Readonly<{
      status: "available";
      revision: number;
      observations: readonly Readonly<{
        eventId: string;
        observation: StateObservation["observation"];
      }>[];
    }>
  | Readonly<{ status: "unavailable" }>;

export async function readUsageLedgerOperationObservationsForUpdateUsing(
  transaction: ConversationRuntimeTransaction,
  rawInput: Readonly<{
    readerGeneration: number;
    writerGeneration: number;
    operationId: string;
    binding: Readonly<{
      ledgerId: string;
      grantId: string;
      accountId: string;
      cycleId: string;
      poolId: string;
      kind: "private" | "shared";
      policyVersion: string;
      actorId: string;
    }>;
  }>,
): Promise<UsageLedgerOperationObservationsReadResult> {
  const input = operationObservationsInputSchema.parse(
    structuredClone(rawInput),
  );
  const binding = input.binding;
  await beginUsageLedgerWriteUsing(transaction, {
    readerGeneration: input.readerGeneration,
    writerGeneration: input.writerGeneration,
  });
  const locked = await readLockedOperationBindingUsing(
    transaction,
    input.operationId,
    binding,
  );
  if (locked.status !== "available") return locked;
  const { operation, revision } = locked;

  const state = emptyState(revision);
  const actualAttemptKeys = await readOperationAttemptKeysUsing(
    transaction,
    binding.ledgerId,
    revision,
    operation.factId,
    state,
  );
  const expectedAttemptKeys = new Set(operation.attemptKeys);
  if (
    expectedAttemptKeys.size !== operation.attemptKeys.length ||
    expectedAttemptKeys.size !== actualAttemptKeys.length ||
    actualAttemptKeys.some((attemptKey) => !expectedAttemptKeys.has(attemptKey))
  ) {
    throw new Error("Usage ledger operation attempt closure mismatch");
  }

  const observations = operation.attemptKeys.map((attemptKey) => {
    const attempt = state.attempts.get(attemptKey);
    const event = attempt ? state.observations.get(attempt.current) : undefined;
    if (!attempt || !event) {
      throw new Error("Usage ledger operation current observation is missing");
    }
    return {
      eventId: attempt.current,
      observation: structuredClone(event.observation),
    };
  });

  return { status: "available", revision, observations };
}

export async function readUsageLedgerActiveReservationForUpdateUsing(
  transaction: ConversationRuntimeTransaction,
  rawInput: Readonly<z.input<typeof operationObservationsInputSchema>>,
): Promise<
  Readonly<
    { status: "available"; revision: number } | { status: "unavailable" }
  >
> {
  const input = operationObservationsInputSchema.parse(
    structuredClone(rawInput),
  );
  const binding = input.binding;
  await beginUsageLedgerWriteUsing(transaction, {
    readerGeneration: input.readerGeneration,
    writerGeneration: input.writerGeneration,
  });
  const locked = await readLockedOperationBindingUsing(
    transaction,
    input.operationId,
    binding,
  );
  if (locked.status !== "available") return locked;

  const operation = locked.operation.record;
  if (
    operation.status !== "reserved" ||
    !operation.held ||
    operation.needsReview
  ) {
    return { status: "unavailable" };
  }

  const activeReservation = await transaction.execute<{ active: unknown }>(sql`
    with database_time as materialized (
      select clock_timestamp() as checked_at
    )
    select database_time.checked_at >= ${operation.startedAt}::timestamptz
      and database_time.checked_at < ${operation.expiresAt}::timestamptz
      as active
    from database_time
  `);
  if (
    activeReservation.rows.length !== 1 ||
    activeReservation.rows[0]?.active !== true
  ) {
    return { status: "unavailable" };
  }

  return { status: "available", revision: locked.revision };
}

export type UsageLedgerSettlementReplayReadResult =
  | Readonly<{ status: "absent" }>
  | Readonly<{ status: "unavailable" }>
  | Readonly<{ status: "replayed"; revision: number; result: unknown }>;

export async function readUsageLedgerSettlementReplayUsing(
  transaction: ConversationRuntimeTransaction,
  rawInput: Readonly<{
    readerGeneration: number;
    writerGeneration: number;
    binding: Readonly<z.input<typeof usageDisplayInputSchema.shape.binding>>;
    command: z.input<typeof settleCommandInputSchema>;
  }>,
): Promise<UsageLedgerSettlementReplayReadResult> {
  const input = settlementReplayInputSchema.parse(structuredClone(rawInput));
  await beginUsageLedgerWriteUsing(transaction, {
    readerGeneration: input.readerGeneration,
    writerGeneration: input.writerGeneration,
  });

  const { binding, command } = input;
  const receiptResult = await transaction.execute<EventRow>(sql`
    select ledger_id, ordinal::text as ordinal, event_id, entry
    from usage_ledger.receipts
    where ledger_id = ${binding.ledgerId}
      and event_id = ${command.eventId}
    limit 2
  `);
  if (receiptResult.rows.length > 1) {
    throw new Error("Usage ledger event identity is ambiguous");
  }
  const receiptRow = receiptResult.rows[0];
  if (!receiptRow) return { status: "absent" };

  const locked = await readLockedOperationBindingUsing(
    transaction,
    command.operationId,
    binding,
  );
  if (locked.status !== "available") return locked;

  const replayed = await replayExistingEventUsing(
    transaction,
    binding.ledgerId,
    locked.revision,
    command.eventId,
    command,
    undefined,
    receiptRow,
  );
  if (!replayed) {
    throw new Error("Usage ledger settlement receipt disappeared");
  }
  return replayed;
}
