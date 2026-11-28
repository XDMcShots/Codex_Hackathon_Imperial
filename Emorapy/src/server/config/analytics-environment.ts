import { Buffer } from "node:buffer";

import { z } from "zod";

export type { PublicAnalyticsDescriptor } from "@/shared/contracts/analytics-public-configuration";

export const POSTHOG_EU_INGESTION_HOST = "https://eu.i.posthog.com" as const;

const environmentKeys = {
  provider: "ANALYTICS_PROVIDER",
  host: "ANALYTICS_POSTHOG_HOST",
  projectToken: "ANALYTICS_POSTHOG_PROJECT_TOKEN",
  identitySecret: "ANALYTICS_IDENTITY_SECRET",
  identityNamespace: "ANALYTICS_IDENTITY_NAMESPACE",
  publicVisitorPolicyProfile: "ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE",
  publicVisitorPolicyVersion: "ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION",
  accountActivityPolicyProfile: "ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE",
  accountActivityPolicyVersion: "ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION",
  excludedClerkSubjects: "ANALYTICS_EXCLUDED_CLERK_SUBJECTS",
} as const;

type ProviderVariable =
  | typeof environmentKeys.provider
  | typeof environmentKeys.host
  | typeof environmentKeys.projectToken;
type PublicVisitorVariable =
  | typeof environmentKeys.publicVisitorPolicyProfile
  | typeof environmentKeys.publicVisitorPolicyVersion;
type AccountActivityVariable =
  | typeof environmentKeys.accountActivityPolicyProfile
  | typeof environmentKeys.accountActivityPolicyVersion
  | typeof environmentKeys.identitySecret
  | typeof environmentKeys.identityNamespace
  | typeof environmentKeys.excludedClerkSubjects;
type AnalyticsEnvironmentVariable =
  ProviderVariable | PublicVisitorVariable | AccountActivityVariable;

type QualifiedPolicyProfile = "consent-required" | "qualified-no-consent";

type DisabledLaneState = Readonly<{
  status: "disabled";
  policyProfile: "unqualified";
  policyVersion: null;
}>;

type UnqualifiedLaneState = Readonly<{
  status: "unqualified";
  policyProfile: "unqualified";
  policyVersion: null;
}>;

type PolicyProfileState<InvalidVariable extends AnalyticsEnvironmentVariable> =
  | UnqualifiedLaneState
  | Readonly<{
      status: "misconfigured";
      policyProfile: "unqualified";
      policyVersion: null;
      invalidVariables: readonly InvalidVariable[];
    }>
  | Readonly<{
      status: "configured";
      policyProfile: QualifiedPolicyProfile;
      policyVersion: string;
    }>;

type PublicVisitorState =
  DisabledLaneState | PolicyProfileState<PublicVisitorVariable>;

type AccountPolicyState = PolicyProfileState<
  | typeof environmentKeys.accountActivityPolicyProfile
  | typeof environmentKeys.accountActivityPolicyVersion
>;

type AccountActivityState =
  | DisabledLaneState
  | UnqualifiedLaneState
  | Readonly<{
      status: "misconfigured";
      policyProfile: "unqualified";
      policyVersion: null;
      invalidVariables: readonly AccountActivityVariable[];
    }>
  | Readonly<{
      status: "configured";
      policyProfile: QualifiedPolicyProfile;
      policyVersion: string;
      identitySecret: string;
      identityNamespace: string;
      excludedClerkSubjects?: readonly string[];
    }>;

type AnalyticsProviderState =
  | Readonly<{ status: "disabled"; provider: "disabled" }>
  | Readonly<{ status: "unqualified"; provider: "posthog" }>
  | Readonly<{
      status: "misconfigured";
      provider?: "posthog";
      invalidVariables: readonly ProviderVariable[];
    }>
  | Readonly<{
      status: "configured";
      provider: "posthog";
      host: typeof POSTHOG_EU_INGESTION_HOST;
      projectToken: string;
    }>;

export type AnalyticsEnvironment = Readonly<{
  provider: AnalyticsProviderState;
  publicVisitor: PublicVisitorState;
  accountActivity: AccountActivityState;
}>;

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const policyProfileSchema = z.enum([
  "consent-required",
  "qualified-no-consent",
]);

const policyVersionSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

const projectTokenSchema = z.string().regex(/^phc_[A-Za-z0-9_-]+$/);

const identitySecretSchema = z
  .string()
  .refine((value) => Buffer.byteLength(value, "utf8") >= 32);

const identityNamespaceSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/);

const clerkSubjectSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

function parseExcludedClerkSubjects(
  value: string | undefined,
): readonly string[] | null {
  if (value === undefined) return null;
  const subjects = value.split(",").map((subject) => subject.trim());
  if (
    subjects.length === 0 ||
    subjects.some((subject) => !clerkSubjectSchema.safeParse(subject).success)
  ) {
    return null;
  }
  return subjects;
}

function providerMisconfigured(
  invalidVariables: readonly ProviderVariable[],
  provider?: "posthog",
) {
  return {
    status: "misconfigured",
    ...(provider ? { provider } : {}),
    invalidVariables: [...new Set(invalidVariables)].sort(),
  } as const;
}

function profileMisconfigured<
  InvalidVariable extends AnalyticsEnvironmentVariable,
>(invalidVariables: readonly InvalidVariable[]) {
  return {
    status: "misconfigured",
    policyProfile: "unqualified",
    policyVersion: null,
    invalidVariables: [...new Set(invalidVariables)].sort(),
  } as const;
}

function parsePolicyProfile<
  ProfileVariable extends AnalyticsEnvironmentVariable,
  VersionVariable extends AnalyticsEnvironmentVariable,
>(
  source: EnvironmentSource,
  profileVariable: ProfileVariable,
  versionVariable: VersionVariable,
): PolicyProfileState<ProfileVariable | VersionVariable> {
  const profile = source[profileVariable];
  if (profile === undefined || profile === "unqualified") {
    return {
      status: "unqualified",
      policyProfile: "unqualified",
      policyVersion: null,
    };
  }

  const policyProfile = policyProfileSchema.safeParse(profile);
  if (!policyProfile.success) {
    return profileMisconfigured([profileVariable]);
  }

  const policyVersion = policyVersionSchema.safeParse(source[versionVariable]);
  if (!policyVersion.success) {
    return profileMisconfigured([versionVariable]);
  }

  return {
    status: "configured",
    policyProfile: policyProfile.data,
    policyVersion: policyVersion.data,
  };
}

function parseAccountActivity(
  source: EnvironmentSource,
  policy: AccountPolicyState,
): AccountActivityState {
  if (policy.status !== "configured") return policy;

  const identitySecret = identitySecretSchema.safeParse(
    source[environmentKeys.identitySecret],
  );
  const identityNamespace = identityNamespaceSchema.safeParse(
    source[environmentKeys.identityNamespace],
  );
  const excludedClerkSubjects = parseExcludedClerkSubjects(
    source[environmentKeys.excludedClerkSubjects],
  );
  if (
    !identitySecret.success ||
    !identityNamespace.success ||
    excludedClerkSubjects === null
  ) {
    const invalidVariables: AccountActivityVariable[] = [];
    if (!identitySecret.success) {
      invalidVariables.push(environmentKeys.identitySecret);
    }
    if (!identityNamespace.success) {
      invalidVariables.push(environmentKeys.identityNamespace);
    }
    if (excludedClerkSubjects === null) {
      invalidVariables.push(environmentKeys.excludedClerkSubjects);
    }
    return profileMisconfigured(invalidVariables);
  }

  return {
    ...policy,
    identitySecret: identitySecret.data,
    identityNamespace: identityNamespace.data,
    excludedClerkSubjects,
  };
}

function disabledLane(): DisabledLaneState {
  return {
    status: "disabled",
    policyProfile: "unqualified",
    policyVersion: null,
  };
}

export function parseAnalyticsEnvironment(
  source: EnvironmentSource,
): AnalyticsEnvironment {
  const provider = source[environmentKeys.provider];
  if (provider === undefined || provider === "disabled") {
    return {
      provider: { status: "disabled", provider: "disabled" },
      publicVisitor: disabledLane(),
      accountActivity: disabledLane(),
    };
  }
  if (provider !== "posthog") {
    return {
      provider: providerMisconfigured([environmentKeys.provider]),
      publicVisitor: disabledLane(),
      accountActivity: disabledLane(),
    };
  }

  const publicVisitor = parsePolicyProfile(
    source,
    environmentKeys.publicVisitorPolicyProfile,
    environmentKeys.publicVisitorPolicyVersion,
  );
  const accountPolicy = parsePolicyProfile(
    source,
    environmentKeys.accountActivityPolicyProfile,
    environmentKeys.accountActivityPolicyVersion,
  );
  const accountActivity = parseAccountActivity(source, accountPolicy);
  const hasReadyLane =
    publicVisitor.status === "configured" ||
    accountActivity.status === "configured";

  if (!hasReadyLane) {
    return {
      provider: { status: "unqualified", provider: "posthog" },
      publicVisitor,
      accountActivity,
    };
  }

  const configuredHost = source[environmentKeys.host];
  if (
    configuredHost !== undefined &&
    configuredHost !== POSTHOG_EU_INGESTION_HOST
  ) {
    return {
      provider: providerMisconfigured([environmentKeys.host], "posthog"),
      publicVisitor,
      accountActivity,
    };
  }

  const projectToken = projectTokenSchema.safeParse(
    source[environmentKeys.projectToken],
  );
  if (!projectToken.success) {
    return {
      provider: providerMisconfigured(
        [environmentKeys.projectToken],
        "posthog",
      ),
      publicVisitor,
      accountActivity,
    };
  }

  return {
    provider: {
      status: "configured",
      provider: "posthog",
      host: POSTHOG_EU_INGESTION_HOST,
      projectToken: projectToken.data,
    },
    publicVisitor,
    accountActivity,
  };
}

export function toPublicAnalyticsDescriptor(
  environment: AnalyticsEnvironment,
): Readonly<{
  enabled: boolean;
  policyProfile: "unqualified" | QualifiedPolicyProfile;
  policyVersion: string | null;
  provider: "posthog" | null;
  host: typeof POSTHOG_EU_INGESTION_HOST | null;
  projectToken: string | null;
}> {
  const publicPolicy =
    environment.publicVisitor.status === "configured"
      ? {
          policyProfile: environment.publicVisitor.policyProfile,
          policyVersion: environment.publicVisitor.policyVersion,
        }
      : { policyProfile: "unqualified" as const, policyVersion: null };
  if (
    environment.provider.status !== "configured" ||
    environment.publicVisitor.status !== "configured"
  ) {
    return {
      enabled: false,
      ...publicPolicy,
      provider: null,
      host: null,
      projectToken: null,
    };
  }

  // `enabled` reports public-lane configuration availability only. It does not
  // grant per-user or per-event authority and must not gate SDK init alone.
  return {
    enabled: true,
    provider: "posthog",
    host: environment.provider.host,
    projectToken: environment.provider.projectToken,
    ...publicPolicy,
  };
}

/** Page-only revision: legacy account configuration is never consulted. */
export const PAGE_TRAFFIC_POLICY_VERSION = "page-traffic-v1" as const;
export function parsePageTrafficEnvironment(
  source: EnvironmentSource,
): AnalyticsEnvironment {
  if (
    source.ANALYTICS_PAGE_TRAFFIC_V1 !== "enabled" ||
    source.ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION !==
      PAGE_TRAFFIC_POLICY_VERSION
  ) {
    return parseAnalyticsEnvironment({ ANALYTICS_PROVIDER: "disabled" });
  }
  return parseAnalyticsEnvironment({
    ANALYTICS_PROVIDER: source.ANALYTICS_PROVIDER,
    ANALYTICS_POSTHOG_HOST: source.ANALYTICS_POSTHOG_HOST,
    ANALYTICS_POSTHOG_PROJECT_TOKEN: source.ANALYTICS_POSTHOG_PROJECT_TOKEN,
    ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE:
      source.ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE,
    ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION:
      source.ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION,
  });
}
