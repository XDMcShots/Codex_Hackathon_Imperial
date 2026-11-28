import { loadLegacyPersonalMemoryEntriesUsing } from "@/server/domain/living-memory/living-memory-legacy-adapter";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import type { ModelTaskRequest } from "@/server/ai/contracts/model-task-request";
import { compilePrivatePersonalProjectionUsing } from "@/server/domain/private/private-personal-projection-compiler";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { requiredOutcomeId } from "./support/required-outcome-id";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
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

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-learning110");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-07-20T23:00:00.000Z");
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe("[ACTIVE-117] different source coexistence control", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^active063-learning110-[a-z0-9-]+$/.test(namespace) ||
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
  it("characterizes derived item after a normal source withdrawal", async () => {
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
    const testTime = now;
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
    const living = createLivingMemoryService({
      database: first.database,
      fixtureNamespace: namespace,
      enabled: true,
      now: () => now,
    });
    await living.authority.decide(harness.maya.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: "derived-grant",
    });
    const legacy = (
      await loadLegacyPersonalMemoryEntriesUsing(
        first.database,
        namespace,
        harness.maya.id,
      )
    ).find(
      (entry) =>
        entry.sourceAuthority === "legacy_private_memory" &&
        entry.sourceId === originalMemory.id,
    );
    if (!legacy) throw new Error("Expected approved fictional legacy source");
    const created = await living.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: {
        statement: legacy.statement,
        supportImplication: "Offer a bounded supportive option.",
        memoryClass: "support_preference",
        sensitivity: "moderate",
        assertionAuthority: "owner_self_statement",
        timeHorizon: "semantic",
        confidencePermille: 1000,
        sourceDiversity: 1,
        purposes: ["private_support", "personal_model_maintenance"],
        consumers: ["private_support_compiler", "personal_model_compiler"],
        providerExposure: "eligible",
        reviewAt: null,
        expiresAt: null,
      },
      dependencies: [
        {
          sourceKind: "legacy_private_memory",
          sourceId: legacy.sourceId,
          sourceVersion: legacy.sourceVersion,
          sourceContentHash: legacy.sourceContentHash,
          sourceOwnerUserId: harness.maya.id,
          relationshipId: null,
          role: "primary_source",
        },
      ],
      idempotencyKey: "derived-create",
    });
    expect(created.receipt.idempotencyStatus).toBe("created");
    const otherText =
      "Fictional owner message about a separate supportive preference.";
    const messageService = createPrivateConversationService({
      database: first.database,
      fixtureNamespace: namespace,
      privateLifecycleEnabled: true,
      cursorSecret: "active117-other-source-fictional-cursor-secret",
      now: () => now,
    });
    const messageThread = await messageService.getOrCreateDailyThread(
      harness.maya.id,
    );
    const sourceMessage = await messageService.appendHumanMessage(
      harness.maya.id,
      messageThread.id,
      {
        text: otherText,
        clientMessageId: "derived-separate-message",
        expectedThreadVersion: messageThread.version,
      },
    );
    const otherItem = await living.items.create(harness.maya.id, {
      target: {
        scope: "owner_private",
        ownerUserId: harness.maya.id,
        subjectUserId: harness.maya.id,
        relationshipId: null,
      },
      state: "active",
      versionOrigin: { kind: "owner_direct", privateModelRunId: null },
      atom: {
        statement: "Fictional distinct support preference.",
        supportImplication: "Offer a different bounded supportive option.",
        memoryClass: "support_preference",
        sensitivity: "moderate",
        assertionAuthority: "owner_self_statement",
        timeHorizon: "semantic",
        confidencePermille: 1000,
        sourceDiversity: 1,
        purposes: ["private_support", "personal_model_maintenance"],
        consumers: ["private_support_compiler", "personal_model_compiler"],
        providerExposure: "eligible",
        reviewAt: null,
        expiresAt: null,
      },
      dependencies: [
        {
          sourceKind: "private_message",
          sourceId: sourceMessage.messageId,
          sourceVersion: 1,
          sourceContentHash: createHash("sha256")
            .update(otherText, "utf8")
            .digest("hex"),
          sourceOwnerUserId: harness.maya.id,
          relationshipId: null,
          role: "primary_source",
        },
      ],
      idempotencyKey: "derived-separate-message-item",
    });
    expect(otherItem.receipt.idempotencyStatus).toBe("created");
    const rebuilt = await living.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      "derived-rebuild",
    );
    expect(
      rebuilt.projection.snapshot.entries.map((entry) => entry.sourceAuthority),
    ).toEqual(["living_memory", "living_memory"]);
    expect(
      rebuilt.projection.snapshot.entries.map((entry) => entry.sourceId).sort(),
    ).toEqual([created.item.id, otherItem.item.id].sort());
    const input = {
      fixtureNamespace: namespace,
      ownerUserId: harness.maya.id,
      transcriptCharacters: 40,
      currentTime: now,
    };
    const before = await compilePrivatePersonalProjectionUsing(
      first.database,
      input,
    );
    expect(before.kind).toBe("compiled");
    if (before.kind !== "compiled")
      throw new Error("Expected initial compiled projection");
    expect(
      before.compilation.entries.map((entry) => entry.sourceId).sort(),
    ).toEqual([created.item.id, otherItem.item.id].sort());
    await living.authority.decide(harness.daniel.id, {
      decision: "grant",
      contractVersion: "living_memory_service_consent.v1",
      idempotencyKey: "derived-partner-grant",
    });
    await living.projections.rebuild(
      harness.daniel.id,
      {
        kind: "personal_model",
        ownerUserId: harness.daniel.id,
        relationshipId: null,
      },
      "derived-partner-rebuild",
    );
    const requests: ModelTaskRequest[] = [];
    const fake = createFakeModelAdapter({ fixture: "success" });
    const conversation = createPrivateConversationService({
      database: first.database,
      fixtureNamespace: namespace,
      modelAdapterFactory: () => ({
        async invoke(request, signal, options) {
          requests.push(request);
          return fake.invoke(request, signal, options);
        },
      }),
      modelInputVNextExecutionAdmission:
        createModelInputVNextExecutionAdmission("shadow"),
      privateContinuityDecisionWriterEnabled: true,
      privateLifecycleEnabled: true,
      cursorSecret: "active115-derived-fictional-only-cursor-secret",
      privateLivingMemoryConsumerMode: "projection_candidate",
      now: () => now,
    });
    async function runConversation(actor: string, suffix: string) {
      const initialThread = await conversation.getOrCreateDailyThread(actor);
      const next = await conversation.startNewConversation(
        actor,
        {
          expectedActiveThreadId: initialThread.id,
          expectedActiveThreadVersion: initialThread.version,
        },
        `derived-thread-${suffix}`,
      );
      const message = await conversation.appendHumanMessage(
        actor,
        next.thread.id,
        {
          text: "Help me consider a response.",
          clientMessageId: `derived-message-${suffix}`,
          expectedThreadVersion: next.thread.version,
        },
      );
      return conversation.runPrivateConversation(
        actor,
        next.thread.id,
        message.messageId,
      );
    }
    const validRun = await runConversation(harness.maya.id, "valid");
    expect(validRun.latestRun?.status).toBe("validated");
    expect(requests).toHaveLength(1);
    expect(
      requests[0]?.personalSupportContext?.entries.some(
        (entry) => entry.statement === legacy.statement,
      ),
    ).toBe(true);
    const withdrawn = await learning.withdraw(
      harness.maya.id,
      harness.caseId,
      originalMemory.id,
      {
        expectedMemoryVersion: originalMemory.version,
        idempotencyKey: "derived-withdraw",
      },
    );
    expect(withdrawn.receipt).toMatchObject({
      commandType: "private_memory.withdraw",
      targetId: originalMemory.id,
      resultingVersion: originalMemory.version + 1,
      idempotencyStatus: "created",
    });
    const state = await first.pool.query<{
      memory_status: string;
      living_state: string;
      projection_state: string;
    }>(
      `select m.current_status as memory_status, l.current_state as living_state, p.current_state as projection_state from private_memory_items m, living_memory_items l, living_memory_projections p where m.fixture_namespace=$1 and m.id=$2 and l.fixture_namespace=$1 and l.id=$3 and p.fixture_namespace=$1 and p.owner_user_id=$4 and p.kind='personal_model'`,
      [namespace, originalMemory.id, created.item.id, harness.maya.id],
    );
    expect(state.rows[0]?.memory_status).toBe("withdrawn");
    const after = await compilePrivatePersonalProjectionUsing(
      first.database,
      input,
    );
    expect
      .soft(after.kind, "withdrawn source must not compile")
      .toBe("unavailable");
    const dependency = await first.pool.query(
      `select source_kind, source_id, source_version, source_content_hash, source_owner_user_id, relationship_id from living_memory_dependencies where fixture_namespace=$1 and item_id=$2 and item_version=1`,
      [namespace, created.item.id],
    );
    expect(dependency.rows).toEqual([
      {
        source_kind: "legacy_private_memory",
        source_id: legacy.sourceId,
        source_version: String(legacy.sourceVersion),
        source_content_hash: legacy.sourceContentHash,
        source_owner_user_id: harness.maya.id,
        relationship_id: null,
      },
    ]);
    expect(invocations).toBe(1); // Only the earlier authorized Learning generation.
    const ownerResult = await runConversation(
      harness.maya.id,
      "withdrawn",
    ).then(
      (result) => result.latestRun?.status ?? "no_run",
      (error: { code?: string }) => error.code ?? "unexpected_error",
    );
    const callsAfterWithdraw = requests.length;
    expect
      .soft(
        ownerResult,
        "withdrawn dependency must not produce a validated Conversation",
      )
      .toBe("model_unavailable");
    expect
      .soft(
        callsAfterWithdraw,
        "withdrawn dependency must not reach fake adapter",
      )
      .toBe(1);
    const partnerRun = await runConversation(harness.daniel.id, "partner");
    expect(partnerRun.latestRun?.status).toBe("validated");
    expect(requests).toHaveLength(callsAfterWithdraw + 1);
    expect(
      requests
        .at(-1)
        ?.personalSupportContext?.entries.some(
          (entry) => entry.statement === legacy.statement,
        ),
    ).toBe(false);
    const removedA = await living.items.change(
      harness.maya.id,
      created.item.id,
      {
        action: "withdraw",
        expectedVersion: created.item.version,
        idempotencyKey: "derived-remove-withdrawn-source-item",
      },
    );
    expect(removedA.item.state).toBe("withdrawn");
    await living.projections.rebuild(
      harness.maya.id,
      {
        kind: "personal_model",
        ownerUserId: harness.maya.id,
        relationshipId: null,
      },
      "derived-rebuild-remaining-source",
    );
    const remaining = await compilePrivatePersonalProjectionUsing(
      first.database,
      input,
    );
    expect(remaining.kind).toBe("compiled");
    if (remaining.kind !== "compiled")
      throw new Error(
        "Expected independent source to compile after explicit withdrawal and rebuild",
      );
    expect(
      remaining.compilation.entries.map((entry) => entry.sourceId),
    ).toEqual([otherItem.item.id]);
    expect(requests).toHaveLength(callsAfterWithdraw + 1);
    console.log(
      JSON.stringify({
        before: before.kind,
        initialLivingSourceCount: before.compilation.entries.length,
        remainingSourceCountAfterExplicitWithdrawAndRebuild:
          remaining.compilation.entries.length,
        after: after.kind,
        ownerResult,
        sameProjectionAfterWithdrawal:
          after.kind === "compiled" &&
          after.compilation.projectionId === before.compilation.projectionId &&
          after.compilation.projectionVersion ===
            before.compilation.projectionVersion &&
          after.compilation.projectionContentHash ===
            before.compilation.projectionContentHash,
        withdrawnCallContainsOwnerWording:
          callsAfterWithdraw > 1 &&
          requests[1]?.personalSupportContext?.entries.some(
            (entry) => entry.statement === legacy.statement,
          ),
        callsBeforeWithdraw: 1,
        callsAfterWithdraw,
        partnerValidated: partnerRun.latestRun?.status,
        partnerContainsOwnerWording:
          requests
            .at(-1)
            ?.personalSupportContext?.entries.some(
              (entry) => entry.statement === legacy.statement,
            ) ?? false,
      }),
    );
  }, 60000);
});
