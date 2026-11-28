import { describe, expect, it } from "vitest";

import { fictionalPrincipalsForNamespace } from "@/server/data/fixtures/fictional-principals";

describe("fictionalPrincipalsForNamespace", () => {
  it("is stable within one namespace and isolated across namespaces", () => {
    const first = fictionalPrincipalsForNamespace("build-week-test");
    const repeated = fictionalPrincipalsForNamespace("build-week-test");
    const isolated = fictionalPrincipalsForNamespace("parallel-test");

    expect(repeated).toEqual(first);
    expect(isolated.map((principal) => principal.id)).not.toEqual(
      first.map((principal) => principal.id),
    );
    expect(first.map((principal) => principal.fixtureKey)).toEqual([
      "maya",
      "daniel",
    ]);
  });
});
