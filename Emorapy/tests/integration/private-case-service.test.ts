import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  caseParticipants,
  operationReceipts,
  repairCases,
} from "@/server/data/schema";
import { createPrivateCaseService } from "@/server/domain/case/private-case-service";
import { createRelationshipService } from "@/server/domain/relationship/relationship-service";
import { ApplicationError } from "@/shared/contracts/application-error";
import {
  holdPausedRelationshipTransition,
  waitUntilBlockedBy,
} from "./support/relationship-authority-barrier";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const initialTime = new Date("2026-07-19T14:00:00.000Z");

describe("private repair-case authority", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-case-${randomUUID()}`;
  let harnessIndex = 0;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function createHarness(link = true) {
    harnessIndex += 1;
    const fixtureNamespace = `${runNamespace}-${harnessIndex}`;
    const [maya, daniel] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );

    if (!maya || !daniel) {
      throw new Error("Expected both fictional principals.");
    }

    let relationshipId: string | null = null;
    if (link) {
      const relationshipService = createRelationshipService({
        database: connection.database,
        fixtureNamespace,
        now: () => initialTime,
      });
      const proposal = await relationshipService.createProposal(maya.id, {
        inviteeUserId: daniel.id,
        neutralLabel: "Private repair partners",
        expiresAt: new Date("2026-07-26T14:00:00.000Z"),
        idempotencyKey: `case-link-${harnessIndex}`,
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
      relationshipId = linked.proposal.relationshipId;
      if (!relationshipId) throw new Error("Expected a linked relationship.");
    }

    return {
      daniel,
      fixtureNamespace,
      maya,
      relationshipId,
      service: createPrivateCaseService({
        database: connection.database,
        fixtureNamespace,
        now: () => initialTime,
      }),
    };
  }

  function caseInput(suffix: string) {
    return {
      privateTitle: `Dinner reflection ${suffix}`,
      neutralTopic: "A plan that changed",
      incidentPrompt: `PRIVATE_INCIDENT_${suffix}`,
      desiredOutcome: `PRIVATE_OUTCOME_${suffix}`,
      readiness: "drafting" as const,
      idempotencyKey: `case-create-${suffix}`,
    };
  }

  it("[EMO-INV-CASE-006][EMO-ACTIVE-011] rejects non-catalog topics across direct service writes", async () => {
    const { maya, service } = await createHarness();
    await expect(
      service.createCase(maya.id, {
        ...caseInput("UNSAFE"),
        neutralTopic: "You always ruin every plan.",
      }),
    ).rejects.toMatchObject({
      code: "invalid_request",
    } satisfies Partial<ApplicationError>);

    const created = await service.createCase(maya.id, caseInput("SAFE"));
    await expect(
      service.updatePreparation(maya.id, created.case.id, {
        expectedVersion: created.case.version,
        neutralTopic: "\u4f60\u7e3d\u662f\u6545\u610f\u50b7\u5bb3\u6211\u3002",
      }),
    ).rejects.toMatchObject({
      code: "invalid_request",
    } satisfies Partial<ApplicationError>);
  });

  it("[EMO-PRI-CASE-001][FR-PRI-003] creates, saves, reloads, and resumes one linked owner's draft", async () => {
    const { maya, service } = await createHarness();
    const created = await service.createCase(maya.id, caseInput("001"));
    const replayed = await service.createCase(maya.id, caseInput("001"));

    expect(created.case).toMatchObject({
      version: 1,
      status: "private_draft",
      readiness: "drafting",
      availableActions: ["edit", "discard", "continue_privately"],
    });
    expect(replayed).toMatchObject({
      case: { id: created.case.id },
      receipt: { idempotencyStatus: "replayed" },
    });
    await expect(
      service.createCase(maya.id, {
        ...caseInput("001"),
        neutralTopic: "A communication difficulty",
      }),
    ).rejects.toMatchObject({
      code: "duplicate_mismatch",
    } satisfies Partial<ApplicationError>);

    const saved = await service.updatePreparation(maya.id, created.case.id, {
      expectedVersion: 1,
      incidentPrompt: "I waited after our agreed time.",
      desiredOutcome: "Clarify what happened without assigning intent.",
      readiness: "ready_for_structure",
    });
    const reloaded = await service.getCase(maya.id, created.case.id);
    const summaries = await service.listActiveCaseSummaries(maya.id);

    expect(saved.case.version).toBe(2);
    expect(reloaded).toEqual(saved.case);
    expect(summaries).toEqual([
      expect.objectContaining({
        id: created.case.id,
        neutralTopic: "A plan that changed",
        publicStage: "Private draft",
        nextAction: "Continue private preparation",
      }),
    ]);
  });

  it("[EMO-ACTIVE-002] reauthorizes case creation after a waiting pause commits", async () => {
    const { fixtureNamespace, maya, relationshipId, service } =
      await createHarness();
    if (!relationshipId) throw new Error("Expected a linked relationship.");
    const barrier = await holdPausedRelationshipTransition(
      connection,
      fixtureNamespace,
      relationshipId,
    );
    let released = false;
    try {
      const pending = service.createCase(maya.id, caseInput("SERIALIZED")).then(
        (value) => ({ value, error: null }),
        (error: unknown) => ({ value: null, error }),
      );
      await waitUntilBlockedBy(connection, barrier.blockerPid);
      await barrier.commit();
      released = true;
      const outcome = await pending;
      expect(outcome.value).toBeNull();
      expect(outcome.error).toMatchObject({
        code: "forbidden",
      } satisfies Partial<ApplicationError>);
      const caseCount = await connection.database
        .select({ value: count() })
        .from(repairCases)
        .where(eq(repairCases.fixtureNamespace, fixtureNamespace));
      expect(caseCount[0]?.value).toBe(0);
    } finally {
      if (!released) await barrier.rollback();
    }
  });

  it("[EMO-ACTIVE-002] allows the waiting case command after the lifecycle transaction rolls back", async () => {
    const { fixtureNamespace, maya, relationshipId, service } =
      await createHarness();
    if (!relationshipId) throw new Error("Expected a linked relationship.");
    const barrier = await holdPausedRelationshipTransition(
      connection,
      fixtureNamespace,
      relationshipId,
    );
    let released = false;
    try {
      const pending = service.createCase(
        maya.id,
        caseInput("SERIALIZED_ROLLBACK"),
      );
      await waitUntilBlockedBy(connection, barrier.blockerPid);
      await barrier.rollback();
      released = true;
      await expect(pending).resolves.toMatchObject({
        case: { status: "private_draft" },
        receipt: { idempotencyStatus: "created" },
      });
    } finally {
      if (!released) await barrier.rollback();
    }
  });

  it("[EMO-PRI-CASE-002][NFR-PRIV-001] denies the partner before private fields and creates no partner participant or content-bearing receipt", async () => {
    const { daniel, fixtureNamespace, maya, service } = await createHarness();
    const created = await service.createCase(maya.id, caseInput("CANARY_002"));

    await expect(
      service.getCase(daniel.id, created.case.id),
    ).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<ApplicationError>);
    expect(await service.listActiveCaseSummaries(daniel.id)).toEqual([]);

    const participants = await connection.database
      .select()
      .from(caseParticipants)
      .where(eq(caseParticipants.caseId, created.case.id));
    const receipts = await connection.database
      .select()
      .from(operationReceipts)
      .where(
        and(
          eq(operationReceipts.fixtureNamespace, fixtureNamespace),
          eq(operationReceipts.targetId, created.case.id),
        ),
      );

    expect(participants).toHaveLength(1);
    expect(participants[0]?.userId).toBe(maya.id);
    expect(JSON.stringify(receipts)).not.toContain(
      "PRIVATE_INCIDENT_CANARY_002",
    );
    expect(JSON.stringify(receipts)).not.toContain(
      "PRIVATE_OUTCOME_CANARY_002",
    );
  });

  it("[EMO-PRI-CASE-003][NFR-REL-001] rejects a stale edit with the current owner-visible version", async () => {
    const { maya, service } = await createHarness();
    const created = await service.createCase(maya.id, caseInput("003"));
    await service.updatePreparation(maya.id, created.case.id, {
      expectedVersion: 1,
      privateTitle: "Current private title",
    });

    await expect(
      service.updatePreparation(maya.id, created.case.id, {
        expectedVersion: 1,
        privateTitle: "Stale overwrite",
      }),
    ).rejects.toMatchObject({
      code: "stale_version",
      currentVersion: 2,
      currentState: "private_draft",
    } satisfies Partial<ApplicationError>);

    await expect(
      service.getCase(maya.id, created.case.id),
    ).resolves.toMatchObject({
      privateTitle: "Current private title",
      version: 2,
    });

    const concurrent = await Promise.allSettled([
      service.updatePreparation(maya.id, created.case.id, {
        expectedVersion: 2,
        privateTitle: "Concurrent edit A",
      }),
      service.updatePreparation(maya.id, created.case.id, {
        expectedVersion: 2,
        privateTitle: "Concurrent edit B",
      }),
    ]);
    expect(
      concurrent.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      concurrent.find((result) => result.status === "rejected"),
    ).toMatchObject({
      reason: { code: "stale_version", currentVersion: 3 },
    });
  });

  it("[EMO-PRI-CASE-004][FR-PRI-003] requires confirmation and soft-discards only the exact unshared draft", async () => {
    const { fixtureNamespace, maya, service } = await createHarness();
    const first = await service.createCase(maya.id, caseInput("004A"));
    const second = await service.createCase(maya.id, caseInput("004B"));

    await expect(
      service.discardCase(maya.id, first.case.id, {
        expectedVersion: 1,
        confirmed: false,
        idempotencyKey: "case-discard-denied-004",
      }),
    ).rejects.toMatchObject({
      code: "invalid_request",
    } satisfies Partial<ApplicationError>);

    const discarded = await service.discardCase(maya.id, first.case.id, {
      expectedVersion: 1,
      confirmed: true,
      idempotencyKey: "case-discard-004",
    });
    const replayed = await service.discardCase(maya.id, first.case.id, {
      expectedVersion: 1,
      confirmed: true,
      idempotencyKey: "case-discard-004",
    });

    expect(discarded.case).toMatchObject({
      status: "discarded",
      version: 2,
      availableActions: [],
    });
    expect(replayed.receipt.idempotencyStatus).toBe("replayed");
    expect(await service.listActiveCaseSummaries(maya.id)).toEqual([
      expect.objectContaining({ id: second.case.id }),
    ]);

    const [storedCount] = await connection.database
      .select({ value: count() })
      .from(repairCases)
      .where(
        and(
          eq(repairCases.fixtureNamespace, fixtureNamespace),
          eq(repairCases.id, first.case.id),
        ),
      );
    expect(Number(storedCount?.value)).toBe(1);
  });

  it("[EMO-PRI-CASE-005][FR-PRI-003] rejects creation before a bilateral linked relationship exists", async () => {
    const { maya, service } = await createHarness(false);

    await expect(
      service.createCase(maya.id, caseInput("005")),
    ).rejects.toMatchObject({
      code: "forbidden",
    } satisfies Partial<ApplicationError>);
  });
});
