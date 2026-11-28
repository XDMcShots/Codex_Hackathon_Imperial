import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import { parseOpenAIEnvironment } from "@/server/config/openai-environment";
import {
  providerPublicQualifications,
  providerSemanticBreakers,
} from "@/server/data/schema";
import { createProviderOperationService } from "@/server/runtime/provider-operation-service";
import {
  createSharedPublicQualificationService,
  readSharedPublicQualificationUsing,
} from "@/server/runtime/shared-public-qualification-service";
import { createSharedDirectMentionProviderProfile } from "@/server/ai/provider-control/shared-direct-mention-provider-profile";
import {
  approvedModelMappingDigest,
  freezeProviderExecutionProfile,
} from "@/server/ai/provider-control/provider-execution-profile";
import { hardenedOpenAISDKVersion } from "@/server/ai/openai/hardened-openai-responses-boundary";
import { deriveOpenAIProjectKeyDigest } from "@/server/ai/openai/openai-provider-identity-binding";
import { resolveRuntimeBudgetProfile } from "@/server/runtime-budget/budget-profiles";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const configuration = parseOpenAIEnvironment({
  OPENAI_API_KEY: "synthetic-public-qualification-key",
  OPENAI_CREDENTIAL_PROFILE_KEY: "openai_primary_v1",
  OPENAI_ATTESTED_ORGANIZATION: "org_synthetic",
  OPENAI_ATTESTED_PROJECT: "proj_synthetic",
  OPENAI_SAFETY_IDENTIFIER_SECRET: "synthetic-public-qualification-secret-32",
  OPENAI_MODEL_PRIVATE: "gpt-5.6-luna",
  OPENAI_MODEL_SHARED: "gpt-5.6-sol",
  OPENAI_REASONING_EFFORT: "high",
  OPENAI_STORE: "false",
  MODEL_TIMEOUT_MS: "30000",
});

describe("operator-reviewed permanent public qualification successors", () => {
  let connection: DatabaseConnection;
  beforeAll(() => {
    connection = createDatabaseConnection(
      parseDemoSessionEnvironment(process.env),
    );
  });
  afterAll(async () => {
    await connection.close();
  });
  async function fixture(open = true) {
    const namespace = `public-qualification-${randomUUID()}`;
    const current = createSharedDirectMentionProviderProfile({
      configuration,
      boundary: {
        version: "hardened_openai_responses_boundary.v1",
        sdkVersion: hardenedOpenAISDKVersion,
        credentialProfileKey: configuration.OPENAI_CREDENTIAL_PROFILE_KEY,
        projectKeyDigest: deriveOpenAIProjectKeyDigest({
          organizationId: configuration.OPENAI_ATTESTED_ORGANIZATION,
          projectId: configuration.OPENAI_ATTESTED_PROJECT,
        }),
      },
      pricing: resolveRuntimeBudgetProfile("public_launch_v1")!.model.pricing,
    });
    const previous = freezeProviderExecutionProfile({
      ...current.profile,
      configFamily: { ...current.profile.configFamily, version: "v4" },
    });
    const kernel = createProviderOperationService({
      database: connection.database,
      fixtureNamespace: namespace,
    });
    const old = await kernel.registerSemanticBreaker({
      breakerId: randomUUID(),
      providerExecutionProfile: previous.profile,
      revision: 1,
      reasonCode: "synthetic_old",
      decisionDigest: hash("old"),
    });
    if (open)
      await connection.database
        .update(providerSemanticBreakers)
        .set({
          state: "open",
          revision: 2,
          reasonCode: "synthetic_failure",
          decisionDigest: hash("failure"),
        })
        .where(eq(providerSemanticBreakers.breakerId, old.breakerId));
    const [predecessor] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(eq(providerSemanticBreakers.breakerId, old.breakerId));
    const service = createSharedPublicQualificationService({
      database: connection.database,
      fixtureNamespace: namespace,
    });
    const input = {
      qualificationId: randomUUID(),
      breakerId: randomUUID(),
      predecessorBreakerId: old.breakerId,
      expectedPredecessorRevision: open ? 2 : 1,
      expectedPredecessorProfileDigest: previous.digest,
      reviewedProfileDigest: current.digest,
      decisionDigest: hash(namespace + ":reviewed"),
    };
    const rows = () =>
      connection.database
        .select()
        .from(providerPublicQualifications)
        .where(eq(providerPublicQualifications.fixtureNamespace, namespace));
    return {
      namespace,
      current,
      previous,
      kernel,
      predecessor: predecessor!,
      service,
      input,
      rows,
    };
  }
  it("preserves the old open identity while qualifying a new profile; replay cannot fork or reset", async () => {
    const f = await fixture();
    await expect(
      f.kernel.registerSemanticBreaker({
        breakerId: randomUUID(),
        providerExecutionProfile: f.current.profile,
        revision: 1,
        reasonCode: "synthetic_qualified",
        decisionDigest: f.input.decisionDigest,
      }),
    ).rejects.toMatchObject({ code: "semantic_breaker_registration_conflict" });
    const result = await f.service.register(f.input, f.current.profile);
    expect(result.profileDigest).toBe(f.current.digest);
    const [old] = await connection.database
      .select()
      .from(providerSemanticBreakers)
      .where(eq(providerSemanticBreakers.breakerId, f.predecessor.breakerId));
    expect(old).toEqual(f.predecessor);
    await expect(
      f.service.register(f.input, f.current.profile),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    expect(await f.rows()).toHaveLength(1);
    const binding = await readSharedPublicQualificationUsing(
      connection.database,
      {
        namespace: f.namespace,
        qualificationId: result.qualificationId,
        profileDigest: f.current.digest,
        decisionDigest: f.input.decisionDigest,
      },
    );
    expect(binding?.breaker).toMatchObject({
      state: "closed",
      revision: 1,
      qualificationEpochId: null,
      publicQualificationId: result.qualificationId,
    });
    expect(
      await readSharedPublicQualificationUsing(connection.database, {
        namespace: f.namespace,
        qualificationId: result.qualificationId,
        profileDigest: f.current.digest,
        decisionDigest: hash("wrong evidence"),
      }),
    ).toBeNull();
  });
  it("rejects stale, closed, foreign and unreviewed predecessors before any registration", async () => {
    const f = await fixture();
    for (const input of [
      { ...f.input, expectedPredecessorRevision: 1 },
      {
        ...f.input,
        expectedPredecessorProfileDigest: hash("wrong predecessor"),
      },
      { ...f.input, reviewedProfileDigest: hash("wrong reviewed profile") },
      { ...f.input, predecessorBreakerId: randomUUID() },
    ])
      await expect(
        f.service.register(input, f.current.profile),
      ).rejects.toMatchObject({ code: "model_unavailable" });
    const otherProfile = {
      ...f.current.profile,
      projectKeyDigest: hash("another project"),
    };
    await expect(
      f.service.register(
        {
          ...f.input,
          reviewedProfileDigest:
            freezeProviderExecutionProfile(otherProfile).digest,
        },
        otherProfile,
      ),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    await expect(
      createSharedPublicQualificationService({
        database: connection.database,
        fixtureNamespace: "another-namespace",
      }).register(f.input, f.current.profile),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    expect(await f.rows()).toHaveLength(0);
    const closed = await fixture(false);
    await expect(
      closed.service.register(closed.input, closed.current.profile),
    ).rejects.toMatchObject({ code: "model_unavailable" });
    expect(await closed.rows()).toHaveLength(0);
  });
  it("serializes competing registrations to one successor and allows a later open successor to be requalified", async () => {
    const f = await fixture();
    const inputs = [
      f.input,
      {
        ...f.input,
        qualificationId: randomUUID(),
        breakerId: randomUUID(),
        decisionDigest: hash("competing decision"),
      },
    ];
    const results = await Promise.allSettled(
      inputs.map((input) => f.service.register(input, f.current.profile)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await f.rows()).toHaveLength(1);
    const winner = results.find((r) => r.status === "fulfilled");
    if (winner?.status !== "fulfilled") throw Error("missing winner");
    await connection.database
      .update(providerSemanticBreakers)
      .set({ state: "open", revision: 2, decisionDigest: hash("new failure") })
      .where(eq(providerSemanticBreakers.breakerId, winner.value.breakerId));
    const next = await f.service.register(
      {
        ...f.input,
        qualificationId: randomUUID(),
        breakerId: randomUUID(),
        predecessorBreakerId: winner.value.breakerId,
        expectedPredecessorProfileDigest: f.current.digest,
        decisionDigest: hash("second reviewed decision"),
      },
      f.current.profile,
    );
    expect(next.breakerId).not.toBe(winner.value.breakerId);
    expect(await f.rows()).toHaveLength(2);
    await expect(
      connection.database
        .update(providerSemanticBreakers)
        .set({ state: "closed", revision: 3 })
        .where(eq(providerSemanticBreakers.breakerId, winner.value.breakerId)),
    ).rejects.toThrow();
  });
  it("enforces lineage, exact profile and evidence in SQL and rolls back incomplete successor registration", async () => {
    const f = await fixture();
    const qualification = {
      id: f.input.qualificationId,
      fixtureNamespace: f.namespace,
      predecessorBreakerId: f.predecessor.breakerId,
      predecessorRevision: 2,
      predecessorProfileDigest: f.previous.digest,
      providerExecutionProfileDigest: f.current.digest,
      decisionDigest: f.input.decisionDigest,
    };
    await expect(
      connection.database
        .insert(providerPublicQualifications)
        .values({ ...qualification, predecessorRevision: 1 }),
    ).rejects.toThrow();
    await expect(
      connection.database
        .insert(providerPublicQualifications)
        .values({ ...qualification, fixtureNamespace: "wrong-namespace" }),
    ).rejects.toThrow();
    const base = {
      breakerId: f.input.breakerId,
      publicQualificationId: qualification.id,
      fixtureNamespace: f.namespace,
      credentialProfileKey: f.current.profile.credentialProfileKey,
      projectKeyDigest: f.current.profile.projectKeyDigest,
      endpointClass: "responses",
      approvedModelMappingDigest: approvedModelMappingDigest(f.current.profile),
      configFamilyKey: f.current.profile.configFamily.key,
      providerExecutionProfileDigest: f.current.digest,
      breakerClass: "base_transport",
      state: "closed",
      revision: 1,
      reasonCode: "synthetic_qualified",
      decisionDigest: f.input.decisionDigest,
    };
    for (const bad of [
      { decisionDigest: hash("wrong evidence") },
      { providerExecutionProfileDigest: hash("wrong profile") },
      { credentialProfileKey: "foreign_credential" },
      { qualificationEpochId: randomUUID() },
      {
        breakerClass: "continuity_profile",
        continuityProfileDigest: hash("continuity"),
      },
    ]) {
      await expect(
        connection.database.transaction(async (tx) => {
          await tx.insert(providerPublicQualifications).values(qualification);
          await tx.insert(providerSemanticBreakers).values({ ...base, ...bad });
        }),
      ).rejects.toThrow();
      expect(await f.rows()).toHaveLength(0);
    }
    await f.service.register(f.input, f.current.profile);
    await expect(
      connection.database
        .update(providerPublicQualifications)
        .set({ decisionDigest: hash("replacement") })
        .where(eq(providerPublicQualifications.id, qualification.id)),
    ).rejects.toThrow();
    await expect(
      connection.database
        .delete(providerPublicQualifications)
        .where(eq(providerPublicQualifications.id, qualification.id)),
    ).rejects.toThrow();
    await expect(
      connection.database
        .update(providerSemanticBreakers)
        .set({ publicQualificationId: null, state: "open", revision: 2 })
        .where(
          and(
            eq(providerSemanticBreakers.fixtureNamespace, f.namespace),
            eq(providerSemanticBreakers.breakerId, base.breakerId),
          ),
        ),
    ).rejects.toThrow();
  });
});
