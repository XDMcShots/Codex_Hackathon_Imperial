import { createSharedScopedRolloutService } from "@/server/runtime/shared-scoped-rollout-service";
import { sharedRolloutScopeDigest } from "@/server/ai/provider-control/shared-scoped-rollout-contract";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { modelTaskRequestFixture } from "../fixtures/model-task-request";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import type { OpenAIEnvironment } from "@/server/config/openai-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { providerExposureAttempts } from "@/server/data/schema";
import { ModelBudgetExhaustedError } from "@/server/runtime-budget/budgeted-model-adapter";
import { createModelBudgetRepository } from "@/server/runtime-budget/model-budget-repository";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import { createSharedDirectMentionProvider } from "@/server/runtime/shared-direct-mention-provider";

const configuration: OpenAIEnvironment = {
  OPENAI_API_KEY: "synthetic-test-key-shared-admission",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic_shared_admission",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic_shared_admission",
  OPENAI_SAFETY_IDENTIFIER_SECRET:
    "synthetic-shared-admission-secret-32-characters",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: false,
  MODEL_TIMEOUT_MS: 30_000,
};

describe("Shared direct Mention admission", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, {
      migrationsFolder: fileURLToPath(
        new URL("../../drizzle", import.meta.url),
      ),
    });
  });
  afterAll(async () => connection.close());

  async function setup(registerGates = true) {
    const namespace = `shared-admission-${randomUUID()}`;
    const budgetEnvironment = {
      profileId: "standalone_alpha_v1" as const,
      environmentName: namespace,
      hashSecret: "synthetic-shared-budget-secret-32-characters",
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      throw new TypeError("Synthetic lost response");
    });
    const roomReference = { roomId: randomUUID(), caseId: randomUUID() };
    const scope = {
      ...roomReference,
      relationshipId: randomUUID(),
      relationshipVersion: 1,
      participants: [
        { principalId: randomUUID(), caseVersion: 1, relationshipVersion: 1 },
        { principalId: randomUUID(), caseVersion: 1, relationshipVersion: 1 },
      ],
    };
    const provider = createSharedDirectMentionProvider({
      readRolloutScopeUsing: async () => scope,
      database: connection.database,
      fixtureNamespace: namespace,
      configuration,
      environment: { CTX_SHARED_AI_ROLLOUT_MODE: "scoped" },
      budgetEnvironment,
      fetch,
    });
    const kernel = createProviderOperationService({
      database: connection.database,
      fixtureNamespace: namespace,
    });
    if (registerGates) {
      const { profile, digest } = provider.profile;
      await kernel.registerAvailabilityGate({
        gateId: randomUUID(),
        credentialProfileKey: profile.credentialProfileKey,
        projectKeyDigest: profile.projectKeyDigest,
        endpointClass: "responses",
        state: "available",
        revision: 1,
        notBefore: null,
        reasonCode: "synthetic_admission",
        decisionDigest: digest,
      });
      await kernel.registerSemanticBreaker({
        breakerId: randomUUID(),
        providerExecutionProfile: profile,
        revision: 1,
        reasonCode: "synthetic_admission",
        decisionDigest: digest,
      });
    }
    const time = new Date();
    await createSharedScopedRolloutService({
      database: connection.database,
      fixtureNamespace: namespace,
      profileDigest: provider.profile.digest,
      mode: "scoped",
    }).register({
      rolloutId: randomUUID(),
      scopeDigest: sharedRolloutScopeDigest(namespace, scope),
      providerExecutionProfileDigest: provider.profile.digest,
      revision: 1,
      state: "active",
      notBefore: new Date(time.getTime() - 1000),
      expiresAt: new Date(time.getTime() + 60000),
      ceilingNanoUsd: 250000000,
    });
    const fixture = modelTaskRequestFixture("AI-SHR-CONVERSE-001");
    const request: ModelTaskRequest = {
      ...fixture,
      operationId: randomUUID(),
      principalScope: `case:${roomReference.caseId}`,
      conversationContext: {
        version: "shared_speakers_v1",
        currentSpeaker: "participant_a",
        currentSourceId:
          fixture.requestedIntervention!.evidenceSourceIds.at(-1)!,
        sourceSpeakers: fixture.sourceManifest
          .filter((source) => source.authority === "shared_human_message")
          .map((source) => ({
            sourceId: source.sourceId,
            speaker: "participant_a" as const,
          })),
      },
      sourceManifest: fixture.sourceManifest.filter(
        (source) => source.authority === "shared_human_message",
      ),
      content: fixture.content.filter((content) =>
        fixture.requestedIntervention!.evidenceSourceIds.includes(
          content.sourceId,
        ),
      ),
      constraints: {
        ...fixture.constraints,
        allowedProposedActions: ["continue_without_ai" as const],
        prohibitedEffects: [
          "authorize",
          "consent",
          "share",
          "diagnose",
          "transition_state",
          "notify",
        ],
      },
    };
    const exposures = () =>
      connection.database
        .select()
        .from(providerExposureAttempts)
        .where(
          and(
            eq(providerExposureAttempts.fixtureNamespace, namespace),
            eq(providerExposureAttempts.graphId, request.operationId),
          ),
        );
    return {
      provider,
      fetch,
      budgetEnvironment,
      request,
      exposures,
      roomReference,
    };
  }

  it("does not self-provision missing provider gates or dispatch", async () => {
    const target = await setup(false);
    const authorizeWithin = vi.fn(async () => undefined);
    expect(await target.provider.readiness()).toEqual({
      ready: false,
      reason: "provider_handoff_disabled",
    });
    await expect(
      target.provider
        .createAdapter({
          roomReference: target.roomReference,
          request: target.request,
          authorizeWithin,
        })
        .invoke(target.request, new AbortController().signal),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    expect(target.fetch).not.toHaveBeenCalled();
    expect(authorizeWithin).not.toHaveBeenCalled();
    expect(await target.exposures()).toHaveLength(0);
  });

  it("rejects the aggregate cost limit before authority admission or exposure", async () => {
    const target = await setup();
    const budgets = createModelBudgetRepository({
      database: connection.database,
      environment: target.budgetEnvironment,
    });
    expect(
      await budgets.reserve({
        operationId: randomUUID(),
        attemptNumber: 1,
        principalScope: "case:other-synthetic-case",
        reservedNanoUsd: 5_000_000_000,
      }),
    ).toEqual({ status: "reserved" });
    const authorizeWithin = vi.fn(async () => undefined);
    await expect(
      target.provider
        .createAdapter({
          roomReference: target.roomReference,
          request: target.request,
          authorizeWithin,
        })
        .invoke(target.request, new AbortController().signal),
    ).rejects.toBeInstanceOf(ModelBudgetExhaustedError);
    expect(authorizeWithin).not.toHaveBeenCalled();
    expect(target.fetch).not.toHaveBeenCalled();
    expect(await target.exposures()).toHaveLength(0);
  });

  it("rolls back an aborted admission, reuses only an unexposed reservation, then refuses redispatch", async () => {
    const target = await setup();
    const abort = new AbortController();
    const authorizeWithin = vi.fn(async () => {
      abort.abort();
    });
    const adapter = target.provider.createAdapter({
      roomReference: target.roomReference,
      request: target.request,
      authorizeWithin,
    });
    expect((await adapter.invoke(target.request, abort.signal)).kind).toBe(
      "provider_error",
    );
    expect(target.fetch).not.toHaveBeenCalled();
    expect(await target.exposures()).toHaveLength(0);

    // Canonical request identity survives property order after schema parsing.
    const reordered = Object.fromEntries(
      Object.entries(target.request).reverse(),
    ) as typeof target.request;
    await adapter.invoke(reordered, new AbortController().signal);
    expect(target.fetch).toHaveBeenCalledTimes(1);
    expect(await target.exposures()).toMatchObject([
      { providerOutcome: "delivery_unknown", publicationOutcome: "withheld" },
    ]);
    await expect(
      adapter.invoke(target.request, new AbortController().signal),
    ).rejects.toMatchObject({
      code: "delivery_unknown",
    });
    expect(target.fetch).toHaveBeenCalledTimes(1);
  });

  it("admits one handoff when independent adapters race on the same operation", async () => {
    const target = await setup();
    const authorizeWithin = vi.fn(async () => undefined);
    const adapters = [0, 1].map(() =>
      target.provider.createAdapter({
        roomReference: target.roomReference,
        request: target.request,
        authorizeWithin,
      }),
    );
    await Promise.allSettled(
      adapters.map((adapter) =>
        adapter.invoke(target.request, new AbortController().signal),
      ),
    );
    expect(authorizeWithin).toHaveBeenCalledTimes(1);
    expect(target.fetch).toHaveBeenCalledTimes(1);
    expect(await target.exposures()).toHaveLength(1);
  });
  it("does not let a changed immutable request reuse a terminal operation's receipt", async () => {
    const target = await setup();
    const authorizeWithin = vi.fn(async () => undefined);
    await expect(
      target.provider
        .createAdapter({
          roomReference: target.roomReference,
          request: target.request,
          authorizeWithin,
        })
        .invoke(target.request, new AbortController().signal),
    ).resolves.toMatchObject({
      kind: "provider_error",
      reasonCode: "provider_delivery_unknown",
      retryable: false,
    });
    expect(target.fetch).toHaveBeenCalledOnce();
    const changed = {
      ...target.request,
      content: target.request.content.map((item) => ({
        ...item,
        text: item.text + " Different request.",
      })),
    };
    await expect(
      target.provider
        .createAdapter({
          roomReference: target.roomReference,
          request: changed,
          authorizeWithin,
        })
        .invoke(changed, new AbortController().signal),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(target.fetch).toHaveBeenCalledOnce();
    expect(await target.exposures()).toHaveLength(1);
  });
});
