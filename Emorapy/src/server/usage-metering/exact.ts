import { z } from "zod";

const integerText = z.string().regex(/^-?(0|[1-9][0-9]{0,77})$/);
export const fractionSchema = z
  .object({ n: integerText, d: integerText })
  .strict()
  .refine((v) => BigInt(v.d) > 0n, "Denominator must be positive");
export type Fraction = Readonly<z.infer<typeof fractionSchema>>;

function integer(value: string | number | bigint): bigint {
  if (typeof value === "number" && !Number.isSafeInteger(value))
    throw new Error("Unsafe integer");
  return BigInt(integerText.parse(String(value)));
}
export function fraction(
  n: string | number | bigint,
  d: string | number | bigint = 1,
): Fraction {
  let a = integer(n);
  let b = integer(d);
  if (b <= 0n) throw new Error("Denominator must be positive");
  let x = a < 0n ? -a : a;
  let y = b;
  while (y) [x, y] = [y, x % y];
  a /= x;
  b /= x;
  return { n: a.toString(), d: b.toString() };
}
export function canonical(v: Fraction): Fraction {
  fractionSchema.parse(v);
  return fraction(v.n, v.d);
}
export function add(a: Fraction, b: Fraction): Fraction {
  return fraction(
    BigInt(a.n) * BigInt(b.d) + BigInt(b.n) * BigInt(a.d),
    BigInt(a.d) * BigInt(b.d),
  );
}
export function negate(v: Fraction): Fraction {
  return fraction(-BigInt(v.n), v.d);
}
export function subtract(a: Fraction, b: Fraction): Fraction {
  return add(a, negate(b));
}
export function multiply(a: Fraction, b: Fraction): Fraction {
  return fraction(BigInt(a.n) * BigInt(b.n), BigInt(a.d) * BigInt(b.d));
}
export function compare(a: Fraction, b: Fraction): number {
  const delta = BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d);
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
}
export function nonnegative(v: Fraction): Fraction {
  const result = canonical(v);
  if (compare(result, fraction(0)) < 0) throw new Error("Negative amount");
  return result;
}
export function percentage(
  available: Fraction,
  grant: Fraction,
): string | null {
  if (BigInt(grant.n) === 0n) return null;
  const bp =
    (BigInt(available.n) * BigInt(grant.d) * 10000n) /
    (BigInt(available.d) * BigInt(grant.n));
  return `${bp / 100n}.${String(bp % 100n).padStart(2, "0")}`;
}
