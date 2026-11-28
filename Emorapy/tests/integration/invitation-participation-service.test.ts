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
  caseInvitationDecisions,
  caseInvitationReminders,
  caseInvitationVersions,
  caseInvitations,
  caseParticipants,
  inProductNotifications,
  repairCases,
} from "@/server/data/schema";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createStructuredReflectionService } from "@/server/domain/case/structured-reflection-service";
import { createContextCapsuleService } from "@/server/domain/consent/context-capsule-service";
import { createInvitationService } from "@/server/domain/invitation/invitation-service";
import { createRelationshipLifecycleService } from "@/server/domain/relationship/relationship-lifecycle-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { ApplicationError } from "@/shared/contracts/application-error";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const currentTime = new Date("2026-07-19T16:00:00.000Z");
const expiry = new Date("2026-07-26T16:00:00.000Z");

describe("invitation participation authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-invite-participation-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(
    options: Readonly<{
      deliverReminder?: () => Promise<void>;
      reminderFails?: boolean;
      inviter?: "maya" | "daniel";
    }> = {},
  ) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    let clock = currentTime;
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");
    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => clock,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Repair partners",
      expiresAt: expiry,
      idempotencyKey: `v2b-link-${harnessIndex}`,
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
    if (!relationshipId) throw new Error("Expected a linked relationship.");
    const inviter = options.inviter === "daniel" ? daniel : maya;
    const recipient = options.inviter === "daniel" ? maya : daniel;
    const privateCaseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => clock,
    });
    const privateCase = await privateCaseService.createCase(inviter.id, {
      privateTitle: "PRIVATE_TITLE_CANARY",
      neutralTopic: "A plan that changed",
      incidentPrompt: "PRIVATE_INCIDENT_CANARY",
      desiredOutcome: "PRIVATE_OUTCOME_CANARY",
      readiness: "ready_for_structure",
      idempotencyKey: `v2b-case-${harnessIndex}`,
    });
    const invitationService = createInvitationService({
      database: connection.database,
      fixtureNamespace,
      now: () => clock,
      ...(options.deliverReminder
        ? { deliverReminder: options.deliverReminder }
        : options.reminderFails
          ? {
              deliverReminder: async () => {
                throw new Error("Synthetic in-product delivery failure");
              },
            }
          : {}),
    });
    const sendInput = {
      expectedCaseVersion: 1,
      expiresAt: expiry,
      idempotencyKey: `v2b-send-${harnessIndex}`,
    } as const;
    const sent = await invitationService.send(
      inviter.id,
      privateCase.case.id,
      sendInput,
    );
    return {
      daniel,
      fixtureNamespace,
      inviter,
      invitationService,
      lifecycleService: createRelationshipLifecycleService({
        database: connection.database,
        fixtureNamespace,
        now: () => clock,
      }),
      maya,
      privateCase,
      privateCaseService,
      recipient,
      relationshipId,
      sendInput,
      sent,
      setClock: (next: Date) => {
        clock = next;
      },
    };
  }

  it("[EMO-INV-CASE-002][FR-INV-002] requires an exact recipient decision boundary", async () => {
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      runNamespace,
    );
    if (!maya || !daniel) throw new Error("Expected fictional principals.");

    const relationshipService = createRelationshipService({
      database: connection.database,
      fixtureNamespace: runNamespace,
      now: () => currentTime,
    });
    const proposal = await relationshipService.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Repair partners",
      expiresAt: expiry,
      idempotencyKey: "v2b-link-proposal",
    });
    await relationshipService.decideProposal(maya.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    await relationshipService.decideProposal(daniel.id, proposal.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });

    const privateCase = await createPrivateCaseService({
      database: connection.database,
      fixtureNamespace: runNamespace,
      now: () => currentTime,
    }).createCase(maya.id, {
      privateTitle: "PRIVATE_TITLE_CANARY",
      neutralTopic: "A plan that changed",
      incidentPrompt: "PRIVATE_INCIDENT_CANARY",
      desiredOutcome: "PRIVATE_OUTCOME_CANARY",
      readiness: "ready_for_structure",
      idempotencyKey: "v2b-private-case",
    });
    const invitationService = createInvitationService({
      database: connection.database,
      fixtureNamespace: runNamespace,
      now: () => currentTime,
    });
    const sent = await invitationService.send(maya.id, privateCase.case.id, {
      expectedCaseVersion: 1,
      expiresAt: expiry,
      idempotencyKey: "v2b-send-invitation",
    });

    const joined = await invitationService.decide(
      daniel.id,
      sent.invitation.id,
      {
        invitationVersion: 1,
        decision: "join",
        idempotencyKey: "v2b-join-invitation",
      },
    );

    expect(joined.invitation).toMatchObject({ status: "joined", version: 1 });
  });

  it("[EMO-INV-CASE-002][NFR-PRIV-001] joins only participation and expires pending delivery", async () => {
    const {
      daniel,
      fixtureNamespace,
      invitationService,
      maya,
      privateCase,
      sent,
    } = await createHarness();
    const input = {
      invitationVersion: 1,
      decision: "join" as const,
      idempotencyKey: "v2b-join-exact",
    };
    const joined = await invitationService.decide(
      daniel.id,
      sent.invitation.id,
      input,
    );
    const replayed = await invitationService.decide(
      daniel.id,
      sent.invitation.id,
      input,
    );

    expect(joined).toMatchObject({
      invitation: { status: "joined", availableActions: [] },
      receipt: { idempotencyStatus: "created" },
    });
    expect(replayed).toMatchObject({
      invitation: { status: "joined" },
      receipt: { idempotencyStatus: "replayed" },
    });
    await expect(
      invitationService.decide(daniel.id, sent.invitation.id, {
        ...input,
        decision: "decline",
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);
    await expect(
      invitationService.getForOwner(maya.id, privateCase.case.id),
    ).resolves.toMatchObject({ status: "joined", availableActions: [] });

    const [participant] = await connection.database
      .select()
      .from(caseParticipants)
      .where(
        and(
          eq(caseParticipants.caseId, privateCase.case.id),
          eq(caseParticipants.userId, daniel.id),
          eq(caseParticipants.fixtureNamespace, fixtureNamespace),
        ),
      );
    const [repairCase] = await connection.database
      .select()
      .from(repairCases)
      .where(eq(repairCases.id, privateCase.case.id));
    const decisions = await connection.database
      .select()
      .from(caseInvitationDecisions)
      .where(eq(caseInvitationDecisions.fixtureNamespace, fixtureNamespace));
    const deliveries = await connection.database
      .select()
      .from(inProductNotifications)
      .where(eq(inProductNotifications.fixtureNamespace, fixtureNamespace));
    expect(participant).toMatchObject({
      status: "joined",
      nextActionCode: "begin_private_preparation",
    });
    expect(participant?.joinedAt).toEqual(currentTime);
    expect(repairCase).toMatchObject({ status: "partner_preparing" });
    expect(decisions).toEqual([
      expect.objectContaining({
        invitationVersion: 1,
        actorUserId: daniel.id,
        decision: "join",
      }),
    ]);
    expect(deliveries).toEqual([
      expect.objectContaining({ status: "expired", kind: "initial" }),
    ]);
    expect(JSON.stringify({ participant, decisions, deliveries })).not.toMatch(
      /PRIVATE_(TITLE|INCIDENT|OUTCOME)_CANARY/,
    );
  });

  it("[EMO-PRI-CASE-005][NFR-PRIV-001] gives a joined partner an isolated private preparation lane", async () => {
    const {
      daniel,
      fixtureNamespace,
      invitationService,
      maya,
      privateCase,
      sent,
    } = await createHarness();
    const caseService = createPrivateCaseService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });

    await invitationService.decide(daniel.id, sent.invitation.id, {
      invitationVersion: 1,
      decision: "join",
      idempotencyKey: "v2c-join-for-private-lane",
    });

    await expect(
      caseService.getCase(daniel.id, privateCase.case.id),
    ).resolves.toMatchObject({
      version: 1,
      status: "partner_preparing",
      privateTitle: "",
      neutralTopic: "A plan that changed",
      incidentPrompt: "",
      desiredOutcome: "",
      readiness: "drafting",
      availableActions: ["edit", "continue_privately"],
    });
    await expect(
      caseService.getCase(maya.id, privateCase.case.id),
    ).resolves.toMatchObject({
      privateTitle: "PRIVATE_TITLE_CANARY",
      incidentPrompt: "PRIVATE_INCIDENT_CANARY",
      desiredOutcome: "PRIVATE_OUTCOME_CANARY",
    });
    const structureService = createStructuredReflectionService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    await expect(
      structureService.addOwnerItem(daniel.id, privateCase.case.id, {
        expectedCaseVersion: 1,
        itemType: "observation",
        content: "A preparation-bypass attempt.",
        uncertaintyLabel: "direct",
        idempotencyKey: "v2c-partner-blank-lane-item",
      }),
    ).rejects.toMatchObject({
      code: "invalid_transition",
      currentVersion: 1,
    } satisfies Partial<ApplicationError>);

    const saved = await caseService.updatePreparation(
      daniel.id,
      privateCase.case.id,
      {
        expectedVersion: 1,
        privateTitle: "DANIEL_PRIVATE_TITLE_CANARY",
        incidentPrompt: "DANIEL_PRIVATE_INCIDENT_CANARY",
        desiredOutcome: "DANIEL_PRIVATE_OUTCOME_CANARY",
        readiness: "ready_for_structure",
      },
    );

    expect(saved.case).toMatchObject({
      version: 2,
      privateTitle: "DANIEL_PRIVATE_TITLE_CANARY",
      incidentPrompt: "DANIEL_PRIVATE_INCIDENT_CANARY",
      desiredOutcome: "DANIEL_PRIVATE_OUTCOME_CANARY",
    });
    expect(
      JSON.stringify(await caseService.getCase(maya.id, privateCase.case.id)),
    ).not.toContain("DANIEL_PRIVATE");
    await expect(
      caseService.getCase(daniel.id, privateCase.case.id),
    ).resolves.not.toMatchObject({
      privateTitle: "PRIVATE_TITLE_CANARY",
      incidentPrompt: "PRIVATE_INCIDENT_CANARY",
      desiredOutcome: "PRIVATE_OUTCOME_CANARY",
    });

    const generated = await structureService.runReflection(
      daniel.id,
      privateCase.case.id,
      {
        expectedCaseVersion: 2,
        idempotencyKey: "v2c-partner-structure",
      },
    );
    const observation = generated.review.items.find(
      (item) => item.itemType === "observation",
    )!;
    await structureService.decideItem(
      daniel.id,
      privateCase.case.id,
      observation.id,
      {
        action: "confirm",
        expectedVersion: 1,
        idempotencyKey: "v2c-partner-confirm",
      },
    );
    const capsuleService = createContextCapsuleService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });
    const capsule = await capsuleService.generate(
      daniel.id,
      privateCase.case.id,
      {
        expectedCaseVersion: 2,
        sourceItemIds: [observation.id],
        idempotencyKey: "v2c-partner-capsule",
      },
    );

    expect(capsule.review.capsules).toHaveLength(1);
    expect(capsule.review.capsules[0]).toMatchObject({
      sourceItemIds: [observation.id],
      eligibleForFutureCaseUse: false,
    });
    await expect(
      structureService.getReview(maya.id, privateCase.case.id),
    ).resolves.toMatchObject({ items: [] });
    await expect(
      capsuleService.getReview(maya.id, privateCase.case.id),
    ).resolves.toMatchObject({ capsules: [] });
  });

  it("[EMO-INV-CASE-003][FR-INV-002] records a neutral decline without a reason", async () => {
    const {
      daniel,
      fixtureNamespace,
      invitationService,
      maya,
      privateCase,
      sent,
    } = await createHarness();
    const declined = await invitationService.decide(
      daniel.id,
      sent.invitation.id,
      {
        invitationVersion: 1,
        decision: "decline",
        idempotencyKey: "v2b-decline-exact",
      },
    );

    expect(declined.invitation).toMatchObject({
      status: "declined",
      availableActions: [],
    });
    await expect(
      invitationService.getForOwner(maya.id, privateCase.case.id),
    ).resolves.toMatchObject({ status: "declined", availableActions: [] });
    const [participant] = await connection.database
      .select()
      .from(caseParticipants)
      .where(
        and(
          eq(caseParticipants.caseId, privateCase.case.id),
          eq(caseParticipants.userId, daniel.id),
          eq(caseParticipants.fixtureNamespace, fixtureNamespace),
        ),
      );
    const [repairCase] = await connection.database
      .select()
      .from(repairCases)
      .where(eq(repairCases.id, privateCase.case.id));
    expect(participant).toMatchObject({
      status: "declined",
      nextActionCode: "invitation_declined",
    });
    expect(repairCase).toMatchObject({ status: "declined" });
    expect(JSON.stringify(declined)).not.toMatch(/reason|PRIVATE_/i);
  });

  it("[EMO-INV-CASE-004][FR-INV-003] resolves the exact expiry boundary and deterministic maintenance", async () => {
    const { daniel, invitationService, maya, privateCase, sent, setClock } =
      await createHarness();
    setClock(expiry);

    await expect(
      invitationService.decide(daniel.id, sent.invitation.id, {
        invitationVersion: 1,
        decision: "join",
        idempotencyKey: "v2b-expired-join",
      }),
    ).rejects.toMatchObject({
      code: "expired",
      currentVersion: 1,
      currentState: "expired",
    } satisfies Partial<ApplicationError>);
    await expect(
      invitationService.getForRecipient(daniel.id, sent.invitation.id),
    ).resolves.toMatchObject({ status: "expired", availableActions: [] });
    await expect(
      invitationService.getForOwner(maya.id, privateCase.case.id),
    ).resolves.toMatchObject({
      status: "expired",
      availableActions: ["renew"],
    });
    await expect(invitationService.resolveExpiries()).resolves.toEqual({
      resolved: 0,
    });
    await expect(
      invitationService.listNotifications(daniel.id),
    ).resolves.toEqual([]);

    const notificationOnly = await createHarness();
    notificationOnly.setClock(expiry);
    await expect(
      notificationOnly.invitationService.listNotifications(
        notificationOnly.daniel.id,
      ),
    ).resolves.toEqual([]);
    await expect(
      notificationOnly.invitationService.getForOwner(
        notificationOnly.maya.id,
        notificationOnly.privateCase.case.id,
      ),
    ).resolves.toMatchObject({ status: "expired" });
  });

  it("[EMO-INV-CASE-004][FR-NOT-001] bounds one reminder and isolates delivery failure", async () => {
    let deliveryAttempts = 0;
    const successful = await createHarness({
      deliverReminder: async () => {
        deliveryAttempts += 1;
      },
    });
    const reminder = await successful.invitationService.remind(
      successful.maya.id,
      successful.sent.invitation.id,
      { expectedVersion: 1, idempotencyKey: "v2b-reminder-once" },
    );
    const replayed = await successful.invitationService.remind(
      successful.maya.id,
      successful.sent.invitation.id,
      { expectedVersion: 1, idempotencyKey: "v2b-reminder-once" },
    );
    expect(reminder).toMatchObject({
      invitation: {
        status: "sent",
        reminderStatus: "sent",
        availableActions: ["withdraw"],
      },
      receipt: { idempotencyStatus: "created" },
    });
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    expect(deliveryAttempts).toBe(1);
    await expect(
      successful.invitationService.remind(
        successful.maya.id,
        successful.sent.invitation.id,
        { expectedVersion: 1, idempotencyKey: "v2b-reminder-twice" },
      ),
    ).rejects.toMatchObject({
      code: "invalid_transition",
      currentState: "reminder_already_sent",
    } satisfies Partial<ApplicationError>);
    await expect(
      successful.invitationService.listNotifications(successful.daniel.id),
    ).resolves.toEqual([
      expect.objectContaining({ kind: "reminder", status: "sent" }),
      expect.objectContaining({ kind: "initial", status: "sent" }),
    ]);

    const failed = await createHarness({ reminderFails: true });
    const failedReminder = await failed.invitationService.remind(
      failed.maya.id,
      failed.sent.invitation.id,
      { expectedVersion: 1, idempotencyKey: "v2b-reminder-fails" },
    );
    expect(failedReminder).toMatchObject({
      invitation: {
        status: "sent",
        reminderStatus: "failed_retryable",
        availableActions: ["withdraw"],
      },
      receipt: { idempotencyStatus: "created" },
    });
    const [failedDomainReceipt] = await connection.database
      .select()
      .from(caseInvitationReminders)
      .where(
        eq(caseInvitationReminders.fixtureNamespace, failed.fixtureNamespace),
      );
    expect(failedDomainReceipt).toMatchObject({
      deliveryStatus: "failed_retryable",
    });
    await expect(
      failed.invitationService.listNotifications(failed.daniel.id),
    ).resolves.toEqual([
      expect.objectContaining({ kind: "initial", status: "sent" }),
    ]);
  });

  it("[EMO-INV-CASE-007][FR-NOT-001] gives terminal authority precedence over delayed reminder completion", async () => {
    const cases = [
      "pause",
      "unlink",
      "withdraw",
      "join",
      "decline",
      "expiry",
    ] as const;
    for (const terminalCase of cases) {
      let releaseDelivery!: () => void;
      let markDeliveryStarted!: () => void;
      const deliveryStarted = new Promise<void>((resolve) => {
        markDeliveryStarted = resolve;
      });
      const deliveryRelease = new Promise<void>((resolve) => {
        releaseDelivery = resolve;
      });
      let deliveryAttempts = 0;
      const harness = await createHarness({
        deliverReminder: async () => {
          deliveryAttempts += 1;
          markDeliveryStarted();
          await deliveryRelease;
          if (terminalCase === "decline") {
            throw new Error("Synthetic delayed delivery failure");
          }
        },
      });
      const reminderInput = {
        expectedVersion: 1,
        idempotencyKey: `v8b16-${terminalCase}-delayed`,
      } as const;
      const reminderPromise = harness.invitationService.remind(
        harness.inviter.id,
        harness.sent.invitation.id,
        reminderInput,
      );
      await deliveryStarted;

      if (terminalCase === "pause") {
        await harness.lifecycleService.pause(
          harness.recipient.id,
          harness.relationshipId,
          {
            expectedVersion: 1,
            idempotencyKey: "v8b16-pause-during-delivery",
          },
        );
      } else if (terminalCase === "unlink") {
        await harness.lifecycleService.unlink(
          harness.recipient.id,
          harness.relationshipId,
          {
            expectedVersion: 1,
            idempotencyKey: "v8b16-unlink-during-delivery",
          },
        );
      } else if (terminalCase === "withdraw") {
        await harness.invitationService.withdraw(
          harness.inviter.id,
          harness.sent.invitation.id,
          {
            expectedVersion: 1,
            idempotencyKey: "v8b16-withdraw-during-delivery",
          },
        );
      } else if (terminalCase === "join" || terminalCase === "decline") {
        await harness.invitationService.decide(
          harness.recipient.id,
          harness.sent.invitation.id,
          {
            invitationVersion: 1,
            decision: terminalCase,
            idempotencyKey: `v8b16-${terminalCase}-during-delivery`,
          },
        );
      } else {
        harness.setClock(expiry);
        await expect(
          harness.invitationService.resolveExpiries(),
        ).resolves.toEqual({ resolved: 1 });
      }

      releaseDelivery();
      if (terminalCase === "unlink") {
        await expect(reminderPromise).rejects.toMatchObject({
          code: "relationship_unlinked",
        } satisfies Partial<ApplicationError>);
      } else {
        await expect(reminderPromise).resolves.toBeDefined();
      }

      const [reminder] = await connection.database
        .select({ deliveryStatus: caseInvitationReminders.deliveryStatus })
        .from(caseInvitationReminders)
        .where(
          eq(
            caseInvitationReminders.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        );
      const [notification] = await connection.database
        .select({ status: inProductNotifications.status })
        .from(inProductNotifications)
        .where(
          and(
            eq(
              inProductNotifications.fixtureNamespace,
              harness.fixtureNamespace,
            ),
            eq(inProductNotifications.kind, "reminder"),
          ),
        );
      expect(reminder?.deliveryStatus).toBe("suppressed");
      expect(notification?.status).toBe(
        terminalCase === "pause" || terminalCase === "unlink"
          ? "suppressed"
          : "expired",
      );
      expect(deliveryAttempts).toBe(1);

      const replay = harness.invitationService.remind(
        harness.inviter.id,
        harness.sent.invitation.id,
        reminderInput,
      );
      if (terminalCase === "unlink") {
        await expect(replay).rejects.toMatchObject({
          code: "relationship_unlinked",
        } satisfies Partial<ApplicationError>);
      } else {
        await expect(replay).resolves.toMatchObject({
          receipt: { idempotencyStatus: "replayed" },
        });
      }
      expect(deliveryAttempts).toBe(1);
    }
  });

  it("[EMO-INV-CASE-004][FR-INV-003] withdraws and renews without inherited action state", async () => {
    const { daniel, invitationService, maya, sent } = await createHarness();
    await invitationService.remind(maya.id, sent.invitation.id, {
      expectedVersion: 1,
      idempotencyKey: "v2b-before-withdraw-reminder",
    });
    const withdrawn = await invitationService.withdraw(
      maya.id,
      sent.invitation.id,
      {
        expectedVersion: 1,
        idempotencyKey: "v2b-withdraw-exact",
      },
    );
    expect(withdrawn.invitation).toMatchObject({
      version: 1,
      status: "withdrawn",
      availableActions: ["renew"],
    });

    const renewed = await invitationService.renew(maya.id, sent.invitation.id, {
      expectedVersion: 1,
      expiresAt: new Date("2026-07-25T16:00:00.000Z"),
      idempotencyKey: "v2b-renew-exact",
    });
    expect(renewed.invitation).toMatchObject({
      version: 2,
      status: "sent",
      reminderStatus: "not_sent",
      availableActions: ["remind", "withdraw"],
    });
    await expect(
      invitationService.getForRecipient(daniel.id, sent.invitation.id),
    ).resolves.toMatchObject({
      version: 2,
      status: "sent",
      availableActions: ["join", "decline"],
    });
    expect(
      await connection.database
        .select()
        .from(caseInvitationVersions)
        .where(eq(caseInvitationVersions.invitationId, sent.invitation.id)),
    ).toHaveLength(2);
    await expect(
      invitationService.listNotifications(daniel.id),
    ).resolves.toEqual([
      expect.objectContaining({
        targetVersion: 2,
        kind: "initial",
        status: "sent",
      }),
    ]);
  });

  it("[EMO-INV-CASE-005][NFR-SEC-002] rejects stale or wrong-principal commands and commits one racing transition", async () => {
    const { daniel, invitationService, maya, sent } = await createHarness();
    await expect(
      invitationService.decide(daniel.id, sent.invitation.id, {
        invitationVersion: 2,
        decision: "join",
        idempotencyKey: "v2b-stale-decision",
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
      currentVersion: 1,
    } satisfies Partial<ApplicationError>);
    await expect(
      invitationService.decide(maya.id, sent.invitation.id, {
        invitationVersion: 1,
        decision: "join",
        idempotencyKey: "v2b-owner-cannot-join",
      }),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    await expect(
      invitationService.remind(daniel.id, sent.invitation.id, {
        expectedVersion: 1,
        idempotencyKey: "v2b-recipient-cannot-remind",
      }),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);

    const raced = await Promise.allSettled([
      invitationService.decide(daniel.id, sent.invitation.id, {
        invitationVersion: 1,
        decision: "join",
        idempotencyKey: "v2b-race-join",
      }),
      invitationService.withdraw(maya.id, sent.invitation.id, {
        expectedVersion: 1,
        idempotencyKey: "v2b-race-withdraw",
      }),
    ]);
    expect(
      raced.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(raced.filter((result) => result.status === "rejected")).toHaveLength(
      1,
    );
    const [current] = await connection.database
      .select({ status: caseInvitations.status })
      .from(caseInvitations)
      .where(eq(caseInvitations.id, sent.invitation.id));
    expect(["joined", "withdrawn"]).toContain(current?.status);
  });

  it("[EMO-REL-PAUSE-001][EMO-INV-CASE-005] keeps a paused invitation historical and permits only owner withdrawal", async () => {
    const harness = await createHarness({ inviter: "daniel" });
    await harness.lifecycleService.pause(
      harness.recipient.id,
      harness.relationshipId,
      {
        expectedVersion: 1,
        idempotencyKey: "v8b7-pause-role-swapped",
      },
    );

    await expect(
      harness.invitationService.getForOwner(
        harness.inviter.id,
        harness.privateCase.case.id,
      ),
    ).resolves.toMatchObject({
      relationshipStatus: "paused",
      status: "sent",
      availableActions: ["withdraw"],
    });
    await expect(
      harness.invitationService.getForRecipient(
        harness.recipient.id,
        harness.sent.invitation.id,
      ),
    ).resolves.toMatchObject({
      relationshipStatus: "paused",
      status: "sent",
      availableActions: [],
    });
    await expect(
      harness.invitationService.listNotifications(harness.recipient.id),
    ).resolves.toEqual([]);

    const pausedCommands = [
      () =>
        harness.invitationService.remind(
          harness.inviter.id,
          harness.sent.invitation.id,
          {
            expectedVersion: 1,
            idempotencyKey: "v8b7-paused-remind",
          },
        ),
      () =>
        harness.invitationService.decide(
          harness.recipient.id,
          harness.sent.invitation.id,
          {
            invitationVersion: 1,
            decision: "join",
            idempotencyKey: "v8b7-paused-join",
          },
        ),
      () =>
        harness.invitationService.decide(
          harness.recipient.id,
          harness.sent.invitation.id,
          {
            invitationVersion: 1,
            decision: "decline",
            idempotencyKey: "v8b7-paused-decline",
          },
        ),
      () =>
        harness.invitationService.renew(
          harness.inviter.id,
          harness.sent.invitation.id,
          {
            expectedVersion: 1,
            expiresAt: new Date("2026-07-25T16:00:00.000Z"),
            idempotencyKey: "v8b7-paused-renew",
          },
        ),
    ];
    for (const command of pausedCommands) {
      await expect(command()).rejects.toMatchObject({
        code: "relationship_paused",
        availableActions: [],
      } satisfies Partial<ApplicationError>);
    }

    const input = {
      expectedVersion: 1,
      idempotencyKey: "v8b7-paused-withdraw",
    } as const;
    const withdrawn = await harness.invitationService.withdraw(
      harness.inviter.id,
      harness.sent.invitation.id,
      input,
    );
    const replayed = await harness.invitationService.withdraw(
      harness.inviter.id,
      harness.sent.invitation.id,
      input,
    );
    expect(withdrawn).toMatchObject({
      invitation: {
        relationshipStatus: "paused",
        status: "withdrawn",
        availableActions: [],
      },
      receipt: { idempotencyStatus: "created" },
    });
    expect(replayed.receipt).toMatchObject({
      operationId: withdrawn.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    await expect(
      harness.privateCaseService.getCase(
        harness.inviter.id,
        harness.privateCase.case.id,
      ),
    ).resolves.toMatchObject({
      privateTitle: "PRIVATE_TITLE_CANARY",
      status: "discarded",
    });
  });

  it("[EMO-REL-UNLINK-002][EMO-REL-UNLINK-003] removes every old invitation capability without deleting private case ownership", async () => {
    const harness = await createHarness();
    await harness.lifecycleService.unlink(
      harness.recipient.id,
      harness.relationshipId,
      {
        expectedVersion: 1,
        idempotencyKey: "v8b7-unlink-recipient",
      },
    );

    const reads = [
      () =>
        harness.invitationService.getForOwner(
          harness.inviter.id,
          harness.privateCase.case.id,
        ),
      () =>
        harness.invitationService.getForRecipient(
          harness.recipient.id,
          harness.sent.invitation.id,
        ),
    ];
    for (const read of reads) {
      await expect(read()).rejects.toMatchObject({
        code: "relationship_unlinked",
      } satisfies Partial<ApplicationError>);
    }

    const unlinkedCommands = [
      () =>
        harness.invitationService.send(
          harness.inviter.id,
          harness.privateCase.case.id,
          harness.sendInput,
        ),
      () =>
        harness.invitationService.remind(
          harness.inviter.id,
          harness.sent.invitation.id,
          {
            expectedVersion: 1,
            idempotencyKey: "v8b7-unlinked-remind",
          },
        ),
      () =>
        harness.invitationService.decide(
          harness.recipient.id,
          harness.sent.invitation.id,
          {
            invitationVersion: 1,
            decision: "join",
            idempotencyKey: "v8b7-unlinked-join",
          },
        ),
      () =>
        harness.invitationService.decide(
          harness.recipient.id,
          harness.sent.invitation.id,
          {
            invitationVersion: 1,
            decision: "decline",
            idempotencyKey: "v8b7-unlinked-decline",
          },
        ),
      () =>
        harness.invitationService.withdraw(
          harness.inviter.id,
          harness.sent.invitation.id,
          {
            expectedVersion: 1,
            idempotencyKey: "v8b7-unlinked-withdraw",
          },
        ),
      () =>
        harness.invitationService.renew(
          harness.inviter.id,
          harness.sent.invitation.id,
          {
            expectedVersion: 1,
            expiresAt: new Date("2026-07-25T16:00:00.000Z"),
            idempotencyKey: "v8b7-unlinked-renew",
          },
        ),
    ];
    for (const command of unlinkedCommands) {
      await expect(command()).rejects.toMatchObject({
        code: "relationship_unlinked",
      } satisfies Partial<ApplicationError>);
    }
    await expect(
      harness.invitationService.listNotifications(harness.recipient.id),
    ).resolves.toEqual([]);
    await expect(
      harness.privateCaseService.getCase(
        harness.inviter.id,
        harness.privateCase.case.id,
      ),
    ).resolves.toMatchObject({
      privateTitle: "PRIVATE_TITLE_CANARY",
      status: "awaiting_partner",
    });
  });

  it("[EMO-INV-CASE-005][NFR-SEC-002] reauthorizes invitation replay readback after lifecycle reduction", async () => {
    const harness = await createHarness();
    const input = {
      expectedVersion: 1,
      idempotencyKey: "v8b7-remind-before-pause",
    } as const;
    const created = await harness.invitationService.remind(
      harness.inviter.id,
      harness.sent.invitation.id,
      input,
    );
    await harness.lifecycleService.pause(
      harness.inviter.id,
      harness.relationshipId,
      {
        expectedVersion: 1,
        idempotencyKey: "v8b7-pause-after-remind",
      },
    );
    const replayed = await harness.invitationService.remind(
      harness.inviter.id,
      harness.sent.invitation.id,
      input,
    );
    expect(replayed).toMatchObject({
      invitation: {
        relationshipStatus: "paused",
        availableActions: ["withdraw"],
      },
      receipt: {
        operationId: created.receipt.operationId,
        idempotencyStatus: "replayed",
      },
    });
    expect(
      await connection.database
        .select()
        .from(caseInvitationReminders)
        .where(
          eq(
            caseInvitationReminders.fixtureNamespace,
            harness.fixtureNamespace,
          ),
        ),
    ).toHaveLength(1);

    await harness.lifecycleService.unlink(
      harness.recipient.id,
      harness.relationshipId,
      {
        expectedVersion: 2,
        idempotencyKey: "v8b7-unlink-after-remind",
      },
    );
    await expect(
      harness.invitationService.remind(
        harness.inviter.id,
        harness.sent.invitation.id,
        input,
      ),
    ).rejects.toMatchObject({
      code: "relationship_unlinked",
    } satisfies Partial<ApplicationError>);
  });
});
