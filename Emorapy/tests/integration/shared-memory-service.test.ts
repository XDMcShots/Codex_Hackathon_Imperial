import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  agreementVersions,
  caseParticipants,
  repairCases,
  sharedFrames,
} from "@/server/data/schema";
import { createPrivateLearningService } from "@/server/domain/memory/private-learning-service";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createClosureService } from "@/server/domain/closure/closure-service";
import { createOutcomeService } from "@/server/domain/outcomes/outcome-service";
import { createActivityService } from "@/server/domain/room/activity-service";
import { createAgreementService } from "@/server/domain/room/agreement-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedFrameService } from "@/server/domain/room/shared-frame-service";
import { readCurrentSharedFrameUsing } from "@/server/domain/room/shared-frame-read-model";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import type { SharedMemoryTarget } from "@/shared/contracts/memory";

import { createActiveRoomHarness } from "./support/active-room-harness";

import {
  fixtureDecisionTokens,
  readPartnerDecisionToken,
} from "./support/shared-memory-decision-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-20T23:00:00.000Z");

describe("shared memory authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-v7b-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function prepare(label: string, target: SharedMemoryTarget) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const harness = await createActiveRoomHarness({
      connection,
      fixtureNamespace,
      now: currentTime,
      keyPrefix: `v7b-${label}-${harnessIndex}`,
    });
    const agreement = createAgreementService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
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
      idempotencyKey: `v7b-${label}-skip-agreement`,
    });
    const activity = createActivityService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    await activity.start(harness.maya.id, harness.caseId, {
      expectedRoomVersion: room.roomVersion,
      expectedCatalogVersion: "activity_catalog_v1",
      expectedLatestAgreementVersion: room.agreement?.latestVersion ?? 0,
      expectedActiveAgreementVersion: null,
      expectedUnresolvedId: room.agreement?.latestUnresolved?.id ?? null,
      idempotencyKey: `v7b-${label}-start-activity`,
    });
    await activity.submitPreference(harness.maya.id, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "decline",
      candidateId: null,
      idempotencyKey: `v7b-${label}-maya-no-option`,
    });
    await activity.submitPreference(harness.daniel.id, harness.caseId, {
      expectedRoundVersion: 1,
      expectedCatalogVersion: "activity_catalog_v1",
      preference: "decline",
      candidateId: null,
      idempotencyKey: `v7b-${label}-daniel-no-option`,
    });
    const outcomes = createOutcomeService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const initial = await outcomes.getOutcome(harness.maya.id, harness.caseId);
    const submitted = await outcomes.write(harness.maya.id, harness.caseId, {
      action: "submit",
      expectedOutcomeVersion: initial.version,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers: {
        feltHeard: "yes",
        accurateRepresentation: "partly",
        agreementRealistic: "yes",
        activityEffect: "helped",
        communicationBehavior: "yes",
        privateReflection: "MAYA_V7B_PRIVATE_REFLECTION_CANARY",
        shareableInsightDraft:
          "Clear updates when shared plans change help me stay grounded.",
        privateSupportRequested: false,
      },
      idempotencyKey: `v7b-${label}-submit-outcome`,
    });
    const learning = createPrivateLearningService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    if (!submitted.outcome.outcomeId)
      throw new Error("Expected submitted Outcome ID.");
    const generated = await learning.generate(harness.maya.id, harness.caseId, {
      expectedOutcomeId: submitted.outcome.outcomeId,
      expectedOutcomeVersion: submitted.outcome.version,
      idempotencyKey: `v7b-${label}-private-draft`,
    });
    const privateProposal = generated.learning.proposal;
    if (!privateProposal) throw new Error("Expected private proposal.");
    const shared = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const created = await shared.createProposal(
      harness.maya.id,
      harness.caseId,
      {
        expectedPrivateProposalVersion: privateProposal.version,
        target,
        idempotencyKey: `v7b-${label}-shared-draft`,
      },
    );
    const proposal = created.memory.private.proposal;
    if (!proposal) throw new Error("Expected shared proposal.");
    return {
      ...harness,
      fixtureNamespace,
      outcomes,
      shared,
      proposal,
      submittedOutcomeVersion: submitted.outcome.version,
    };
  }

  it.each([
    ["before", -1, false],
    ["at", 0, true],
    ["after", 1, true],
  ] as const)(
    "[ACTIVE-071 expiry] aligns source approval and rejection with the deadline %s expiry",
    async (phase, offsetMs, expired) => {
      for (const decision of ["source_approve", "source_reject"] as const) {
        const harness = await prepare(
          `expiry-source-${phase}-${decision}`,
          "durable_shared_fact",
        );
        const evaluationTime = new Date(
          Date.parse(harness.proposal.effect.expiresAt) + offsetMs,
        );
        const shared = createSharedMemoryService({
          ...fixtureDecisionTokens,
          database: connection.database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => evaluationTime,
        });
        const beforeCommand = await shared.getMemory(
          harness.maya.id,
          harness.caseId,
        );
        const command = shared.decideProposal(
          harness.maya.id,
          harness.caseId,
          harness.proposal.id,
          {
            expectedProposalVersion: harness.proposal.version,
            decision,
            idempotencyKey: `expiry-source-${phase}-${decision}`,
          },
        );
        if (expired)
          await expect(command).rejects.toMatchObject({ code: "expired" });
        else await expect(command).resolves.toBeDefined();

        expect.soft(beforeCommand.private.proposal).toMatchObject({
          decisionExpired: expired,
        });
        expect
          .soft(
            beforeCommand.private.availableActions.includes("edit_proposal"),
          )
          .toBe(true);
        expect
          .soft(
            beforeCommand.private.availableActions.includes("approve_proposal"),
          )
          .toBe(!expired);
        expect
          .soft(
            beforeCommand.private.availableActions.includes("reject_proposal"),
          )
          .toBe(!expired);
      }
    },
  );

  it.each([
    ["before", -1, false],
    ["at", 0, true],
    ["after", 1, true],
  ] as const)(
    "[ACTIVE-071 expiry] aligns pending partner decisions with the deadline %s expiry",
    async (phase, offsetMs, expired) => {
      for (const decision of ["accept", "decline"] as const) {
        const harness = await prepare(
          `expiry-partner-${phase}-${decision}`,
          "durable_shared_fact",
        );
        await harness.shared.decideProposal(
          harness.maya.id,
          harness.caseId,
          harness.proposal.id,
          {
            expectedProposalVersion: harness.proposal.version,
            decision: "source_approve",
            idempotencyKey: `expiry-partner-${phase}-${decision}-approve`,
          },
        );
        const decisionToken = await readPartnerDecisionToken(
          harness.shared,
          harness.daniel.id,
          harness.caseId,
          harness.proposal.id,
        );
        const evaluationTime = new Date(
          Date.parse(harness.proposal.effect.expiresAt) + offsetMs,
        );
        const shared = createSharedMemoryService({
          ...fixtureDecisionTokens,
          database: connection.database,
          fixtureNamespace: harness.fixtureNamespace,
          now: () => evaluationTime,
        });
        const beforeCommand = await shared.getMemory(
          harness.daniel.id,
          harness.caseId,
        );
        const proposal = beforeCommand.shared.proposals.find(
          (candidate) => candidate.id === harness.proposal.id,
        );
        const command = shared.decideProposal(
          harness.daniel.id,
          harness.caseId,
          harness.proposal.id,
          {
            decisionToken,
            decision,
            idempotencyKey: `expiry-partner-${phase}-${decision}`,
          },
        );
        if (expired)
          await expect(command).rejects.toMatchObject({ code: "expired" });
        else await expect(command).resolves.toBeDefined();

        expect.soft(proposal).toMatchObject({ decisionExpired: expired });
        expect
          .soft(proposal?.availableActions.includes(decision))
          .toBe(!expired);
      }
    },
  );

  it.each([
    ["before", -1, false],
    ["at", 0, true],
    ["after", 1, true],
  ] as const)(
    "[ACTIVE-071 expiry] aligns case-limited partner receipt with the item deadline %s expiry",
    async (phase, offsetMs, expired) => {
      const harness = await prepare(
        `expiry-case-${phase}`,
        "case_limited_perspective",
      );
      await harness.shared.decideProposal(
        harness.maya.id,
        harness.caseId,
        harness.proposal.id,
        {
          expectedProposalVersion: harness.proposal.version,
          decision: "source_approve",
          idempotencyKey: `expiry-case-${phase}-approve`,
        },
      );
      const decisionToken = await readPartnerDecisionToken(
        harness.shared,
        harness.daniel.id,
        harness.caseId,
        harness.proposal.id,
      );
      const evaluationTime = new Date(
        Date.parse(harness.proposal.effect.expiresAt) + offsetMs,
      );
      const shared = createSharedMemoryService({
        ...fixtureDecisionTokens,
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        now: () => evaluationTime,
      });
      const beforeCommand = await shared.getMemory(
        harness.daniel.id,
        harness.caseId,
      );
      const proposal = beforeCommand.shared.proposals.find(
        (candidate) => candidate.id === harness.proposal.id,
      );
      const command = shared.decideProposal(
        harness.daniel.id,
        harness.caseId,
        harness.proposal.id,
        {
          decisionToken,
          decision: "acknowledge",
          idempotencyKey: `expiry-case-${phase}-acknowledge`,
        },
      );
      if (expired)
        await expect(command).rejects.toMatchObject({ code: "expired" });
      else await expect(command).resolves.toBeDefined();

      expect.soft(beforeCommand.shared.items[0]).toMatchObject({
        status: expired ? "expired" : "active",
        availableActions: expired ? [] : expect.arrayContaining(["withdraw"]),
      });
      expect.soft(proposal).toMatchObject({ decisionExpired: expired });
      expect
        .soft(proposal?.availableActions.includes("acknowledge"))
        .toBe(!expired);
    },
  );

  it("[EMO-OUT-MEMORY-001][S14] keeps the draft private and activates only case-limited source authority", async () => {
    const harness = await prepare(
      "case-perspective",
      "case_limited_perspective",
    );
    expect(harness.proposal).toMatchObject({
      version: 1,
      status: "draft",
      target: "case_limited_perspective",
    });
    const partnerBefore = await harness.shared.getMemory(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerBefore.private.proposal).toBeNull();
    expect(partnerBefore.shared.proposals).toEqual([]);
    expect(partnerBefore.shared.items).toEqual([]);

    const edited = await harness.shared.editProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        exactText: "I need a clear update when a shared plan changes.",
        idempotencyKey: "v7b-case-edit-exact-wording",
      },
    );
    expect(edited.memory.private.proposal).toMatchObject({ version: 2 });
    const activated = await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 2,
        decision: "source_approve",
        idempotencyKey: "v7b-case-source-approval",
      },
    );
    expect(activated.memory.shared.items).toMatchObject([
      {
        target: "case_limited_perspective",
        authority: "shared_perspective",
        acknowledgment: "pending",
        status: "active",
      },
    ]);
    const partnerAfter = await harness.shared.getMemory(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerAfter.shared.items[0]).toMatchObject({
      exactText: "I need a clear update when a shared plan changes.",
      sourceUserId: harness.maya.id,
    });
    expect(partnerAfter.shared.proposals[0]).toMatchObject({
      status: "active",
      requiredDecision: "acknowledge_or_dispute",
      activeItem: { id: partnerAfter.shared.items[0]!.id, version: 1 },
      availableActions: ["acknowledge", "dispute"],
    });
    const disputed = await harness.shared.decideProposal(
      harness.daniel.id,
      harness.caseId,
      harness.proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          harness.shared,
          harness.daniel.id,
          harness.caseId,
          harness.proposal.id,
        ),
        decision: "dispute",
        idempotencyKey: "v7b-case-partner-dispute",
      },
    );
    expect(disputed.memory.shared.proposals).toEqual([]);
    expect(disputed.memory.shared.items[0]).toMatchObject({
      authority: "shared_perspective",
      acknowledgment: "disputed",
      status: "active",
    });
  });

  it("[EMO-OUT-MEMORY-001][S14] lets the partner withdraw case-limited use before any receipt decision", async () => {
    const harness = await prepare(
      "case-pre-receipt-withdrawal",
      "case_limited_perspective",
    );
    await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-case-withdraw-source-approval",
      },
    );
    const partner = await harness.shared.getMemory(
      harness.daniel.id,
      harness.caseId,
    );
    const activeItem = partner.shared.proposals[0]?.activeItem;
    if (!activeItem) throw new Error("Expected an active case item.");
    const withdrawn = await harness.shared.withdrawItem(
      harness.daniel.id,
      harness.caseId,
      activeItem.id,
      {
        expectedItemVersion: activeItem.version,
        idempotencyKey: "v7b-case-partner-pre-receipt-withdrawal",
      },
    );
    expect(withdrawn.memory.shared.proposals).toEqual([]);
    expect(withdrawn.memory.shared.items[0]?.status).toBe("withdrawn");
  });

  it("[EMO-OUT-MEMORY-002][S14] stores a disputed durable perspective only after explicit dispute-and-storage", async () => {
    const harness = await prepare(
      "durable-dispute",
      "durable_shared_perspective",
    );
    await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-durable-source-approval",
      },
    );
    const pending = await harness.shared.getMemory(
      harness.daniel.id,
      harness.caseId,
    );
    expect(pending.shared.items).toEqual([]);
    expect(pending.shared.proposals[0]).toMatchObject({
      requiredDecision: "acknowledge_or_dispute",
      availableActions: ["acknowledge", "dispute_and_store", "decline"],
    });
    const disputed = await harness.shared.decideProposal(
      harness.daniel.id,
      harness.caseId,
      harness.proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          harness.shared,
          harness.daniel.id,
          harness.caseId,
          harness.proposal.id,
        ),
        decision: "dispute_and_store",
        idempotencyKey: "v7b-durable-dispute-and-store",
      },
    );
    expect(disputed.memory.shared.proposals).toEqual([]);
    expect(disputed.memory.shared.items[0]).toMatchObject({
      authority: "shared_dispute",
      acknowledgment: "disputed",
      status: "active",
    });
  });

  it("[EMO-OUT-MEMORY-004][S14] preserves durable decision and withdrawal authority in a later case", async () => {
    const harness = await prepare("durable-later-case", "durable_shared_fact");
    await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-later-case-source-approval",
      },
    );

    const [origin] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId))
      .limit(1);
    if (!origin) throw new Error("Expected source case relationship.");

    const laterCaseId = randomUUID();
    await connection.database.insert(repairCases).values({
      id: laterCaseId,
      relationshipId: origin.relationshipId,
      createdByUserId: harness.daniel.id,
      neutralTopic: "A shared responsibility",
      privateTitle: "DANIEL_LATER_CASE_PRIVATE_CANARY",
      incidentPromptPrivate: "DANIEL_LATER_CASE_INCIDENT_CANARY",
      desiredOutcomePrivate: "DANIEL_LATER_CASE_OUTCOME_CANARY",
      readiness: "ready_for_structure",
      status: "room_active",
      createdAt: currentTime,
      updatedAt: currentTime,
      version: 1,
      fixtureNamespace: harness.fixtureNamespace,
    });
    await connection.database.insert(caseParticipants).values([
      {
        caseId: laterCaseId,
        userId: harness.maya.id,
        status: "ready",
        joinedAt: currentTime,
        readyAt: currentTime,
        version: 1,
        nextActionCode: "enter_room",
        fixtureNamespace: harness.fixtureNamespace,
      },
      {
        caseId: laterCaseId,
        userId: harness.daniel.id,
        status: "ready",
        joinedAt: currentTime,
        readyAt: currentTime,
        version: 1,
        nextActionCode: "enter_room",
        fixtureNamespace: harness.fixtureNamespace,
      },
    ]);

    const laterPartnerView = await harness.shared.getMemory(
      harness.daniel.id,
      laterCaseId,
    );
    expect(laterPartnerView.shared.proposals[0]).toMatchObject({
      id: harness.proposal.id,
      target: "durable_shared_fact",
      availableActions: ["accept", "decline"],
    });

    const accepted = await harness.shared.decideProposal(
      harness.daniel.id,
      laterCaseId,
      harness.proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          harness.shared,
          harness.daniel.id,
          laterCaseId,
          harness.proposal.id,
        ),
        decision: "accept",
        idempotencyKey: "v7b-later-case-partner-accept",
      },
    );
    const item = accepted.memory.shared.items[0];
    expect(item).toMatchObject({
      target: "durable_shared_fact",
      authority: "shared_fact",
      status: "active",
    });
    if (!item) throw new Error("Expected durable item in later case.");

    const withdrawn = await harness.shared.withdrawItem(
      harness.maya.id,
      laterCaseId,
      item.id,
      {
        expectedItemVersion: item.version,
        idempotencyKey: "v7b-later-case-withdraw",
      },
    );
    expect(withdrawn.memory.shared.items[0]?.status).toBe("withdrawn");
    expect(
      (await harness.shared.getMemory(harness.daniel.id, harness.caseId)).shared
        .items[0]?.status,
    ).toBe("withdrawn");
  });

  it.each([
    ["durable_shared_fact", "shared_fact"],
    ["durable_shared_agreement", "shared_agreement"],
  ] as const)(
    "[EMO-OUT-MEMORY-003][S14] requires exact bilateral acceptance for %s",
    async (target, authority) => {
      const harness = await prepare(`bilateral-${target}`, target);
      await harness.shared.decideProposal(
        harness.maya.id,
        harness.caseId,
        harness.proposal.id,
        {
          expectedProposalVersion: 1,
          decision: "source_approve",
          idempotencyKey: `v7b-${target}-source-approval`,
        },
      );
      expect(
        (await harness.shared.getMemory(harness.maya.id, harness.caseId)).shared
          .items,
      ).toEqual([]);
      const accepted = await harness.shared.decideProposal(
        harness.daniel.id,
        harness.caseId,
        harness.proposal.id,
        {
          decisionToken: await readPartnerDecisionToken(
            harness.shared,
            harness.daniel.id,
            harness.caseId,
            harness.proposal.id,
          ),
          decision: "accept",
          idempotencyKey: `v7b-${target}-partner-acceptance`,
        },
      );
      expect(accepted.memory.shared.items[0]).toMatchObject({
        target,
        authority,
        acknowledgment: "accepted",
      });
    },
  );

  it.each(["source", "partner"] as const)(
    "[ACTIVE-071] keeps source-edited wording private after a %s initiates correction until source approval",
    async (initiator) => {
      const harness = await prepare(
        `correction-private-${initiator}`,
        "durable_shared_fact",
      );
      await harness.shared.decideProposal(
        harness.maya.id,
        harness.caseId,
        harness.proposal.id,
        {
          expectedProposalVersion: 1,
          decision: "source_approve",
          idempotencyKey: `privacy-${initiator}-initial-source-approval`,
        },
      );
      const accepted = await harness.shared.decideProposal(
        harness.daniel.id,
        harness.caseId,
        harness.proposal.id,
        {
          decisionToken: await readPartnerDecisionToken(
            harness.shared,
            harness.daniel.id,
            harness.caseId,
            harness.proposal.id,
          ),
          decision: "accept",
          idempotencyKey: `privacy-${initiator}-initial-partner-accept`,
        },
      );
      const item = accepted.memory.shared.items[0];
      if (!item) throw new Error("Expected an active shared item.");
      await harness.shared.correctItem(
        initiator === "source" ? harness.maya.id : harness.daniel.id,
        harness.caseId,
        item.id,
        {
          expectedItemVersion: item.version,
          exactText: `Fictional ${initiator} correction request.`,
          idempotencyKey: `privacy-${initiator}-correct`,
        },
      );
      const sourceAfterCorrection = await harness.shared.getMemory(
        harness.maya.id,
        harness.caseId,
      );
      const correction = sourceAfterCorrection.private.proposal;
      if (!correction) throw new Error("Expected source correction proposal.");
      const partnerAfterCorrection = await harness.shared.getMemory(
        harness.daniel.id,
        harness.caseId,
      );
      if (initiator === "partner") {
        expect(partnerAfterCorrection.shared.proposals).toContainEqual(
          expect.objectContaining({
            projection: "own_submitted_correction",
            exactText: `Fictional ${initiator} correction request.`,
          }),
        );
      } else {
        expect(JSON.stringify(partnerAfterCorrection)).not.toContain(
          `Fictional ${initiator} correction request.`,
        );
      }
      const privateWording = `FICTIONAL_PRIVATE_EDIT_${initiator}`;
      const edited = await harness.shared.editProposal(
        harness.maya.id,
        harness.caseId,
        correction.id,
        {
          expectedProposalVersion: correction.version,
          exactText: privateWording,
          idempotencyKey: `privacy-${initiator}-source-edit`,
        },
      );
      const editedProposal = edited.memory.private.proposal;
      expect(editedProposal).toMatchObject({
        version: correction.version + 1,
        status: "correction_pending",
        exactText: privateWording,
      });

      const partnerBeforeApproval = await harness.shared.getMemory(
        harness.daniel.id,
        harness.caseId,
      );
      expect(partnerBeforeApproval.shared.items[0]).toMatchObject({
        id: item.id,
        status: "correction_pending",
        exactText: item.exactText,
      });
      expect(JSON.stringify(partnerBeforeApproval)).not.toContain(
        privateWording,
      );

      await harness.shared.decideProposal(
        harness.maya.id,
        harness.caseId,
        correction.id,
        {
          expectedProposalVersion: correction.version + 1,
          decision: "source_approve",
          idempotencyKey: `privacy-${initiator}-source-approve-edit`,
        },
      );
      const partnerAfterApproval = await harness.shared.getMemory(
        harness.daniel.id,
        harness.caseId,
      );
      expect(partnerAfterApproval.shared.proposals).toContainEqual(
        expect.objectContaining({
          id: correction.id,
          decisionToken: expect.any(String),
          status: "awaiting_partner",
          exactText: privateWording,
          availableActions: expect.arrayContaining(["accept", "decline"]),
        }),
      );
      expect(partnerAfterApproval.shared.items[0]).toMatchObject({
        id: item.id,
        status: "correction_pending",
        exactText: item.exactText,
      });
    },
  );

  it("[EMO-OUT-MEMORY-004][S14] suspends correction and permits either participant to withdraw future use", async () => {
    const harness = await prepare("correct-withdraw", "durable_shared_fact");
    await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-correct-source-approval",
      },
    );
    const accepted = await harness.shared.decideProposal(
      harness.daniel.id,
      harness.caseId,
      harness.proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          harness.shared,
          harness.daniel.id,
          harness.caseId,
          harness.proposal.id,
        ),
        decision: "accept",
        idempotencyKey: "v7b-correct-partner-acceptance",
      },
    );
    const item = accepted.memory.shared.items[0]!;
    const [scope] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    if (!scope) throw new Error("Expected Shared Memory case scope.");
    let failInvalidation = true;
    const publicResponseInvalidation = vi.fn<
      NonNullable<
        Parameters<
          typeof createSharedMemoryService
        >[0]["invalidatePublishedLivingMemoryResponses"]
      >
    >(async () => {
      if (failInvalidation) throw new Error("c2_invalidation_failure");
    });
    const sharedWithPublicResponseLifecycle = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      invalidatePublishedLivingMemoryResponses: publicResponseInvalidation,
    });
    const correctionInput = {
      expectedItemVersion: item.version,
      exactText: "We both need a clear update when our shared plan changes.",
      idempotencyKey: "v7b-partner-correction",
    } as const;
    await expect(
      sharedWithPublicResponseLifecycle.correctItem(
        harness.daniel.id,
        harness.caseId,
        item.id,
        correctionInput,
      ),
    ).rejects.toThrow("c2_invalidation_failure");
    expect(
      (
        await sharedWithPublicResponseLifecycle.getMemory(
          harness.maya.id,
          harness.caseId,
        )
      ).shared.items[0],
    ).toMatchObject({ id: item.id, version: 1, status: "active" });
    failInvalidation = false;
    const correction = await sharedWithPublicResponseLifecycle.correctItem(
      harness.daniel.id,
      harness.caseId,
      item.id,
      correctionInput,
    );
    expect(correction.memory.shared.items[0]?.status).toBe(
      "correction_pending",
    );
    expect(correction.memory.private.proposal).toBeNull();
    const sourceView = await harness.shared.getMemory(
      harness.maya.id,
      harness.caseId,
    );
    expect(sourceView.private.proposal).toMatchObject({
      status: "correction_pending",
      exactText: "We both need a clear update when our shared plan changes.",
    });
    const withdrawn = await sharedWithPublicResponseLifecycle.withdrawItem(
      harness.maya.id,
      harness.caseId,
      item.id,
      {
        expectedItemVersion: correction.memory.shared.items[0]!.version,
        idempotencyKey: "v7b-source-withdraw-correction",
      },
    );
    expect(withdrawn.memory.shared.items[0]).toMatchObject({
      status: "withdrawn",
      availableActions: [],
    });
    expect(publicResponseInvalidation).toHaveBeenCalledTimes(3);
    expect(
      publicResponseInvalidation.mock.calls.map((call) => call[1]),
    ).toEqual([
      expect.objectContaining({
        fixtureNamespace: harness.fixtureNamespace,
        relationshipId: scope.relationshipId,
        itemId: item.id,
        itemVersion: 1,
        operationId: expect.any(String),
        changedAt: currentTime,
      }),
      expect.objectContaining({
        fixtureNamespace: harness.fixtureNamespace,
        relationshipId: scope.relationshipId,
        itemId: item.id,
        itemVersion: 1,
        operationId: expect.any(String),
        changedAt: currentTime,
      }),
      expect.objectContaining({
        fixtureNamespace: harness.fixtureNamespace,
        relationshipId: scope.relationshipId,
        itemId: item.id,
        itemVersion: 2,
        operationId: expect.any(String),
        changedAt: currentTime,
      }),
    ]);
  });

  it("[EMO-OUT-CLOSE-005][EMO-OUT-MEMORY-004] preserves attributable correction and withdrawal after closure", async () => {
    const harness = await prepare(
      "post-closure-correction",
      "durable_shared_fact",
    );
    await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-post-closure-source-approval",
      },
    );
    const accepted = await harness.shared.decideProposal(
      harness.daniel.id,
      harness.caseId,
      harness.proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          harness.shared,
          harness.daniel.id,
          harness.caseId,
          harness.proposal.id,
        ),
        decision: "accept",
        idempotencyKey: "v7b-post-closure-partner-acceptance",
      },
    );
    const item = accepted.memory.shared.items[0];
    if (!item) throw new Error("Expected an active shared-memory item.");
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const closure = createClosureService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const closed = await closure.closeCase(harness.maya.id, harness.caseId, {
      expectedCaseVersion: room.roomVersion,
      idempotencyKey: "v7b-post-closure-close",
    });
    expect(closed.closure.shared.sharedMemory).toEqual([
      expect.objectContaining({ id: item.id, version: item.version }),
    ]);

    const corrected = await harness.shared.correctItem(
      harness.maya.id,
      harness.caseId,
      item.id,
      {
        expectedItemVersion: item.version,
        exactText: "I need to correct this record after the shared case ended.",
        idempotencyKey: "v7b-post-closure-correction",
      },
    );
    expect(corrected.memory.shared.items[0]?.status).toBe("correction_pending");
    const withdrawn = await harness.shared.withdrawItem(
      harness.daniel.id,
      harness.caseId,
      item.id,
      {
        expectedItemVersion: corrected.memory.shared.items[0]!.version,
        idempotencyKey: "v7b-post-closure-withdrawal",
      },
    );
    expect(withdrawn.memory.shared.items[0]).toMatchObject({
      status: "withdrawn",
      availableActions: [],
    });
    const closureAfterCorrection = await closure.getClosure(
      harness.daniel.id,
      harness.caseId,
    );
    expect(closureAfterCorrection.shared.stageManifest.sharedMemory).toBe(
      "present",
    );
    expect(closureAfterCorrection.shared.sharedMemory).toEqual([]);
  });

  it("[EMO-OUT-MEMORY-005][S14] invalidates frames, compiles the exact memory version, and removes it on source correction", async () => {
    const harness = await prepare(
      "frame-dependency",
      "case_limited_perspective",
    );
    const beforeApproval = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const initialFrame = beforeApproval.sharedFrame;
    if (!initialFrame) throw new Error("Expected the current shared frame.");

    const activated = await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-frame-source-approval",
      },
    );
    const item = activated.memory.shared.items[0]!;
    const afterApproval = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    expect(afterApproval.sharedFrame).toBeNull();
    expect(
      (
        await connection.database
          .select({ status: sharedFrames.status })
          .from(sharedFrames)
          .where(eq(sharedFrames.id, initialFrame.id))
      )[0]?.status,
    ).toBe("invalidated");

    const regenerated = await harness.sharedFrame.generate(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: afterApproval.roomVersion,
        expectedCharterVersion: afterApproval.charter.version,
        idempotencyKey: "v7b-frame-regenerate-with-memory",
      },
    );
    expect(regenerated.result.frame.memorySources).toMatchObject([
      {
        memoryItemId: item.id,
        sourceVersion: item.version,
        authority: "shared_perspective",
        text: item.exactText,
      },
    ]);

    await harness.outcomes.write(harness.maya.id, harness.caseId, {
      action: "submit",
      expectedOutcomeVersion: harness.submittedOutcomeVersion,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers: {
        feltHeard: "yes",
        accurateRepresentation: "partly",
        agreementRealistic: "yes",
        activityEffect: "helped",
        communicationBehavior: "yes",
        privateReflection: "MAYA_V7B_CORRECTED_PRIVATE_CANARY",
        shareableInsightDraft:
          "I want to correct the wording before it is used again.",
        privateSupportRequested: false,
      },
      idempotencyKey: "v7b-frame-source-outcome-correction",
    });
    const afterCorrection = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    expect(afterCorrection.sharedFrame).toBeNull();
    expect(
      (await harness.shared.getMemory(harness.maya.id, harness.caseId)).shared
        .items[0]?.status,
    ).toBe("invalidated");
  });

  it("[EMO-OUT-MEMORY-002][S14] keeps decline, stale, duplicate, and cross-owner paths non-authoritative", async () => {
    const harness = await prepare("negative-paths", "durable_shared_fact");
    await expect(
      harness.shared.editProposal(
        harness.daniel.id,
        harness.caseId,
        harness.proposal.id,
        {
          expectedProposalVersion: 1,
          exactText: "A partner cannot edit the private source draft.",
          idempotencyKey: "v7b-cross-owner-edit-denied",
        },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      harness.shared.editProposal(
        harness.maya.id,
        harness.caseId,
        harness.proposal.id,
        {
          expectedProposalVersion: 99,
          exactText: "A stale version cannot replace current wording.",
          idempotencyKey: "v7b-stale-source-edit-denied",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-negative-source-approval",
      },
    );
    const decisionToken = await readPartnerDecisionToken(
      harness.shared,
      harness.daniel.id,
      harness.caseId,
      harness.proposal.id,
    );
    const declined = await harness.shared.decideProposal(
      harness.daniel.id,
      harness.caseId,
      harness.proposal.id,
      {
        decisionToken,
        decision: "decline",
        idempotencyKey: "v7b-negative-partner-decline",
      },
    );
    expect(declined.memory.shared.items).toEqual([]);
    expect(declined.memory.shared.proposals).toEqual([]);
    const replayed = await harness.shared.decideProposal(
      harness.daniel.id,
      harness.caseId,
      harness.proposal.id,
      {
        decisionToken,
        decision: "decline",
        idempotencyKey: "v7b-negative-partner-decline",
      },
    );
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    await expect(
      harness.shared.decideProposal(
        harness.daniel.id,
        harness.caseId,
        harness.proposal.id,
        {
          decisionToken,
          decision: "accept",
          idempotencyKey: "v7b-negative-partner-decline",
        },
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
  });

  it("[EMO-OUT-MEMORY-003][S14] derives expiry at read and compile time without a background grant", async () => {
    const harness = await prepare(
      "derived-expiry",
      "durable_shared_perspective",
    );
    await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-expiry-source-approval",
      },
    );
    await harness.shared.decideProposal(
      harness.daniel.id,
      harness.caseId,
      harness.proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          harness.shared,
          harness.daniel.id,
          harness.caseId,
          harness.proposal.id,
        ),
        decision: "acknowledge",
        idempotencyKey: "v7b-expiry-partner-acknowledgment",
      },
    );
    const beforeExpiryRoom = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const beforeExpiryFrame = await harness.sharedFrame.generate(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: beforeExpiryRoom.roomVersion,
        expectedCharterVersion: beforeExpiryRoom.charter.version,
        idempotencyKey: "v7b-expiry-frame-with-memory",
      },
    );
    expect(beforeExpiryFrame.result.frame.memorySources).toHaveLength(1);
    const roomWithMemoryFrame = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    const agreement = createAgreementService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    const pendingExactText =
      "Use the current shared memory only while its authority remains valid.";
    const proposed = await agreement.propose(
      harness.daniel.id,
      harness.caseId,
      {
        expectedRoomVersion: roomWithMemoryFrame.roomVersion,
        expectedLatestAgreementVersion:
          roomWithMemoryFrame.agreement?.latestVersion ?? 0,
        expectedPendingAgreementVersion: null,
        expectedActiveAgreementVersion: null,
        exactText: pendingExactText,
        purpose: "Keep source authority explicit.",
        responsibilityKind: "both",
        responsibleUserId: null,
        responsibilities: ["Both people use only current shared sources."],
        expectedAction: "Recheck the current source before relying on it.",
        trigger: "A shared memory informs a future commitment.",
        exceptions: ["The source is no longer current."],
        fallback: "Create a new proposal from a current frame.",
        reviewCondition: "Review when source authority changes.",
        unresolvedItems: [],
        sourceFrameId: beforeExpiryFrame.result.frame.id,
        sourceFrameVersion: beforeExpiryFrame.result.frame.version,
        sourceManifestHash: beforeExpiryFrame.result.frame.manifestHash,
        aiRunId: null,
        idempotencyKey: "v8b10-expiry-pending-agreement",
      },
    );
    if (!proposed.agreement.id) throw new Error("Expected an agreement ID.");
    const afterExpiry = new Date(
      currentTime.getTime() + 91 * 24 * 60 * 60 * 1_000,
    );
    const expiredMemory = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => afterExpiry,
    });
    expect(
      (await expiredMemory.getMemory(harness.maya.id, harness.caseId)).shared
        .items[0],
    ).toMatchObject({ status: "expired", availableActions: [] });
    expect(
      await readCurrentSharedFrameUsing(
        connection.database,
        harness.fixtureNamespace,
        harness.caseId,
        afterExpiry,
      ),
    ).toBeNull();
    const expiredRoomService = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: harness.cursorSecret,
      now: () => afterExpiry,
    });
    const room = await expiredRoomService.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    expect(room.sharedFrame).toBeNull();
    expect(room.agreement).toMatchObject({ pending: null, active: null });
    expect(room.agreement?.availableActions).toEqual([]);
    expect(JSON.stringify(room)).not.toContain(pendingExactText);
    const lateFrame = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => afterExpiry,
    });
    const generated = await lateFrame.generate(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: room.roomVersion,
        expectedCharterVersion: room.charter.version,
        idempotencyKey: "v7b-expiry-frame-without-memory",
      },
    );
    expect(generated.result.frame.memorySources).toEqual([]);
    const [invalidatedAgreement] = await connection.database
      .select({
        status: agreementVersions.status,
        invalidatedByOperationId: agreementVersions.invalidatedByOperationId,
      })
      .from(agreementVersions)
      .where(eq(agreementVersions.agreementId, proposed.agreement.id));
    expect(invalidatedAgreement?.status).toBe("invalidated");
    expect(invalidatedAgreement?.invalidatedByOperationId).not.toBeNull();
    const regeneratedRoom = await expiredRoomService.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(regeneratedRoom.agreement).toMatchObject({
      pending: null,
      active: null,
    });
    expect(regeneratedRoom.agreement?.availableActions).toContain(
      "propose_agreement",
    );
  });

  it("[EMO-OUT-MEMORY-003][EMO-AGR-001] uses the injected clock for Agreement skip, proposal, bilateral acceptance and readback", async () => {
    const harness = await prepare(
      "agreement-clock",
      "durable_shared_perspective",
    );
    for (const [actor, decision] of [
      [harness.maya, "source_approve"],
      [harness.daniel, "acknowledge"],
    ] as const) {
      await harness.shared.decideProposal(
        actor.id,
        harness.caseId,
        harness.proposal.id,
        {
          ...(decision === "source_approve"
            ? { expectedProposalVersion: 1 }
            : {
                decisionToken: await readPartnerDecisionToken(
                  harness.shared,
                  actor.id,
                  harness.caseId,
                  harness.proposal.id,
                ),
              }),
          decision,
          idempotencyKey: `v7b-clock-${decision}`,
        },
      );
    }
    const beforeFrame = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const generated = await harness.sharedFrame.generate(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: beforeFrame.roomVersion,
        expectedCharterVersion: beforeFrame.charter.version,
        idempotencyKey: "v7b-clock-frame",
      },
    );
    expect(generated.result.frame.memorySources).toHaveLength(1);
    const frame = generated.result.frame;
    const agreement = createAgreementService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
    });
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2099-01-01T00:00:00.000Z"),
    });
    try {
      const beforeSkip = await harness.room.getRoom(
        harness.maya.id,
        harness.caseId,
      );
      const skipped = await agreement.act(
        harness.maya.id,
        harness.caseId,
        beforeSkip.agreement?.id ?? null,
        {
          action: "skip",
          expectedRoomVersion: beforeSkip.roomVersion,
          expectedLatestAgreementVersion:
            beforeSkip.agreement?.latestVersion ?? 0,
          sourceFrameId: frame.id,
          sourceFrameVersion: frame.version,
          sourceManifestHash: frame.manifestHash,
          idempotencyKey: "v7b-clock-skip",
        },
      );
      expect(skipped.receipt.committedAt).toBe(currentTime.toISOString());
      const beforeProposal = await harness.room.getRoom(
        harness.maya.id,
        harness.caseId,
      );
      const proposed = await agreement.propose(
        harness.maya.id,
        harness.caseId,
        {
          expectedRoomVersion: beforeProposal.roomVersion,
          expectedLatestAgreementVersion:
            beforeProposal.agreement?.latestVersion ?? 0,
          expectedPendingAgreementVersion: null,
          expectedActiveAgreementVersion: null,
          exactText:
            "Use shared context only while its authority remains valid.",
          purpose: "Keep source authority explicit.",
          responsibilityKind: "both",
          responsibleUserId: null,
          responsibilities: ["Both people recheck the current shared source."],
          expectedAction: "Recheck the source before relying on it.",
          trigger: "A shared memory informs a commitment.",
          exceptions: ["The source is no longer current."],
          fallback: "Create a new proposal from a current frame.",
          reviewCondition: "Review when authority changes.",
          unresolvedItems: [],
          sourceFrameId: frame.id,
          sourceFrameVersion: frame.version,
          sourceManifestHash: frame.manifestHash,
          aiRunId: null,
          idempotencyKey: "v7b-clock-propose",
        },
      );
      expect(proposed.receipt.committedAt).toBe(currentTime.toISOString());
      const agreementId = proposed.agreement.id;
      if (!agreementId) throw new Error("Expected an Agreement ID.");
      for (const actor of [harness.maya, harness.daniel]) {
        const room = await harness.room.getRoom(actor.id, harness.caseId);
        const result = await agreement.decide(
          actor.id,
          harness.caseId,
          agreementId,
          {
            decision: "accept",
            expectedRoomVersion: room.roomVersion,
            expectedAgreementVersion: proposed.agreement.latestVersion,
            idempotencyKey: `v7b-clock-accept-${actor.id}`,
          },
        );
        expect(result.receipt.committedAt).toBe(currentTime.toISOString());
        if (actor.id === harness.maya.id) {
          expect(result.agreement.pending?.actorDecision).toBe("accept");
        } else {
          expect(result.agreement.active?.exactText).toBe(
            "Use shared context only while its authority remains valid.",
          );
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("[EMO-OUT-MEMORY-004][S14] withholds an in-flight frame when shared memory is withdrawn", async () => {
    const harness = await prepare(
      "in-flight-withdrawal",
      "case_limited_perspective",
    );
    const activated = await harness.shared.decideProposal(
      harness.maya.id,
      harness.caseId,
      harness.proposal.id,
      {
        expectedProposalVersion: 1,
        decision: "source_approve",
        idempotencyKey: "v7b-flight-source-approval",
      },
    );
    const item = activated.memory.shared.items[0]!;
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    let withdrawnDuringRun = false;
    const delayedFrame = createSharedFrameService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => currentTime,
      modelAdapterFactory: (fixture) =>
        createFakeModelAdapter({
          fixture,
          beforeComplete: async () => {
            await harness.shared.withdrawItem(
              harness.daniel.id,
              harness.caseId,
              item.id,
              {
                expectedItemVersion: item.version,
                idempotencyKey: "v7b-flight-partner-withdrawal",
              },
            );
            withdrawnDuringRun = true;
          },
        }),
    });
    await expect(
      delayedFrame.generate(harness.maya.id, harness.caseId, {
        expectedRoomVersion: room.roomVersion,
        expectedCharterVersion: room.charter.version,
        idempotencyKey: "v7b-flight-delayed-frame",
        fixture: "delayed_success",
      }),
    ).rejects.toMatchObject({ code: "retryable_failure" });
    expect(withdrawnDuringRun).toBe(true);
    expect(
      (await harness.room.getRoom(harness.maya.id, harness.caseId)).sharedFrame,
    ).toBeNull();
  });
});
