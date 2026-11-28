import { describe, expect, it } from "vitest";

import {
  deriveAccountAnalyticsId,
  deriveAnalyticsDedupeToken,
  deriveVisitorAnalyticsId,
} from "@/server/analytics/analytics-identity";
import {
  productAnalyticsAccountIdSchema,
  productAnalyticsDedupeTokenSchema,
  productAnalyticsVisitorIdSchema,
} from "@/shared/contracts/product-analytics";

const secret = "synthetic analytics identity key, 32 bytes minimum";
const namespace = "test:emorapy-eu-project";

describe("[EMO-ANA-IDENTITY-001][NFR-PRIV-002] analytics identities", () => {
  it("derives a stable account pseudonym without exposing the source or key", () => {
    const source = "clerk-subject-private-canary";
    const id = deriveAccountAnalyticsId({
      secret,
      namespace,
      canonicalIdentity: source,
    });

    expect(id).toBe(
      deriveAccountAnalyticsId({
        secret,
        namespace,
        canonicalIdentity: source,
      }),
    );
    expect(productAnalyticsAccountIdSchema.safeParse(id).success).toBe(true);
    expect(id).not.toContain(source);
    expect(id).not.toContain(secret);
  });

  it("separates visitor, account, project, and event-deduplication domains", () => {
    const identity = "synthetic-same-source";
    const account = deriveAccountAnalyticsId({
      secret,
      namespace,
      canonicalIdentity: identity,
    });
    const visitor = deriveVisitorAnalyticsId({
      secret,
      namespace,
      canonicalIdentity: identity,
    });
    const otherProject = deriveAccountAnalyticsId({
      secret,
      namespace: "test:other-project",
      canonicalIdentity: identity,
    });
    const otherAccount = deriveAccountAnalyticsId({
      secret,
      namespace,
      canonicalIdentity: "synthetic-other-account",
    });
    const firstEvent = deriveAnalyticsDedupeToken({
      secret,
      namespace,
      canonicalIdentity: identity,
      eventName: "human_message_saved",
      sourceKey: "internal-message-row-canary",
    });
    const otherEvent = deriveAnalyticsDedupeToken({
      secret,
      namespace,
      canonicalIdentity: identity,
      eventName: "ai_reply_published",
      sourceKey: "internal-message-row-canary",
    });
    const otherActorEvent = deriveAnalyticsDedupeToken({
      secret,
      namespace,
      canonicalIdentity: "synthetic-other-account",
      eventName: "human_message_saved",
      sourceKey: "internal-message-row-canary",
    });

    expect(productAnalyticsVisitorIdSchema.safeParse(visitor).success).toBe(
      true,
    );
    expect(visitor).not.toContain(identity);
    expect(
      productAnalyticsDedupeTokenSchema.safeParse(firstEvent).success,
    ).toBe(true);
    expect(
      new Set([
        account,
        visitor,
        otherProject,
        otherAccount,
        firstEvent,
        otherEvent,
        otherActorEvent,
      ]).size,
    ).toBe(7);
    expect(firstEvent).not.toContain("internal-message-row-canary");
  });

  it.each([
    { secret: "short", namespace, canonicalIdentity: "subject" },
    { secret, namespace: "", canonicalIdentity: "subject" },
    { secret, namespace, canonicalIdentity: "" },
  ])(
    "rejects incomplete derivation inputs without echoing secrets %#",
    (input) => {
      expect(() => deriveAccountAnalyticsId(input)).toThrow();
      try {
        deriveAccountAnalyticsId(input);
      } catch (error) {
        expect(String(error)).not.toContain(secret);
        if (input.canonicalIdentity) {
          expect(String(error)).not.toContain(input.canonicalIdentity);
        }
      }
    },
  );
});
