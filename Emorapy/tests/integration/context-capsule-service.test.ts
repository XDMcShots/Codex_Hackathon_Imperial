import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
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
  capsuleConsentRecords,
  contextCapsuleRuns,
  contextCapsuleVersions,
  contextCapsuleVersionSources,
  repairCases,
  relationships,
} from "@/server/data/schema";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createStructuredReflectionService } from "@/server/domain/case/structured-reflection-service";
import { createContextCapsuleService } from "@/server/domain/consent/context-capsule-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import { currentCaseCapsuleEffect } from "@/shared/contracts/context-capsule";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-19T16:00:00.000Z");

describe("Context Capsule and source-consent authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-capsule-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(
    options: Readonly<{
      owner?: "maya" | "daniel";
      modelAdapterFactory?: () => ModelAdapter;
      forbiddenOutputCanaries?: readonly string[];
    }> = {},
  ) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");
    const relationship = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const proposal = await relationship.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Capsule fixture partners",
      expiresAt: new Date("2026-07-26T16:00:00.000Z"),
      idempotencyKey: `capsule-link-${harnessIndex}`,
    });
    await relationship.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    await relationship.decideProposal(daniel.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    const owner = options.owner === "daniel" ? daniel : maya;
    const partner = options.owner === "daniel" ? maya : daniel;
    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const created = await caseService.createCase(owner.id, {
      privateTitle: "Capsule preparation",
      neutralTopic: "A plan that changed",
      incidentPrompt:
        "We agreed to meet for dinner at seven, and the plan did not happen.",
      desiredOutcome: "Share only the minimum source-labeled perspective.",
      readiness: "ready_for_structure",
      idempotencyKey: `capsule-case-${harnessIndex}`,
    });
    const structure = createStructuredReflectionService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const generated = await structure.runReflection(owner.id, created.case.id, {
      expectedCaseVersion: 1,
      idempotencyKey: `capsule-structure-${harnessIndex}`,
    });
    const observation = generated.review.items.find(
      (item) => item.itemType === "observation",
    )!;
    const feeling = generated.review.items.find(
      (item) => item.itemType === "feeling",
    )!;
    await structure.decideItem(owner.id, created.case.id, observation.id, {
      action: "confirm",
      expectedVersion: 1,
      idempotencyKey: `capsule-confirm-a-${harnessIndex}`,
    });
    await structure.decideItem(owner.id, created.case.id, feeling.id, {
      action: "confirm",
      expectedVersion: 1,
      idempotencyKey: `capsule-confirm-b-${harnessIndex}`,
    });
    const capsule = createContextCapsuleService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
      ...(options.modelAdapterFactory
        ? { modelAdapterFactory: () => options.modelAdapterFactory!() }
        : {}),
      ...(options.forbiddenOutputCanaries
        ? { forbiddenOutputCanaries: options.forbiddenOutputCanaries }
        : {}),
    });
    return {
      capsule,
      caseId: created.case.id,
      caseService,
      feeling,
      fixtureNamespace,
      observation,
      owner,
      partner,
      structure,
    };
  }

  it("[EMO-CON-CAPSULE-001][FR-CON-001..004] requires exact source approval before named-scope eligibility", async () => {
    const { capsule, caseId, observation, owner, partner } =
      await createHarness();
    const generated = await capsule.generate(owner.id, caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [observation.id],
      idempotencyKey: "capsule-generate-001",
    });
    const draft = generated.review.capsules[0]!;

    expect(generated.review.effect).toEqual(currentCaseCapsuleEffect);
    expect(draft).toMatchObject({
      version: 1,
      sourceItemIds: [observation.id],
      decisionState: "proposed_for_share",
      eligibleForFutureCaseUse: false,
      availableActions: ["edit", "approve", "reject"],
    });
    const approved = await capsule.decide(owner.id, caseId, draft.id, {
      expectedVersion: 1,
      action: "approve",
      idempotencyKey: "capsule-approve-001",
    });
    expect(approved.review.eligibleCapsuleIds).toEqual([draft.id]);
    expect(approved.review.capsules[0]).toMatchObject({
      decisionState: "source_approved",
      eligibleForFutureCaseUse: true,
      audience: "case_participants",
      purpose: "repair_conversation",
      scope: "current_case",
      duration: "until_case_closure",
    });
    await expect(capsule.getReview(partner.id, caseId)).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-CON-CAPSULE-002][FR-CON-004] makes an edit a new unapproved version without changing historical consent", async () => {
    const { capsule, caseId, observation, owner } = await createHarness();
    const generated = await capsule.generate(owner.id, caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [observation.id],
      idempotencyKey: "capsule-generate-002",
    });
    const draft = generated.review.capsules[0]!;
    await capsule.decide(owner.id, caseId, draft.id, {
      expectedVersion: 1,
      action: "approve",
      idempotencyKey: "capsule-approve-002",
    });
    const edited = await capsule.edit(owner.id, caseId, draft.id, {
      expectedVersion: 1,
      exactText: "I felt hurt when our dinner plan did not happen.",
      claimType: "feeling",
      idempotencyKey: "capsule-edit-002",
    });

    expect(edited.review.capsules[0]).toMatchObject({
      version: 2,
      exactText: "I felt hurt when our dinner plan did not happen.",
      decisionState: "proposed_for_share",
      eligibleForFutureCaseUse: false,
    });
    const versions = await connection.database
      .select()
      .from(contextCapsuleVersions)
      .where(eq(contextCapsuleVersions.capsuleId, draft.id));
    const decisions = await connection.database
      .select()
      .from(capsuleConsentRecords)
      .where(eq(capsuleConsentRecords.capsuleId, draft.id));
    expect(versions.map((version) => version.version)).toEqual([1, 2]);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      capsuleVersion: 1,
      decision: "source_approve",
    });
  });

  it("[EMO-CON-CAPSULE-003][FR-CON-002] gives silence and inactivity zero consent effect", async () => {
    const { capsule, caseId, feeling, owner } = await createHarness();
    const generated = await capsule.generate(owner.id, caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [feeling.id],
      idempotencyKey: "capsule-generate-003",
    });
    expect(generated.review.capsules[0]).toMatchObject({
      decisionState: "proposed_for_share",
      eligibleForFutureCaseUse: false,
    });
    expect(
      await connection.database
        .select()
        .from(capsuleConsentRecords)
        .where(
          eq(capsuleConsentRecords.capsuleId, generated.review.capsules[0]!.id),
        ),
    ).toEqual([]);
  });

  it("[EMO-CON-CAPSULE-004][FR-CON-005] appends withdrawal and removes future eligibility", async () => {
    const { capsule, caseId, observation, owner } = await createHarness();
    const generated = await capsule.generate(owner.id, caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [observation.id],
      idempotencyKey: "capsule-generate-004",
    });
    const draft = generated.review.capsules[0]!;
    await capsule.decide(owner.id, caseId, draft.id, {
      expectedVersion: 1,
      action: "approve",
      idempotencyKey: "capsule-approve-004",
    });
    const withdrawn = await capsule.decide(owner.id, caseId, draft.id, {
      expectedVersion: 1,
      action: "withdraw",
      idempotencyKey: "capsule-withdraw-004",
    });

    expect(withdrawn.review.eligibleCapsuleIds).toEqual([]);
    expect(withdrawn.review.capsules[0]).toMatchObject({
      decisionState: "withdrawn",
      eligibleForFutureCaseUse: false,
      availableActions: ["edit"],
    });
    const decisions = await connection.database
      .select({ decision: capsuleConsentRecords.decision })
      .from(capsuleConsentRecords)
      .where(eq(capsuleConsentRecords.capsuleId, draft.id));
    expect(decisions.map((record) => record.decision)).toEqual([
      "source_approve",
      "withdraw",
    ]);
  });

  it("[EMO-CON-CAPSULE-005][NFR-PRIV-001] excludes unselected private canaries from model input and persistence", async () => {
    const unselectedCanary = "UNSELECTED_CAPSULE_CANARY_005";
    let capturedRequest = "";
    const base = await createHarness({
      forbiddenOutputCanaries: [unselectedCanary],
    });
    const canary = await base.structure.addOwnerItem(
      base.owner.id,
      base.caseId,
      {
        expectedCaseVersion: 1,
        itemType: "need",
        content: unselectedCanary,
        uncertaintyLabel: "direct",
        idempotencyKey: "capsule-canary-source-005",
      },
    );
    expect(canary.review.eligibleItemIds).toContain(
      canary.review.items.find((item) => item.content === unselectedCanary)!.id,
    );
    const service = createContextCapsuleService({
      database: connection.database,
      fixtureNamespace: base.fixtureNamespace,
      now: () => initialTime,
      forbiddenOutputCanaries: [unselectedCanary],
      modelAdapterFactory: () => ({
        invoke: async (request, signal) => {
          capturedRequest = JSON.stringify(request);
          return createFakeModelAdapter({ fixture: "success" }).invoke(
            request,
            signal,
          );
        },
      }),
    });
    const generated = await service.generate(base.owner.id, base.caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [base.observation.id],
      idempotencyKey: "capsule-generate-005",
    });

    expect(capturedRequest).not.toContain(unselectedCanary);
    expect(JSON.stringify(generated.review.capsules)).not.toContain(
      unselectedCanary,
    );
    const runs = await connection.database
      .select()
      .from(contextCapsuleRuns)
      .where(eq(contextCapsuleRuns.caseId, base.caseId));
    expect(JSON.stringify(runs)).not.toContain(unselectedCanary);
  });

  it("[EMO-CON-CAPSULE-006][FR-CON-007] gives a role-swapped owner the same exact controls", async () => {
    const maya = await createHarness({ owner: "maya" });
    const daniel = await createHarness({ owner: "daniel" });

    const results = await Promise.all(
      [maya, daniel].map((harness, index) =>
        harness.capsule.createHuman(harness.owner.id, harness.caseId, {
          expectedCaseVersion: 1,
          sourceItemIds: [harness.observation.id],
          exactText: "The dinner plan did not happen at the agreed time.",
          claimType: "observation",
          idempotencyKey: `capsule-role-swap-006-${index}`,
        }),
      ),
    );
    expect(
      results.map((result) => ({
        actions: result.review.capsules[0]?.availableActions,
        decision: result.review.capsules[0]?.decisionState,
        effect: result.review.effect,
      })),
    ).toEqual([
      {
        actions: ["edit", "approve", "reject"],
        decision: "proposed_for_share",
        effect: currentCaseCapsuleEffect,
      },
      {
        actions: ["edit", "approve", "reject"],
        decision: "proposed_for_share",
        effect: currentCaseCapsuleEffect,
      },
    ]);
  });

  it("[EMO-PRI-CONTEXT-001][EMO-PRI-CONTEXT-004][NFR-PRIV-001] rejects a confirmed cross-owner source before model compilation", async () => {
    const base = await createHarness();
    const partnerCase = await base.caseService.createCase(base.partner.id, {
      privateTitle: "Partner-private capsule source",
      neutralTopic: "A communication difficulty",
      incidentPrompt:
        "DANIEL_PRIVATE_CONTEXT_CANARY_004: This belongs only to the partner.",
      desiredOutcome: "Keep this source outside the other owner's compiler.",
      readiness: "ready_for_structure",
      idempotencyKey: "partner-private-case-004",
    });
    const partnerStructure = await base.structure.runReflection(
      base.partner.id,
      partnerCase.case.id,
      {
        expectedCaseVersion: 1,
        idempotencyKey: "partner-private-structure-004",
      },
    );
    const partnerObservation = partnerStructure.review.items.find(
      (item) => item.itemType === "observation",
    );
    if (!partnerObservation) throw new Error("Expected partner observation.");
    await base.structure.decideItem(
      base.partner.id,
      partnerCase.case.id,
      partnerObservation.id,
      {
        action: "confirm",
        expectedVersion: 1,
        idempotencyKey: "partner-private-confirm-004",
      },
    );

    await expect(
      base.capsule.generate(base.owner.id, base.caseId, {
        expectedCaseVersion: 1,
        sourceItemIds: [partnerObservation.id],
        idempotencyKey: "cross-owner-capsule-source-004",
      }),
    ).rejects.toMatchObject({
      code: "invalid_request",
    } satisfies Partial<ApplicationError>);
    const runs = await connection.database
      .select()
      .from(contextCapsuleRuns)
      .where(eq(contextCapsuleRuns.caseId, base.caseId));
    expect(runs).toHaveLength(0);
    expect(JSON.stringify(runs)).not.toContain(
      "DANIEL_PRIVATE_CONTEXT_CANARY_004",
    );
  });

  it("withholds model failure or source change while preserving human-only drafting", async () => {
    const base = await createHarness();
    const failed = await base.capsule.generate(base.owner.id, base.caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [base.observation.id],
      idempotencyKey: "capsule-invalid-007",
      fixture: "invalid_schema",
    });
    expect(failed.review).toMatchObject({
      capsules: [],
      latestRun: {
        status: "withheld",
        failureKind: "invalid_output_schema",
      },
    });
    const human = await base.capsule.createHuman(base.owner.id, base.caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [base.observation.id],
      exactText: "I observed that our agreed dinner did not happen.",
      claimType: "observation",
      idempotencyKey: "capsule-human-007",
    });
    expect(human.review.capsules[0]).toMatchObject({
      authorType: "owner",
      decisionState: "proposed_for_share",
    });

    const sourceChangingService = createContextCapsuleService({
      database: connection.database,
      fixtureNamespace: base.fixtureNamespace,
      now: () => initialTime,
      modelAdapterFactory: () =>
        createFakeModelAdapter({
          fixture: "delayed_success",
          beforeComplete: async () => {
            await base.structure.decideItem(
              base.owner.id,
              base.caseId,
              base.feeling.id,
              {
                action: "correct",
                expectedVersion: 2,
                itemType: "feeling",
                content: "I felt disappointed and uncertain.",
                uncertaintyLabel: "tentative",
                confirmationStatus: "uncertain",
                idempotencyKey: "capsule-change-source-007",
              },
            );
          },
        }),
    });
    const changed = await sourceChangingService.generate(
      base.owner.id,
      base.caseId,
      {
        expectedCaseVersion: 1,
        sourceItemIds: [base.feeling.id],
        idempotencyKey: "capsule-stale-generation-007",
        fixture: "delayed_success",
      },
    );
    expect(changed.review.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "authority_changed",
    });
  });

  it("rejects approval when a selected source is no longer current", async () => {
    const { capsule, caseId, caseService, observation, owner } =
      await createHarness();
    const generated = await capsule.generate(owner.id, caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [observation.id],
      idempotencyKey: "capsule-generate-stale-008",
    });
    await caseService.updatePreparation(owner.id, caseId, {
      expectedVersion: 1,
      incidentPrompt: "The private source changed before approval.",
    });

    await expect(
      capsule.decide(owner.id, caseId, generated.review.capsules[0]!.id, {
        expectedVersion: 1,
        action: "approve",
        idempotencyKey: "capsule-approve-stale-008",
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
      currentState: "source_changed",
    } satisfies Partial<ApplicationError>);
  });

  it.each(["room_ready", "room_active"] as const)(
    "does not offer or invoke private capsule generation at %s",
    async (caseStatus) => {
      let invocations = 0;
      const base = await createHarness({
        modelAdapterFactory: () => ({
          invoke: async (request, signal, invocationOptions) => {
            invocations += 1;
            return createFakeModelAdapter({ fixture: "success" }).invoke(
              request,
              signal,
              invocationOptions,
            );
          },
        }),
      });
      await connection.database
        .update(repairCases)
        .set({ status: caseStatus })
        .where(eq(repairCases.id, base.caseId));

      const before = await base.capsule.getReview(base.owner.id, base.caseId);
      expect(before.availableActions).not.toContain("generate_draft");

      const result = await base.capsule.generate(base.owner.id, base.caseId, {
        expectedCaseVersion: 1,
        sourceItemIds: [base.observation.id],
        idempotencyKey: `capsule-${caseStatus}-009`,
      });

      expect(invocations).toBe(0);
      expect(result.review).toMatchObject({
        availableActions: expect.not.arrayContaining(["generate_draft"]),
        latestRun: {
          status: "withheld",
          failureKind: "context_revoked",
          retryable: false,
        },
      });
    },
  );

  it.each(["paused", "unlinked"] as const)(
    "does not offer or invoke private capsule generation when the relationship is %s",
    async (relationshipStatus) => {
      let invocations = 0;
      const base = await createHarness({
        modelAdapterFactory: () => ({
          invoke: async (request, signal, invocationOptions) => {
            invocations += 1;
            return createFakeModelAdapter({ fixture: "success" }).invoke(
              request,
              signal,
              invocationOptions,
            );
          },
        }),
      });
      const [repairCase] = await connection.database
        .select({ relationshipId: repairCases.relationshipId })
        .from(repairCases)
        .where(eq(repairCases.id, base.caseId));
      if (!repairCase) throw new Error("Expected repair case authority.");
      await connection.database
        .update(relationships)
        .set({ status: relationshipStatus })
        .where(eq(relationships.id, repairCase.relationshipId));

      const before = await base.capsule.getReview(base.owner.id, base.caseId);
      expect(before.availableActions).not.toContain("generate_draft");

      const result = await base.capsule.generate(base.owner.id, base.caseId, {
        expectedCaseVersion: 1,
        sourceItemIds: [base.observation.id],
        idempotencyKey: `capsule-lifecycle-${relationshipStatus}`,
      });

      expect(invocations).toBe(0);
      expect(result.review.latestRun).toMatchObject({
        status: "withheld",
        failureKind: "context_revoked",
        retryable: false,
      });
    },
  );

  it("withholds completed capsule wording when relationship authority is paused during generation", async () => {
    let relationshipId = "";
    const base = await createHarness({
      modelAdapterFactory: () =>
        createFakeModelAdapter({
          fixture: "delayed_success",
          beforeComplete: async () => {
            await connection.database
              .update(relationships)
              .set({ status: "paused" })
              .where(eq(relationships.id, relationshipId));
          },
        }),
    });
    const [repairCase] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, base.caseId));
    if (!repairCase) throw new Error("Expected repair case authority.");
    relationshipId = repairCase.relationshipId;

    const result = await base.capsule.generate(base.owner.id, base.caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [base.observation.id],
      idempotencyKey: "capsule-concurrent-pause",
      fixture: "delayed_success",
    });

    expect(result.review.latestRun).toMatchObject({
      status: "withheld",
      failureKind: "context_revoked",
      retryable: false,
    });
  });

  it("keeps exact source-version links immutable across capsule edits", async () => {
    const { capsule, caseId, observation, owner } = await createHarness();
    const human = await capsule.createHuman(owner.id, caseId, {
      expectedCaseVersion: 1,
      sourceItemIds: [observation.id],
      exactText: "The agreed dinner did not happen.",
      claimType: "observation",
      idempotencyKey: "capsule-source-link-009",
    });
    const capsuleId = human.review.capsules[0]!.id;
    await capsule.edit(owner.id, caseId, capsuleId, {
      expectedVersion: 1,
      exactText: "Our agreed dinner did not happen at the planned time.",
      claimType: "observation",
      idempotencyKey: "capsule-source-edit-009",
    });
    const links = await connection.database
      .select()
      .from(contextCapsuleVersionSources)
      .where(eq(contextCapsuleVersionSources.capsuleId, capsuleId));
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.capsuleVersion)).toEqual([1, 2]);
    expect(new Set(links.map((link) => link.structuredItemVersion))).toEqual(
      new Set([2]),
    );
  });
});
