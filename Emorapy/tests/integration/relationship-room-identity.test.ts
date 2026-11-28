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
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  caseInvitationVersions,
  caseParticipants,
  repairCases,
  relationshipRoomPreferences,
  relationshipRooms,
  roomCharterDecisions,
  roomCharterVersions,
  sharedFrames,
} from "@/server/data/schema";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createStructuredReflectionService } from "@/server/domain/case/structured-reflection-service";
import { createContextCapsuleService } from "@/server/domain/consent/context-capsule-service";
import { createInvitationService } from "@/server/domain/invitation/invitation-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { createRoomEventService } from "@/server/domain/room/room-event-service";
import { createRoomPreferenceService } from "@/server/domain/room/room-preference-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSafetyService } from "@/server/domain/safety/safety-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-21T12:00:00.000Z");

describe("relationship Room identity foundation", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-room-identity-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness() {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );

    if (!maya || !daniel) {
      throw new Error("Expected both fictional principals.");
    }

    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Room identity partners",
      expiresAt: new Date("2026-07-28T12:00:00.000Z"),
      idempotencyKey: `room-identity-link-${harnessIndex}`,
    });
    await relationshipService.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    const linked = await relationshipService.decideProposal(
      daniel.id,
      proposal.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      },
    );
    const relationshipId = linked.proposal.relationshipId;

    if (!relationshipId) {
      throw new Error("Expected a linked relationship.");
    }

    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => initialTime,
    });
    const idempotencyKey = `room-identity-case-${harnessIndex}`;
    const caseInput = {
      privateTitle: "Room identity preparation",
      neutralTopic: "A plan that changed",
      incidentPrompt: "ROOM_IDENTITY_PRIVATE_INCIDENT",
      desiredOutcome: "ROOM_IDENTITY_PRIVATE_OUTCOME",
      readiness: "drafting" as const,
      idempotencyKey,
    };
    const created = await caseService.createCase(maya.id, caseInput);

    return {
      caseInput,
      caseService,
      created,
      daniel,
      fixtureNamespace,
      maya,
      relationshipId,
    };
  }

  it("persists one stable Room per Case with independent zero sequences", async () => {
    const harness = await createHarness();
    const replayed = await harness.caseService.createCase(
      harness.maya.id,
      harness.caseInput,
    );

    expect(replayed.case.id).toBe(harness.created.case.id);

    const rooms = await connection.database
      .select()
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.caseId, harness.created.case.id),
          eq(relationshipRooms.fixtureNamespace, harness.fixtureNamespace),
        ),
      );

    expect(rooms).toHaveLength(1);
    expect(rooms[0]).toMatchObject({
      caseId: harness.created.case.id,
      relationshipId: harness.relationshipId,
      fixtureNamespace: harness.fixtureNamespace,
      messageSequence: 0,
      eventSequence: 0,
    });
    expect(rooms[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    await expect(
      connection.database.insert(relationshipRooms).values({
        id: randomUUID(),
        caseId: harness.created.case.id,
        relationshipId: harness.relationshipId,
        fixtureNamespace: harness.fixtureNamespace,
        messageSequence: 0,
        eventSequence: 0,
      }),
    ).rejects.toThrow();
  });

  it("keeps archive preference identity and state actor-local", async () => {
    const harness = await createHarness();
    const foreign = await createHarness();
    const [room] = await connection.database
      .select({ id: relationshipRooms.id })
      .from(relationshipRooms)
      .where(eq(relationshipRooms.caseId, harness.created.case.id))
      .limit(1);

    if (!room) {
      throw new Error("Expected the Case Room.");
    }

    await connection.database.insert(relationshipRoomPreferences).values([
      {
        roomId: room.id,
        userId: harness.maya.id,
        fixtureNamespace: harness.fixtureNamespace,
      },
      {
        roomId: room.id,
        userId: harness.daniel.id,
        fixtureNamespace: harness.fixtureNamespace,
      },
    ]);

    await connection.database
      .update(relationshipRoomPreferences)
      .set({ archivedAt: initialTime, version: 2, updatedAt: initialTime })
      .where(
        and(
          eq(relationshipRoomPreferences.roomId, room.id),
          eq(relationshipRoomPreferences.userId, harness.maya.id),
          eq(
            relationshipRoomPreferences.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
      );

    const preferences = await connection.database
      .select()
      .from(relationshipRoomPreferences)
      .where(eq(relationshipRoomPreferences.roomId, room.id));
    const mayaPreference = preferences.find(
      (preference) => preference.userId === harness.maya.id,
    );
    const danielPreference = preferences.find(
      (preference) => preference.userId === harness.daniel.id,
    );

    expect(preferences).toHaveLength(2);
    expect(mayaPreference).toMatchObject({
      archivedAt: initialTime,
      version: 2,
    });
    expect(danielPreference).toMatchObject({
      archivedAt: null,
      version: 1,
    });

    await expect(
      connection.database.insert(relationshipRoomPreferences).values({
        roomId: room.id,
        userId: harness.maya.id,
        fixtureNamespace: harness.fixtureNamespace,
      }),
    ).rejects.toThrow();

    await expect(
      connection.database.insert(relationshipRoomPreferences).values({
        roomId: room.id,
        userId: foreign.maya.id,
        fixtureNamespace: harness.fixtureNamespace,
      }),
    ).rejects.toThrow();
  });

  it("denies same-namespace non-participant archive mutation without changing discovery state", async () => {
    const harness = await createHarness();
    const [room] = await connection.database
      .select({ id: relationshipRooms.id })
      .from(relationshipRooms)
      .where(eq(relationshipRooms.caseId, harness.created.case.id))
      .limit(1);

    if (!room) {
      throw new Error("Expected the Case Room.");
    }

    const preferences = createRoomPreferenceService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    let denial: unknown;

    try {
      await preferences.setArchived(harness.daniel.id, room.id, {
        archived: true,
        expectedVersion: 0,
      });
    } catch (error) {
      denial = error;
    }

    expect(denial).toBeInstanceOf(ApplicationError);
    expect((denial as ApplicationError).code).toBe("not_found");
    expect(
      await connection.database
        .select()
        .from(relationshipRoomPreferences)
        .where(eq(relationshipRoomPreferences.roomId, room.id)),
    ).toEqual([]);

    const archived = await preferences.setArchived(harness.maya.id, room.id, {
      archived: true,
      expectedVersion: 0,
    });
    expect(archived).toMatchObject({
      roomId: room.id,
      archivedAt: initialTime.toISOString(),
      version: 1,
    });
    expect(
      await harness.caseService.listActiveCaseSummaries(harness.maya.id),
    ).toEqual([
      expect.objectContaining({
        id: harness.created.case.id,
        roomId: room.id,
        archivedAt: initialTime.toISOString(),
        archiveVersion: 1,
      }),
    ]);

    const unarchived = await preferences.setArchived(harness.maya.id, room.id, {
      archived: false,
      expectedVersion: 1,
    });
    expect(unarchived).toMatchObject({
      roomId: room.id,
      archivedAt: null,
      version: 2,
    });

    await expect(
      preferences.setArchived(harness.maya.id, room.id, {
        archived: true,
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
      currentVersion: 2,
    });
  });

  it("rejects Room compatibility pairs from another Relationship or namespace", async () => {
    const primary = await createHarness();
    const foreign = await createHarness();
    const [room] = await connection.database
      .select({ id: relationshipRooms.id })
      .from(relationshipRooms)
      .where(eq(relationshipRooms.caseId, primary.created.case.id))
      .limit(1);

    if (!room) {
      throw new Error("Expected the primary Case Room.");
    }

    await expect(
      connection.database
        .update(relationshipRooms)
        .set({ relationshipId: foreign.relationshipId })
        .where(eq(relationshipRooms.id, room.id)),
    ).rejects.toThrow();

    await expect(
      connection.database
        .update(relationshipRooms)
        .set({ fixtureNamespace: foreign.fixtureNamespace })
        .where(eq(relationshipRooms.id, room.id)),
    ).rejects.toThrow();

    const [unchanged] = await connection.database
      .select()
      .from(relationshipRooms)
      .where(eq(relationshipRooms.id, room.id));
    expect(unchanged).toMatchObject({
      caseId: primary.created.case.id,
      relationshipId: primary.relationshipId,
      fixtureNamespace: primary.fixtureNamespace,
    });
  });

  it("opens progressive human chat immediately under the invitee-selected Room mode", async () => {
    const harness = await createHarness();
    const draft = await harness.caseService.createRoomDraft(harness.maya.id, {
      neutralTopic: "A plan that changed",
      idempotencyKey: `progressive-room-${harnessIndex}`,
    });
    const roomService = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: "progressive-room-cursor-secret-32-chars",
      now: () => initialTime,
    });

    await expect(
      roomService.getRoom(harness.daniel.id, draft.case.id),
    ).rejects.toMatchObject({ code: "not_found" });

    const invitationService = createInvitationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const sent = await invitationService.send(harness.maya.id, draft.case.id, {
      expectedCaseVersion: draft.case.version,
      expiresAt: new Date("2026-07-28T12:00:00.000Z"),
      idempotencyKey: `progressive-invite-${harnessIndex}`,
    });
    expect(sent.invitation.initialRoomMode).toBe("mention");

    const recipient = await invitationService.getForRecipient(
      harness.daniel.id,
      sent.invitation.id,
    );
    expect(recipient.initialRoomMode).toBe("mention");
    const joined = await invitationService.decide(
      harness.daniel.id,
      sent.invitation.id,
      {
        invitationVersion: sent.invitation.version,
        decision: "join",
        roomMode: "mention",
        idempotencyKey: `progressive-join-${harnessIndex}`,
      },
    );
    expect(joined.invitation.status).toBe("joined");

    const [mayaMessage, danielMessage] = await Promise.all([
      roomService.sendMessage(harness.maya.id, draft.case.id, {
        text: "I would like to understand what changed.",
        clientMessageId: randomUUID(),
        facilitatorRequested: false,
        idempotencyKey: `progressive-maya-message-${harnessIndex}`,
      }),
      roomService.sendMessage(harness.daniel.id, draft.case.id, {
        text: "I can explain what I understood.",
        clientMessageId: randomUUID(),
        facilitatorRequested: false,
        idempotencyKey: `progressive-daniel-message-${harnessIndex}`,
      }),
    ]);

    expect(
      [
        mayaMessage.room.messages.length,
        danielMessage.room.messages.length,
      ].sort(),
    ).toEqual([1, 2]);
    const finalRoom = await roomService.getRoom(harness.maya.id, draft.case.id);
    const [canonicalRoom] = await connection.database
      .select({ id: relationshipRooms.id })
      .from(relationshipRooms)
      .where(
        and(
          eq(relationshipRooms.caseId, draft.case.id),
          eq(relationshipRooms.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(finalRoom.roomId).toBe(canonicalRoom?.id);
    if (!canonicalRoom) throw new Error("Expected the canonical Room.");
    await expect(
      roomService.getRoomById(harness.maya.id, canonicalRoom.id),
    ).resolves.toEqual(finalRoom);
    expect(finalRoom.charter.mode).toBe("mention");
    expect(finalRoom.messages.map((message) => message.text).sort()).toEqual([
      "I can explain what I understood.",
      "I would like to understand what changed.",
    ]);
    const [mayaSummaries, danielSummaries] = await Promise.all([
      harness.caseService.listActiveCaseSummaries(harness.maya.id),
      harness.caseService.listActiveCaseSummaries(harness.daniel.id),
    ]);
    for (const summaries of [mayaSummaries, danielSummaries]) {
      expect(summaries).toContainEqual(
        expect.objectContaining({
          id: draft.case.id,
          roomId: canonicalRoom?.id,
          neutralTopic: "A plan that changed",
          publicStage: "Room active",
          nextAction: "Open Room",
        }),
      );
    }
    for (const summaries of [mayaSummaries, danielSummaries]) {
      expect(
        summaries
          .find((summary) => summary.id === draft.case.id)
          ?.participantNames?.slice()
          .sort(),
      ).toEqual([harness.maya.displayName, harness.daniel.displayName].sort());
    }
    const safetyService = createSafetyService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    await expect(
      Promise.all([
        safetyService.getSafety(harness.maya.id, draft.case.id),
        safetyService.getSafety(harness.daniel.id, draft.case.id),
      ]),
    ).resolves.toEqual([
      expect.objectContaining({ state: "ordinary_flow", check: null }),
      expect.objectContaining({ state: "ordinary_flow", check: null }),
    ]);

    for (let sequence = 3; sequence <= 55; sequence += 1) {
      const actor = sequence % 2 === 0 ? harness.maya : harness.daniel;
      await roomService.sendMessageByRoomId(actor.id, canonicalRoom.id, {
        text: `Message ${String(sequence).padStart(2, "0")}`,
        clientMessageId: randomUUID(),
        facilitatorRequested: false,
        idempotencyKey: `progressive-page-${harnessIndex}-${sequence}`,
      });
    }
    const latestPage = await roomService.getRoomById(
      harness.maya.id,
      canonicalRoom.id,
    );
    expect(latestPage.messages).toHaveLength(50);
    expect(latestPage.messages[0]?.text).toBe("Message 06");
    expect(latestPage.messages.at(-1)?.text).toBe("Message 55");
    expect(latestPage.olderCursor).toBeTruthy();
    expect(latestPage.nextCursor).toBe(latestPage.olderCursor);
    const olderPage = await roomService.getRoom(
      harness.maya.id,
      draft.case.id,
      latestPage.olderCursor!,
    );
    expect(
      olderPage.messages
        .slice(0, 2)
        .map((message) => message.text)
        .sort(),
    ).toEqual([
      "I can explain what I understood.",
      "I would like to understand what changed.",
    ]);
    expect(olderPage.messages.slice(2).map((message) => message.text)).toEqual([
      "Message 03",
      "Message 04",
      "Message 05",
    ]);
    expect(olderPage.olderCursor).toBeNull();
    await expect(
      roomService.getRoomById(
        harness.daniel.id,
        canonicalRoom.id,
        latestPage.olderCursor!,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });

    const humanOnlyDraft = await harness.caseService.createRoomDraft(
      harness.maya.id,
      {
        neutralTopic: "A shared responsibility",
        idempotencyKey: `progressive-human-room-${harnessIndex}`,
      },
    );
    const humanOnlySent = await invitationService.send(
      harness.maya.id,
      humanOnlyDraft.case.id,
      {
        expectedCaseVersion: humanOnlyDraft.case.version,
        expiresAt: new Date("2026-07-28T12:00:00.000Z"),
        idempotencyKey: `progressive-human-invite-${harnessIndex}`,
      },
    );
    await invitationService.decide(
      harness.daniel.id,
      humanOnlySent.invitation.id,
      {
        invitationVersion: humanOnlySent.invitation.version,
        decision: "join",
        roomMode: "human_only",
        idempotencyKey: `progressive-human-join-${harnessIndex}`,
      },
    );
    const humanOnlyMessage = await roomService.sendMessage(
      harness.maya.id,
      humanOnlyDraft.case.id,
      {
        text: "We can keep this conversation between us.",
        clientMessageId: randomUUID(),
        facilitatorRequested: false,
        idempotencyKey: `progressive-human-message-${harnessIndex}`,
      },
    );
    expect(humanOnlyMessage.room.charter.mode).toBe("listen");
    await expect(
      roomService.sendMessage(harness.daniel.id, humanOnlyDraft.case.id, {
        text: "@Emorapy please join",
        clientMessageId: randomUUID(),
        facilitatorRequested: true,
        idempotencyKey: `progressive-human-ai-${harnessIndex}`,
      }),
    ).rejects.toMatchObject({ code: "charter_required" });
    expect(
      (await roomService.getRoom(harness.daniel.id, humanOnlyDraft.case.id))
        .messages,
    ).toHaveLength(1);

    const [progressiveRoot] = await connection.database
      .select({
        privateTitle: repairCases.privateTitle,
        incidentPromptPrivate: repairCases.incidentPromptPrivate,
        desiredOutcomePrivate: repairCases.desiredOutcomePrivate,
      })
      .from(repairCases)
      .where(eq(repairCases.id, draft.case.id));
    expect(progressiveRoot).toEqual({
      privateTitle: null,
      incidentPromptPrivate: null,
      desiredOutcomePrivate: null,
    });
  });

  it("keeps post-entry private preparation owner-isolated without reducing Room participation", async () => {
    const harness = await createHarness();
    const draft = await harness.caseService.createRoomDraft(harness.maya.id, {
      neutralTopic: "A plan that changed",
      idempotencyKey: `post-entry-private-room-${harnessIndex}`,
    });
    const invitationService = createInvitationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const sent = await invitationService.send(harness.maya.id, draft.case.id, {
      expectedCaseVersion: draft.case.version,
      expiresAt: new Date("2026-07-28T12:00:00.000Z"),
      idempotencyKey: `post-entry-private-invite-${harnessIndex}`,
    });
    await invitationService.decide(harness.daniel.id, sent.invitation.id, {
      invitationVersion: sent.invitation.version,
      decision: "join",
      roomMode: "mention",
      idempotencyKey: `post-entry-private-join-${harnessIndex}`,
    });
    const roomService = createRoomService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      cursorSecret: "post-entry-private-cursor-secret-32-chars",
      now: () => initialTime,
    });

    await expect(
      harness.caseService.getCase(harness.maya.id, draft.case.id),
    ).resolves.toMatchObject({
      status: "room_active",
      privateTitle: "",
      incidentPrompt: "",
      desiredOutcome: "",
      availableActions: ["edit", "continue_privately"],
    });
    const saved = await harness.caseService.updatePreparation(
      harness.maya.id,
      draft.case.id,
      {
        expectedVersion: 1,
        privateTitle: "MAYA_POST_ENTRY_PRIVATE_TITLE",
        incidentPrompt: "MAYA_POST_ENTRY_PRIVATE_INCIDENT",
        desiredOutcome: "MAYA_POST_ENTRY_PRIVATE_OUTCOME",
        readiness: "ready_for_structure",
      },
    );
    expect(saved.case).toMatchObject({
      status: "room_active",
      version: 2,
      privateTitle: "MAYA_POST_ENTRY_PRIVATE_TITLE",
    });
    expect(
      JSON.stringify(
        await harness.caseService.getCase(harness.daniel.id, draft.case.id),
      ),
    ).not.toContain("MAYA_POST_ENTRY_PRIVATE");
    const participants = await connection.database
      .select({
        userId: caseParticipants.userId,
        status: caseParticipants.status,
      })
      .from(caseParticipants)
      .where(
        and(
          eq(caseParticipants.caseId, draft.case.id),
          eq(caseParticipants.fixtureNamespace, harness.fixtureNamespace),
        ),
      );
    expect(participants).toHaveLength(2);
    expect(participants).toEqual(
      expect.arrayContaining([
        { userId: harness.maya.id, status: "joined" },
        { userId: harness.daniel.id, status: "joined" },
      ]),
    );

    const structure = createStructuredReflectionService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const capsule = createContextCapsuleService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    expect(
      (await structure.getReview(harness.maya.id, draft.case.id))
        .availableActions,
    ).not.toContain("generate_proposals");
    expect(
      (await capsule.getReview(harness.maya.id, draft.case.id))
        .availableActions,
    ).not.toContain("generate_draft");

    const sentAfterPreparation = await roomService.sendMessage(
      harness.daniel.id,
      draft.case.id,
      {
        text: "The Room remains available while private preparation changes.",
        clientMessageId: randomUUID(),
        facilitatorRequested: false,
        idempotencyKey: `post-entry-private-message-${harnessIndex}`,
      },
    );
    expect(sentAfterPreparation.room.messages.at(-1)?.text).toBe(
      "The Room remains available while private preparation changes.",
    );
  });

  it("keeps the core conversation available when an optional Shared Frame projection fails", async () => {
    harnessIndex += 1;
    const active = await createActiveRoomHarness({
      connection,
      fixtureNamespace: `${runNamespace}-optional-${harnessIndex}`,
      now: initialTime,
      keyPrefix: `room-optional-${harnessIndex}`,
    });
    const beforeSend = await active.room.getRoom(active.maya.id, active.caseId);
    const sent = await active.room.sendMessage(active.maya.id, active.caseId, {
      text: "The human conversation must survive an optional read failure.",
      clientMessageId: randomUUID(),
      facilitatorRequested: false,
      idempotencyKey: `room-optional-message-${harnessIndex}`,
    });
    await connection.database
      .update(sharedFrames)
      .set({ output: { schemaVersion: "invalid" } })
      .where(
        and(
          eq(sharedFrames.caseId, active.caseId),
          eq(sharedFrames.fixtureNamespace, active.fixtureNamespace),
        ),
      );

    const room = await active.room.getRoom(active.maya.id, active.caseId);
    expect(room).toMatchObject({
      sharedFrame: null,
      unavailableSupport: ["shared_frame"],
      trustLedger: {
        context: { status: "unavailable" },
        decisionCore: { status: "unavailable" },
      },
    });
    expect(room.messages).toContainEqual(
      expect.objectContaining({
        id: sent.room.messages.at(-1)?.id,
        text: "The human conversation must survive an optional read failure.",
      }),
    );
    expect(room.availableActions).not.toContain("generate_shared_frame");
    expect(room.availableActions).not.toContain("regenerate_shared_frame");

    const eventService = createRoomEventService({
      database: connection.database,
      fixtureNamespace: active.fixtureNamespace,
      cursorSecret: active.cursorSecret,
      now: () => initialTime,
    });
    const page = await eventService.readEvents(
      active.maya.id,
      active.caseId,
      beforeSend.eventCursor,
    );
    expect(page).toMatchObject({
      kind: "events",
      events: [
        expect.objectContaining({
          eventType: "room.message_committed",
          payload: {
            message: expect.objectContaining({
              authorType: "human",
              text: "The human conversation must survive an optional read failure.",
            }),
          },
        }),
      ],
    });
  });

  it("terminally resolves replaced invitation charters and renews with fresh authority", async () => {
    const harness = await createHarness();
    const draft = await harness.caseService.createRoomDraft(harness.maya.id, {
      neutralTopic: "A shared responsibility",
      idempotencyKey: `progressive-renew-room-${harnessIndex}`,
    });
    const invitationService = createInvitationService({
      database: connection.database,
      fixtureNamespace: harness.fixtureNamespace,
      now: () => initialTime,
    });
    const sent = await invitationService.send(harness.maya.id, draft.case.id, {
      expectedCaseVersion: draft.case.version,
      expiresAt: new Date("2026-07-28T12:00:00.000Z"),
      idempotencyKey: `progressive-renew-send-${harnessIndex}`,
    });
    const [firstVersion] = await connection.database
      .select({
        boundCharterVersionId: caseInvitationVersions.boundCharterVersionId,
      })
      .from(caseInvitationVersions)
      .where(
        and(
          eq(caseInvitationVersions.invitationId, sent.invitation.id),
          eq(caseInvitationVersions.version, 1),
        ),
      );
    expect(firstVersion?.boundCharterVersionId).toBeTruthy();

    await invitationService.withdraw(harness.maya.id, sent.invitation.id, {
      expectedVersion: 1,
      idempotencyKey: `progressive-renew-withdraw-${harnessIndex}`,
    });
    expect(
      await connection.database
        .select({
          status: roomCharterVersions.status,
          resolutionKind: roomCharterVersions.resolutionKind,
        })
        .from(roomCharterVersions)
        .where(
          eq(roomCharterVersions.id, firstVersion!.boundCharterVersionId!),
        ),
    ).toEqual([{ status: "superseded", resolutionKind: "rejected" }]);

    const renewed = await invitationService.renew(
      harness.maya.id,
      sent.invitation.id,
      {
        expectedVersion: 1,
        expiresAt: new Date("2026-07-28T12:00:00.000Z"),
        idempotencyKey: `progressive-renew-command-${harnessIndex}`,
      },
    );
    expect(renewed.invitation.version).toBe(2);
    const [secondVersion] = await connection.database
      .select({
        boundCharterVersionId: caseInvitationVersions.boundCharterVersionId,
      })
      .from(caseInvitationVersions)
      .where(
        and(
          eq(caseInvitationVersions.invitationId, sent.invitation.id),
          eq(caseInvitationVersions.version, 2),
        ),
      );
    expect(secondVersion?.boundCharterVersionId).toBeTruthy();
    expect(secondVersion?.boundCharterVersionId).not.toBe(
      firstVersion?.boundCharterVersionId,
    );
    expect(
      await connection.database
        .select({
          status: roomCharterVersions.status,
          resolutionKind: roomCharterVersions.resolutionKind,
        })
        .from(roomCharterVersions)
        .where(
          eq(roomCharterVersions.id, secondVersion!.boundCharterVersionId!),
        ),
    ).toEqual([{ status: "pending", resolutionKind: "pending_bilateral" }]);
    expect(
      await connection.database
        .select({ decision: roomCharterDecisions.decision })
        .from(roomCharterDecisions)
        .where(
          eq(
            roomCharterDecisions.charterVersionId,
            secondVersion!.boundCharterVersionId!,
          ),
        ),
    ).toEqual([{ decision: "approve" }]);
  });
});
