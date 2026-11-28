import { describe, expect, it } from "vitest";

import {
  canonicalizeCharterProposal,
  compareCharterPermissions,
} from "@/server/domain/room/room-charter-policy";

describe("room charter policy", () => {
  it("[EMO-ROOM-CHARTER-003][004] distinguishes bilateral increases from unilateral reductions", () => {
    const listen = canonicalizeCharterProposal({
      mode: "listen",
      triggerIds: [],
    });
    const mention = canonicalizeCharterProposal({
      mode: "mention",
      triggerIds: [],
    });
    const guideFull = canonicalizeCharterProposal({
      mode: "guide",
      triggerIds: [
        "offer_perspective_exchange",
        "clarify_fact_perspective_boundary",
      ],
    });
    const guideReduced = canonicalizeCharterProposal({
      mode: "guide",
      triggerIds: ["clarify_fact_perspective_boundary"],
    });

    expect(guideFull.triggerIds).toEqual([
      "clarify_fact_perspective_boundary",
      "offer_perspective_exchange",
    ]);
    expect(compareCharterPermissions(listen, mention)).toBe("increase");
    expect(compareCharterPermissions(mention, listen)).toBe("reduction");
    expect(compareCharterPermissions(guideFull, guideReduced)).toBe(
      "reduction",
    );
    expect(compareCharterPermissions(guideReduced, guideFull)).toBe("increase");
    expect(compareCharterPermissions(guideFull, guideFull)).toBe("equivalent");
  });

  it("[EMO-ROOM-CHARTER-005] treats trigger replacement as incomparable bilateral authority", () => {
    const clarify = canonicalizeCharterProposal({
      mode: "guide",
      triggerIds: ["clarify_fact_perspective_boundary"],
    });
    const exchange = canonicalizeCharterProposal({
      mode: "guide",
      triggerIds: ["offer_perspective_exchange"],
    });

    expect(compareCharterPermissions(clarify, exchange)).toBe("incomparable");
  });

  it("rejects unknown, duplicate, empty-Guide, and mode-incompatible trigger input", () => {
    expect(() =>
      canonicalizeCharterProposal({ mode: "guide", triggerIds: [] }),
    ).toThrow();
    expect(() =>
      canonicalizeCharterProposal({
        mode: "guide",
        triggerIds: [
          "clarify_fact_perspective_boundary",
          "clarify_fact_perspective_boundary",
        ],
      }),
    ).toThrow();
    expect(() =>
      canonicalizeCharterProposal({
        mode: "mention",
        triggerIds: ["clarify_fact_perspective_boundary"],
      }),
    ).toThrow();
    expect(() =>
      canonicalizeCharterProposal({
        mode: "guide",
        triggerIds: ["unknown_trigger"],
      }),
    ).toThrow();
  });
});
