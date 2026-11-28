import { describe, expect, it } from "vitest";
import { z } from "zod";

describe("[NFR-SEC-001] bounded request collection resource limits", () => {
  it("rejects an oversized array before doing per-element validation work", () => {
    let elementWork = 0;
    const schema = z
      .array(
        z.string().superRefine(() => {
          elementWork++;
        }),
      )
      .max(1);
    const result = schema.safeParse(["one", "two"]);
    expect(result.success).toBe(false);
    expect(elementWork).toBe(0);
    expect(schema.safeParse(["one"]).success).toBe(true);
    expect(elementWork).toBe(1);
  });

  it("reports a bounded-array union error without throwing or corrupting its error representation", () => {
    const schema = z.union([z.array(z.string()).max(1), z.number()]);
    const result = schema.safeParse(["one", "two"]);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(() => JSON.parse(result.error.message)).not.toThrow();
      expect(result.error.issues.length).toBeGreaterThan(0);
    }
    expect(schema.safeParse(1).success).toBe(true);
    expect(schema.safeParse(["one"]).success).toBe(true);
  });
});
