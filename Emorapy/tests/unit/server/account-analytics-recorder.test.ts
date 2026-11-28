import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAccountAnalyticsRecorder } from "@/server/analytics/account-analytics-recorder";
import { parseAnalyticsEnvironment } from "@/server/config/analytics-environment";

const configured = {
  ANALYTICS_PROVIDER: "posthog",
  ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "qualified-no-consent",
  ANALYTICS_ACCOUNT_ACTIVITY_POLICY_VERSION: "account.v1",
  ANALYTICS_POSTHOG_PROJECT_TOKEN: "phc_fixture",
  ANALYTICS_IDENTITY_SECRET: "fictional-analytics-secret-32-bytes-only",
  ANALYTICS_IDENTITY_NAMESPACE: "fictional-test",
  ANALYTICS_EXCLUDED_CLERK_SUBJECTS: "qa_owner_fixture,qa_automation_fixture",
};
const observation = {
  principalId: "owner-a",
  event: "human_message_saved" as const,
  properties: { surface: "private" },
  occurredAt: "2026-10-23T01:00:00.000Z",
  sourceKey: "fictional-operation-a",
  sourceOutcome: "committed" as const,
};
const actor = {
  canonicalIdentity: "clerk:fictional_a",
  preferenceEffectiveAt: "2026-10-23T00:00:00.000Z",
  preferenceRead: { status: "available", choice: { status: "unset" } },
};

describe("[EMO-ANA-ACCOUNT-001][NFR-PRIV-002] account analytics admission", () => {
  const sink = vi.fn();
  const readActor = vi.fn(async () => actor);
  const readClerkActor = vi.fn(async () => actor);
  beforeEach(() => vi.clearAllMocks());
  const harness = (source = configured) =>
    createAccountAnalyticsRecorder({
      environment: parseAnalyticsEnvironment(source),
      readActor,
      readClerkActor,
      sink,
    });

  it.each([
    "account_created",
    "product_entered",
    "human_message_saved",
    "ai_reply_published",
    "product_operation_failed",
    "relationship_linked",
    "room_invitation_sent",
    "room_invitation_accepted",
  ] as const)("suppresses legacy %s before actor lookup", async (event) => {
    expect(await harness().record({ ...observation, event })).toEqual({
      status: "suppressed",
    });
    expect(readActor).not.toHaveBeenCalled();
    expect(readClerkActor).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("suppresses the old qualified account outcome before identity derivation", async () => {
    const result = await harness().record(observation);
    await Promise.resolve();
    expect(result).toEqual({ status: "suppressed" });
    expect(readActor).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("does no actor read or delivery with collection disabled or public-only", async () => {
    for (const source of [
      {},
      {
        ...configured,
        ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "unqualified",
        ANALYTICS_PUBLIC_VISITOR_POLICY_PROFILE: "qualified-no-consent",
        ANALYTICS_PUBLIC_VISITOR_POLICY_VERSION: "public.v1",
      },
    ]) {
      await harness(source as typeof configured).record(observation);
    }
    expect(readActor).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("cannot substitute account terms or a stale grant for required consent", async () => {
    const recorder = harness({
      ...configured,
      ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "consent-required",
    });
    for (const grant of [
      undefined,
      {
        purpose: "account_terms",
        lane: "account_activity",
        profileVersion: "account.v1",
      },
      {
        purpose: "product_analytics",
        lane: "account_activity",
        profileVersion: "old",
      },
    ]) {
      readActor.mockResolvedValueOnce({
        ...actor,
        preferenceRead: {
          status: "available",
          choice: grant ? { status: "granted", grant } : { status: "unset" },
        },
      } as typeof actor);
      expect((await recorder.record(observation)).status).toBe("suppressed");
    }
    expect(sink).not.toHaveBeenCalled();
  });

  it("keeps legacy consent and preference states from reviving account dispatch", async () => {
    const recorder = harness({
      ...configured,
      ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "consent-required",
    });
    readActor.mockResolvedValueOnce({
      ...actor,
      preferenceRead: {
        status: "available",
        choice: {
          status: "granted",
          grant: {
            purpose: "product_analytics",
            lane: "account_activity",
            profileVersion: "account.v1",
          },
        },
      },
    } as typeof actor);
    expect((await recorder.record(observation)).status).toBe("suppressed");
    readActor.mockResolvedValueOnce({
      ...actor,
      preferenceRead: { status: "available", choice: { status: "denied" } },
    } as typeof actor);
    expect(
      (await recorder.record({ ...observation, sourceKey: "next" })).status,
    ).toBe("suppressed");
    readActor.mockRejectedValueOnce(new Error("sensitive diagnostic"));
    await expect(recorder.record(observation)).resolves.toMatchObject({
      status: "suppressed",
    });
    expect(sink).not.toHaveBeenCalled();
  });

  it("does not derive identities or schedule replays for legacy account events", async () => {
    const recorder = harness();
    expect(await recorder.record(observation)).toEqual({
      status: "suppressed",
    });
    expect((await recorder.record(observation)).status).toBe("suppressed");
    expect(
      (await recorder.record({ ...observation, sourceOutcome: "replayed" }))
        .status,
    ).toBe("suppressed");
    expect(
      (await recorder.record({ ...observation, principalId: "owner-b" }))
        .status,
    ).toBe("suppressed");
    await Promise.resolve();
    expect(readActor).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("suppresses a legacy Clerk creation before reading its actor", async () => {
    const recorder = harness();
    expect(
      (
        await recorder.recordClerkCreated({
          subject: "fictional_a",
          occurredAt: observation.occurredAt,
        })
      ).status,
    ).toBe("suppressed");
    await Promise.resolve();
    expect(readClerkActor).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("excludes a signed Clerk creation before reading its actor", async () => {
    const recorder = harness({
      ...configured,
      ANALYTICS_EXCLUDED_CLERK_SUBJECTS: "excluded_owner",
    });

    expect(
      await recorder.recordClerkCreated({
        subject: "excluded_owner",
        occurredAt: observation.occurredAt,
      }),
    ).toEqual({ status: "suppressed" });
    expect(readClerkActor).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("suppresses a legacy event before resolving a Clerk subject", async () => {
    const recorder = harness({
      ...configured,
      ANALYTICS_EXCLUDED_CLERK_SUBJECTS: "excluded_owner",
    });

    expect(await recorder.record(observation)).toEqual({
      status: "suppressed",
    });
    expect(readActor).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("fails closed when a legacy configured policy has no exclusions", async () => {
    const baseEnvironment = {
      provider: {
        status: "configured" as const,
        provider: "posthog" as const,
        host: "https://eu.i.posthog.com" as const,
        projectToken: "phc_fixture",
      },
      publicVisitor: {
        status: "unqualified" as const,
        policyProfile: "unqualified" as const,
        policyVersion: null,
      },
    };
    const legacyPolicies = [
      {
        status: "configured" as const,
        policyProfile: "qualified-no-consent" as const,
        policyVersion: "account.v1",
        identitySecret: "fictional-analytics-secret-32-bytes-only",
        identityNamespace: "fictional-test",
      },
      {
        status: "configured" as const,
        policyProfile: "qualified-no-consent" as const,
        policyVersion: "account.v1",
        identitySecret: "fictional-analytics-secret-32-bytes-only",
        identityNamespace: "fictional-test",
        excludedClerkSubjects: [],
      },
    ];

    for (const accountActivity of legacyPolicies) {
      const recorder = createAccountAnalyticsRecorder({
        environment: { ...baseEnvironment, accountActivity },
        readActor,
        readClerkActor,
        sink,
      });

      expect(await recorder.record(observation)).toEqual({
        status: "suppressed",
      });
      expect(
        await recorder.recordClerkCreated({
          subject: "fictional_a",
          occurredAt: observation.occurredAt,
        }),
      ).toEqual({ status: "suppressed" });
    }

    expect(readActor).not.toHaveBeenCalled();
    expect(readClerkActor).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });

  it("does not retroactively authorize creation before a positive consent grant", async () => {
    const recorder = harness({
      ...configured,
      ANALYTICS_ACCOUNT_ACTIVITY_POLICY_PROFILE: "consent-required",
    });
    readClerkActor.mockResolvedValueOnce({
      ...actor,
      preferenceEffectiveAt: "2026-10-23T02:00:00.000Z",
      preferenceRead: {
        status: "available",
        choice: {
          status: "granted",
          grant: {
            purpose: "product_analytics",
            lane: "account_activity",
            profileVersion: "account.v1",
          },
        },
      },
    } as typeof actor);
    expect(
      (
        await recorder.recordClerkCreated({
          subject: "fictional_a",
          occurredAt: observation.occurredAt,
        })
      ).status,
    ).toBe("suppressed");
    expect(sink).not.toHaveBeenCalled();
  });

  it("fails closed on malformed payloads and throwing sinks", async () => {
    const recorder = harness();
    for (const value of [
      null,
      { ...observation, properties: { surface: "private", content: "secret" } },
      { ...observation, event: "public_page_viewed" },
    ]) {
      await expect(
        recorder.record(value as typeof observation),
      ).resolves.toMatchObject({ status: "suppressed" });
    }
    sink.mockImplementationOnce(() => {
      throw new Error("provider secret");
    });
    await expect(recorder.record(observation)).resolves.toMatchObject({
      status: "suppressed",
    });
    expect(sink).not.toHaveBeenCalled();
  });
});
