import { z } from "zod";

import { resolveProductAnalyticsAuthority } from "@/server/analytics/analytics-authority";
import { createOptionalProductAnalyticsCapture } from "@/server/analytics/analytics-capture";
import {
  deriveAccountAnalyticsId,
  deriveAnalyticsDedupeToken,
} from "@/server/analytics/analytics-identity";
import type { AnalyticsEnvironment } from "@/server/config/analytics-environment";
import {
  productAnalyticsFirstBatchEventNames,
  type ProductAnalyticsEvent,
} from "@/shared/contracts/product-analytics";

export type AccountAnalyticsObservation = Readonly<{
  principalId: string;
  event: Exclude<
    ProductAnalyticsEvent["event"],
    "public_page_viewed" | "account_entry_clicked"
  >;
  properties: unknown;
  occurredAt: string;
  sourceKey: string;
  sourceOutcome: "observed" | "committed" | "confirmed_failure" | "replayed";
}>;

export type AnalyticsActor = Readonly<{
  canonicalIdentity: string;
  preferenceRead: unknown;
  preferenceEffectiveAt?: string | null;
}>;

type Options = Readonly<{
  environment: AnalyticsEnvironment;
  readActor: (principalId: string) => Promise<AnalyticsActor | null>;
  readClerkActor: (subject: string) => Promise<AnalyticsActor | null>;
  sink: (event: ProductAnalyticsEvent) => void | Promise<void>;
}>;

export function createAccountAnalyticsRecorder(options: Options) {
  const firstBatchEvents = new Set<string>(
    productAnalyticsFirstBatchEventNames,
  );
  const capture = createOptionalProductAnalyticsCapture({
    enabled: true,
    sink: options.sink,
  });
  const suppressed = () => ({ status: "suppressed" as const });
  const commonSchema = z
    .object({
      event: z.enum([
        "account_created",
        "product_entered",
        "human_message_saved",
        "ai_reply_published",
        "product_operation_failed",
        "relationship_linked",
        "room_invitation_sent",
        "room_invitation_accepted",
      ]),
      properties: z.unknown(),
      occurredAt: z.string(),
      sourceKey: z.string().min(1).max(512),
      sourceOutcome: z.enum([
        "observed",
        "committed",
        "confirmed_failure",
        "replayed",
      ]),
    })
    .strict();

  function available() {
    const policy = options.environment.accountActivity;
    return (
      options.environment.provider.status === "configured" &&
      policy.status === "configured" &&
      Array.isArray(policy.excludedClerkSubjects) &&
      policy.excludedClerkSubjects.length > 0
    );
  }

  function admit(
    actor: AnalyticsActor | null,
    input: z.infer<typeof commonSchema>,
  ) {
    const policy = options.environment.accountActivity;
    if (!actor || policy.status !== "configured") return suppressed();
    if (
      policy.excludedClerkSubjects?.some(
        (subject) => actor.canonicalIdentity === `clerk:${subject}`,
      )
    ) {
      return suppressed();
    }
    const authority = resolveProductAnalyticsAuthority({
      expectedLane: "account_activity",
      expectedProfileVersion: policy.policyVersion,
      profile: {
        status: "qualified",
        lane: "account_activity",
        version: policy.policyVersion,
        collectionMode:
          policy.policyProfile === "consent-required"
            ? "consent_required"
            : "qualified_no_consent",
        noticeReady: true,
        objectionMechanismReady: true,
      },
      preferenceRead: actor.preferenceRead,
    });
    if (authority.status !== "qualified") return suppressed();
    if (authority.basis === "consent_granted") {
      const effective = Date.parse(actor.preferenceEffectiveAt ?? "");
      const occurred = Date.parse(input.occurredAt);
      if (
        !Number.isFinite(effective) ||
        !Number.isFinite(occurred) ||
        occurred < effective
      )
        return suppressed();
    }
    const identity = {
      secret: policy.identitySecret,
      namespace: policy.identityNamespace,
      canonicalIdentity: actor.canonicalIdentity,
    };
    return capture.capture({
      event: {
        event: input.event,
        properties: input.properties,
        occurredAt: input.occurredAt,
        distinctId: deriveAccountAnalyticsId(identity),
        dedupeToken: deriveAnalyticsDedupeToken({
          ...identity,
          eventName: input.event,
          sourceKey: input.sourceKey,
        }),
      },
      authority,
      sourceOutcome: input.sourceOutcome,
    });
  }

  return {
    async record(input: AccountAnalyticsObservation) {
      try {
        const requestedEvent = z.string().safeParse(input?.event);
        if (
          !requestedEvent.success ||
          !firstBatchEvents.has(requestedEvent.data)
        )
          return suppressed();
        if (!available()) return suppressed();
        const { principalId, ...event } = input;
        if (!z.string().min(1).max(128).safeParse(principalId).success)
          return suppressed();
        const parsed = commonSchema.safeParse(event);
        if (!parsed.success || parsed.data.event === "account_created")
          return suppressed();
        return admit(await options.readActor(principalId), parsed.data);
      } catch {
        return suppressed();
      }
    },
    async recordClerkCreated(
      input: Readonly<{ subject: string; occurredAt: string }>,
    ) {
      try {
        if (!firstBatchEvents.has("account_created")) return suppressed();
        if (!available()) return suppressed();
        if (
          !z
            .string()
            .regex(/^[A-Za-z0-9_-]{1,128}$/)
            .safeParse(input.subject).success
        )
          return suppressed();
        const policy = options.environment.accountActivity;
        if (
          policy.status !== "configured" ||
          policy.excludedClerkSubjects?.includes(input.subject)
        ) {
          return suppressed();
        }
        const actor = await options.readClerkActor(input.subject);
        if (actor?.canonicalIdentity !== `clerk:${input.subject}`)
          return suppressed();
        return admit(actor, {
          event: "account_created",
          properties: {},
          occurredAt: input.occurredAt,
          sourceKey: `user.created:${input.subject}`,
          sourceOutcome: "committed",
        });
      } catch {
        return suppressed();
      }
    },
  };
}
