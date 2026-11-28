import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ModelAdapter } from "@/server/ai/adapter/model-adapter";
import { validOutputFor } from "@/server/ai/fake/valid-output-fixtures";
import { ModelBudgetExhaustedError } from "@/server/runtime-budget/budgeted-model-adapter";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  agreementDecisions,
  agreementVersions,
  agreements,
  roomDomainEvents,
} from "@/server/data/schema";
import { createAgreementDraftService } from "@/server/domain/room/agreement-draft-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createSharedSourceService } from "@/server/domain/room/shared-source-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-20T16:00:00.000Z");

describe("versioned agreement and unresolved state", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-v5b-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(label: string) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `v5b-${label}-${harnessIndex}`,
    });
    return {
      ...harness,
      agreementService: createAgreementService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      }),
      draftService: createAgreementDraftService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      }),
    };
  }

  async function agreementEventCount(caseId: string, fixtureNamespace: string) {
    const [result] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, caseId),
          eq(roomDomainEvents.eventType, "room_agreement.changed"),
          eq(roomDomainEvents.fixtureNamespace, fixtureNamespace),
        ),
      );
    return result?.value ?? 0;
  }

  function completedAgreementResult(
    request: Parameters<ModelAdapter["invoke"]>[0],
  ) {
    return {
      kind: "completed" as const,
      output: validOutputFor(request),
      returnedModel: "gpt-5.6-sol",
      latencyMs: 1,
    };
  }

  function directProposalFor(
    harness: Awaited<ReturnType<typeof createHarness>>,
    idempotencyKey: string,
    exactText = "Send a concise update when a shared plan changes.",
  ) {
    const frame = harness.generated.result.frame;
    return {
      expectedRoomVersion: harness.generated.result.roomVersion,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      exactText,
      purpose: "Keep the shared expectation explicit.",
      responsibilityKind: "both" as const,
      responsibleUserId: null,
      responsibilities: ["Both people communicate material changes."],
      expectedAction: "Send a concise update.",
      trigger: "A shared plan changes.",
      exceptions: ["Immediate safety needs."],
      fallback: "Update later when safely able.",
      reviewCondition: "Either participant may request review.",
      unresolvedItems: [],
      sourceFrameId: frame.id,
      sourceFrameVersion: frame.version,
      sourceManifestHash: frame.manifestHash,
      aiRunId: null,
      idempotencyKey,
    };
  }

  it("[EMO-AGR-025][EMO-FAIL-002] retries only the exact Agreement output ceiling once under the registered escalation", async () => {
    const harness = await createHarness("output-ceiling-recovery");
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const invoke = vi.fn<ModelAdapter["invoke"]>(
      async (request, _signal, invocation) =>
        invocation?.attemptNumber === 1
          ? { kind: "incomplete", reasonCode: "max_output_tokens" }
          : completedAgreementResult(request),
    );
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => ({ invoke }),
    });

    const generated = await service.generate(harness.maya.id, harness.caseId, {
      expectedRoomVersion: initialRoom.roomVersion,
      expectedCharterVersion: initialRoom.charter.version,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      idempotencyKey: "v8b4-output-ceiling-recovery",
    });

    expect(generated.agreement.pending).toMatchObject({
      version: 1,
      authorKind: "ai_draft",
    });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls.map((call) => call[2])).toEqual([
      { attemptNumber: 1, maxOutputTokens: 1_400 },
      { attemptNumber: 2, maxOutputTokens: 2_000 },
    ]);
  });

  it("[EMO-AGR-026][EMO-FAIL-002] does not retry another incomplete class", async () => {
    const harness = await createHarness("non-ceiling-incomplete");
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const invoke = vi.fn<ModelAdapter["invoke"]>(async () => ({
      kind: "incomplete",
      reasonCode: "content_filter",
    }));
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => ({ invoke }),
    });

    await expect(
      service.generate(harness.maya.id, harness.caseId, {
        expectedRoomVersion: initialRoom.roomVersion,
        expectedCharterVersion: initialRoom.charter.version,
        expectedLatestAgreementVersion: 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: null,
        idempotencyKey: "v8b4-content-filter-no-retry",
      }),
    ).rejects.toMatchObject({ code: "invalid_model_output" });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("[EMO-ACTIVE-018][EMO-FAIL-005] preserves the distinct model-budget denial on replay", async () => {
    const harness = await createHarness("model-budget-denial");
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const invoke = vi.fn<ModelAdapter["invoke"]>(async () => {
      throw new ModelBudgetExhaustedError();
    });
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => ({ invoke }),
    });
    const input = {
      expectedRoomVersion: initialRoom.roomVersion,
      expectedCharterVersion: initialRoom.charter.version,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      idempotencyKey: "agreement-model-budget-denial",
    };

    await expect(
      service.generate(harness.maya.id, harness.caseId, input),
    ).rejects.toMatchObject({
      code: "model_budget_exhausted",
      httpStatus: 429,
      retryable: true,
    });
    await expect(
      service.generate(harness.maya.id, harness.caseId, input),
    ).rejects.toMatchObject({
      code: "model_budget_exhausted",
      httpStatus: 429,
      retryable: true,
    });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("[EMO-AGR-027][EMO-FAIL-005] withholds a second ceiling result and replays it without another provider call", async () => {
    const harness = await createHarness("output-ceiling-exhausted");
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const invoke = vi.fn<ModelAdapter["invoke"]>(async () => ({
      kind: "incomplete",
      reasonCode: "max_output_tokens",
    }));
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => ({ invoke }),
    });
    const input = {
      expectedRoomVersion: initialRoom.roomVersion,
      expectedCharterVersion: initialRoom.charter.version,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      idempotencyKey: "v8b4-output-ceiling-exhausted",
    };

    await expect(
      service.generate(harness.maya.id, harness.caseId, input),
    ).rejects.toMatchObject({ code: "model_output_limit", retryable: true });
    await expect(
      service.generate(harness.maya.id, harness.caseId, input),
    ).rejects.toMatchObject({ code: "model_output_limit", retryable: true });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("[EMO-AGR-028][EMO-FAIL-005] does not spend a second call after authority changes", async () => {
    const harness = await createHarness("output-ceiling-authority-change");
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const invoke = vi.fn<ModelAdapter["invoke"]>(async () => {
      await harness.room.sendMessage(harness.daniel.id, harness.caseId, {
        text: "A newer human message changes the retry boundary.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: initialRoom.roomVersion,
        idempotencyKey: "v8b4-authority-change-message",
      });
      return { kind: "incomplete", reasonCode: "max_output_tokens" };
    });
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: () => ({ invoke }),
    });

    await expect(
      service.generate(harness.maya.id, harness.caseId, {
        expectedRoomVersion: initialRoom.roomVersion,
        expectedCharterVersion: initialRoom.charter.version,
        expectedLatestAgreementVersion: 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: null,
        idempotencyKey: "v8b4-authority-change-no-retry",
      }),
    ).rejects.toMatchObject({ code: "stale_version" });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("[EMO-AGR-030][EMO-FAIL-005] does not start attempt two after the total provider window is exhausted", async () => {
    const harness = await createHarness("output-ceiling-time-budget");
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const invoke = vi.fn<ModelAdapter["invoke"]>(async () => ({
      kind: "incomplete",
      reasonCode: "max_output_tokens",
    }));
    const monotonicNow = vi
      .fn<() => number>()
      .mockReturnValueOnce(0)
      .mockReturnValue(41_000);
    const service = createAgreementDraftService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      monotonicNow,
      modelAdapterFactory: () => ({ invoke }),
    });

    await expect(
      service.generate(harness.maya.id, harness.caseId, {
        expectedRoomVersion: initialRoom.roomVersion,
        expectedCharterVersion: initialRoom.charter.version,
        expectedLatestAgreementVersion: 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: null,
        idempotencyKey: "v8b4-total-provider-window",
      }),
    ).rejects.toMatchObject({ code: "model_output_limit", retryable: true });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("[EMO-AGR-001..008][S11] makes exact acceptance private until bilateral activation and preserves an active version during revision", async () => {
    const harness = await createHarness("activation");
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const generated = await harness.draftService.generate(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: harness.generated.result.roomVersion,
        expectedCharterVersion: initialRoom.charter.version,
        expectedLatestAgreementVersion: 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: null,
        idempotencyKey: "v5b-generate-agreement-draft",
      },
    );
    expect(generated.agreement.pending).toMatchObject({
      version: 1,
      status: "proposed",
      authorKind: "ai_draft",
      actorDecision: null,
    });
    expect(generated.agreement.active).toBeNull();
    if (!generated.agreement.id) throw new Error("Expected an agreement ID.");
    const agreementId = generated.agreement.id;
    const eventsAfterProposal = await agreementEventCount(
      harness.caseId,
      harness.fixtureNamespace,
    );

    const mayaAccepted = await harness.agreementService.decide(
      harness.maya.id,
      harness.caseId,
      agreementId,
      {
        decision: "accept",
        expectedRoomVersion: harness.generated.result.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v5b-maya-private-accept",
      },
    );
    expect(mayaAccepted.agreement.pending?.actorDecision).toBe("accept");
    expect(
      await agreementEventCount(harness.caseId, harness.fixtureNamespace),
    ).toBe(eventsAfterProposal);
    const danielBeforeDecision = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(danielBeforeDecision.agreement?.pending?.actorDecision).toBeNull();
    expect(JSON.stringify(danielBeforeDecision)).not.toContain(
      "v5b-maya-private-accept",
    );

    const activated = await harness.agreementService.decide(
      harness.daniel.id,
      harness.caseId,
      agreementId,
      {
        decision: "accept",
        expectedRoomVersion: harness.generated.result.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v5b-daniel-bilateral-accept",
      },
    );
    expect(activated.agreement).toMatchObject({
      latestVersion: 1,
      pending: null,
      active: { version: 1, status: "active" },
    });

    const revised = await harness.agreementService.propose(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: harness.generated.result.roomVersion + 2,
        expectedLatestAgreementVersion: 1,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: 1,
        exactText: "If a plan changes, send an update when safely able.",
        purpose: "Keep changed expectations visible.",
        responsibilityKind: "both",
        responsibleUserId: null,
        responsibilities: ["The person whose plan changed sends the update."],
        expectedAction: "Send a concise update.",
        trigger: "A shared plan changes.",
        exceptions: ["Emergencies."],
        fallback: "Name the limitation later when safely able.",
        reviewCondition: "Either participant may request review.",
        unresolvedItems: [],
        sourceFrameId: harness.generated.result.frame.id,
        sourceFrameVersion: harness.generated.result.frame.version,
        sourceManifestHash: harness.generated.result.frame.manifestHash,
        aiRunId: null,
        idempotencyKey: "v5b-propose-replacement",
      },
    );
    expect(revised.agreement).toMatchObject({
      latestVersion: 2,
      pending: { version: 2, status: "proposed", supersedesVersion: 1 },
      active: { version: 1, status: "active" },
    });
    if (!revised.agreement.id) throw new Error("Expected an agreement ID.");
    const replacementAgreementId = revised.agreement.id;
    await harness.agreementService.decide(
      harness.maya.id,
      harness.caseId,
      replacementAgreementId,
      {
        decision: "accept",
        expectedRoomVersion: harness.generated.result.roomVersion + 3,
        expectedAgreementVersion: 2,
        idempotencyKey: "v5b-maya-accept-replacement",
      },
    );
    const replacementActivated = await harness.agreementService.decide(
      harness.daniel.id,
      harness.caseId,
      replacementAgreementId,
      {
        decision: "accept",
        expectedRoomVersion: harness.generated.result.roomVersion + 3,
        expectedAgreementVersion: 2,
        idempotencyKey: "v5b-daniel-accept-replacement",
      },
    );
    expect(replacementActivated.agreement).toMatchObject({
      pending: null,
      active: { version: 2, status: "active", supersedesVersion: 1 },
    });
    const [supersededVersion] = await connection.database
      .select({
        status: agreementVersions.status,
        supersededAt: agreementVersions.supersededAt,
      })
      .from(agreementVersions)
      .where(
        and(
          eq(agreementVersions.agreementId, replacementAgreementId),
          eq(agreementVersions.version, 1),
          eq(agreementVersions.fixtureNamespace, harness.fixtureNamespace),
        ),
      )
      .limit(1);
    expect(supersededVersion).toMatchObject({
      status: "superseded",
      supersededAt: currentTime,
    });
    const retired = await harness.agreementService.act(
      harness.daniel.id,
      harness.caseId,
      replacementAgreementId,
      {
        action: "retire",
        expectedRoomVersion: harness.generated.result.roomVersion + 4,
        expectedAgreementVersion: 2,
        idempotencyKey: "v5b-unilateral-retire",
      },
    );
    expect(retired.agreement).toMatchObject({
      pending: null,
      active: null,
    });
  });

  it("[EMO-AGR-009..012][S11] records neutral unresolved outcomes and permits reason-free skip and unilateral retirement", async () => {
    const rejectedHarness = await createHarness("unresolved");
    const frame = rejectedHarness.generated.result.frame;
    const proposed = await rejectedHarness.agreementService.propose(
      rejectedHarness.maya.id,
      rejectedHarness.caseId,
      {
        expectedRoomVersion: rejectedHarness.generated.result.roomVersion,
        expectedLatestAgreementVersion: 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: null,
        exactText: "Check in before changing a shared plan.",
        purpose: "Reduce ambiguity.",
        responsibilityKind: "both",
        responsibleUserId: null,
        responsibilities: ["Both people check in."],
        expectedAction: "Send a short check-in.",
        trigger: "A shared plan may change.",
        exceptions: ["Immediate safety needs."],
        fallback: "Update later when safely able.",
        reviewCondition: "Review after two weeks.",
        unresolvedItems: ["Timing remains open."],
        sourceFrameId: frame.id,
        sourceFrameVersion: frame.version,
        sourceManifestHash: frame.manifestHash,
        aiRunId: null,
        idempotencyKey: "v5b-propose-for-rejection",
      },
    );
    if (!proposed.agreement.id) throw new Error("Expected an agreement ID.");
    const rejected = await rejectedHarness.agreementService.decide(
      rejectedHarness.daniel.id,
      rejectedHarness.caseId,
      proposed.agreement.id,
      {
        decision: "reject",
        expectedRoomVersion: rejectedHarness.generated.result.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v5b-private-reject",
      },
    );
    expect(rejected.agreement.pending).toBeNull();
    expect(rejected.agreement.latestUnresolved).toMatchObject({
      agreementVersion: 1,
      resolutionKind: "rejected",
      issueText: "Check in before changing a shared plan.",
    });
    expect(JSON.stringify(rejected.agreement.latestUnresolved)).not.toContain(
      rejectedHarness.daniel.id,
    );

    const skipHarness = await createHarness("skip");
    const skipped = await skipHarness.agreementService.act(
      skipHarness.maya.id,
      skipHarness.caseId,
      null,
      {
        action: "skip",
        expectedRoomVersion: skipHarness.generated.result.roomVersion,
        expectedLatestAgreementVersion: 0,
        sourceFrameId: skipHarness.generated.result.frame.id,
        sourceFrameVersion: skipHarness.generated.result.frame.version,
        sourceManifestHash: skipHarness.generated.result.frame.manifestHash,
        idempotencyKey: "v5b-skip-without-reason",
      },
    );
    expect(skipped.agreement.latestUnresolved).toMatchObject({
      agreementVersion: null,
      resolutionKind: "skipped",
    });

    const [decisionCount] = await connection.database
      .select({ value: count() })
      .from(agreementDecisions)
      .where(
        eq(agreementDecisions.fixtureNamespace, skipHarness.fixtureNamespace),
      );
    expect(decisionCount?.value).toBe(0);
  });

  it("[EMO-AGR-013..017][S11] preserves human-only continuation, exact replay, replaceable private choice, and one concurrent next version", async () => {
    const harness = await createHarness("failure-replay-concurrency");
    const initialRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    await expect(
      harness.draftService.generate(harness.maya.id, harness.caseId, {
        expectedRoomVersion: initialRoom.roomVersion,
        expectedCharterVersion: initialRoom.charter.version,
        expectedLatestAgreementVersion: 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: null,
        idempotencyKey: "v5b-invalid-model-output",
        fixture: "invalid_schema",
      }),
    ).rejects.toMatchObject({ code: "invalid_model_output" });

    const frame = harness.generated.result.frame;
    const proposalInput = {
      expectedRoomVersion: initialRoom.roomVersion,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      exactText: "Send a short update when a shared plan changes.",
      purpose: "Keep practical expectations visible.",
      responsibilityKind: "both" as const,
      responsibleUserId: null,
      responsibilities: [
        "The participant whose plan changed sends the update.",
      ],
      expectedAction: "Send a concise update.",
      trigger: "A shared plan changes.",
      exceptions: ["Immediate safety needs."],
      fallback: "Update later when safely able.",
      reviewCondition: "Either participant may request review.",
      unresolvedItems: [],
      sourceFrameId: frame.id,
      sourceFrameVersion: frame.version,
      sourceManifestHash: frame.manifestHash,
      aiRunId: null,
      idempotencyKey: "v5b-human-fallback-proposal",
    };
    const proposed = await harness.agreementService.propose(
      harness.maya.id,
      harness.caseId,
      proposalInput,
    );
    const replayed = await harness.agreementService.propose(
      harness.maya.id,
      harness.caseId,
      proposalInput,
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    expect(replayed.agreement.latestVersion).toBe(1);
    if (!proposed.agreement.id) throw new Error("Expected an agreement ID.");

    await harness.agreementService.decide(
      harness.maya.id,
      harness.caseId,
      proposed.agreement.id,
      {
        decision: "accept",
        expectedRoomVersion: initialRoom.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v5b-replaceable-accept",
      },
    );
    const revised = await harness.agreementService.decide(
      harness.maya.id,
      harness.caseId,
      proposed.agreement.id,
      {
        decision: "request_revision",
        expectedRoomVersion: initialRoom.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v5b-replace-private-decision",
      },
    );
    expect(revised.agreement).toMatchObject({
      pending: null,
      latestUnresolved: { resolutionKind: "revision_requested" },
    });
    const decisions = await connection.database
      .select({ supersededAt: agreementDecisions.supersededAt })
      .from(agreementDecisions)
      .where(
        and(
          eq(agreementDecisions.agreementId, proposed.agreement.id),
          eq(agreementDecisions.participantUserId, harness.maya.id),
          eq(agreementDecisions.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(decisions).toHaveLength(2);
    expect(
      decisions.filter((decision) => decision.supersededAt === null),
    ).toHaveLength(1);

    const current = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const concurrentBase = {
      ...proposalInput,
      expectedRoomVersion: current.roomVersion,
      expectedLatestAgreementVersion: 1,
      expectedPendingAgreementVersion: null,
      exactText: "Use one newly reviewed expectation.",
    };
    const concurrent = await Promise.allSettled([
      harness.agreementService.propose(harness.maya.id, harness.caseId, {
        ...concurrentBase,
        idempotencyKey: "v5b-concurrent-next-a",
      }),
      harness.agreementService.propose(harness.daniel.id, harness.caseId, {
        ...concurrentBase,
        idempotencyKey: "v5b-concurrent-next-b",
      }),
    ]);
    expect(
      concurrent.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      concurrent.find((result) => result.status === "rejected"),
    ).toMatchObject({ reason: { code: "stale_version" } });
    const finalRoom = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(finalRoom.agreement).toMatchObject({
      latestVersion: 2,
      pending: { version: 2, actorDecision: null },
    });
  });

  it("[EMO-AGR-018..021][S11][NFR-PRIV-001] fails closed on changed authority, mismatched replay, foreign scope, and invalid responsibility", async () => {
    const harness = await createHarness("authority-boundary");
    const frame = harness.generated.result.frame;
    const proposalInput = {
      expectedRoomVersion: harness.generated.result.roomVersion,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      exactText: "Send a concise update when a shared plan changes.",
      purpose: "Keep the shared expectation explicit.",
      responsibilityKind: "both" as const,
      responsibleUserId: null,
      responsibilities: ["Both people communicate material changes."],
      expectedAction: "Send a concise update.",
      trigger: "A shared plan changes.",
      exceptions: ["Immediate safety needs."],
      fallback: "Update later when safely able.",
      reviewCondition: "Either participant may request review.",
      unresolvedItems: [],
      sourceFrameId: frame.id,
      sourceFrameVersion: frame.version,
      sourceManifestHash: frame.manifestHash,
      aiRunId: null,
      idempotencyKey: "v5b-authority-bound-proposal",
    };
    const proposed = await harness.agreementService.propose(
      harness.maya.id,
      harness.caseId,
      proposalInput,
    );
    await expect(
      harness.agreementService.propose(harness.maya.id, harness.caseId, {
        ...proposalInput,
        exactText: "A mismatched replay must not replace the exact terms.",
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
    if (!proposed.agreement.id) throw new Error("Expected an agreement ID.");

    const source = frame.sources.find(
      (candidate) => candidate.sourceUserId === harness.maya.id,
    );
    if (!source) throw new Error("Expected Maya's exact shared source.");
    const sourceService = createSharedSourceService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date(currentTime.getTime() + 1_000),
    });
    const sourceChanged = await sourceService.change(
      harness.maya.id,
      harness.caseId,
      source.claimId,
      {
        action: "correct",
        exactText: "The exact permitted source changed before acceptance.",
        claimType: "perspective",
        expectedClaimVersion: source.sourceVersion,
        expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
        expectedRoomVersion: harness.generated.result.roomVersion + 1,
        idempotencyKey: "v5b-change-source-before-accept",
      },
    );
    const changedRooms = await Promise.all(
      [harness.daniel.id, harness.maya.id].map((actorUserId) =>
        harness.room.getRoom(actorUserId, harness.caseId),
      ),
    );
    for (const changedRoom of changedRooms) {
      expect(changedRoom.sharedFrame).toBeNull();
      expect(changedRoom.agreement).toMatchObject({
        latestVersion: 1,
        pending: null,
        active: null,
      });
      expect(changedRoom.agreement?.availableActions).not.toContain(
        "decide_agreement",
      );
      expect(JSON.stringify(changedRoom)).not.toContain(
        proposalInput.exactText,
      );
    }
    const [invalidatedVersion] = await connection.database
      .select({
        status: agreementVersions.status,
        invalidatedByOperationId: agreementVersions.invalidatedByOperationId,
      })
      .from(agreementVersions)
      .where(
        and(
          eq(agreementVersions.agreementId, proposed.agreement.id),
          eq(agreementVersions.version, 1),
          eq(agreementVersions.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(invalidatedVersion).toEqual({
      status: "invalidated",
      invalidatedByOperationId: sourceChanged.change.operationId,
    });
    const [aggregate] = await connection.database
      .select({
        pendingVersion: agreements.pendingVersion,
        activeVersion: agreements.activeVersion,
      })
      .from(agreements)
      .where(eq(agreements.id, proposed.agreement.id));
    expect(aggregate).toEqual({ pendingVersion: null, activeVersion: null });

    const replayedAfterInvalidation = await harness.agreementService.propose(
      harness.maya.id,
      harness.caseId,
      proposalInput,
    );
    expect(replayedAfterInvalidation).toMatchObject({
      agreement: { pending: null, active: null },
      receipt: {
        operationId: proposed.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });
    expect(JSON.stringify(replayedAfterInvalidation)).not.toContain(
      proposalInput.exactText,
    );

    const changedRoom = changedRooms[0];
    if (!changedRoom) throw new Error("Expected the changed room.");
    await expect(
      harness.agreementService.decide(
        harness.daniel.id,
        harness.caseId,
        proposed.agreement.id,
        {
          decision: "accept",
          expectedRoomVersion: changedRoom.roomVersion,
          expectedAgreementVersion: 1,
          idempotencyKey: "v5b-deny-stale-source-accept",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });

    const foreign = await createHarness("foreign-scope");
    await expect(
      harness.agreementService.decide(
        foreign.maya.id,
        foreign.caseId,
        proposed.agreement.id,
        {
          decision: "accept",
          expectedRoomVersion: foreign.generated.result.roomVersion,
          expectedAgreementVersion: 1,
          idempotencyKey: "v5b-foreign-case-denial",
        },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      foreign.agreementService.propose(foreign.maya.id, foreign.caseId, {
        ...proposalInput,
        expectedRoomVersion: foreign.generated.result.roomVersion,
        sourceFrameId: foreign.generated.result.frame.id,
        sourceFrameVersion: foreign.generated.result.frame.version,
        sourceManifestHash: foreign.generated.result.frame.manifestHash,
        responsibilityKind: "participant",
        responsibleUserId: harness.maya.id,
        idempotencyKey: "v5b-foreign-responsibility-denial",
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("[EMO-AGR-022..024][S11] supports reverse-order activation and serializes concurrent replacement decisions", async () => {
    const harness = await createHarness("reverse-and-concurrent");
    const frame = harness.generated.result.frame;
    const baseProposal = {
      expectedRoomVersion: harness.generated.result.roomVersion,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      exactText: "Name a changed expectation when reasonably able.",
      purpose: "Reduce ambiguity around shared plans.",
      responsibilityKind: "both" as const,
      responsibleUserId: null,
      responsibilities: ["Both people name material changes."],
      expectedAction: "Send a concise update.",
      trigger: "A shared expectation changes.",
      exceptions: ["Immediate safety needs."],
      fallback: "Return to the update later when safely able.",
      reviewCondition: "Either participant may request review.",
      unresolvedItems: [],
      sourceFrameId: frame.id,
      sourceFrameVersion: frame.version,
      sourceManifestHash: frame.manifestHash,
      aiRunId: null,
    };
    const proposed = await harness.agreementService.propose(
      harness.maya.id,
      harness.caseId,
      { ...baseProposal, idempotencyKey: "v5b-reverse-order-proposal" },
    );
    if (!proposed.agreement.id) throw new Error("Expected an agreement ID.");
    const agreementId = proposed.agreement.id;
    await harness.agreementService.decide(
      harness.daniel.id,
      harness.caseId,
      agreementId,
      {
        decision: "accept",
        expectedRoomVersion: harness.generated.result.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v5b-daniel-accept-first",
      },
    );
    const firstActivated = await harness.agreementService.decide(
      harness.maya.id,
      harness.caseId,
      agreementId,
      {
        decision: "accept",
        expectedRoomVersion: harness.generated.result.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v5b-maya-accept-second",
      },
    );
    expect(firstActivated.agreement.active).toMatchObject({ version: 1 });

    const replacement = await harness.agreementService.propose(
      harness.daniel.id,
      harness.caseId,
      {
        ...baseProposal,
        expectedRoomVersion: harness.generated.result.roomVersion + 2,
        expectedLatestAgreementVersion: 1,
        expectedActiveAgreementVersion: 1,
        exactText: "Name a changed expectation before the shared plan starts.",
        idempotencyKey: "v5b-concurrent-replacement-proposal",
      },
    );
    expect(replacement.agreement.pending).toMatchObject({
      version: 2,
      supersedesVersion: 1,
    });
    const concurrent = await Promise.all([
      harness.agreementService.decide(
        harness.maya.id,
        harness.caseId,
        agreementId,
        {
          decision: "accept",
          expectedRoomVersion: harness.generated.result.roomVersion + 3,
          expectedAgreementVersion: 2,
          idempotencyKey: "v5b-concurrent-maya-accept",
        },
      ),
      harness.agreementService.decide(
        harness.daniel.id,
        harness.caseId,
        agreementId,
        {
          decision: "accept",
          expectedRoomVersion: harness.generated.result.roomVersion + 3,
          expectedAgreementVersion: 2,
          idempotencyKey: "v5b-concurrent-daniel-accept",
        },
      ),
    ]);
    expect(
      concurrent.some((result) => result.agreement.active?.version === 2),
    ).toBe(true);
    const finalRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    expect(finalRoom.agreement).toMatchObject({
      pending: null,
      active: { version: 2, supersedesVersion: 1 },
    });
  });

  it("[EMO-ACTIVE-006] invalidates a pending Agreement when its source is withdrawn", async () => {
    const harness = await createHarness("pending-source-withdrawal");
    const frame = harness.generated.result.frame;
    const source = frame.sources.find(
      (candidate) => candidate.sourceUserId === harness.daniel.id,
    );
    if (!source) throw new Error("Expected Daniel's exact shared source.");
    const proposalInput = directProposalFor(
      harness,
      "v8b10-pending-before-withdrawal",
      "Name changed timing before relying on the shared plan.",
    );
    const proposed = await harness.agreementService.propose(
      harness.daniel.id,
      harness.caseId,
      proposalInput,
    );
    if (!proposed.agreement.id) throw new Error("Expected an agreement ID.");
    const sourceService = createSharedSourceService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date(currentTime.getTime() + 1_000),
    });
    const changed = await sourceService.change(
      harness.daniel.id,
      harness.caseId,
      source.claimId,
      {
        action: "withdraw",
        expectedClaimVersion: source.sourceVersion,
        expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
        expectedRoomVersion: harness.generated.result.roomVersion + 1,
        idempotencyKey: "v8b10-withdraw-agreement-source",
      },
    );

    for (const actorUserId of [harness.maya.id, harness.daniel.id]) {
      const room = await harness.room.getRoom(actorUserId, harness.caseId);
      expect(room.agreement?.pending).toBeNull();
      expect(room.agreement?.availableActions).not.toContain(
        "decide_agreement",
      );
      expect(JSON.stringify(room)).not.toContain(proposalInput.exactText);
    }
    const [version] = await connection.database
      .select({
        status: agreementVersions.status,
        invalidatedByOperationId: agreementVersions.invalidatedByOperationId,
      })
      .from(agreementVersions)
      .where(
        and(
          eq(agreementVersions.agreementId, proposed.agreement.id),
          eq(agreementVersions.version, 1),
        ),
      );
    expect(version).toEqual({
      status: "invalidated",
      invalidatedByOperationId: changed.change.operationId,
    });
  });

  it("[EMO-ACTIVE-006] preserves bilateral active Agreement authority after source correction", async () => {
    const harness = await createHarness("active-after-source-correction");
    const frame = harness.generated.result.frame;
    const source = frame.sources.find(
      (candidate) => candidate.sourceUserId === harness.daniel.id,
    );
    if (!source) throw new Error("Expected Daniel's exact shared source.");
    const proposalInput = directProposalFor(
      harness,
      "v8b10-active-before-correction",
      "Send a concise update when a shared schedule changes.",
    );
    const proposed = await harness.agreementService.propose(
      harness.daniel.id,
      harness.caseId,
      proposalInput,
    );
    if (!proposed.agreement.id) throw new Error("Expected an agreement ID.");
    await harness.agreementService.decide(
      harness.maya.id,
      harness.caseId,
      proposed.agreement.id,
      {
        decision: "accept",
        expectedRoomVersion: harness.generated.result.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v8b10-maya-accept-active",
      },
    );
    await harness.agreementService.decide(
      harness.daniel.id,
      harness.caseId,
      proposed.agreement.id,
      {
        decision: "accept",
        expectedRoomVersion: harness.generated.result.roomVersion + 1,
        expectedAgreementVersion: 1,
        idempotencyKey: "v8b10-daniel-accept-active",
      },
    );
    const sourceService = createSharedSourceService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => new Date(currentTime.getTime() + 1_000),
    });
    const changed = await sourceService.change(
      harness.daniel.id,
      harness.caseId,
      source.claimId,
      {
        action: "correct",
        exactText:
          "The schedule changed with more notice than first described.",
        claimType: "perspective",
        expectedClaimVersion: source.sourceVersion,
        expectedSourceCapsuleVersion: source.sourceCapsuleVersion,
        expectedRoomVersion: harness.generated.result.roomVersion + 2,
        idempotencyKey: "v8b10-correct-active-source",
      },
    );

    for (const actorUserId of [harness.maya.id, harness.daniel.id]) {
      const room = await harness.room.getRoom(actorUserId, harness.caseId);
      expect(room.sharedFrame).toBeNull();
      expect(room.agreement).toMatchObject({
        pending: null,
        active: { version: 1, exactText: proposalInput.exactText },
      });
      expect(room.agreement?.availableActions).toContain("retire_agreement");
    }
    const retired = await harness.agreementService.act(
      harness.maya.id,
      harness.caseId,
      proposed.agreement.id,
      {
        action: "retire",
        expectedRoomVersion: changed.change.roomVersion,
        expectedAgreementVersion: 1,
        idempotencyKey: "v8b10-retire-preserved-active",
      },
    );
    expect(retired.agreement.active).toBeNull();
  });

  it("[EMO-ACTIVE-003] denies Agreement replay content and mismatch signals after pause", async () => {
    const harness = await createHarness("replay-pause");
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const frame = harness.generated.result.frame;
    const input = {
      expectedRoomVersion: room.roomVersion,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      exactText: "Send a short update when the shared plan changes.",
      purpose: "Keep the shared expectation explicit.",
      responsibilityKind: "both" as const,
      responsibleUserId: null,
      responsibilities: ["Both people communicate material changes."],
      expectedAction: "Send a concise update.",
      trigger: "A shared plan changes.",
      exceptions: ["Immediate safety needs."],
      fallback: "Update later when safely able.",
      reviewCondition: "Either participant may request review.",
      unresolvedItems: [],
      sourceFrameId: frame.id,
      sourceFrameVersion: frame.version,
      sourceManifestHash: frame.manifestHash,
      aiRunId: null,
      idempotencyKey: "v8b9-agreement-replay-pause",
    };
    const created = await harness.agreementService.propose(
      harness.maya.id,
      harness.caseId,
      input,
    );
    await expect(
      harness.agreementService.propose(harness.maya.id, harness.caseId, input),
    ).resolves.toMatchObject({
      agreement: { pending: { exactText: input.exactText } },
      receipt: {
        operationId: created.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });
    await harness.lifecycle.pause(harness.maya.id, room.relationshipId, {
      expectedVersion: 1,
      idempotencyKey: "v8b9-pause-after-agreement",
    });

    for (const replayInput of [
      input,
      { ...input, exactText: "A changed replay must not reveal mismatch." },
    ]) {
      await expect(
        harness.agreementService.propose(
          harness.maya.id,
          harness.caseId,
          replayInput,
        ),
      ).rejects.toMatchObject({ code: "relationship_paused" });
    }
  });

  it("[EMO-ACTIVE-003] denies completed Agreement-draft replay before status or content recovery after unlink", async () => {
    const harness = await createHarness("draft-replay-unlink");
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const input = {
      expectedRoomVersion: room.roomVersion,
      expectedCharterVersion: room.charter.version,
      expectedLatestAgreementVersion: 0,
      expectedPendingAgreementVersion: null,
      expectedActiveAgreementVersion: null,
      idempotencyKey: "v8b9-draft-replay-unlink",
    };
    const created = await harness.draftService.generate(
      harness.maya.id,
      harness.caseId,
      input,
    );
    await expect(
      harness.draftService.generate(harness.maya.id, harness.caseId, input),
    ).resolves.toMatchObject({
      receipt: {
        operationId: created.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });
    await harness.lifecycle.unlink(harness.daniel.id, room.relationshipId, {
      expectedVersion: 1,
      idempotencyKey: "v8b9-unlink-after-agreement-draft",
    });

    for (const replayInput of [
      input,
      { ...input, expectedLatestAgreementVersion: 1 },
    ]) {
      await expect(
        harness.draftService.generate(
          harness.maya.id,
          harness.caseId,
          replayInput,
        ),
      ).rejects.toMatchObject({ code: "relationship_unlinked" });
    }
  });
});
