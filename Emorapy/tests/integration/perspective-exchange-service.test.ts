import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, asc, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  perspectiveExchangeDrafts,
  perspectiveExchangeEntries,
  protocolModuleDecisions,
  protocolModuleVersions,
  roomDomainEvents,
} from "@/server/data/schema";
import { createPerspectiveExchangeActionService } from "@/server/domain/room/perspective-exchange-action-service";
import { createPerspectiveExchangeConsentService } from "@/server/domain/room/perspective-exchange-consent-service";
import { createRoomEventService } from "@/server/domain/room/room-event-service";

import { createActiveRoomHarness } from "./support/active-room-harness";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-20T13:00:00.000Z");

describe("guided perspective exchange", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-v5a-${randomUUID()}`;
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
      keyPrefix: `v5a-${label}-${harnessIndex}`,
    });
    return {
      ...harness,
      consent: createPerspectiveExchangeConsentService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      }),
      action: createPerspectiveExchangeActionService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      }),
    };
  }

  async function countModuleEvents(caseId: string, fixtureNamespace: string) {
    const [result] = await connection.database
      .select({ value: count() })
      .from(roomDomainEvents)
      .where(
        and(
          eq(roomDomainEvents.caseId, caseId),
          eq(roomDomainEvents.eventType, "room_module.changed"),
          eq(roomDomainEvents.fixtureNamespace, fixtureNamespace),
        ),
      );
    return result?.value ?? 0;
  }

  async function waitForBlockedSharedSourceRead() {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const result = await connection.pool.query<{ blocked: boolean }>(`
        select exists (
          select 1
          from pg_stat_activity
          where datname = current_database()
            and wait_event_type = 'Lock'
            and query ilike '%shared_claim_transitions%'
        ) as blocked
      `);
      if (result.rows[0]?.blocked) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("The controlled room-read race did not reach its lock.");
  }

  it("keeps the actor-relative room snapshot and event cursor on one database snapshot during a concurrent module change", async () => {
    const harness = await createHarness("snapshot-race");
    const proposed = await harness.consent.propose(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: harness.generated.result.roomVersion,
        idempotencyKey: "v5a-race-propose",
      },
    );
    await harness.consent.decide(
      harness.maya.id,
      harness.caseId,
      proposed.module.id,
      {
        decision: "accept",
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        idempotencyKey: "v5a-race-maya-accept",
      },
    );
    const activated = await harness.consent.decide(
      harness.daniel.id,
      harness.caseId,
      proposed.module.id,
      {
        decision: "accept",
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        idempotencyKey: "v5a-race-daniel-accept",
      },
    );
    const beforeChange = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(beforeChange.perspectiveExchange).toMatchObject({
      stateVersion: 2,
      currentStep: "first_perspective",
    });

    const blocker = await connection.pool.connect();
    let blockerOpen = false;
    try {
      await blocker.query("begin");
      blockerOpen = true;
      await blocker.query(
        "lock table shared_claim_transitions in access exclusive mode",
      );
      const concurrentRead = harness.room.getRoom(
        harness.daniel.id,
        harness.caseId,
      );
      await waitForBlockedSharedSourceRead();

      await harness.action.act(
        harness.maya.id,
        harness.caseId,
        activated.module.id,
        {
          action: "submit_perspective",
          exactText: "The concurrent read must not skip this module event.",
          expectedProposalVersion: 1,
          expectedStateVersion: 2,
          idempotencyKey: "v5a-race-first-perspective",
        },
      );
      await blocker.query("rollback");
      blockerOpen = false;

      const racedSnapshot = await concurrentRead;
      expect(racedSnapshot).toMatchObject({
        roomVersion: beforeChange.roomVersion,
        perspectiveExchange: {
          stateVersion: 2,
          currentStep: "first_perspective",
        },
      });

      const eventService = createRoomEventService({
        database: connection.database,
        fixtureNamespace: harness.fixtureNamespace,
        cursorSecret: harness.cursorSecret,
        now: () => currentTime,
      });
      const nextPage = await eventService.readEvents(
        harness.daniel.id,
        harness.caseId,
        racedSnapshot.eventCursor,
      );
      expect(nextPage).toMatchObject({
        kind: "events",
        events: [
          {
            eventType: "room.snapshot_changed",
            caseVersion: beforeChange.roomVersion + 1,
            payload: { reason: "module_changed" },
          },
        ],
      });
    } finally {
      if (blockerOpen) await blocker.query("rollback");
      blocker.release();
    }
  });

  it("[EMO-MOD-PERSPECTIVE-001..008][S10] keeps entry and drafts private until exact bilateral activation, preserves chat, and completes both roles", async () => {
    const harness = await createHarness("complete");
    const proposed = await harness.consent.propose(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: harness.generated.result.roomVersion,
        idempotencyKey: "v5a-propose-complete",
      },
    );
    expect(proposed.module).toMatchObject({
      status: "offered",
      proposalVersion: 1,
      stateVersion: 1,
      actorDecision: null,
      proposerUserId: harness.maya.id,
      firstSpeakerUserId: harness.maya.id,
    });
    expect(proposed.module.availableActions).toEqual([
      "accept_perspective_exchange",
      "decline_perspective_exchange",
    ]);
    const eventsAfterProposal = await countModuleEvents(
      harness.caseId,
      harness.fixtureNamespace,
    );
    expect(eventsAfterProposal).toBe(1);

    const acceptedPrivately = await harness.consent.decide(
      harness.maya.id,
      harness.caseId,
      proposed.module.id,
      {
        decision: "accept",
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        idempotencyKey: "v5a-maya-private-accept",
      },
    );
    expect(acceptedPrivately.module).toMatchObject({
      status: "offered",
      stateVersion: 1,
      actorDecision: "accept",
    });
    expect(
      await countModuleEvents(harness.caseId, harness.fixtureNamespace),
    ).toBe(eventsAfterProposal);
    const partnerBeforeDecision = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerBeforeDecision.perspectiveExchange).toMatchObject({
      status: "offered",
      actorDecision: null,
    });
    expect(JSON.stringify(partnerBeforeDecision)).not.toContain(
      "v5a-maya-private-accept",
    );

    const activated = await harness.consent.decide(
      harness.daniel.id,
      harness.caseId,
      proposed.module.id,
      {
        decision: "accept",
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        idempotencyKey: "v5a-daniel-activation",
      },
    );
    expect(activated.module).toMatchObject({
      status: "active",
      stateVersion: 2,
      currentStep: "first_perspective",
      currentTurnUserId: harness.maya.id,
    });
    expect(
      await countModuleEvents(harness.caseId, harness.fixtureNamespace),
    ).toBe(eventsAfterProposal + 1);

    await expect(
      harness.action.act(
        harness.daniel.id,
        harness.caseId,
        activated.module.id,
        {
          action: "submit_perspective",
          exactText: "An out-of-turn submission must fail.",
          expectedProposalVersion: 1,
          expectedStateVersion: 2,
          idempotencyKey: "v5a-out-of-turn-action",
        },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });

    const privateCanary =
      "MAYA_PRIVATE_PERSPECTIVE_DRAFT_CANARY: I felt overlooked.";
    const savedDraft = await harness.action.saveDraft(
      harness.maya.id,
      harness.caseId,
      activated.module.id,
      {
        step: "first_perspective",
        exactText: privateCanary,
        expectedDraftVersion: 0,
        expectedProposalVersion: 1,
        expectedStateVersion: 2,
        idempotencyKey: "v5a-private-draft-save",
      },
    );
    expect(savedDraft.module.privateDraft).toEqual({
      step: "first_perspective",
      text: privateCanary,
      version: 1,
      submitted: false,
    });
    expect(
      await countModuleEvents(harness.caseId, harness.fixtureNamespace),
    ).toBe(eventsAfterProposal + 1);
    const partnerDuringDraft = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    expect(partnerDuringDraft.perspectiveExchange?.privateDraft).toBeNull();
    expect(JSON.stringify(partnerDuringDraft)).not.toContain(privateCanary);
    const reconnectedOwner = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    expect(reconnectedOwner.perspectiveExchange?.privateDraft?.text).toBe(
      privateCanary,
    );

    const ordinaryMessage = await harness.room.sendMessage(
      harness.daniel.id,
      harness.caseId,
      {
        text: "Ordinary chat remains available during the exchange.",
        clientMessageId: randomUUID(),
        expectedRoomVersion: partnerDuringDraft.roomVersion,
        idempotencyKey: "v5a-ordinary-chat-message",
      },
    );
    expect(ordinaryMessage.room.perspectiveExchange).toMatchObject({
      id: activated.module.id,
      stateVersion: 2,
      status: "active",
    });

    const firstPerspective = await harness.action.act(
      harness.maya.id,
      harness.caseId,
      activated.module.id,
      {
        action: "submit_perspective",
        exactText: "I felt overlooked when the plan changed without a note.",
        expectedProposalVersion: 1,
        expectedStateVersion: 2,
        idempotencyKey: "v5a-first-perspective",
      },
    );
    expect(firstPerspective.module).toMatchObject({
      stateVersion: 3,
      currentStep: "first_restatement",
      currentTurnUserId: harness.daniel.id,
    });
    const firstRestatement = await harness.action.act(
      harness.daniel.id,
      harness.caseId,
      activated.module.id,
      {
        action: "submit_restatement",
        exactText: "You felt ignored because I changed the plan.",
        expectedProposalVersion: 1,
        expectedStateVersion: 3,
        idempotencyKey: "v5a-first-restatement",
      },
    );
    const correctionRequested = await harness.action.act(
      harness.maya.id,
      harness.caseId,
      activated.module.id,
      {
        action: "review_restatement",
        outcome: "correction_requested",
        correctionText:
          "Please preserve that the missing note, not the change itself, mattered.",
        expectedProposalVersion: 1,
        expectedStateVersion: 4,
        idempotencyKey: "v5a-request-correction",
      },
    );
    expect(correctionRequested.module).toMatchObject({
      currentStep: "first_restatement_correction",
      currentTurnUserId: harness.daniel.id,
    });
    const correctedRestatement = await harness.action.act(
      harness.daniel.id,
      harness.caseId,
      activated.module.id,
      {
        action: "submit_restatement",
        exactText:
          "You felt overlooked because I did not send a note about the change.",
        expectedProposalVersion: 1,
        expectedStateVersion: 5,
        idempotencyKey: "v5a-corrected-restatement",
      },
    );
    expect(correctedRestatement.module.entries.at(-1)).toMatchObject({
      entryType: "restatement",
    });
    expect(correctedRestatement.module.entries.at(-1)?.supersedesEntryId).toBe(
      firstRestatement.module.entries.at(-1)?.id,
    );
    const firstReview = await harness.action.act(
      harness.maya.id,
      harness.caseId,
      activated.module.id,
      {
        action: "review_restatement",
        outcome: "disputed",
        expectedProposalVersion: 1,
        expectedStateVersion: 6,
        idempotencyKey: "v5a-preserve-dispute",
      },
    );
    expect(firstReview.module).toMatchObject({
      currentStep: "second_perspective",
      currentTurnUserId: harness.daniel.id,
    });

    const secondPerspective = await harness.action.act(
      harness.daniel.id,
      harness.caseId,
      activated.module.id,
      {
        action: "submit_perspective",
        exactText: "I felt pressured to decide before I understood the plan.",
        expectedProposalVersion: 1,
        expectedStateVersion: 7,
        idempotencyKey: "v5a-second-perspective",
      },
    );
    expect(secondPerspective.module).toMatchObject({
      currentStep: "second_restatement",
      currentTurnUserId: harness.maya.id,
    });
    const secondRestatement = await harness.action.act(
      harness.maya.id,
      harness.caseId,
      activated.module.id,
      {
        action: "submit_restatement",
        exactText: "You felt rushed before you had enough context.",
        expectedProposalVersion: 1,
        expectedStateVersion: 8,
        idempotencyKey: "v5a-second-restatement",
      },
    );
    const completed = await harness.action.act(
      harness.daniel.id,
      harness.caseId,
      activated.module.id,
      {
        action: "review_restatement",
        outcome: "unknown",
        expectedProposalVersion: 1,
        expectedStateVersion: 9,
        idempotencyKey: "v5a-complete-unknown",
      },
    );
    expect(completed.module).toMatchObject({
      status: "completed",
      stateVersion: 10,
      currentStep: "complete",
      currentTurnUserId: null,
    });
    expect(completed.module.entries).toHaveLength(8);
    expect(
      completed.module.entries.map((entry) => entry.reviewOutcome),
    ).toEqual([
      null,
      null,
      "correction_requested",
      null,
      "disputed",
      null,
      null,
      "unknown",
    ]);
    expect(secondRestatement.module.entries.at(-1)).toMatchObject({
      authorUserId: harness.maya.id,
      subjectUserId: harness.daniel.id,
    });
    const reconnectAfterCompletion = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    expect(reconnectAfterCompletion.perspectiveExchange).toEqual(
      completed.module,
    );

    const ownerDrafts = await connection.database
      .select()
      .from(perspectiveExchangeDrafts)
      .where(
        and(
          eq(perspectiveExchangeDrafts.moduleId, activated.module.id),
          eq(perspectiveExchangeDrafts.ownerUserId, harness.maya.id),
        ),
      );
    expect(ownerDrafts).toHaveLength(1);
    expect(ownerDrafts[0]?.submittedEntryId).toBe(
      firstPerspective.module.entries[0]?.id,
    );
    const entries = await connection.database
      .select()
      .from(perspectiveExchangeEntries)
      .where(eq(perspectiveExchangeEntries.moduleId, activated.module.id))
      .orderBy(asc(perspectiveExchangeEntries.stateVersion));
    expect(entries).toHaveLength(8);
    expect(JSON.stringify(entries)).not.toContain(privateCanary);
  });

  it("[EMO-MOD-PERSPECTIVE-009..014][S10] supports reason-free decline, leave, isolated re-entry, replay, and stale denial", async () => {
    const harness = await createHarness("exit");
    const firstProposal = await harness.consent.propose(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: harness.generated.result.roomVersion,
        idempotencyKey: "v5a-exit-first-proposal",
      },
    );
    const declined = await harness.consent.decide(
      harness.daniel.id,
      harness.caseId,
      firstProposal.module.id,
      {
        decision: "decline",
        expectedProposalVersion: 1,
        expectedStateVersion: 1,
        idempotencyKey: "v5a-reason-free-decline",
      },
    );
    expect(declined.module).toMatchObject({
      status: "declined",
      proposalVersion: 1,
      stateVersion: 2,
    });

    const afterDecline = await harness.room.getRoom(
      harness.daniel.id,
      harness.caseId,
    );
    const secondProposalInput = {
      expectedRoomVersion: afterDecline.roomVersion,
      idempotencyKey: "v5a-second-proposal-replay",
    };
    const secondProposal = await harness.consent.propose(
      harness.daniel.id,
      harness.caseId,
      secondProposalInput,
    );
    expect(secondProposal.module).toMatchObject({
      status: "offered",
      proposalVersion: 2,
      stateVersion: 3,
      proposerUserId: harness.daniel.id,
      firstSpeakerUserId: harness.daniel.id,
      actorDecision: null,
    });
    await expect(
      harness.consent.propose(
        harness.daniel.id,
        harness.caseId,
        secondProposalInput,
      ),
    ).resolves.toMatchObject({ receipt: { idempotencyStatus: "replayed" } });
    await expect(
      harness.consent.propose(harness.daniel.id, harness.caseId, {
        ...secondProposalInput,
        expectedRoomVersion: afterDecline.roomVersion + 1,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });

    await harness.consent.decide(
      harness.daniel.id,
      harness.caseId,
      secondProposal.module.id,
      {
        decision: "accept",
        expectedProposalVersion: 2,
        expectedStateVersion: 3,
        idempotencyKey: "v5a-daniel-private-accept",
      },
    );
    const secondActivation = await harness.consent.decide(
      harness.maya.id,
      harness.caseId,
      secondProposal.module.id,
      {
        decision: "accept",
        expectedProposalVersion: 2,
        expectedStateVersion: 3,
        idempotencyKey: "v5a-maya-second-accept",
      },
    );
    expect(secondActivation.module).toMatchObject({
      status: "active",
      currentTurnUserId: harness.daniel.id,
      stateVersion: 4,
    });
    const left = await harness.action.act(
      harness.maya.id,
      harness.caseId,
      secondProposal.module.id,
      {
        action: "leave",
        expectedProposalVersion: 2,
        expectedStateVersion: 4,
        idempotencyKey: "v5a-out-of-turn-free-exit",
      },
    );
    expect(left.module).toMatchObject({
      status: "left",
      stateVersion: 5,
      currentStep: null,
      currentTurnUserId: null,
    });

    const afterLeave = await harness.room.getRoom(
      harness.maya.id,
      harness.caseId,
    );
    const thirdProposal = await harness.consent.propose(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: afterLeave.roomVersion,
        idempotencyKey: "v5a-third-proposal",
      },
    );
    expect(thirdProposal.module).toMatchObject({
      status: "offered",
      proposalVersion: 3,
      stateVersion: 6,
      actorDecision: null,
      entries: [],
      privateDraft: null,
    });
    await expect(
      harness.consent.decide(
        harness.daniel.id,
        harness.caseId,
        thirdProposal.module.id,
        {
          decision: "accept",
          expectedProposalVersion: 2,
          expectedStateVersion: 4,
          idempotencyKey: "v5a-stale-old-proposal",
        },
      ),
    ).rejects.toMatchObject({ code: "stale_version" });
    await expect(
      harness.consent.propose(randomUUID(), harness.caseId, {
        expectedRoomVersion: afterLeave.roomVersion + 1,
        idempotencyKey: "v5a-foreign-proposal",
      }),
    ).rejects.toMatchObject({ code: "not_found" });

    const decisionRows = await connection.database
      .select()
      .from(protocolModuleDecisions)
      .where(eq(protocolModuleDecisions.moduleId, thirdProposal.module.id));
    expect(decisionRows.map((row) => row.proposalVersion)).toEqual([1, 2, 2]);
    const history = await connection.database
      .select({
        stateVersion: protocolModuleVersions.stateVersion,
        proposalVersion: protocolModuleVersions.proposalVersion,
        resolutionKind: protocolModuleVersions.resolutionKind,
      })
      .from(protocolModuleVersions)
      .where(eq(protocolModuleVersions.moduleId, thirdProposal.module.id))
      .orderBy(asc(protocolModuleVersions.stateVersion));
    expect(history).toEqual([
      { stateVersion: 1, proposalVersion: 1, resolutionKind: "offered" },
      { stateVersion: 2, proposalVersion: 1, resolutionKind: "declined" },
      { stateVersion: 3, proposalVersion: 2, resolutionKind: "reoffered" },
      {
        stateVersion: 4,
        proposalVersion: 2,
        resolutionKind: "bilateral_activation",
      },
      { stateVersion: 5, proposalVersion: 2, resolutionKind: "left" },
      { stateVersion: 6, proposalVersion: 3, resolutionKind: "reoffered" },
    ]);
  });

  it("[EMO-MOD-PERSPECTIVE-015..016][S10] serializes concurrent bilateral decisions and same-turn actions", async () => {
    const harness = await createHarness("concurrent");
    const proposed = await harness.consent.propose(
      harness.maya.id,
      harness.caseId,
      {
        expectedRoomVersion: harness.generated.result.roomVersion,
        idempotencyKey: "v5a-concurrent-proposal",
      },
    );
    const decisions = await Promise.all([
      harness.consent.decide(
        harness.maya.id,
        harness.caseId,
        proposed.module.id,
        {
          decision: "accept",
          expectedProposalVersion: 1,
          expectedStateVersion: 1,
          idempotencyKey: "v5a-concurrent-maya-accept",
        },
      ),
      harness.consent.decide(
        harness.daniel.id,
        harness.caseId,
        proposed.module.id,
        {
          decision: "accept",
          expectedProposalVersion: 1,
          expectedStateVersion: 1,
          idempotencyKey: "v5a-concurrent-daniel-accept",
        },
      ),
    ]);
    expect(
      decisions.map((decision) => decision.receipt.idempotencyStatus),
    ).toEqual(["created", "created"]);
    const active = await harness.room.getRoom(harness.maya.id, harness.caseId);
    expect(active.perspectiveExchange).toMatchObject({
      status: "active",
      stateVersion: 2,
      currentTurnUserId: harness.maya.id,
    });
    expect(
      await countModuleEvents(harness.caseId, harness.fixtureNamespace),
    ).toBe(2);

    const actionInput = {
      action: "submit_perspective" as const,
      expectedProposalVersion: 1,
      expectedStateVersion: 2,
    };
    const actions = await Promise.allSettled([
      harness.action.act(harness.maya.id, harness.caseId, proposed.module.id, {
        ...actionInput,
        exactText: "The first serialized perspective.",
        idempotencyKey: "v5a-concurrent-first-action",
      }),
      harness.action.act(harness.maya.id, harness.caseId, proposed.module.id, {
        ...actionInput,
        exactText: "The competing serialized perspective.",
        idempotencyKey: "v5a-concurrent-second-action",
      }),
    ]);
    expect(
      actions.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const rejected = actions.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect(rejected?.reason).toMatchObject({ code: "stale_version" });
    const finalEntries = await connection.database
      .select()
      .from(perspectiveExchangeEntries)
      .where(eq(perspectiveExchangeEntries.moduleId, proposed.module.id));
    expect(finalEntries).toHaveLength(1);

    const successful = actions.find((result) => result.status === "fulfilled");
    if (!successful || successful.status !== "fulfilled") {
      throw new Error("Expected one committed action.");
    }
    const committedText = successful.value.module.entries[0]?.text;
    if (!committedText) throw new Error("Expected committed perspective text.");
    const committedKey =
      committedText === "The first serialized perspective."
        ? "v5a-concurrent-first-action"
        : "v5a-concurrent-second-action";
    await expect(
      harness.action.act(harness.maya.id, harness.caseId, proposed.module.id, {
        ...actionInput,
        exactText: committedText,
        idempotencyKey: committedKey,
      }),
    ).resolves.toMatchObject({ receipt: { idempotencyStatus: "replayed" } });
    await expect(
      harness.action.act(harness.maya.id, harness.caseId, proposed.module.id, {
        ...actionInput,
        exactText: "A mismatched replay payload.",
        idempotencyKey: committedKey,
      }),
    ).rejects.toMatchObject({ code: "duplicate_mismatch" });
  });

  it("[EMO-ACTIVE-003] reauthorizes perspective replay before module content or mismatch recovery", async () => {
    const harness = await createHarness("replay-authority");
    const room = await harness.room.getRoom(harness.maya.id, harness.caseId);
    const input = {
      expectedRoomVersion: room.roomVersion,
      idempotencyKey: "v8b9-perspective-replay",
    };
    const frameReplayInput = {
      expectedRoomVersion: harness.generated.result.roomVersion - 1,
      expectedCharterVersion: room.charter.version,
      idempotencyKey: `${harness.keyPrefix}-frame`,
    };
    await expect(
      harness.sharedFrame.generate(
        harness.maya.id,
        harness.caseId,
        frameReplayInput,
      ),
    ).resolves.toMatchObject({
      result: { frame: { id: harness.generated.result.frame.id } },
      receipt: {
        operationId: harness.generated.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });
    const created = await harness.consent.propose(
      harness.maya.id,
      harness.caseId,
      input,
    );
    await expect(
      harness.consent.propose(harness.maya.id, harness.caseId, input),
    ).resolves.toMatchObject({
      module: { id: created.module.id },
      receipt: {
        operationId: created.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });
    await harness.lifecycle.pause(harness.daniel.id, room.relationshipId, {
      expectedVersion: 1,
      idempotencyKey: "v8b9-pause-after-perspective",
    });

    for (const replayInput of [
      input,
      { ...input, expectedRoomVersion: input.expectedRoomVersion + 1 },
    ]) {
      await expect(
        harness.consent.propose(harness.maya.id, harness.caseId, replayInput),
      ).rejects.toMatchObject({ code: "relationship_paused" });
    }
    await expect(
      harness.sharedFrame.generate(
        harness.maya.id,
        harness.caseId,
        frameReplayInput,
      ),
    ).rejects.toMatchObject({ code: "relationship_paused" });
  });
});
