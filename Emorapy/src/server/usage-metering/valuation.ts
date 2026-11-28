import { z } from "zod";
import {
  add,
  fraction,
  fractionSchema,
  multiply,
  nonnegative,
  type Fraction,
} from "./exact";
import { id, modelId, type Normalized } from "./observation";

const weights = z.record(z.string().min(1).max(256), fractionSchema);
export const rateSchema = z
  .object({
    version: id,
    provider: id,
    model: modelId,
    tier: id,
    currency: z.literal("USD"),
    nanoUsd: weights,
  })
  .strict();
export const policySchema = z
  .object({
    version: id,
    unknownCost: z.enum(["allow", "pending"]).optional(),
    classifications: z.record(id, z.enum(["charge", "exempt", "pending"])),
    weights: z.record(z.string().min(1).max(514), weights),
  })
  .strict();
export type RateCard = z.infer<typeof rateSchema>;
export type UsagePolicy = z.infer<typeof policySchema>;
export type Valuation =
  | { status: "known"; amount: Fraction }
  | { status: "unresolved"; reasons: string[] };
const unresolved = (...reasons: string[]): Valuation => ({
  status: "unresolved",
  reasons,
});
function calculate(n: Normalized, values: Record<string, Fraction>): Valuation {
  for (const value of Object.values(values)) nonnegative(value);
  let amount = fraction(0);
  for (const [key, quantity] of Object.entries(n.quantities)) {
    if (quantity === 0) continue;
    const weight = values[key];
    if (!weight) return unresolved(`missing_weight:${key}`);
    amount = add(amount, multiply(fraction(quantity), weight));
  }
  return { status: "known", amount };
}
export function cost(n: Normalized, raw: RateCard | undefined): Valuation {
  if (n.status === "unresolved") return unresolved(...n.reasons);
  if (!n.observation.final) return unresolved("nonfinal_usage");
  if (!raw) return unresolved("missing_rate");
  const rate = rateSchema.parse(raw);
  const o = n.observation;
  if (
    rate.version !== o.rateVersion ||
    rate.provider !== o.provider ||
    rate.model !== o.model ||
    rate.tier !== o.tier
  )
    return unresolved("rate_identity_mismatch");
  return calculate(n, rate.nanoUsd);
}
export function usage(n: Normalized, raw: UsagePolicy | undefined): Valuation {
  if (!raw) return unresolved("missing_policy");
  const policy = policySchema.parse(raw);
  const o = n.observation;
  // Unknown schema must not be interpreted, even as an exemption.
  if (o.version !== "1") return unresolved("unsupported_version");
  const decision = policy.classifications[o.classification];
  if (decision === "exempt") return { status: "known", amount: fraction(0) };
  if (decision !== "charge") return unresolved("pending_classification");
  if (n.status === "unresolved") return unresolved(...n.reasons);
  if (!o.final) return unresolved("nonfinal_usage");
  const values = policy.weights[`${o.provider}/${o.model}/${o.tier}`];
  return values ? calculate(n, values) : unresolved("missing_weights");
}
