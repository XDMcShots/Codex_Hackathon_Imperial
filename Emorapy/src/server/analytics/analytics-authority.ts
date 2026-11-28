import type { ProductAnalyticsCollectionAuthority } from "@/server/analytics/analytics-capture";

import { z } from "zod";

const laneSchema = z.enum(["public_visitor", "account_activity"]);
const versionSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

const qualifiedProfileSchema = z
  .object({
    status: z.literal("qualified"),
    lane: laneSchema,
    version: versionSchema,
    collectionMode: z.enum(["consent_required", "qualified_no_consent"]),
    noticeReady: z.boolean(),
    objectionMechanismReady: z.boolean(),
  })
  .strict();

const unqualifiedProfileSchema = z
  .object({
    status: z.literal("unqualified"),
    lane: laneSchema,
    version: versionSchema,
  })
  .strict();

const profileSchema = z.union([
  qualifiedProfileSchema,
  unqualifiedProfileSchema,
]);

const grantSchema = z
  .object({
    purpose: z.enum(["product_analytics", "account_terms"]),
    lane: laneSchema,
    profileVersion: versionSchema,
  })
  .strict();

const choiceSchema = z.union([
  z.object({ status: z.literal("unset") }).strict(),
  z.object({ status: z.literal("unknown") }).strict(),
  z
    .object({
      status: z.literal("denied"),
      grant: grantSchema.optional(),
    })
    .strict(),
  z
    .object({
      status: z.literal("withdrawn"),
      grant: grantSchema.optional(),
    })
    .strict(),
  z
    .object({
      status: z.literal("granted"),
      grant: grantSchema,
    })
    .strict(),
]);

const preferenceReadSchema = z.union([
  z.object({ status: z.literal("unavailable") }).strict(),
  z
    .object({
      status: z.literal("available"),
      choice: choiceSchema,
    })
    .strict(),
]);

export const productAnalyticsAuthorityResolutionInputSchema = z
  .object({
    expectedLane: laneSchema,
    expectedProfileVersion: versionSchema,
    profile: profileSchema.nullable().optional(),
    preferenceRead: preferenceReadSchema.optional(),
  })
  .strict();

export type ProductAnalyticsAuthorityResolutionInput = z.infer<
  typeof productAnalyticsAuthorityResolutionInputSchema
>;

type AnalyticsLane = z.infer<typeof laneSchema>;

function unqualified(
  profile: AnalyticsLane,
): ProductAnalyticsCollectionAuthority {
  return Object.freeze({ status: "unqualified", profile });
}

function denied(profile: AnalyticsLane): ProductAnalyticsCollectionAuthority {
  return Object.freeze({ status: "denied", profile });
}

function unknown(profile: AnalyticsLane): ProductAnalyticsCollectionAuthority {
  return Object.freeze({ status: "unknown", profile });
}

function qualified(
  profile: AnalyticsLane,
  basis: "qualified_no_consent" | "consent_granted",
): ProductAnalyticsCollectionAuthority {
  return Object.freeze({ status: "qualified", profile, basis });
}

function fallbackLane(input: unknown): AnalyticsLane {
  try {
    if (typeof input !== "object" || input === null) {
      return "account_activity";
    }
    const candidate = (input as { expectedLane?: unknown }).expectedLane;
    const parsed = laneSchema.safeParse(candidate);
    return parsed.success ? parsed.data : "account_activity";
  } catch {
    return "account_activity";
  }
}

/**
 * Resolves an already reviewed profile and a separate preference read. It does
 * not determine legal applicability, geography, or whether a profile qualifies.
 */
export function resolveProductAnalyticsAuthority(
  input: unknown,
): ProductAnalyticsCollectionAuthority {
  let fallbackProfile = fallbackLane(input);

  try {
    const parsed =
      productAnalyticsAuthorityResolutionInputSchema.safeParse(input);
    if (!parsed.success) return unqualified(fallbackProfile);

    const resolution = parsed.data;
    fallbackProfile = resolution.expectedLane;
    const profile = resolution.profile;
    if (
      !profile ||
      profile.status !== "qualified" ||
      profile.lane !== resolution.expectedLane ||
      profile.version !== resolution.expectedProfileVersion ||
      !profile.noticeReady ||
      !profile.objectionMechanismReady
    ) {
      return unqualified(resolution.expectedLane);
    }

    const preferenceRead = resolution.preferenceRead;
    if (!preferenceRead || preferenceRead.status === "unavailable") {
      return unknown(resolution.expectedLane);
    }

    const choice = preferenceRead.choice;
    if (choice.status === "denied" || choice.status === "withdrawn") {
      return denied(resolution.expectedLane);
    }
    if (choice.status === "unknown") {
      return unknown(resolution.expectedLane);
    }

    // A positive choice is not an objection. This reviewed legal profile
    // supplies the basis independently of any present or earlier grant.
    if (profile.collectionMode === "qualified_no_consent") {
      return qualified(resolution.expectedLane, "qualified_no_consent");
    }

    if (choice.status === "unset") {
      return denied(resolution.expectedLane);
    }

    const grant = choice.grant;
    const exactAnalyticsGrant =
      grant?.purpose === "product_analytics" &&
      grant.lane === resolution.expectedLane &&
      grant.profileVersion === resolution.expectedProfileVersion;
    if (exactAnalyticsGrant) {
      return qualified(resolution.expectedLane, "consent_granted");
    }

    return denied(resolution.expectedLane);
  } catch {
    return unqualified(fallbackProfile);
  }
}
