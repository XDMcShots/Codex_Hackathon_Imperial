import {
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";
import { requiredOutcomeId } from "./support/required-outcome-id";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createActive107MemoryFixture } from "./support/active107-private-memory-fixture";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import { createRepairPlanDesignService } from "@/server/domain/room/repair-plan-design-service";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { compilePrivateMemoryUsing } from "@/server/domain/memory/private-memory-read-model";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const mocked = vi.hoisted(() => ({
  principal: vi.fn(),
  database: null as unknown,
}));
vi.mock("@/server/http/authenticated-route", async (original) => ({
  ...(await original<typeof import("@/server/http/authenticated-route")>()),
  authenticatedRoutePrincipal: mocked.principal,
}));
vi.mock("@/server/data/database", async (original) => ({
  ...(await original<typeof import("@/server/data/database")>()),
  getDatabaseConnection: () => ({ database: mocked.database }),
}));
vi.mock("@/server/config/application-runtime-environment", () => ({
  getApplicationRuntimeEnvironment: () => ({
    DEMO_FIXTURE_NAMESPACE: namespace,
    SESSION_SIGNING_SECRET: "active112-registry-secret-00000000000000000000",
  }),
}));
import { GET as registryRoute } from "@/app/api/memory/registry/route";

const namespace = `active063-learning112-registry-${randomUUID()}`;
const now = new Date("2026-07-20T23:00:00.000Z");
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-112] private Registry cursor lineage witness", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      (process.env.MODEL_PROVIDER ?? "fake") !== "fake" ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test" ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error("Unexpected fictional target");
    }
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    first = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const journal = await first.pool.query<{
      hash: string;
      created_at: string;
    }>("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id");
    const approved = new Map([
      [
        "0132_active063_reflection_claim",
        "c1bc6568075b9ea053b639a3ec1016b6a8907a2d223fde8a33fe603a3188d934",
      ],
      [
        "0133_active063_budget_denial_proof",
        "dee860ce9550dbcddf1b5debf2477fe11674cfdbcdcfce1b03bb485d47fecf0e",
      ],
      [
        "0134_shared_public_qualification_successor",
        "26e5666b13fe71b899ad7accc4219d3078d171f2307250650e68668665d4ae07",
      ],
    ]);
    if (
      entries.length !== CURRENT_TEST_MIGRATION_COUNT ||
      journal.rows.length !== entries.length ||
      [...approved.keys()].some(
        (tag) => !entries.some((entry) => entry.tag === tag),
      ) ||
      entries.some((entry, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(`drizzle/${entry.tag}.sql`))
          .digest("hex");
        return (
          (approved.has(entry.tag) && approved.get(entry.tag) !== hash) ||
          journal.rows[index]?.hash !== hash ||
          Number(journal.rows[index]?.created_at) !== entry.when
        );
      })
    )
      throw new Error("Migration journal mismatch");
    const tables = await first.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    if (tables.rows.length !== CURRENT_TEST_NAMESPACE_TABLE_COUNT)
      throw new Error("Unexpected namespace table count");
    for (const table of tables.rows) {
      const name = table.table_name.replaceAll('"', '""');
      const result = await first.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (result.rows[0]?.present) throw new Error("Namespace already used");
    }
  }, 30000);
  afterAll(async () => {
    await first?.close();
    await second?.close();
  });
  it("retains safe metadata and invalidates changed boundary cursors", async () => {
    const harness = await createActiveRoomHarness({
      connection: first,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "learning110-same-key",
    });
    const agreement = createAgreementService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const beforeAgreement = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    await agreement.act(harness.maya.id, harness.caseId, null, {
      action: "skip",
      expectedRoomVersion: beforeAgreement.roomVersion,
      expectedLatestAgreementVersion: 0,
      sourceFrameId: harness.generated.result.frame.id,
      sourceFrameVersion: harness.generated.result.frame.version,
      sourceManifestHash: harness.generated.result.frame.manifestHash,
      idempotencyKey: "learning110-skip-agreement",
    });
    const activity = createActivityService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await activity.start(harness.maya.id, harness.caseId, {
      expectedRoomVersion: room.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: null,
      expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: "learning110-start-activity",
    });
    for (const [actor, candidate, key] of [
      [harness.maya.id, "cook_simple_meal", "learning110-maya-choice"],
      [harness.daniel.id, "short_parallel_walk", "learning110-daniel-choice"],
    ] as const) {
      await activity.submitPreference(actor, harness.caseId, {
        expectedRoundVersion: 1,
        expectedCatalogVersion: "activity_catalog_v1",
        preference: "select",
        candidateId: candidate,
        idempotencyKey: key,
      });
    }
    let testTime = now;
    const outcomeService = createOutcomeService({
      database: first.database,
      fixtureNamespace: namespace,
      now: () => testTime,
    });
    const initial = await outcomeService.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    const submitted = await outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: initial.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          feltHeard: "yes",
          accurateRepresentation: "yes",
          agreementRealistic: "yes",
          activityEffect: "helped",
          communicationBehavior: "yes",
          privateReflection: "Fictional private reflection",
          shareableInsightDraft:
            "Fictional updates when plans change matter to me.",
          privateSupportRequested: false,
        },
        idempotencyKey: "learning110-submit-outcome",
      },
    );
    const secondSubmit = await outcomeService.write(
      harness.maya.id,
      harness.caseId,
      {
        action: "submit",
        expectedOutcomeVersion: submitted.outcome.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          ...submitted.outcome.answers!,
          shareableInsightDraft: "Fictional old outcome A insight",
        },
        idempotencyKey: "learning111-outcome-a-second-submit",
      },
    );
    const sourceA = secondSubmit.outcome;
    expect(sourceA.version).toBe(3);
    // Synthetic historical-corruption fixture: current product services cannot
    // naturally create the pre-112 A-proposal/B-item mismatch. We first create
    // and approve A normally, then change only the item source pointer by a
    // scoped privileged SQL update after B has been created normally.
    let invocations = 0;
    const inner = createFakeModelAdapter({ fixture: "success" });
    const learning = createPrivateLearningService({
      database: second.database,
      fixtureNamespace: namespace,
      now: () => now,
      modelAdapterFactory: () => ({
        async invoke(request, signal, options) {
          invocations++;
          return inner.invoke(request, signal, options);
        },
      }),
    });
    const result = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: requiredOutcomeId(sourceA.outcomeId),
      expectedOutcomeVersion: sourceA.version,
      idempotencyKey: "learning112-legacy-generate-a",
    });
    expect(result.receipt.idempotencyStatus).toBe("created");
    const originalProposal = result.learning.proposal;
    if (!originalProposal)
      throw new Error("Missing original fictional proposal");
    await expect(
      learning.decide(harness.daniel.id, harness.caseId, originalProposal.id, {
        expectedProposalVersion: originalProposal.version,
        decision: "approve",
        idempotencyKey: "learning112-legacy-wrong-owner-approve",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    const approval = await learning.decide(
      harness.maya.id,
      harness.caseId,
      originalProposal.id,
      {
        expectedProposalVersion: originalProposal.version,
        decision: "approve",
        idempotencyKey: "learning112-legacy-owner-approve-a",
      },
    );
    expect(approval.receipt.idempotencyStatus).toBe("created");
    const originalMemory = approval.learning.memory;
    if (!originalMemory || originalMemory.status !== "active")
      throw new Error("Missing original active memory");
    expect(invocations).toBe(1);
    expect(
      (
        await compilePrivateMemoryUsing(
          first.database,
          namespace,
          harness.maya.id,
          "future_private_support",
        )
      ).some((item) => item.id === originalMemory.id),
    ).toBe(true);
    const later = new Date(now.getTime() + 60_000);
    testTime = later;
    const design = createRepairPlanDesignService({
      database: first.database,
      fixtureNamespace: namespace,
      environment: parseRepairPlanCoDesignEnvironment({
        REPAIR_PLAN_CO_DESIGN_V1: "enabled",
      }),
      now: () => later,
    });
    const startRead = await design.read(harness.maya.id, harness.caseId);
    if (!startRead.startContext)
      throw new Error("Natural co-design start unavailable after no-plan");
    const start = await design.start(harness.maya.id, harness.caseId, {
      ...startRead.startContext,
      idempotencyKey: "learning111-design-start",
    });
    const session = start.design.currentSession;
    if (!session) throw new Error("Missing design session");
    await design.submitBallot(harness.maya.id, harness.caseId, session.id, {
      expectedSessionVersion: 1,
      expectedCandidateSetVersion: 1,
      expectedBallotVersion: 0,
      preferredCandidateId: "cook_simple_meal",
      openToCandidateId: "short_parallel_walk",
      idempotencyKey: "learning111-ballot-maya",
    });
    await design.submitBallot(harness.daniel.id, harness.caseId, session.id, {
      expectedSessionVersion: 1,
      expectedCandidateSetVersion: 1,
      expectedBallotVersion: 0,
      preferredCandidateId: "short_parallel_walk",
      openToCandidateId: "cook_simple_meal",
      idempotencyKey: "learning111-ballot-daniel",
    });
    await design.proposeDraft(harness.maya.id, harness.caseId, session.id, {
      expectedSessionVersion: 2,
      expectedCandidateSetVersion: 1,
      expectedDraftVersion: 0,
      selectedCandidateId: "short_parallel_walk",
      objective:
        "Make one changed plan easier to discuss without forcing agreement.",
      actionSequence: [
        "Walk side by side for ten minutes.",
        "Name one practical need before deciding a next step.",
      ],
      voluntaryRoles: [
        {
          participantUserId: harness.maya.id,
          action: "Name the changed expectation in one sentence.",
        },
        {
          participantUserId: harness.daniel.id,
          action: "Reflect back the practical need before responding.",
        },
      ],
      timeBand: "10–15 minutes",
      locationMode: "Local or indoor",
      stopCondition: "Either participant may stop without giving a reason.",
      fallback: "Return to ordinary conversation and choose no Plan.",
      reviewCondition: "Review after the walk or when either person asks.",
      evidenceLimitation:
        "Trying this Plan does not prove agreement, completion, or repair.",
      idempotencyKey: "learning111-design-draft",
    });
    await design.confirmDraft(harness.maya.id, harness.caseId, session.id, {
      expectedSessionVersion: 3,
      expectedDraftVersion: 1,
      idempotencyKey: "learning111-confirm-maya",
    });
    const activated = await design.confirmDraft(
      harness.daniel.id,
      harness.caseId,
      session.id,
      {
        expectedSessionVersion: 3,
        expectedDraftVersion: 1,
        idempotencyKey: "learning111-confirm-daniel",
      },
    );
    const plan = activated.design.activePlan;
    if (!plan) throw new Error("Missing naturally activated plan");
    const current = await outcomeService.getOutcome(
      harness.maya.id,
      harness.caseId,
    );
    expect(current.outcomeId).not.toBe(sourceA.outcomeId);
    expect(current.status).toBe("awaiting_completion_report");
    expect(current.version).toBe(1);
    const report = await outcomeService.reportCompletion(
      harness.maya.id,
      harness.caseId,
      plan.id,
      {
        expectedOutcomeVersion: 1,
        expectedPlanVersion: 1,
        expectedReportVersion: 0,
        completion: "completed",
        idempotencyKey: "learning111-report-b",
      },
    );
    expect(report.outcome.version).toBe(2);
    const sourceB = (
      await outcomeService.write(harness.maya.id, harness.caseId, {
        action: "submit",
        expectedOutcomeVersion: 2,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          ...submitted.outcome.answers!,
          shareableInsightDraft: "Fictional newer outcome B insight",
        },
        idempotencyKey: "learning111-submit-b",
      })
    ).outcome;
    expect(sourceB.version).toBe(sourceA.version);
    expect(sourceB.outcomeId).not.toBe(sourceA.outcomeId);
    const partnerBefore = await learning.getLearning(
      harness.daniel.id,
      harness.caseId,
    );
    const partnerOutcomeBefore = await outcomeService.getOutcome(
      harness.daniel.id,
      harness.caseId,
    );
    const safetyBefore = await first.pool.query(
      "select id, owner_user_id, source_type, current_status from safety_holds where fixture_namespace=$1 and case_id=$2 order by id",
      [namespace, harness.caseId],
    );
    const original = await first.pool.query<{
      id: string;
      source_outcome_id: string;
      source_outcome_version: string;
      proposal_id: string;
      current_version: string;
      current_status: string;
    }>(
      "select id, source_outcome_id, source_outcome_version, proposal_id, current_version, current_status from private_memory_items where fixture_namespace=$1 and id=$2 and owner_user_id=$3 and case_id=$4",
      [namespace, originalMemory.id, harness.maya.id, harness.caseId],
    );
    expect(original.rows).toEqual([
      {
        id: originalMemory.id,
        source_outcome_id: sourceA.outcomeId,
        source_outcome_version: String(sourceA.version),
        proposal_id: originalProposal.id,
        current_version: "1",
        current_status: "active",
      },
    ]);
    const bId = requiredOutcomeId(sourceB.outcomeId);
    for (let i = 0; i < 6; i++) {
      await createActive107MemoryFixture(first, second, namespace, {
        keyPrefix: `active112-registry-${i}`,
        principals: [harness.maya, harness.daniel],
      });
    }
    mocked.database = first.database;
    mocked.principal.mockResolvedValue({ id: harness.maya.id });
    const call = async (
      collection: string,
      cursor?: string | null,
      expectedActor = harness.maya.id,
    ) => {
      const url = new URL("http://localhost/api/memory/registry");
      url.searchParams.set("collection", collection);
      if (cursor) url.searchParams.set("cursor", cursor);
      const response = await registryRoute(
        new NextRequest(url, {
          headers: { "X-Emorapy-Expected-Principal": expectedActor },
        }),
      );
      return { response, body: await response.json() };
    };
    const initialPage = await call("private_memories");
    expect(initialPage.response.status).toBe(200);
    expect(initialPage.body.data.records).toHaveLength(6);
    const cursor = initialPage.body.data.nextCursor as string;
    expect(cursor).toBeTruthy();
    const next = await call("private_memories", cursor);
    expect(next.response.status).toBe(200);
    const allRecords = [
      ...initialPage.body.data.records,
      ...next.body.data.records,
    ];
    expect(allRecords).toHaveLength(7);
    const historical = allRecords.find(
      (record: { id: string }) => record.id === originalMemory.id,
    );
    expect(historical).toMatchObject({ status: "active", detailHref: null });
    expect(historical.sourceReference).toContain(sourceA.outcomeId);
    expect(historical.sourceReference).not.toContain(bId);
    const otherCollection = await call("private_proposals");
    const otherCursor = otherCollection.body.data.nextCursor as string;
    expect(otherCursor).toBeTruthy();
    const otherNext = await call("private_proposals", otherCursor);
    expect(otherNext.response.status).toBe(200);
    const proposals = [
      ...otherCollection.body.data.records,
      ...otherNext.body.data.records,
    ];
    const historicalProposal = proposals.find(
      (record: { id: string }) => record.id === originalProposal.id,
    );
    expect(historicalProposal?.sourceReference).toContain(sourceA.outcomeId);
    expect(historicalProposal).toMatchObject({ detailHref: null });
    expect(proposals).toContainEqual(
      expect.objectContaining({
        detailHref: expect.stringMatching(/\/outcome$/),
      }),
    );
    const boundary = initialPage.body.data.records[5];
    const changed = await first.pool.query(
      "update private_memory_items set proposal_version=proposal_version+1 where fixture_namespace=$1 and id=$2 and owner_user_id=$3 and current_status='active' returning id",
      [namespace, boundary.id, harness.maya.id],
    );
    expect(changed.rowCount).toBe(1);
    const firstStale = await call("private_memories", cursor);
    expect(firstStale.response.status).toBe(409);
    expect(firstStale.body.error.code).toBe("stale_version");
    const altered = await call("private_memories");
    const invalidBoundary = altered.body.data.records.find(
      (record: { id: string }) => record.id === boundary.id,
    );
    expect(invalidBoundary).toMatchObject({
      status: "source_unverified",
      detailHref: null,
    });
    expect(invalidBoundary.sourceReference).not.toContain("Outcome");
    const invalidCursor = altered.body.data.nextCursor as string;
    expect(invalidCursor).toBeTruthy();
    const otherAfter = await call("private_proposals", otherCursor);
    expect(otherAfter.response.status).toBe(200);
    expect(otherAfter.body.data.records).toEqual(otherNext.body.data.records);
    const wrongCollection = await call("private_proposals", invalidCursor);
    expect(wrongCollection.response.status).toBe(403);
    mocked.principal.mockResolvedValue({ id: harness.daniel.id });
    const wrongActor = await call(
      "private_memories",
      invalidCursor,
      harness.daniel.id,
    );
    expect(wrongActor.response.status).toBe(403);
    const partner = await call("private_memories", null, harness.daniel.id);
    expect(partner.response.status).toBe(200);
    expect(partner.body.data.records).toEqual([]);
    mocked.principal.mockResolvedValue({ id: harness.maya.id });
    const restored = await first.pool.query(
      "update private_memory_items set proposal_version=proposal_version-1 where fixture_namespace=$1 and id=$2 and owner_user_id=$3 and current_status='active' returning id",
      [namespace, boundary.id, harness.maya.id],
    );
    expect(restored.rowCount).toBe(1);
    const secondStale = await call("private_memories", invalidCursor);
    expect(secondStale.response.status).toBe(409);
    expect(secondStale.body.error.code).toBe("stale_version");
    const misbound = await first.pool.query(
      "update private_memory_items set source_outcome_id=$1 where fixture_namespace=$2 and id=$3 and owner_user_id=$4 and source_outcome_id=$5 returning id",
      [bId, namespace, originalMemory.id, harness.maya.id, sourceA.outcomeId],
    );
    expect(misbound.rowCount).toBe(1);
    const misboundFirst = await call("private_memories");
    const misboundNext = await call(
      "private_memories",
      misboundFirst.body.data.nextCursor,
    );
    const invalidHistorical = [
      ...misboundFirst.body.data.records,
      ...misboundNext.body.data.records,
    ].find((record: { id: string }) => record.id === originalMemory.id);
    expect(invalidHistorical).toMatchObject({
      status: "source_unverified",
      detailHref: null,
    });
    expect(invalidHistorical.sourceReference).not.toContain(bId);
    expect(
      await outcomeService.getOutcome(harness.daniel.id, harness.caseId),
    ).toEqual(partnerOutcomeBefore);
    expect(
      await learning.getLearning(harness.daniel.id, harness.caseId),
    ).toEqual(partnerBefore);
    expect(
      (
        await first.pool.query(
          "select id,owner_user_id,source_type,current_status from safety_holds where fixture_namespace=$1 and case_id=$2 order by id",
          [namespace, harness.caseId],
        )
      ).rows,
    ).toEqual(safetyBefore.rows);
  }, 30000);
});
