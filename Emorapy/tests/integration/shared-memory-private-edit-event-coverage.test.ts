import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, asc, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  operationReceipts,
  roomDomainEvents,
  sharedMemoryProposalDecisions,
  sharedMemoryProposalVersions,
} from "@/server/data/schema";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { decodeRoomEventCursor } from "@/server/domain/room/room-event-cursor";
import { createRoomEventService } from "@/server/domain/room/room-event-service";

import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  fixtureDecisionTokens,
  readPartnerDecisionToken,
} from "./support/shared-memory-decision-fixture";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const cursorSecret = "room-test-cursor-secret-with-sufficient-entropy";
const now = new Date("2026-07-20T23:00:00.000Z");

describe("Shared Memory private edit event coverage", () => {
  let connection: DatabaseConnection;
  const environment = parseTestDatabaseEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });
  afterAll(async () => {
    if (connection) await connection.close();
  });

  it("[ACTIVE-071] a partner's submitted correction stays historical across a private edit without a public Room event", async () => {
    const fixtureNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-${randomUUID()}`;
    const fixture = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace,
      now,
      keyPrefix: "memory-private-edit-event-coverage",
    });
    const shared = createSharedMemoryService({
      ...fixtureDecisionTokens,
      database: connection.database,
      fixtureNamespace,
      now: () => now,
    });
    const created = await shared.createProposal(
      fixture.maya.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          fixture.mayaLearning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: "memory-coverage-create-proposal",
      },
    );
    const proposal = created.memory.private.proposal;
    if (!proposal) throw new Error("Expected fictional source proposal.");
    await shared.decideProposal(fixture.maya.id, fixture.caseId, proposal.id, {
      expectedProposalVersion: proposal.version,
      decision: "source_approve",
      idempotencyKey: "memory-coverage-source-approve",
    });
    const accepted = await shared.decideProposal(
      fixture.daniel.id,
      fixture.caseId,
      proposal.id,
      {
        decisionToken: await readPartnerDecisionToken(
          shared,
          fixture.daniel.id,
          fixture.caseId,
          proposal.id,
        ),
        decision: "accept",
        idempotencyKey: "memory-coverage-partner-accept",
      },
    );
    const item = accepted.memory.shared.items.find(
      (candidate) => candidate.status === "active",
    );
    if (!item) throw new Error("Expected mutually accepted fictional item.");
    const submittedText = "FICTIONAL_PARTNER_SUBMITTED_CORRECTION";
    const correction = await shared.correctItem(
      fixture.daniel.id,
      fixture.caseId,
      item.id,
      {
        expectedItemVersion: item.version,
        exactText: submittedText,
        idempotencyKey: "memory-coverage-partner-correct",
      },
    );
    expect(correction.receipt.commandType).toBe("shared_memory.correct_item");
    const before = await shared.getMemory(fixture.daniel.id, fixture.caseId);
    const partnerProposal = before.shared.proposals.find(
      (entry) => entry.id === proposal.id,
    );
    expect(partnerProposal).toMatchObject({
      projection: "own_submitted_correction",
      status: "correction_pending",
      exactText: submittedText,
      availableActions: [],
    });
    expect(partnerProposal).not.toHaveProperty("version");
    const sourceCorrectionVersion = (
      await shared.getMemory(fixture.maya.id, fixture.caseId)
    ).private.proposal!.version;
    expect(
      before.shared.items.find((entry) => entry.id === item.id),
    ).toMatchObject({
      status: "correction_pending",
      exactText: item.exactText,
    });
    const beforeRoom = await fixture.room.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    const eventsBefore = await connection.database
      .select({
        id: roomDomainEvents.id,
        sequence: roomDomainEvents.eventSequence,
        type: roomDomainEvents.eventType,
      })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.fixtureNamespace, fixtureNamespace),
          eq(roomDomainEvents.caseId, fixture.caseId),
        ),
      )
      .orderBy(asc(roomDomainEvents.eventSequence));
    const decisionsBefore = await connection.database
      .select()
      .from(sharedMemoryProposalDecisions)
      .where(
        and(
          eq(sharedMemoryProposalDecisions.fixtureNamespace, fixtureNamespace),
          eq(sharedMemoryProposalDecisions.proposalId, proposal.id),
        ),
      )
      .orderBy(
        asc(sharedMemoryProposalDecisions.proposalVersion),
        asc(sharedMemoryProposalDecisions.actorUserId),
      );
    expect(decisionsBefore).toHaveLength(2);

    const privateText = "FICTIONAL_SOURCE_PRIVATE_EDIT_CANARY";
    const edited = await shared.editProposal(
      fixture.maya.id,
      fixture.caseId,
      proposal.id,
      {
        expectedProposalVersion: sourceCorrectionVersion,
        exactText: privateText,
        idempotencyKey: "memory-coverage-source-private-edit",
      },
    );
    expect(edited.memory.private.proposal).toMatchObject({
      version: sourceCorrectionVersion + 1,
      status: "correction_pending",
      exactText: privateText,
    });
    expect(edited.receipt).toMatchObject({
      commandType: "shared_memory.edit_proposal",
      resultingVersion: sourceCorrectionVersion + 1,
      idempotencyStatus: "created",
    });

    const after = await shared.getMemory(fixture.daniel.id, fixture.caseId);
    expect(
      after.shared.proposals.find((entry) => entry.id === proposal.id),
    ).toEqual(partnerProposal);
    expect(JSON.stringify(after)).not.toContain(privateText);
    expect(
      after.shared.items.find((entry) => entry.id === item.id),
    ).toMatchObject({
      status: "correction_pending",
      exactText: item.exactText,
    });
    const afterRoom = await fixture.room.getRoom(
      fixture.daniel.id,
      fixture.caseId,
    );
    expect(afterRoom.roomVersion).toBe(beforeRoom.roomVersion);
    const beforePosition = decodeRoomEventCursor(
      cursorSecret,
      fixture.daniel.id,
      beforeRoom.roomId,
      beforeRoom.eventCursor,
    );
    const afterPosition = decodeRoomEventCursor(
      cursorSecret,
      fixture.daniel.id,
      afterRoom.roomId,
      afterRoom.eventCursor,
    );
    expect(afterPosition.eventSequence).toBe(beforePosition.eventSequence);
    expect(afterPosition.boundaryEventId).toBe(beforePosition.boundaryEventId);
    const eventService = createRoomEventService({
      database: connection.database,
      fixtureNamespace,
      cursorSecret,
      now: () => now,
    });
    expect(
      await eventService.readEventsByRoomId(
        fixture.daniel.id,
        beforeRoom.roomId,
        beforeRoom.eventCursor,
      ),
    ).toMatchObject({ kind: "events", events: [] });
    const eventsAfter = await connection.database
      .select({
        id: roomDomainEvents.id,
        sequence: roomDomainEvents.eventSequence,
        type: roomDomainEvents.eventType,
      })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.fixtureNamespace, fixtureNamespace),
          eq(roomDomainEvents.caseId, fixture.caseId),
        ),
      )
      .orderBy(asc(roomDomainEvents.eventSequence));
    expect(eventsAfter).toEqual(eventsBefore);
    const decisionsAfter = await connection.database
      .select()
      .from(sharedMemoryProposalDecisions)
      .where(
        and(
          eq(sharedMemoryProposalDecisions.fixtureNamespace, fixtureNamespace),
          eq(sharedMemoryProposalDecisions.proposalId, proposal.id),
        ),
      )
      .orderBy(
        asc(sharedMemoryProposalDecisions.proposalVersion),
        asc(sharedMemoryProposalDecisions.actorUserId),
      );
    expect(decisionsAfter).toEqual(decisionsBefore);
    const [persistedVersion] = await connection.database
      .select()
      .from(sharedMemoryProposalVersions)
      .where(
        and(
          eq(sharedMemoryProposalVersions.fixtureNamespace, fixtureNamespace),
          eq(sharedMemoryProposalVersions.proposalId, proposal.id),
          eq(sharedMemoryProposalVersions.version, sourceCorrectionVersion + 1),
        ),
      );
    expect(persistedVersion).toMatchObject({
      createdByUserId: fixture.maya.id,
      exactText: privateText,
      operationId: edited.receipt.operationId,
    });
    const [receipt] = await connection.database
      .select()
      .from(operationReceipts)
      .where(eq(operationReceipts.id, edited.receipt.operationId));
    expect(receipt).toMatchObject({
      actorUserId: fixture.maya.id,
      commandType: "shared_memory.edit_proposal",
      targetId: proposal.id,
      resultingVersion: sourceCorrectionVersion + 1,
    });
  });
});
