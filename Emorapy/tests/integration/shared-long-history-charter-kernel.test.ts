import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  operationReceipts,
  repairCases,
  relationships,
  roomMessages,
  roomSharedLongHistoryCharterDecisions,
  roomSharedLongHistoryCharterParticipants,
  roomSharedLongHistoryCharters,
  users,
} from "@/server/data/schema";
import { createRoomMessageFutureAiUseService } from "@/server/domain/room/room-message-future-ai-use-service";
import { createSharedLongHistoryCharterService } from "@/server/domain/room/shared-long-history-charter-service";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const baselineTime = new Date("2026-08-04T10:00:00.000Z");

describe("CTX-004B1 Shared long-history charter kernel", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-ctx004b1-${randomUUID()}`;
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
    return createActiveRoomHarness({
      connection,
      fixtureNamespace: `${runNamespace}-${label}-${harnessIndex}`,
      now: baselineTime,
      keyPrefix: `ctx004b1-${label}-${harnessIndex}`,
    });
  }

  function service(
    harness: Awaited<ReturnType<typeof createHarness>>,
    currentTime: () => Date,
  ) {
    return createSharedLongHistoryCharterService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: currentTime,
    });
  }

  async function approveBoth(
    charterService: ReturnType<typeof createSharedLongHistoryCharterService>,
    harness: Awaited<ReturnType<typeof createHarness>>,
    proposal: Awaited<ReturnType<typeof charterService.propose>>,
    order: "maya_first" | "daniel_first",
    key: string,
  ) {
    const actors =
      order === "maya_first"
        ? [harness.maya.id, harness.daniel.id]
        : [harness.daniel.id, harness.maya.id];
    const first = await charterService.decide(
      actors[0]!,
      harness.caseId,
      proposal.charter.id,
      {
        charterVersion: proposal.charter.version,
        proposalHash: proposal.charter.proposalHash,
        decision: "approve",
        idempotencyKey: `${key}-first-approve`,
      },
    );
    expect(first.charter.status).toBe("pending");
    return charterService.decide(
      actors[1]!,
      harness.caseId,
      proposal.charter.id,
      {
        charterVersion: proposal.charter.version,
        proposalHash: proposal.charter.proposalHash,
        decision: "approve",
        idempotencyKey: `${key}-second-approve`,
      },
    );
  }

  it.each(["maya_first", "daniel_first"] as const)(
    "[EMO-CTX-SHR-HISTORY-001][002][003] assigns the first post-acceptance sequence after %s bilateral approval",
    async (order) => {
      const harness = await createHarness(`boundary-${order}`);
      const charterService = service(harness, () => baselineTime);
      const proposal = await charterService.propose(
        harness.maya.id,
        harness.caseId,
        {
          retrospectiveGrant: null,
          expiresAt: new Date(baselineTime.getTime() + 86_400_000),
          reviewAt: new Date(baselineTime.getTime() + 43_200_000),
          idempotencyKey: `ctx004b1-${order}-proposal`,
        },
      );
      expect(proposal.charter).toMatchObject({
        status: "pending",
        authorityState: "pending",
        purpose: "shared_conversation",
        taskId: "AI-SHR-CONVERSE-001",
        operationClass: "direct_mention",
        prospectiveStartSequence: null,
        retrospectiveGrant: null,
      });
      expect(proposal.charter.participants).toHaveLength(2);
      expect(
        proposal.charter.participants.map((entry) => entry.participantSlot),
      ).toEqual(["participant_slot_1", "participant_slot_2"]);
      expect(
        await charterService.getCurrent(harness.daniel.id, harness.caseId),
      ).toEqual(proposal.charter);

      const beforeAcceptanceId = randomUUID();
      await harness.room.sendMessage(harness.maya.id, harness.caseId, {
        text: "This message predates final long-history acceptance.",
        clientMessageId: beforeAcceptanceId,
        facilitatorRequested: false,
        idempotencyKey: `ctx004b1-${order}-before`,
      });
      const [beforeAcceptance] = await connection.database
        .select({ sequence: roomMessages.messageSequence })
        .from(roomMessages)
        .where(eq(roomMessages.id, beforeAcceptanceId));

      const effective = await approveBoth(
        charterService,
        harness,
        proposal,
        order,
        `ctx004b1-${order}`,
      );
      expect(effective.charter.status).toBe("effective");
      expect(effective.charter.authorityState).toBe("effective");
      expect(effective.charter.prospectiveStartSequence).toBe(
        beforeAcceptance!.sequence! + 1,
      );

      const firstProspectiveId = randomUUID();
      await harness.room.sendMessage(harness.daniel.id, harness.caseId, {
        text: "This is the first prospectively governed exact message.",
        clientMessageId: firstProspectiveId,
        facilitatorRequested: false,
        idempotencyKey: `ctx004b1-${order}-after`,
      });
      const [firstProspective] = await connection.database
        .select({ sequence: roomMessages.messageSequence })
        .from(roomMessages)
        .where(eq(roomMessages.id, firstProspectiveId));
      expect(firstProspective!.sequence).toBe(
        effective.charter.prospectiveStartSequence,
      );
      const [caseScope] = await connection.database
        .select({ relationshipId: repairCases.relationshipId })
        .from(repairCases)
        .where(eq(repairCases.id, harness.caseId));
      await connection.database
        .update(relationships)
        .set({ version: effective.charter.participantSetVersion + 1 })
        .where(eq(relationships.id, caseScope!.relationshipId));
      expect(
        await charterService.getCurrent(harness.maya.id, harness.caseId),
      ).toMatchObject({
        status: "effective",
        authorityState: "stale_participant_set",
      });
    },
  );

  it("[EMO-CTX-SHR-HISTORY-004][005] binds one exact effective 004A retrospective grant and rejects expiry drift", async () => {
    const harness = await createHarness("retrospective");
    const initial = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const listen = await harness.room.proposeCharter(
      harness.maya.id,
      harness.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: initial.roomVersion,
        expectedEffectiveCharterVersion: initial.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: "ctx004b1-listen",
      },
    );
    const oldMessageId = randomUUID();
    await harness.room.sendMessage(harness.maya.id, harness.caseId, {
      text: "Exact Human Only message requiring retrospective authority.",
      clientMessageId: oldMessageId,
      expectedRoomVersion: listen.room.roomVersion,
      facilitatorRequested: false,
      idempotencyKey: "ctx004b1-old-message",
    });
    const [oldMessage] = await connection.database
      .select({ sequence: roomMessages.messageSequence })
      .from(roomMessages)
      .where(eq(roomMessages.id, oldMessageId));
    const current = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const mentionProposal = await harness.room.proposeCharter(
      harness.maya.id,
      harness.caseId,
      {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: current.roomVersion,
        expectedEffectiveCharterVersion: current.charter.version,
        expectedPendingCharterVersion: null,
        idempotencyKey: "ctx004b1-mention-proposal",
      },
    );
    await harness.room.decideCharter(
      harness.daniel.id,
      harness.caseId,
      mentionProposal.room.pendingCharter!.version,
      {
        decision: "approve",
        expectedRoomVersion: mentionProposal.room.roomVersion,
        expectedEffectiveCharterVersion: current.charter.version,
        expectedPendingCharterVersion:
          mentionProposal.room.pendingCharter!.version,
        idempotencyKey: "ctx004b1-mention-approve",
      },
    );
    const futureUse = createRoomMessageFutureAiUseService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => baselineTime,
    });
    const grant = await futureUse.proposeRetrospectiveGrant(
      harness.maya.id,
      harness.caseId,
      {
        purpose: "shared_conversation",
        fromSequence: oldMessage!.sequence!,
        throughSequence: oldMessage!.sequence!,
        expiresAt: new Date(baselineTime.getTime() + 3_600_000),
        idempotencyKey: "ctx004b1-retrospective-proposal",
      },
    );
    await futureUse.decideRetrospectiveGrant(
      harness.maya.id,
      harness.caseId,
      grant.grant.id,
      {
        grantVersion: grant.grant.version,
        proposalHash: grant.grant.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b1-retrospective-maya",
      },
    );
    await futureUse.decideRetrospectiveGrant(
      harness.daniel.id,
      harness.caseId,
      grant.grant.id,
      {
        grantVersion: grant.grant.version,
        proposalHash: grant.grant.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b1-retrospective-daniel",
      },
    );
    let currentTime = baselineTime;
    const charterService = service(harness, () => currentTime);
    const proposal = await charterService.propose(
      harness.daniel.id,
      harness.caseId,
      {
        retrospectiveGrant: {
          id: grant.grant.id,
          version: grant.grant.version,
        },
        expiresAt: new Date(baselineTime.getTime() + 7_200_000),
        reviewAt: null,
        idempotencyKey: "ctx004b1-charter-retrospective",
      },
    );
    expect(proposal.charter.retrospectiveGrant).toMatchObject({
      id: grant.grant.id,
      version: grant.grant.version,
      fromSequence: oldMessage!.sequence,
      throughSequence: oldMessage!.sequence,
      sourceCount: 1,
    });
    await charterService.decide(
      harness.maya.id,
      harness.caseId,
      proposal.charter.id,
      {
        charterVersion: proposal.charter.version,
        proposalHash: proposal.charter.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b1-charter-first-approval",
      },
    );
    const effective = await charterService.decide(
      harness.daniel.id,
      harness.caseId,
      proposal.charter.id,
      {
        charterVersion: proposal.charter.version,
        proposalHash: proposal.charter.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b1-charter-second-approval",
      },
    );
    expect(effective.charter.authorityState).toBe("effective");
    currentTime = new Date(baselineTime.getTime() + 3_600_001);
    expect(
      await charterService.getCurrent(harness.maya.id, harness.caseId),
    ).toMatchObject({
      status: "effective",
      authorityState: "stale_retrospective_grant",
    });
  });

  it("[EMO-CTX-SHR-HISTORY-006][007] rejects exactly, expires pending state, and permits a fresh proposal", async () => {
    const harness = await createHarness("terminal");
    let currentTime = baselineTime;
    const charterService = service(harness, () => currentTime);
    const rejectedProposal = await charterService.propose(
      harness.maya.id,
      harness.caseId,
      {
        retrospectiveGrant: null,
        expiresAt: new Date(baselineTime.getTime() + 3_600_000),
        reviewAt: null,
        idempotencyKey: "ctx004b1-reject-proposal",
      },
    );
    const rejected = await charterService.decide(
      harness.daniel.id,
      harness.caseId,
      rejectedProposal.charter.id,
      {
        charterVersion: rejectedProposal.charter.version,
        proposalHash: rejectedProposal.charter.proposalHash,
        decision: "reject",
        idempotencyKey: "ctx004b1-reject-decision",
      },
    );
    expect(rejected.charter.status).toBe("rejected");

    const expiringProposal = await charterService.propose(
      harness.daniel.id,
      harness.caseId,
      {
        retrospectiveGrant: null,
        expiresAt: new Date(baselineTime.getTime() + 1_000),
        reviewAt: null,
        idempotencyKey: "ctx004b1-expire-proposal",
      },
    );
    currentTime = new Date(baselineTime.getTime() + 1_001);
    expect(
      await charterService.getCurrent(harness.maya.id, harness.caseId),
    ).toMatchObject({ id: expiringProposal.charter.id, status: "expired" });
    const fresh = await charterService.propose(
      harness.maya.id,
      harness.caseId,
      {
        retrospectiveGrant: null,
        expiresAt: new Date(currentTime.getTime() + 3_600_000),
        reviewAt: null,
        idempotencyKey: "ctx004b1-post-expiry-proposal",
      },
    );
    expect(fresh.charter).toMatchObject({
      status: "pending",
      version: expiringProposal.charter.version + 1,
    });
    const [persistedExpired] = await connection.database
      .select({ status: roomSharedLongHistoryCharters.status })
      .from(roomSharedLongHistoryCharters)
      .where(eq(roomSharedLongHistoryCharters.id, expiringProposal.charter.id));
    expect(persistedExpired!.status).toBe("expired");
  });

  it("[EMO-CTX-SHR-HISTORY-008][009] supports reason-free unilateral reduction and exact replay", async () => {
    const harness = await createHarness("withdrawal");
    const charterService = service(harness, () => baselineTime);
    const proposal = await charterService.propose(
      harness.maya.id,
      harness.caseId,
      {
        retrospectiveGrant: null,
        expiresAt: new Date(baselineTime.getTime() + 86_400_000),
        reviewAt: null,
        idempotencyKey: "ctx004b1-withdraw-proposal",
      },
    );
    const effective = await approveBoth(
      charterService,
      harness,
      proposal,
      "daniel_first",
      "ctx004b1-withdraw",
    );
    const [decision] = await connection.database
      .select()
      .from(roomSharedLongHistoryCharterDecisions)
      .where(
        eq(
          roomSharedLongHistoryCharterDecisions.charterId,
          effective.charter.id,
        ),
      )
      .limit(1);
    await expect(
      connection.database
        .update(roomSharedLongHistoryCharterDecisions)
        .set({ decision: "reject" })
        .where(eq(roomSharedLongHistoryCharterDecisions.id, decision!.id)),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/decisions are append-only/) },
    });
    const withdrawalInput = {
      charterVersion: effective.charter.version,
      proposalHash: effective.charter.proposalHash,
      expectedCapabilityRevision: effective.charter.capabilityRevision,
      idempotencyKey: "ctx004b1-reason-free-withdrawal",
    };
    const withdrawn = await charterService.withdraw(
      harness.maya.id,
      harness.caseId,
      effective.charter.id,
      withdrawalInput,
    );
    expect(withdrawn.charter).toMatchObject({
      status: "withdrawn",
      capabilityRevision: effective.charter.capabilityRevision + 1,
      prospectiveStartSequence: effective.charter.prospectiveStartSequence,
    });
    expect(withdrawn.charter).not.toHaveProperty("withdrawalReason");
    const replay = await charterService.withdraw(
      harness.maya.id,
      harness.caseId,
      effective.charter.id,
      withdrawalInput,
    );
    expect(replay.receipt).toMatchObject({
      operationId: withdrawn.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    await expect(
      charterService.withdraw(
        harness.maya.id,
        harness.caseId,
        effective.charter.id,
        {
          ...withdrawalInput,
          expectedCapabilityRevision:
            withdrawalInput.expectedCapabilityRevision + 1,
        },
      ),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
  });

  it("[EMO-CTX-SHR-HISTORY-010] fails participant drift closed and enforces append-only authority", async () => {
    const harness = await createHarness("guards");
    const charterService = service(harness, () => baselineTime);
    const proposal = await charterService.propose(
      harness.maya.id,
      harness.caseId,
      {
        retrospectiveGrant: null,
        expiresAt: new Date(baselineTime.getTime() + 86_400_000),
        reviewAt: null,
        idempotencyKey: "ctx004b1-guard-proposal",
      },
    );
    const [participant] = await connection.database
      .select()
      .from(roomSharedLongHistoryCharterParticipants)
      .where(
        eq(
          roomSharedLongHistoryCharterParticipants.charterId,
          proposal.charter.id,
        ),
      )
      .limit(1);
    await expect(
      connection.database
        .update(roomSharedLongHistoryCharterParticipants)
        .set({ participantVersion: participant!.participantVersion + 1 })
        .where(
          and(
            eq(
              roomSharedLongHistoryCharterParticipants.charterId,
              proposal.charter.id,
            ),
            eq(
              roomSharedLongHistoryCharterParticipants.participantUserId,
              participant!.participantUserId,
            ),
          ),
        ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/snapshots are append-only/) },
    });
    await expect(
      connection.database
        .update(roomSharedLongHistoryCharters)
        .set({
          status: "effective",
          prospectiveStartSequence: 1,
          effectiveAt: baselineTime,
        })
        .where(eq(roomSharedLongHistoryCharters.id, proposal.charter.id)),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/transition is unauthorized/) },
    });
    await expect(
      connection.database
        .update(operationReceipts)
        .set({ committedAt: new Date(baselineTime.getTime() + 1) })
        .where(eq(operationReceipts.id, proposal.receipt.operationId)),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/receipt is immutable/) },
    });

    const [caseScope] = await connection.database
      .select({ relationshipId: repairCases.relationshipId })
      .from(repairCases)
      .where(eq(repairCases.id, harness.caseId));
    await connection.database
      .update(relationships)
      .set({ version: proposal.charter.participantSetVersion + 1 })
      .where(eq(relationships.id, caseScope!.relationshipId));
    await expect(
      charterService.decide(
        harness.daniel.id,
        harness.caseId,
        proposal.charter.id,
        {
          charterVersion: proposal.charter.version,
          proposalHash: proposal.charter.proposalHash,
          decision: "approve",
          idempotencyKey: "ctx004b1-drifted-decision",
        },
      ),
    ).rejects.toMatchObject({
      code: "stale_version",
      currentState: "participant_set_changed",
    });
    const outsiderId = randomUUID();
    await connection.database.insert(users).values({
      id: outsiderId,
      fixtureKey: `ctx004b1-outsider-${outsiderId}`,
      displayName: "Outsider",
      avatarKey: "outsider",
      fixtureNamespace: harness.fixtureNamespace,
    });
    await expect(
      charterService.decide(outsiderId, harness.caseId, proposal.charter.id, {
        charterVersion: proposal.charter.version,
        proposalHash: proposal.charter.proposalHash,
        decision: "approve",
        idempotencyKey: "ctx004b1-outsider-decision",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(
      await connection.database
        .select()
        .from(roomSharedLongHistoryCharterDecisions)
        .where(
          eq(
            roomSharedLongHistoryCharterDecisions.charterId,
            proposal.charter.id,
          ),
        ),
    ).toHaveLength(0);
  });
});
