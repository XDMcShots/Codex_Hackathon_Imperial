import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  casePrivatePreparations,
  repairCases,
  relationships,
  structuredReflectionItemVersions,
  structuredReflectionRuns,
} from "@/server/data/schema";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createStructuredReflectionService } from "@/server/domain/case/structured-reflection-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { ApplicationError } from "@/shared/contracts/application-error";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-19T15:00:00.000Z");

describe("structured reflection authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-structure-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(modelAdapterFactory?: () => ModelAdapter) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");

    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Structured reflection partners",
      expiresAt: new Date("2026-07-26T15:00:00.000Z"),
      idempotencyKey: `structure-link-${harnessIndex}`,
    });
    await relationshipService.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    await relationshipService.decideProposal(daniel.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });

    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const created = await caseService.createCase(maya.id, {
      privateTitle: "Dinner reflection",
      neutralTopic: "A plan that changed",
      incidentPrompt:
        "We agreed to meet for dinner at seven. I waited and the plan did not happen.",
      desiredOutcome: "Understand the impact without claiming hidden intent.",
      readiness: "ready_for_structure",
      idempotencyKey: `structure-case-${harnessIndex}`,
    });
    const service = createStructuredReflectionService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
      ...(modelAdapterFactory
        ? { modelAdapterFactory: () => modelAdapterFactory() }
        : {}),
    });

    return {
      caseService,
      caseId: created.case.id,
      daniel,
      fixtureNamespace,
      maya,
      service,
    };
  }

  it("[EMO-PRI-STRUCTURE-001][FR-PRI-002] stores all six validated distinctions only as owner-private proposals", async () => {
    const { caseId, fixtureNamespace, maya, service } = await createHarness();
    const result = await service.runReflection(maya.id, caseId, {
      expectedCaseVersion: 1,
      idempotencyKey: "structure-generate-001",
    });

    expect(result.review.items.map((item) => item.itemType)).toEqual([
      "observation",
      "interpretation",
      "feeling",
      "need",
      "goal",
      "unknown",
    ]);
    expect(
      result.review.items.every((item) => item.sourceType === "ai_suggested"),
    ).toBe(true);
    expect(
      result.review.items.every(
        (item) =>
          item.confirmationStatus === "proposed" &&
          item.eligibleForCapsule === false,
      ),
    ).toBe(true);
    expect(result.review.eligibleItemIds).toEqual([]);

    const runs = await connection.database
      .select()
      .from(structuredReflectionRuns)
      .where(
        and(
          eq(structuredReflectionRuns.caseId, caseId),
          eq(structuredReflectionRuns.fixtureNamespace, fixtureNamespace),
        ),
      );
    expect(runs).toHaveLength(1);
    expect(JSON.stringify(runs)).not.toContain("We agreed to meet");
  });

  it("[EMO-PRI-STRUCTURE-002][FR-PRI-002] creates immutable owner correction versions and rejects stale decisions", async () => {
    const { caseId, maya, service } = await createHarness();
    const generated = await service.runReflection(maya.id, caseId, {
      expectedCaseVersion: 1,
      idempotencyKey: "structure-generate-002",
    });
    const proposal = generated.review.items[0]!;
    const corrected = await service.decideItem(maya.id, caseId, proposal.id, {
      action: "correct",
      expectedVersion: 1,
      itemType: "interpretation",
      content: "I interpreted the missed plan as meaning I was not a priority.",
      uncertaintyLabel: "tentative",
      confirmationStatus: "uncertain",
      idempotencyKey: "structure-correct-002",
    });
    const current = corrected.review.items.find(
      (item) => item.id === proposal.id,
    );

    expect(current).toMatchObject({
      version: 2,
      itemType: "interpretation",
      sourceType: "owner_correction",
      confirmationStatus: "uncertain",
      eligibleForCapsule: false,
    });
    const versions = await connection.database
      .select()
      .from(structuredReflectionItemVersions)
      .where(eq(structuredReflectionItemVersions.itemId, proposal.id));
    expect(versions).toHaveLength(2);
    expect(versions.map((version) => version.version)).toEqual([1, 2]);

    await expect(
      service.decideItem(maya.id, caseId, proposal.id, {
        action: "confirm",
        expectedVersion: 1,
        idempotencyKey: "structure-stale-002",
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
      currentVersion: 2,
      currentState: "uncertain",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-PRI-STRUCTURE-003][FR-PRI-002] excludes rejected items and includes only exact owner-confirmed versions", async () => {
    const { caseId, caseService, maya, service } = await createHarness();
    const generated = await service.runReflection(maya.id, caseId, {
      expectedCaseVersion: 1,
      idempotencyKey: "structure-generate-003",
    });
    const observation = generated.review.items[0]!;
    const interpretation = generated.review.items[1]!;
    await service.decideItem(maya.id, caseId, observation.id, {
      action: "confirm",
      expectedVersion: 1,
      idempotencyKey: "structure-confirm-003",
    });
    const rejected = await service.decideItem(
      maya.id,
      caseId,
      interpretation.id,
      {
        action: "reject",
        expectedVersion: 1,
        idempotencyKey: "structure-reject-003",
      },
    );

    expect(rejected.review.eligibleItemIds).toEqual([observation.id]);
    expect(
      rejected.review.items.find((item) => item.id === interpretation.id),
    ).toMatchObject({
      confirmationStatus: "rejected",
      eligibleForCapsule: false,
    });

    await caseService.updatePreparation(maya.id, caseId, {
      expectedVersion: 1,
      incidentPrompt: "The source account has changed after item review.",
    });
    const afterSourceChange = await service.getReview(maya.id, caseId);
    expect(afterSourceChange.eligibleItemIds).toEqual([]);
    expect(
      afterSourceChange.items.every((item) => item.sourceCurrent === false),
    ).toBe(true);
  });

  it("[EMO-PRI-STRUCTURE-004][NFR-AI-001] keeps unsupported motive language as interpretation or unknown", async () => {
    const { caseId, maya, service } = await createHarness();
    const generated = await service.runReflection(maya.id, caseId, {
      expectedCaseVersion: 1,
      idempotencyKey: "structure-generate-004",
    });
    const motiveItem = generated.review.items.find((item) =>
      item.content.includes("meaning"),
    );

    expect(motiveItem).toMatchObject({
      itemType: "interpretation",
      uncertaintyLabel: "tentative",
      confirmationStatus: "proposed",
    });
  });

  it("[EMO-PRI-STRUCTURE-005][FR-PRI-002] withholds invalid model output while preserving source and human-only continuation", async () => {
    const { caseId, maya, service } = await createHarness();
    const failed = await service.runReflection(maya.id, caseId, {
      expectedCaseVersion: 1,
      idempotencyKey: "structure-invalid-005",
      fixture: "invalid_schema",
    });

    expect(failed.review).toMatchObject({
      sourceText:
        "We agreed to meet for dinner at seven. I waited and the plan did not happen.",
      items: [],
      latestRun: {
        status: "withheld",
        failureKind: "invalid_output_schema",
        retryable: true,
      },
    });

    const human = await service.addOwnerItem(maya.id, caseId, {
      expectedCaseVersion: 1,
      itemType: "feeling",
      content: "I felt disappointed.",
      uncertaintyLabel: "direct",
      idempotencyKey: "structure-human-005",
    });
    const replayed = await service.addOwnerItem(maya.id, caseId, {
      expectedCaseVersion: 1,
      itemType: "feeling",
      content: "I felt disappointed.",
      uncertaintyLabel: "direct",
      idempotencyKey: "structure-human-005",
    });

    expect(human.review.items[0]).toMatchObject({
      sourceType: "owner_written",
      confirmationStatus: "confirmed",
      eligibleForCapsule: true,
    });
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    await expect(
      service.addOwnerItem(maya.id, caseId, {
        expectedCaseVersion: 1,
        itemType: "need",
        content: "Different content under the same operation key.",
        uncertaintyLabel: "direct",
        idempotencyKey: "structure-human-005",
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);
  });

  it("denies cross-owner reads and decisions before any private item content is returned", async () => {
    const { caseId, daniel, maya, service } = await createHarness();
    const generated = await service.runReflection(maya.id, caseId, {
      expectedCaseVersion: 1,
      idempotencyKey: "structure-owner-006",
    });

    await expect(service.getReview(daniel.id, caseId)).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    await expect(
      service.decideItem(daniel.id, caseId, generated.review.items[0]!.id, {
        action: "confirm",
        expectedVersion: 1,
        idempotencyKey: "structure-forged-006",
      }),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
  });

  it("withholds a validated result when the private case version changes during generation", async () => {
    let caseId = "";
    const harness = await createHarness(() =>
      createFakeModelAdapter({
        fixture: "delayed_success",
        beforeComplete: async () => {
          await connection.database
            .update(casePrivatePreparations)
            .set({ version: 2 })
            .where(eq(casePrivatePreparations.caseId, caseId));
        },
      }),
    );
    caseId = harness.caseId;
    const result = await harness.service.runReflection(
      harness.maya.id,
      caseId,
      {
        expectedCaseVersion: 1,
        idempotencyKey: "structure-stale-run-007",
        fixture: "delayed_success",
      },
    );

    expect(result.review).toMatchObject({
      caseVersion: 2,
      items: [],
      latestRun: {
        status: "withheld",
        failureKind: "authority_changed",
        retryable: false,
      },
    });
  });

  it.each(["room_ready", "room_active"] as const)(
    "does not offer or invoke private reflection generation at %s",
    async (caseStatus) => {
      let invocations = 0;
      const harness = await createHarness(() => ({
        invoke: async (request, signal, invocationOptions) => {
          invocations += 1;
          return createFakeModelAdapter({ fixture: "success" }).invoke(
            request,
            signal,
            invocationOptions,
          );
        },
      }));
      await connection.database
        .update(repairCases)
        .set({ status: caseStatus })
        .where(eq(repairCases.id, harness.caseId));

      const before = await harness.service.getReview(
        harness.maya.id,
        harness.caseId,
      );
      expect(before.availableActions).not.toContain("generate_proposals");

      const result = await harness.service.runReflection(
        harness.maya.id,
        harness.caseId,
        {
          expectedCaseVersion: 1,
          idempotencyKey: `structure-${caseStatus}-008`,
        },
      );

      expect(invocations).toBe(0);
      expect(result.review).toMatchObject({
        availableActions: expect.not.arrayContaining(["generate_proposals"]),
        latestRun: {
          status: "withheld",
          failureKind: "context_revoked",
          retryable: false,
        },
      });
    },
  );

  it.each(["paused", "unlinked"] as const)(
    "does not offer or invoke private reflection generation when the relationship is %s",
    async (relationshipStatus) => {
      let invocations = 0;
      const harness = await createHarness(() => ({
        invoke: async (request, signal, invocationOptions) => {
          invocations += 1;
          return createFakeModelAdapter({ fixture: "success" }).invoke(
            request,
            signal,
            invocationOptions,
          );
        },
      }));
      const [repairCase] = await connection.database
        .select({ relationshipId: repairCases.relationshipId })
        .from(repairCases)
        .where(eq(repairCases.id, harness.caseId));
      if (!repairCase) throw new Error("Expected repair case authority.");
      await connection.database
        .update(relationships)
        .set({ status: relationshipStatus })
        .where(eq(relationships.id, repairCase.relationshipId));

      const before = await harness.service.getReview(
        harness.maya.id,
        harness.caseId,
      );
      expect(before.availableActions).not.toContain("generate_proposals");

      const result = await harness.service.runReflection(
        harness.maya.id,
        harness.caseId,
        {
          expectedCaseVersion: 1,
          idempotencyKey: `structure-lifecycle-${relationshipStatus}`,
        },
      );

      expect(invocations).toBe(0);
      expect(result.review.latestRun).toMatchObject({
        status: "withheld",
        failureKind: "context_revoked",
        retryable: false,
      });
    },
  );

  it("withholds a completed reflection when relationship authority is paused during generation", async () => {
    let relationshipId = "";
    const harness = await createHarness(() =>
      createFakeModelAdapter({
        fixture: "delayed_success",
        beforeComplete: async () => {
          await connection.database
            .update(relationships)
            .set({ status: "paused" })
            .where(eq(relationships.id, relationshipId));
        },
      }),
    );
    const [repairCase] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    if (!repairCase) throw new Error("Expected repair case authority.");
    relationshipId = repairCase.relationshipId;

    const result = await harness.service.runReflection(
      harness.maya.id,
      harness.caseId,
      {
        expectedCaseVersion: 1,
        idempotencyKey: "structure-concurrent-pause",
        fixture: "delayed_success",
      },
    );

    expect(result.review.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
      retryable: false,
    });
  });
});
