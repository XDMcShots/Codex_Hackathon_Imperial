import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { add, fraction, fractionSchema, nonnegative, subtract } from "./exact";
import { Meter, MemoryRepository, type State, type Command } from "./ledger";
import { id, modelId, instant } from "./observation";

export function replay(commands: readonly unknown[]): Meter {
  const meter = new Meter(new MemoryRepository());
  for (const command of commands) meter.execute(command);
  return meter;
}
export function replayJournal(
  journal: Iterable<{ command: Command; result: unknown; fingerprint: string }>,
): Meter {
  const meter = new Meter(new MemoryRepository());
  for (const record of journal) {
    try {
      meter.execute(record.command);
    } catch {
      // Only a matching, persisted rejection may be replayed; never swallow an unrecorded failure.
    }
    const actual = meter.snapshot().events.get(record.command.eventId);
    if (!actual || !isDeepStrictEqual(actual, record))
      throw new Error("Journal replay mismatch");
  }
  return meter;
}
const querySchema = z
  .object({
    provider: id,
    model: modelId,
    tier: id,
    currency: z.literal("USD"),
    start: instant,
    end: instant,
    billedNanoUsd: fractionSchema,
  })
  .strict();
// Operational aggregate only. No invoice variance is allocated to user accounts.
export function reconcileWindow(
  state: State,
  raw: z.infer<typeof querySchema>,
) {
  const q = querySchema.parse(raw);
  nonnegative(q.billedNanoUsd);
  if (Date.parse(q.start) >= Date.parse(q.end))
    throw new Error("Invalid reconciliation window");
  let knownNanoUsd = fraction(0);
  const unresolvedAttempts: string[] = [];
  const rateVersions = new Set<string>();
  for (const [key, attempt] of state.attempts) {
    const o = state.observations.get(attempt.current)!.observation;
    if (
      o.provider !== q.provider ||
      Date.parse(o.sourceAt) < Date.parse(q.start) ||
      Date.parse(o.sourceAt) >= Date.parse(q.end)
    )
      continue;
    // Unknown model/tier might belong in this group; do not silently omit it.
    if (
      (o.model !== null && o.model !== q.model) ||
      (o.tier !== null && o.tier !== q.tier)
    )
      continue;
    rateVersions.add(o.rateVersion);
    const v = state.valuations[attempt.valuationIndex]!.result;
    if (v.status === "known") knownNanoUsd = add(knownNanoUsd, v.amount);
    else unresolvedAttempts.push(key);
  }
  return {
    window: { start: q.start, end: q.end, timezone: "UTC" },
    provider: q.provider,
    model: q.model,
    tier: q.tier,
    currency: q.currency,
    knownNanoUsd,
    unresolvedAttempts: unresolvedAttempts.sort(),
    rateVersions: [...rateVersions].sort(),
    complete: unresolvedAttempts.length === 0,
    differenceNanoUsd: unresolvedAttempts.length
      ? null
      : subtract(q.billedNanoUsd, knownNanoUsd),
    attribution: "aggregate_only" as const,
  };
}
