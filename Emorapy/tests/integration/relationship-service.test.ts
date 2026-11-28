import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq, inArray } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  relationshipParticipants,
  relationshipProposalDecisions,
  relationships,
} from "@/server/data/schema";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { ApplicationError } from "@/shared/contracts/application-error";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-19T12:00:00.000Z");

describe("relationship authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-relationship-${randomUUID()}`;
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
    let currentTime = initialTime;
    const service = createRelationshipService({
      database: connection.database,
      fixtureNamespace,
      now: () => currentTime,
    });

    if (!maya || !daniel) {
      throw new Error("Expected both fictional principals.");
    }

    return {
      daniel,
      fixtureNamespace,
      maya,
      service,
      setCurrentTime: (value: Date) => {
        currentTime = value;
      },
    };
  }

  it("[EMO-REL-LINK-001][FR-REL-002][FR-REL-004] creates one linked relationship only after two exact approvals", async () => {
    const { daniel, fixtureNamespace, maya, service } = await createHarness();
    const created = await service.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Maya and Daniel",
      expiresAt: new Date("2026-07-26T12:00:00.000Z"),
      idempotencyKey: "link-create-001",
    });

    const firstDecision = await service.decideProposal(
      maya.id,
      created.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      },
    );
    expect(firstDecision.proposal).toMatchObject({
      status: "accepted_by_one",
      acceptanceCount: 1,
      relationshipId: null,
    });

    const secondDecision = await service.decideProposal(
      daniel.id,
      created.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      },
    );
    expect(secondDecision.proposal).toMatchObject({
      status: "confirmed",
      acceptanceCount: 2,
    });
    expect(secondDecision.proposal.relationshipId).toBeTruthy();

    const [membershipCount] = await connection.database
      .select({ value: count() })
      .from(relationshipParticipants)
      .where(
        and(
          eq(relationshipParticipants.fixtureNamespace, fixtureNamespace),
          inArray(relationshipParticipants.userId, [maya.id, daniel.id]),
        ),
      );
    expect(Number(membershipCount?.value)).toBe(2);
  });

  it("[EMO-REL-LINK-002][FR-REL-002] keeps one approval pending without granting membership", async () => {
    const { daniel, fixtureNamespace, maya, service } = await createHarness();
    const created = await service.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Private repair partners",
      expiresAt: new Date("2026-07-26T12:00:00.000Z"),
      idempotencyKey: "link-create-002",
    });

    await service.decideProposal(maya.id, created.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });
    const danielView = await service.getProposal(
      daniel.id,
      created.proposal.id,
    );
    const [relationshipCount] = await connection.database
      .select({ value: count() })
      .from(relationships)
      .where(eq(relationships.fixtureNamespace, fixtureNamespace));

    expect(danielView).toMatchObject({
      status: "accepted_by_one",
      acceptanceCount: 1,
      currentActorDecision: null,
      relationshipId: null,
    });
    expect(Number(relationshipCount?.value)).toBe(0);
  });

  it("[EMO-REL-LINK-003][FR-REL-002] creates an immutable new version and resets prior acceptance on edit", async () => {
    const { daniel, maya, service } = await createHarness();
    const created = await service.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Original neutral label",
      expiresAt: new Date("2026-07-26T12:00:00.000Z"),
      idempotencyKey: "link-create-003",
    });
    await service.decideProposal(maya.id, created.proposal.id, {
      proposalVersion: 1,
      expectedVersion: 1,
      decision: "accept",
    });

    const edited = await service.editProposal(maya.id, created.proposal.id, {
      expectedVersion: 1,
      neutralLabel: "Updated neutral label",
      expiresAt: new Date("2026-07-27T12:00:00.000Z"),
      idempotencyKey: "link-edit-0030",
    });
    expect(edited.proposal).toMatchObject({
      version: 2,
      status: "proposed",
      neutralLabel: "Updated neutral label",
      acceptanceCount: 0,
    });
    await expect(
      service.decideProposal(daniel.id, created.proposal.id, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
    } satisfies Partial<ApplicationError>);

    const oldDecisions = await connection.database
      .select()
      .from(relationshipProposalDecisions)
      .where(
        and(
          eq(relationshipProposalDecisions.proposalId, created.proposal.id),
          eq(relationshipProposalDecisions.proposalVersion, 1),
        ),
      );
    expect(oldDecisions).toHaveLength(1);
  });

  it("[EMO-REL-LINK-004][FR-REL-002][FR-REL-004] keeps decline neutral and commits expiry before allowing a replacement proposal", async () => {
    const declinedHarness = await createHarness();
    const declinedProposal = await declinedHarness.service.createProposal(
      declinedHarness.maya.id,
      {
        inviteeUserId: declinedHarness.daniel.id,
        neutralLabel: "Neutral connection",
        expiresAt: new Date("2026-07-26T12:00:00.000Z"),
        idempotencyKey: "link-create-004",
      },
    );
    await declinedHarness.service.decideProposal(
      declinedHarness.daniel.id,
      declinedProposal.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "decline",
      },
    );
    const initiatorView = await declinedHarness.service.getProposal(
      declinedHarness.maya.id,
      declinedProposal.proposal.id,
    );
    expect(initiatorView).toMatchObject({
      status: "rejected",
      currentActorDecision: null,
      acceptanceCount: 0,
    });

    const expiredHarness = await createHarness();
    const expiredProposal = await expiredHarness.service.createProposal(
      expiredHarness.maya.id,
      {
        inviteeUserId: expiredHarness.daniel.id,
        neutralLabel: "Expiring connection",
        expiresAt: new Date("2026-07-20T12:00:00.000Z"),
        idempotencyKey: "link-expire-004",
      },
    );
    expiredHarness.setCurrentTime(new Date("2026-07-21T12:00:00.000Z"));

    const expiredView = await expiredHarness.service.getProposal(
      expiredHarness.daniel.id,
      expiredProposal.proposal.id,
    );
    expect(expiredView.status).toBe("expired");
    const replacement = await expiredHarness.service.createProposal(
      expiredHarness.daniel.id,
      {
        inviteeUserId: expiredHarness.maya.id,
        neutralLabel: "Fresh connection",
        expiresAt: new Date("2026-07-28T12:00:00.000Z"),
        idempotencyKey: "link-replace-004",
      },
    );
    expect(replacement.proposal.id).not.toBe(expiredProposal.proposal.id);
  });

  it("[EMO-REL-LINK-005][FR-REL-002][FR-REL-004] makes duplicate and concurrent commands deterministic", async () => {
    const { daniel, fixtureNamespace, maya, service } = await createHarness();
    const input = {
      inviteeUserId: daniel.id,
      neutralLabel: "Concurrent connection",
      expiresAt: new Date("2026-07-26T12:00:00.000Z"),
      idempotencyKey: "link-create-005",
    } as const;
    const created = await service.createProposal(maya.id, input);
    const replayed = await service.createProposal(maya.id, input);

    expect(replayed.proposal.id).toBe(created.proposal.id);
    expect(replayed.receipt).toMatchObject({
      operationId: created.receipt.operationId,
      idempotencyStatus: "replayed",
    });
    await expect(
      service.createProposal(maya.id, {
        ...input,
        neutralLabel: "Different intent",
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);

    const [mayaDecision, danielDecision] = await Promise.all([
      service.decideProposal(maya.id, created.proposal.id, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      }),
      service.decideProposal(daniel.id, created.proposal.id, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      }),
    ]);
    expect([
      mayaDecision.proposal.status,
      danielDecision.proposal.status,
    ]).toContain("confirmed");

    const [relationshipCount] = await connection.database
      .select({ value: count() })
      .from(relationships)
      .where(eq(relationships.fixtureNamespace, fixtureNamespace));
    const [membershipCount] = await connection.database
      .select({ value: count() })
      .from(relationshipParticipants)
      .where(eq(relationshipParticipants.fixtureNamespace, fixtureNamespace));
    expect(Number(relationshipCount?.value)).toBe(1);
    expect(Number(membershipCount?.value)).toBe(2);

    const duplicateDecision = await service.decideProposal(
      maya.id,
      created.proposal.id,
      {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      },
    );
    expect(duplicateDecision.receipt.idempotencyStatus).toBe("replayed");
  });

  it("[EMO-REL-LINK-006][FR-REL-004] denies non-participants and reverse duplicate proposals without revealing membership detail", async () => {
    const { daniel, maya, service } = await createHarness();
    const created = await service.createProposal(maya.id, {
      inviteeUserId: daniel.id,
      neutralLabel: "Equal principals",
      expiresAt: new Date("2026-07-26T12:00:00.000Z"),
      idempotencyKey: "link-create-006",
    });

    await expect(
      service.getProposal(randomUUID(), created.proposal.id),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    await expect(
      service.createProposal(daniel.id, {
        inviteeUserId: maya.id,
        neutralLabel: "Reverse duplicate",
        expiresAt: new Date("2026-07-26T12:00:00.000Z"),
        idempotencyKey: "link-reverse-006",
      }),
    ).rejects.toMatchObject({
      code: "conflict",
    } satisfies Partial<ApplicationError>);
  });
});
