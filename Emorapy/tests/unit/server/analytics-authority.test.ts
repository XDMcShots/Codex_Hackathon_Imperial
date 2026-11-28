import { describe, expect, it } from "vitest";

import { resolveProductAnalyticsAuthority } from "@/server/analytics/analytics-authority";

type Lane = "public_visitor" | "account_activity";

const accountProfile = {
  status: "qualified",
  lane: "account_activity",
  version: "account-v3",
  collectionMode: "consent_required",
  noticeReady: true,
  objectionMechanismReady: true,
} as const;

const publicNoConsentProfile = {
  status: "qualified",
  lane: "public_visitor",
  version: "public-v2",
  collectionMode: "qualified_no_consent",
  noticeReady: true,
  objectionMechanismReady: true,
} as const;

function grantedChoice(
  lane: Lane,
  profileVersion: string,
  purpose: "product_analytics" | "account_terms" = "product_analytics",
) {
  return {
    status: "granted",
    grant: { purpose, lane, profileVersion },
  } as const;
}

function input(
  profile?: unknown,
  choice: unknown = grantedChoice("account_activity", "account-v3"),
  overrides: Readonly<Record<string, unknown>> = {},
) {
  const profileValue = arguments.length === 0 ? accountProfile : profile;
  const expectedLane =
    typeof profileValue === "object" &&
    profileValue !== null &&
    "lane" in profileValue
      ? profileValue.lane
      : "account_activity";
  const expectedProfileVersion =
    typeof profileValue === "object" &&
    profileValue !== null &&
    "version" in profileValue
      ? profileValue.version
      : "account-v3";
  return {
    expectedLane,
    expectedProfileVersion,
    profile: profileValue,
    preferenceRead: { status: "available", choice },
    ...overrides,
  };
}

describe("[EMO-ANA-AUTHORITY-001][NFR-PRIV-002] reviewed collection authority", () => {
  it("allows consent-required collection only for an exact current analytics grant", () => {
    expect(resolveProductAnalyticsAuthority(input())).toEqual({
      status: "qualified",
      profile: "account_activity",
      basis: "consent_granted",
    });
  });

  it("allows a qualified no-consent profile with an available unset choice", () => {
    expect(
      resolveProductAnalyticsAuthority(
        input(publicNoConsentProfile, { status: "unset" }),
      ),
    ).toEqual({
      status: "qualified",
      profile: "public_visitor",
      basis: "qualified_no_consent",
    });
  });

  it("keeps the reviewed no-consent basis when a positive choice also exists", () => {
    expect(
      resolveProductAnalyticsAuthority(
        input(
          publicNoConsentProfile,
          grantedChoice("public_visitor", "public-v2"),
        ),
      ),
    ).toEqual({
      status: "qualified",
      profile: "public_visitor",
      basis: "qualified_no_consent",
    });
  });

  it("does not treat a stale positive choice as an objection under a no-consent profile", () => {
    expect(
      resolveProductAnalyticsAuthority(
        input(
          publicNoConsentProfile,
          grantedChoice("public_visitor", "old-v1"),
        ),
      ),
    ).toEqual({
      status: "qualified",
      profile: "public_visitor",
      basis: "qualified_no_consent",
    });
  });

  it.each([
    { status: "unset" },
    { status: "unknown" },
    { status: "denied" },
    { status: "withdrawn" },
  ])(
    "does not qualify consent-required collection from choice %#",
    (choice) => {
      const result = resolveProductAnalyticsAuthority(
        input(accountProfile, choice),
      );
      expect(result.status).not.toBe("qualified");
    },
  );

  it.each([
    {
      status: "denied",
      grant: {
        purpose: "product_analytics",
        lane: "account_activity",
        profileVersion: "old-v1",
      },
    },
    {
      status: "withdrawn",
      grant: {
        purpose: "product_analytics",
        lane: "account_activity",
        profileVersion: "old-v1",
      },
    },
  ])(
    "keeps a recorded objection authoritative over a stale grant %#",
    (choice) => {
      expect(
        resolveProductAnalyticsAuthority(input(accountProfile, choice)),
      ).toEqual({
        status: "denied",
        profile: "account_activity",
      });
    },
  );

  it.each([
    grantedChoice("account_activity", "old-v2"),
    grantedChoice("public_visitor", "account-v3"),
    grantedChoice("account_activity", "account-v3", "account_terms"),
  ])(
    "denies a mismatched or non-analytics grant under a consent-required profile %#",
    (choice) => {
      expect(
        resolveProductAnalyticsAuthority(input(accountProfile, choice)),
      ).toEqual({
        status: "denied",
        profile: "account_activity",
      });
    },
  );

  it("does not treat account terms as analytics consent in a no-consent profile", () => {
    expect(
      resolveProductAnalyticsAuthority(
        input(
          publicNoConsentProfile,
          grantedChoice("public_visitor", "public-v2", "account_terms"),
        ),
      ),
    ).toEqual({
      status: "qualified",
      profile: "public_visitor",
      basis: "qualified_no_consent",
    });
  });

  it.each([{ status: "unavailable" }, undefined])(
    "returns unknown when preference state is unavailable or missing %#",
    (preferenceRead) => {
      expect(
        resolveProductAnalyticsAuthority(
          input(
            accountProfile,
            grantedChoice("account_activity", "account-v3"),
            {
              preferenceRead,
            },
          ),
        ),
      ).toEqual({ status: "unknown", profile: "account_activity" });
    },
  );

  it("returns unknown for an unreadable user choice", () => {
    expect(
      resolveProductAnalyticsAuthority(
        input(accountProfile, { status: "unknown" }),
      ),
    ).toEqual({ status: "unknown", profile: "account_activity" });
  });

  it.each([
    {
      profile: accountProfile,
      overrides: { expectedLane: "public_visitor" },
    },
    {
      profile: accountProfile,
      overrides: { expectedProfileVersion: "stale-profile-v0" },
    },
    {
      profile: { ...accountProfile, lane: "public_visitor" },
      overrides: { expectedLane: "account_activity" },
    },
    {
      profile: { ...accountProfile, noticeReady: false },
      overrides: {},
    },
    {
      profile: { ...accountProfile, objectionMechanismReady: false },
      overrides: {},
    },
  ])(
    "returns unqualified for profile mismatch or missing requirements %#",
    ({ profile, overrides }) => {
      const result = resolveProductAnalyticsAuthority(
        input(
          profile,
          grantedChoice("account_activity", "account-v3"),
          overrides,
        ),
      );
      expect(result.status).toBe("unqualified");
      expect(result).not.toHaveProperty("basis");
    },
  );

  it.each([
    undefined,
    null,
    { status: "unqualified", lane: "public_visitor", version: "public-v2" },
  ])(
    "returns unqualified for a missing or unqualified profile %#",
    (profile) => {
      const expectedLane =
        typeof profile === "object" && profile !== null && "lane" in profile
          ? profile.lane
          : "account_activity";
      expect(resolveProductAnalyticsAuthority(input(profile))).toEqual({
        status: "unqualified",
        profile: expectedLane,
      });
    },
  );

  it("returns only the strict capture-authority fields", () => {
    const result = resolveProductAnalyticsAuthority(input());
    expect(Object.keys(result).sort()).toEqual(["basis", "profile", "status"]);
    expect(JSON.stringify(result)).not.toContain("account-v3");
    expect(JSON.stringify(result)).not.toContain("product_analytics");
  });

  it("fails closed for malformed or hostile inputs without throwing or echoing them", () => {
    const secretText = "PRIVATE_AUTHORITY_METADATA_CANARY";
    const malformed = {
      expectedLane: secretText,
      expectedProfileVersion: secretText,
      profile: { status: "qualified", privateReason: secretText },
      preferenceRead: { status: "available", choice: { status: "granted" } },
    };
    const throwingGetter = {};
    Object.defineProperty(throwingGetter, "expectedLane", {
      get() {
        throw new Error(secretText);
      },
    });

    for (const candidate of [malformed, throwingGetter]) {
      expect(() => resolveProductAnalyticsAuthority(candidate)).not.toThrow();
      const result = resolveProductAnalyticsAuthority(candidate);
      expect(result).toEqual({
        status: "unqualified",
        profile: "account_activity",
      });
      expect(JSON.stringify(result)).not.toContain(secretText);
    }
  });
});
