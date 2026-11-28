import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import { createRepairPlanDesignService } from "@/server/domain/room/repair-plan-design-service";
import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-learning112-route");

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  generate: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/memory/private-learning-runtime", () => ({
  getPrivateLearningRuntime: () => ({
    service: dependencies,
    environment: { APP_ENV: "test" },
  }),
}));
import { POST as generateRoute } from "@/app/api/cases/[caseId]/learning/runs/route";

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-07-20T23:00:00.000Z");
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-112] fictional Learning source identity route", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^active063-learning112-route-[a-z0-9-]+$/.test(namespace) ||
      process.env.ACTIVE063_TEST_NAMESPACE !== namespace ||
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
    const identity = await first.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID
    )
      throw new Error("Database identity mismatch");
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
  it("requires current Outcome identity before any generation", async () => {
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
    const partnerBefore = await outcomeService.getOutcome(
      harness.daniel.id,
      harness.caseId,
    );
    let invocations = 0;
    let usedBSource = false;
    let usedBInsight = false;
    let usedAInsight = false;
    const inner = createFakeModelAdapter({ fixture: "success" });
    const adapter: ModelAdapter = {
      async invoke(request, signal, options) {
        invocations++;
        usedBSource = request.sourceManifest.some(
          (item) =>
            item.sourceId === `private_outcome:${sourceB.outcomeId}` &&
            item.sourceVersion === sourceB.version,
        );
        usedBInsight = request.content.some(
          (item) => item.text === "Fictional newer outcome B insight",
        );
        usedAInsight = request.content.some(
          (item) => item.text === "Fictional old outcome A insight",
        );
        return inner.invoke(request, signal, options);
      },
    };
    const learning = createPrivateLearningService({
      database: second.database,
      fixtureNamespace: namespace,
      now: () => later,
      modelAdapterFactory: () => adapter,
    });
    dependencies.generate.mockImplementation(learning.generate);
    const route = async (
      body: Record<string, unknown>,
      key: string,
      expectedPrincipal?: string,
    ) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      };
      if (expectedPrincipal)
        headers["X-Emorapy-Expected-Principal"] = expectedPrincipal;
      const request = new NextRequest(
        `http://localhost/api/cases/${harness.caseId}/learning/runs`,
        {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        },
      );
      return generateRoute(request, {
        params: Promise.resolve({ caseId: harness.caseId }),
      });
    };
    dependencies.principal.mockResolvedValue({ id: harness.maya.id });
    const mismatch = await route(
      {
        expectedOutcomeId: sourceB.outcomeId,
        expectedOutcomeVersion: sourceB.version,
      },
      "learning112-route-wrong-actor",
      harness.daniel.id,
    );
    expect(mismatch.status).toBe(401);
    expect(invocations).toBe(0);
    const stale = await route(
      {
        expectedOutcomeId: sourceA.outcomeId,
        expectedOutcomeVersion: sourceA.version,
      },
      "learning112-route-stale-a",
    );
    expect.soft(stale.status).toBe(409);
    expect.soft(invocations).toBe(0);
    const currentResponse = await route(
      {
        expectedOutcomeId: sourceB.outcomeId,
        expectedOutcomeVersion: sourceB.version,
      },
      "learning112-route-current-b",
    );
    expect.soft(currentResponse.status).toBe(200);
    expect.soft(invocations).toBe(1);
    const beforeMissing = invocations;
    const missing = await route(
      { expectedOutcomeVersion: sourceB.version },
      "learning112-route-legacy-missing",
    );
    expect.soft(missing.status).toBe(400);
    expect.soft(invocations).toBe(beforeMissing);
    const partnerAfter = await outcomeService.getOutcome(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerAfter).toEqual(partnerBefore);
    console.log(
      JSON.stringify({
        wrongPrincipalStatus: mismatch.status,
        staleStatus: stale.status,
        currentStatus: currentResponse.status,
        missingStatus: missing.status,
        invocations,
        usedBSource,
        usedBInsight,
        usedAInsight,
      }),
    );
  }, 30000);
});
