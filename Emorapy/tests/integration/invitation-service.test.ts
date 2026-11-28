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
  caseInvitations,
  caseParticipants,
  inProductNotifications,
  operationReceipts,
  repairCases,
} from "@/server/data/schema";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createInvitationService } from "@/server/domain/invitation/invitation-service";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  holdCaseLock,
  holdPausedRelationshipTransition,
  waitUntilBlockedBy,
  waitUntilTwoCommandChainFrom,
} from "./support/relationship-authority-barrier";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-19T16:00:00.000Z");
const expiry = new Date("2026-07-26T16:00:00.000Z");

describe("neutral invitation authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-invite-${randomUUID()}`;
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
    if (!maya || !daniel) throw new Error("Expected fictional principals.");

    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Repair partners",
      expiresAt: expiry,
      idempotencyKey: `invite-link-${harnessIndex}`,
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
    if (!linked.proposal.relationshipId) {
      throw new Error("Expected a linked relationship.");
    }

    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const privateCase = await caseService.createCase(maya.id, {
      privateTitle: "PRIVATE_TITLE_CANARY",
      neutralTopic: "A plan that changed",
      incidentPrompt: "PRIVATE_INCIDENT_CANARY",
      desiredOutcome: "PRIVATE_OUTCOME_CANARY",
      readiness: "ready_for_structure",
      idempotencyKey: `invite-case-${harnessIndex}`,
    });

    return {
      daniel,
      fixtureNamespace,
      caseService,
      invitationService: createInvitationService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      }),
      lifecycleService: createRelationshipLifecycleService({
        database: connection.database,
        fixtureNamespace,
        now: () => currentTime,
      }),
      maya,
      privateCase,
      relationshipId: linked.proposal.relationshipId,
    };
  }

  it("[EMO-INV-CASE-001][FR-INV-001] derives a neutral exact invitation and recipient delivery", async () => {
    const {
      caseService,
      daniel,
      fixtureNamespace,
      invitationService,
      maya,
      privateCase,
    } = await createHarness();

    const preview = await invitationService.previewForOwner(
      maya.id,
      privateCase.case.id,
    );
    expect(preview).toMatchObject({
      caseId: privateCase.case.id,
      neutralTopic: "A plan that changed",
      recipient: { displayName: daniel.displayName },
      availableActions: ["send"],
    });

    const sent = await invitationService.send(maya.id, privateCase.case.id, {
      expectedCaseVersion: 1,
      expiresAt: expiry,
      idempotencyKey: "case-invitation-001",
    });
    const recipient = await invitationService.getForRecipient(
      daniel.id,
      sent.invitation.id,
    );
    const notifications = await invitationService.listNotifications(daniel.id);

    expect(recipient).toMatchObject({
      id: sent.invitation.id,
      version: 1,
      status: "sent",
      neutralTopic: "A plan that changed",
      inviter: { displayName: maya.displayName },
      availableActions: ["join", "decline"],
    });
    expect(notifications).toEqual([
      expect.objectContaining({
        eventType: "case_invitation",
        kind: "initial",
        targetId: sent.invitation.id,
        deepLink: `/invites/${sent.invitation.id}`,
        status: "sent",
      }),
    ]);
    await expect(
      caseService.getCase(maya.id, privateCase.case.id),
    ).resolves.toMatchObject({
      status: "awaiting_partner",
      availableActions: ["edit", "continue_privately"],
    });

    const persisted = await connection.database
      .select()
      .from(caseInvitationVersions)
      .where(eq(caseInvitationVersions.invitationId, sent.invitation.id));
    const delivery = await connection.database
      .select()
      .from(inProductNotifications)
      .where(
        and(
          eq(inProductNotifications.fixtureNamespace, fixtureNamespace),
          eq(inProductNotifications.targetId, sent.invitation.id),
        ),
      );
    expect(JSON.stringify({ persisted, delivery })).not.toMatch(
      /PRIVATE_(TITLE|INCIDENT|OUTCOME)_CANARY/,
    );
  });

  it("[EMO-INV-CASE-006][EMO-ACTIVE-011] fails closed for legacy custom topics without blocking owner withdrawal", async () => {
    const first = await createHarness();
    await connection.database
      .update(repairCases)
      .set({ neutralTopic: "You always ruin every plan." })
      .where(eq(repairCases.id, first.privateCase.case.id));
    await expect(
      first.invitationService.previewForOwner(
        first.maya.id,
        first.privateCase.case.id,
      ),
    ).rejects.toMatchObject({
      code: "neutral_topic_required",
    } satisfies Partial<ApplicationError>);
    await expect(
      first.invitationService.send(first.maya.id, first.privateCase.case.id, {
        expectedCaseVersion: first.privateCase.case.version,
        expiresAt: expiry,
        idempotencyKey: "legacy-topic-send-denied",
      }),
    ).rejects.toMatchObject({
      code: "neutral_topic_required",
    } satisfies Partial<ApplicationError>);

    const second = await createHarness();
    const sent = await second.invitationService.send(
      second.maya.id,
      second.privateCase.case.id,
      {
        expectedCaseVersion: second.privateCase.case.version,
        expiresAt: expiry,
        idempotencyKey: "legacy-topic-safe-send",
      },
    );
    await connection.database
      .update(caseInvitationVersions)
      .set({ neutralTopic: 'They said "I never cared about you."' })
      .where(eq(caseInvitationVersions.invitationId, sent.invitation.id));
    await expect(
      second.invitationService.getForRecipient(
        second.daniel.id,
        sent.invitation.id,
      ),
    ).rejects.toMatchObject({
      code: "neutral_topic_required",
    } satisfies Partial<ApplicationError>);
    await expect(
      second.invitationService.withdraw(second.maya.id, sent.invitation.id, {
        expectedVersion: sent.invitation.version,
        idempotencyKey: "legacy-topic-owner-withdraw",
      }),
    ).resolves.toMatchObject({ invitation: { status: "withdrawn" } });
  });

  it("[EMO-REL-PAUSE-006][EMO-REL-UNLINK-003][FR-REL-003] gates actionable notifications on current relationship authority", async () => {
    const {
      daniel,
      invitationService,
      lifecycleService,
      maya,
      privateCase,
      relationshipId,
    } = await createHarness();
    const sent = await invitationService.send(maya.id, privateCase.case.id, {
      expectedCaseVersion: 1,
      expiresAt: expiry,
      idempotencyKey: "case-invitation-lifecycle-001",
    });
    await expect(
      invitationService.listNotifications(daniel.id),
    ).resolves.toHaveLength(1);

    await lifecycleService.pause(maya.id, relationshipId, {
      expectedVersion: 1,
      idempotencyKey: "pause-notification-authority-001",
    });
    await expect(
      invitationService.listNotifications(daniel.id),
    ).resolves.toEqual([]);

    const resume = await lifecycleService.createResumeProposal(
      daniel.id,
      relationshipId,
      {
        expectedRelationshipVersion: 2,
        expiresAt: expiry,
        idempotencyKey: "resume-notification-authority-001",
      },
    );
    const resumeProposalId = resume.lifecycle.resumeProposal?.id;
    if (!resumeProposalId) throw new Error("Expected resume proposal.");
    await lifecycleService.decideResumeProposal(
      maya.id,
      relationshipId,
      resumeProposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
        decision: "accept",
        idempotencyKey: "resume-notification-maya-001",
      },
    );
    await lifecycleService.decideResumeProposal(
      daniel.id,
      relationshipId,
      resumeProposalId,
      {
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
        decision: "accept",
        idempotencyKey: "resume-notification-daniel-001",
      },
    );
    await expect(
      invitationService.listNotifications(daniel.id),
    ).resolves.toEqual([
      expect.objectContaining({ targetId: sent.invitation.id }),
    ]);

    await lifecycleService.unlink(daniel.id, relationshipId, {
      expectedVersion: 3,
      idempotencyKey: "unlink-notification-authority-001",
    });
    await expect(
      invitationService.listNotifications(daniel.id),
    ).resolves.toEqual([]);
  });

  it("[EMO-INV-CASE-005][FR-INV-004] replays exact send and rejects changed intent without duplicate effects", async () => {
    const { daniel, fixtureNamespace, invitationService, maya, privateCase } =
      await createHarness();
    const input = {
      expectedCaseVersion: 1,
      expiresAt: expiry,
      idempotencyKey: "case-invitation-005",
    };
    const first = await invitationService.send(
      maya.id,
      privateCase.case.id,
      input,
    );
    const replay = await invitationService.send(
      maya.id,
      privateCase.case.id,
      input,
    );

    expect(replay).toMatchObject({
      invitation: { id: first.invitation.id },
      receipt: { idempotencyStatus: "replayed" },
    });
    await expect(
      invitationService.send(maya.id, privateCase.case.id, {
        ...input,
        expiresAt: new Date("2026-07-25T16:00:00.000Z"),
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);

    expect(
      await connection.database
        .select()
        .from(caseInvitations)
        .where(eq(caseInvitations.caseId, privateCase.case.id)),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(caseParticipants)
        .where(eq(caseParticipants.caseId, privateCase.case.id)),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: maya.id, status: "preparing" }),
        expect.objectContaining({ userId: daniel.id, status: "invited" }),
      ]),
    );
    expect(
      await connection.database
        .select()
        .from(operationReceipts)
        .where(
          and(
            eq(operationReceipts.fixtureNamespace, fixtureNamespace),
            eq(operationReceipts.commandType, "case_invitation.send"),
          ),
        ),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(inProductNotifications)
        .where(eq(inProductNotifications.fixtureNamespace, fixtureNamespace)),
    ).toHaveLength(1);
  });

  it("[EMO-INV-CASE-005][NFR-PRIV-001] denies non-initiator send and owner or unrelated recipient reads", async () => {
    const { daniel, invitationService, maya, privateCase } =
      await createHarness();

    await expect(
      invitationService.send(daniel.id, privateCase.case.id, {
        expectedCaseVersion: 1,
        expiresAt: expiry,
        idempotencyKey: "case-invitation-denied",
      }),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);

    const sent = await invitationService.send(maya.id, privateCase.case.id, {
      expectedCaseVersion: 1,
      expiresAt: expiry,
      idempotencyKey: "case-invitation-owner",
    });
    await expect(
      invitationService.getForRecipient(maya.id, sent.invitation.id),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    await expect(
      invitationService.getForOwner(daniel.id, privateCase.case.id),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-INV-CASE-005][FR-INV-004] commits at most one racing send", async () => {
    const { invitationService, maya, privateCase } = await createHarness();
    const results = await Promise.allSettled([
      invitationService.send(maya.id, privateCase.case.id, {
        expectedCaseVersion: 1,
        expiresAt: expiry,
        idempotencyKey: "case-invitation-race-a",
      }),
      invitationService.send(maya.id, privateCase.case.id, {
        expectedCaseVersion: 1,
        expiresAt: expiry,
        idempotencyKey: "case-invitation-race-b",
      }),
    ]);

    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select()
        .from(caseInvitations)
        .where(eq(caseInvitations.caseId, privateCase.case.id)),
    ).toHaveLength(1);
  });

  it("[EMO-ACTIVE-002] prevents invitation send from committing after a waiting pause", async () => {
    const {
      fixtureNamespace,
      invitationService,
      maya,
      privateCase,
      relationshipId,
    } = await createHarness();
    const barrier = await holdPausedRelationshipTransition(
      connection,
      fixtureNamespace,
      relationshipId,
    );
    let released = false;
    try {
      const pending = invitationService
        .send(maya.id, privateCase.case.id, {
          expectedCaseVersion: privateCase.case.version,
          expiresAt: expiry,
          idempotencyKey: "serialized-invitation-send",
        })
        .then(
          (value) => ({ value, error: null }),
          (error: unknown) => ({ value: null, error }),
        );
      await waitUntilBlockedBy(connection, barrier.blockerPid);
      await barrier.commit();
      released = true;
      const outcome = await pending;
      expect(outcome.value).toBeNull();
      expect(outcome.error).toMatchObject({ code: "not_found" });
      expect(
        await connection.database
          .select()
          .from(caseInvitations)
          .where(eq(caseInvitations.caseId, privateCase.case.id)),
      ).toHaveLength(0);
    } finally {
      if (!released) await barrier.rollback();
    }
  });

  it("[EMO-ACTIVE-002] lets an earlier invitation commit before pause without a reverse-order deadlock", async () => {
    const {
      fixtureNamespace,
      invitationService,
      lifecycleService,
      maya,
      privateCase,
      relationshipId,
    } = await createHarness();
    const barrier = await holdCaseLock(
      connection,
      fixtureNamespace,
      privateCase.case.id,
    );
    const completionOrder: string[] = [];
    let released = false;
    try {
      const send = invitationService
        .send(maya.id, privateCase.case.id, {
          expectedCaseVersion: privateCase.case.version,
          expiresAt: expiry,
          idempotencyKey: "serialized-send-before-pause",
        })
        .then((value) => {
          completionOrder.push("send");
          return value;
        });
      await waitUntilBlockedBy(connection, barrier.blockerPid);
      const pause = lifecycleService
        .pause(maya.id, relationshipId, {
          expectedVersion: 1,
          idempotencyKey: "serialized-pause-after-send",
        })
        .then((value) => {
          completionOrder.push("pause");
          return value;
        });
      await waitUntilTwoCommandChainFrom(connection, barrier.blockerPid);
      await barrier.commit();
      released = true;
      const [sent, paused] = await Promise.all([send, pause]);
      expect(sent.invitation.status).toBe("sent");
      expect(paused.lifecycle.status).toBe("paused");
      expect(completionOrder).toEqual(["send", "pause"]);
      const replayed = await invitationService.send(
        maya.id,
        privateCase.case.id,
        {
          expectedCaseVersion: privateCase.case.version,
          expiresAt: expiry,
          idempotencyKey: "serialized-send-before-pause",
        },
      );
      expect(replayed.receipt.idempotencyStatus).toBe("replayed");
      expect(replayed.invitation.id).toBe(sent.invitation.id);
    } finally {
      if (!released) await barrier.rollback();
    }
  });
});
