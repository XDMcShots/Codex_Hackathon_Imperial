import { describe, expect, it } from "vitest";

import {
  parseAnalyticsEnvironment,
  toPublicAnalyticsDescriptor,
} from "@/server/config/analytics-environment";

const euHost = "https://eu.i.posthog.com";
const projectToken = "phc_synthetic-posthog-project-token";
const identitySecret = "synthetic analytics identity key, 32 bytes minimum";
const identityNamespace = "test:emorapy-eu-project";
const publicPolicyVersion = "public-visitor-policy-v1";
const accountPolicyVersion = "account-activity-policy-v2";
const excludedOwnerSubject = "qa_owner_fixture";
const excludedAutomationSubject = "qa_automation_fixture";

function publicOnlySource(
  overrides: Readonly<Record<string, string | undefined>> = {},
) {
  return {
    ANALYTICS_PROVIDER: "posthog",
    ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "consent-required",
    ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: publicPolicyVersion,
    ANALYTICS_POSTHOG_PROJECT_TOKEN: projectToken,
    ...overrides,
  };
}

function accountOnlySource(
  overrides: Readonly<Record<string, string | undefined>> = {},
) {
  return {
    ANALYTICS_PROVIDER: "posthog",
    ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "qualified-no-consent",
    ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION: accountPolicyVersion,
    ANALYTICS_POSTHOG_PROJECT_TOKEN: projectToken,
    ANALYTICS_IDENTITY_SECRET: identitySecret,
    ANALYTICS_IDENTITY_NAMESPACE: identityNamespace,
    ANALYTICS_EXCLUDED_CLERK_SUBJECTS: `${excludedOwnerSubject},${excludedAutomationSubject}`,
    ...overrides,
  };
}

function bothLanesSource(
  overrides: Readonly<Record<string, string | undefined>> = {},
) {
  return {
    ...publicOnlySource(),
    ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "consent-required",
    ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION: accountPolicyVersion,
    ANALYTICS_IDENTITY_SECRET: identitySecret,
    ANALYTICS_IDENTITY_NAMESPACE: identityNamespace,
    ANALYTICS_EXCLUDED_CLERK_SUBJECTS: `${excludedOwnerSubject},${excludedAutomationSubject}`,
    ...overrides,
  };
}

const disabledLane = {
  status: "disabled",
  policyProfile: "unqualified",
  policyVersion: null,
};

const unqualifiedLane = {
  status: "unqualified",
  policyProfile: "unqualified",
  policyVersion: null,
};

function trackedSource(source: Record<string, string | undefined>) {
  const reads: string[] = [];
  const proxy = new Proxy(source, {
    get(target, property, receiver) {
      if (typeof property === "string") reads.push(property);
      return Reflect.get(target, property, receiver) as string | undefined;
    },
  });
  return { source: proxy, reads };
}

describe("[EMO-ANA-CONFIG-001][NFR-SEC-001] analytics environment", () => {
  it("defaults to disabled and reads no unrelated configuration", () => {
    const tracked = trackedSource({
      OPENAI_API_KEY: "must-not-be-read",
      NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: "must-not-be-read",
    });

    const environment = parseAnalyticsEnvironment(tracked.source);

    expect(environment).toEqual({
      provider: { status: "disabled", provider: "disabled" },
      publicVisitor: disabledLane,
      accountActivity: disabledLane,
    });
    expect(toPublicAnalyticsDescriptor(environment)).toEqual({
      enabled: false,
      policyProfile: "unqualified",
      policyVersion: null,
      provider: null,
      host: null,
      projectToken: null,
    });
    expect(tracked.reads).toEqual(["ANALYTICS_PROVIDER"]);
  });

  it("keeps explicitly disabled analytics isolated from other settings", () => {
    const tracked = trackedSource({
      ANALYTICS_PROVIDER: "disabled",
      ANALYTICS_IDENTITY_SECRET: "short",
      ANALYTICS_POSTHOG_HOST: "https://untrusted.example",
    });

    expect(parseAnalyticsEnvironment(tracked.source)).toMatchObject({
      provider: { status: "disabled", provider: "disabled" },
      publicVisitor: disabledLane,
      accountActivity: disabledLane,
    });
    expect(tracked.reads).toEqual(["ANALYTICS_PROVIDER"]);
  });

  it("rejects an unknown provider without reading either profile", () => {
    const tracked = trackedSource({
      ANALYTICS_PROVIDER: "posthog-cloud",
      ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "qualified-no-consent",
      ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "consent-required",
    });

    const result = parseAnalyticsEnvironment(tracked.source);

    expect(result).toMatchObject({
      provider: {
        status: "misconfigured",
        invalidVariables: ["ANALYTICS_PROVIDER"],
      },
      publicVisitor: disabledLane,
      accountActivity: disabledLane,
    });
    expect(toPublicAnalyticsDescriptor(result)).toMatchObject({
      enabled: false,
      provider: null,
      host: null,
      projectToken: null,
    });
    expect(tracked.reads).toEqual(["ANALYTICS_PROVIDER"]);
  });

  it("defaults both profiles to unqualified and reads no provider credentials", () => {
    const tracked = trackedSource({
      ANALYTICS_PROVIDER: "posthog",
      ANALYTICS_POLICY_PROFILE: "qualified-no-consent",
      ANALYTICS_POLICY_VERSION: "legacy-shared-policy-v1",
      ANALYTICS_POSTHOG_PROJECT_TOKEN: "must-not-be-read",
      ANALYTICS_IDENTITY_SECRET: "must-not-be-read",
      ANALYTICS_IDENTITY_NAMESPACE: "must-not-be-read",
    });

    const environment = parseAnalyticsEnvironment(tracked.source);
    expect(environment).toEqual({
      provider: { status: "unqualified", provider: "posthog" },
      publicVisitor: unqualifiedLane,
      accountActivity: unqualifiedLane,
    });
    expect(toPublicAnalyticsDescriptor(environment)).toEqual({
      enabled: false,
      policyProfile: "unqualified",
      policyVersion: null,
      provider: null,
      host: null,
      projectToken: null,
    });
    expect(tracked.reads).toEqual([
      "ANALYTICS_PROVIDER",
      "ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE",
      "ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE",
    ]);
  });

  it("qualifies public traffic without reading account identity material", () => {
    const tracked = trackedSource({
      ...publicOnlySource(),
      ANALYTICS_IDENTITY_SECRET: "private-canary-must-not-be-read",
      ANALYTICS_IDENTITY_NAMESPACE: "private-canary-must-not-be-read",
      OPENAI_API_KEY: "must-not-be-read",
      NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: "must-not-be-read",
    });

    const environment = parseAnalyticsEnvironment(tracked.source);

    expect(environment).toEqual({
      provider: {
        status: "configured",
        provider: "posthog",
        host: euHost,
        projectToken,
      },
      publicVisitor: {
        status: "configured",
        policyProfile: "consent-required",
        policyVersion: publicPolicyVersion,
      },
      accountActivity: unqualifiedLane,
    });
    expect(toPublicAnalyticsDescriptor(environment)).toEqual({
      enabled: true,
      provider: "posthog",
      host: euHost,
      projectToken,
      policyProfile: "consent-required",
      policyVersion: publicPolicyVersion,
    });
    expect(
      Object.keys(toPublicAnalyticsDescriptor(environment)).sort(),
    ).toEqual([
      "enabled",
      "host",
      "policyProfile",
      "policyVersion",
      "projectToken",
      "provider",
    ]);
    expect(tracked.reads).toEqual([
      "ANALYTICS_PROVIDER",
      "ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE",
      "ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION",
      "ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE",
      "ANALYTICS_POSTHOG_HOST",
      "ANALYTICS_POSTHOG_PROJECT_TOKEN",
    ]);
  });

  it("keeps account-only qualification from enabling the public descriptor", () => {
    const environment = parseAnalyticsEnvironment(accountOnlySource());

    expect(environment).toEqual({
      provider: {
        status: "configured",
        provider: "posthog",
        host: euHost,
        projectToken,
      },
      publicVisitor: unqualifiedLane,
      accountActivity: {
        status: "configured",
        policyProfile: "qualified-no-consent",
        policyVersion: accountPolicyVersion,
        identitySecret,
        identityNamespace,
        excludedClerkSubjects: [
          excludedOwnerSubject,
          excludedAutomationSubject,
        ],
      },
    });
    expect(toPublicAnalyticsDescriptor(environment)).toEqual({
      enabled: false,
      policyProfile: "unqualified",
      policyVersion: null,
      provider: null,
      host: null,
      projectToken: null,
    });
    expect(
      JSON.stringify(toPublicAnalyticsDescriptor(environment)),
    ).not.toContain(excludedOwnerSubject);
    expect(
      JSON.stringify(toPublicAnalyticsDescriptor(environment)),
    ).not.toContain(excludedAutomationSubject);
  });

  it("normalizes a comma-separated list of canonical Clerk subjects", () => {
    const environment = parseAnalyticsEnvironment(
      accountOnlySource({
        ANALYTICS_EXCLUDED_CLERK_SUBJECTS: ` ${excludedOwnerSubject} , ${excludedAutomationSubject} `,
      }),
    );

    expect(environment.accountActivity).toMatchObject({
      status: "configured",
      excludedClerkSubjects: [excludedOwnerSubject, excludedAutomationSubject],
    });
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["whitespace-only", " \t "],
    [
      "empty list item",
      `${excludedOwnerSubject},,${excludedAutomationSubject}`,
    ],
    ["invalid subject token", `${excludedOwnerSubject},not/a-clerk-subject`],
  ])(
    "fails only the account lane closed when the exclusion list is %s",
    (_case, value) => {
      const environment = parseAnalyticsEnvironment(
        bothLanesSource({ ANALYTICS_EXCLUDED_CLERK_SUBJECTS: value }),
      );

      expect(environment.publicVisitor.status).toBe("configured");
      expect(environment.accountActivity).toEqual({
        status: "misconfigured",
        policyProfile: "unqualified",
        policyVersion: null,
        invalidVariables: ["ANALYTICS_EXCLUDED_CLERK_SUBJECTS"],
      });
      expect(toPublicAnalyticsDescriptor(environment).enabled).toBe(true);
      expect(JSON.stringify(environment)).not.toContain(excludedOwnerSubject);
      expect(JSON.stringify(environment)).not.toContain(
        excludedAutomationSubject,
      );
    },
  );

  it("keeps public and account policy profiles and versions independent", () => {
    const environment = parseAnalyticsEnvironment(
      bothLanesSource({
        ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "consent-required",
        ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "public-v3",
        ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "qualified-no-consent",
        ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION: "account-v7",
      }),
    );

    expect(environment.publicVisitor).toEqual({
      status: "configured",
      policyProfile: "consent-required",
      policyVersion: "public-v3",
    });
    expect(environment.accountActivity).toMatchObject({
      status: "configured",
      policyProfile: "qualified-no-consent",
      policyVersion: "account-v7",
    });
    expect(toPublicAnalyticsDescriptor(environment)).toMatchObject({
      enabled: true,
      policyProfile: "consent-required",
      policyVersion: "public-v3",
    });
  });

  it("does not let malformed public policy borrow qualified account readiness", () => {
    const environment = parseAnalyticsEnvironment(
      bothLanesSource({
        ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "automatic-consent",
      }),
    );

    expect(environment.provider.status).toBe("configured");
    expect(environment.publicVisitor).toEqual({
      status: "misconfigured",
      policyProfile: "unqualified",
      policyVersion: null,
      invalidVariables: ["ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE"],
    });
    expect(environment.accountActivity.status).toBe("configured");
    expect(toPublicAnalyticsDescriptor(environment)).toMatchObject({
      enabled: false,
      policyProfile: "unqualified",
      policyVersion: null,
    });
  });

  it("does not let malformed account policy borrow qualified public readiness", () => {
    const tracked = trackedSource({
      ...bothLanesSource({
        ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "all-traffic",
      }),
      ANALYTICS_IDENTITY_SECRET: "private-secret-must-not-be-read",
      ANALYTICS_IDENTITY_NAMESPACE: "private-namespace-must-not-be-read",
    });
    const environment = parseAnalyticsEnvironment(tracked.source);

    expect(environment.provider.status).toBe("configured");
    expect(environment.publicVisitor.status).toBe("configured");
    expect(environment.accountActivity).toEqual({
      status: "misconfigured",
      policyProfile: "unqualified",
      policyVersion: null,
      invalidVariables: ["ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE"],
    });
    expect(toPublicAnalyticsDescriptor(environment).enabled).toBe(true);
    expect(tracked.reads).not.toContain("ANALYTICS_IDENTITY_SECRET");
    expect(tracked.reads).not.toContain("ANALYTICS_IDENTITY_NAMESPACE");
  });

  it("keeps each policy version failure inside its own lane", () => {
    const publicVersionFailure = parseAnalyticsEnvironment(
      bothLanesSource({
        ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "../invalid",
      }),
    );
    const accountVersionFailure = parseAnalyticsEnvironment(
      bothLanesSource({
        ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION: "../invalid",
      }),
    );

    expect(publicVersionFailure.publicVisitor).toMatchObject({
      status: "misconfigured",
      invalidVariables: ["ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION"],
    });
    expect(publicVersionFailure.accountActivity.status).toBe("configured");
    expect(toPublicAnalyticsDescriptor(publicVersionFailure).enabled).toBe(
      false,
    );
    expect(accountVersionFailure.publicVisitor.status).toBe("configured");
    expect(accountVersionFailure.accountActivity).toMatchObject({
      status: "misconfigured",
      invalidVariables: ["ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION"],
    });
    expect(toPublicAnalyticsDescriptor(accountVersionFailure).enabled).toBe(
      true,
    );
  });

  it("keeps account HMAC misconfiguration from disabling a ready public lane", () => {
    const environment = parseAnalyticsEnvironment(
      bothLanesSource({
        ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "consent-required",
        ANALYTICS_IDENTITY_SECRET: "short",
        ANALYTICS_IDENTITY_NAMESPACE: undefined,
      }),
    );

    expect(environment.provider.status).toBe("configured");
    expect(environment.publicVisitor.status).toBe("configured");
    expect(environment.accountActivity).toEqual({
      status: "misconfigured",
      policyProfile: "unqualified",
      policyVersion: null,
      invalidVariables: [
        "ANALYTICS_IDENTITY_NAMESPACE",
        "ANALYTICS_IDENTITY_SECRET",
      ],
    });
    expect(toPublicAnalyticsDescriptor(environment).enabled).toBe(true);
    expect(JSON.stringify(environment)).not.toContain("short");
    expect(
      JSON.stringify(toPublicAnalyticsDescriptor(environment)),
    ).not.toContain(identitySecret);
  });

  it("requires the account profile before reading identity keys", () => {
    const tracked = trackedSource({
      ...publicOnlySource(),
      ANALYTICS_IDENTITY_SECRET: identitySecret,
      ANALYTICS_IDENTITY_NAMESPACE: identityNamespace,
    });

    const environment = parseAnalyticsEnvironment(tracked.source);

    expect(environment.accountActivity.status).toBe("unqualified");
    expect(tracked.reads).not.toContain("ANALYTICS_IDENTITY_SECRET");
    expect(tracked.reads).not.toContain("ANALYTICS_IDENTITY_NAMESPACE");
  });

  it.each([
    ["slash", "phc_bad/path"],
    ["NUL", "phc_bad\u0000token"],
    ["query delimiter", "phc_bad?query"],
  ])(
    "rejects a project token containing %s characters",
    (_name, invalidToken) => {
      const environment = parseAnalyticsEnvironment({
        ...publicOnlySource({ ANALYTICS_POSTHOG_PROJECT_TOKEN: invalidToken }),
        // These retired shared keys make the old parser attempt provider
        // initialization, proving that the slash case used to be accepted.
        ANALYTICS_POLICY_PROFILE: "consent-required",
        ANALYTICS_POLICY_VERSION: "legacy-policy-v1",
        ANALYTICS_IDENTITY_SECRET: identitySecret,
        ANALYTICS_IDENTITY_NAMESPACE: identityNamespace,
      });

      expect(toPublicAnalyticsDescriptor(environment).enabled).toBe(false);
      expect(environment.provider).toEqual({
        status: "misconfigured",
        provider: "posthog",
        invalidVariables: ["ANALYTICS_POSTHOG_PROJECT_TOKEN"],
      });
    },
  );

  it("accepts the documented project-token prefix without assuming a fixed length", () => {
    const environment = parseAnalyticsEnvironment(
      publicOnlySource({ ANALYTICS_POSTHOG_PROJECT_TOKEN: "phc_x" }),
    );

    expect(environment.provider.status).toBe("configured");
    expect(toPublicAnalyticsDescriptor(environment).projectToken).toBe("phc_x");
  });

  it("treats a bad shared host or token as unavailable to both lanes", () => {
    for (const overrides of [
      { ANALYTICS_POSTHOG_HOST: "https://eu.posthog.com" },
      { ANALYTICS_POSTHOG_PROJECT_TOKEN: "phx_management-key" },
    ]) {
      const environment = parseAnalyticsEnvironment(bothLanesSource(overrides));

      expect(environment.provider.status).toBe("misconfigured");
      expect(environment.publicVisitor.status).toBe("configured");
      expect(environment.accountActivity.status).toBe("configured");
      expect(toPublicAnalyticsDescriptor(environment).enabled).toBe(false);
    }
  });

  it("preserves an explicit policy profile for the public UI without exposing account keys", () => {
    const environment = parseAnalyticsEnvironment(
      bothLanesSource({
        ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "consent-required",
        ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "public-consent-v5",
      }),
    );
    const descriptor = toPublicAnalyticsDescriptor(environment);

    expect(descriptor).toMatchObject({
      enabled: true,
      policyProfile: "consent-required",
      policyVersion: "public-consent-v5",
    });
    expect(JSON.stringify(descriptor)).not.toContain(identitySecret);
    expect(JSON.stringify(descriptor)).not.toContain(identityNamespace);
    expect(descriptor).not.toHaveProperty("collectionAuthority");
  });
});
