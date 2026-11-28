import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { readContextRegistryUsing } from "@/server/application/context-registry";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

const fixtureSecret =
  "active086-fictional-registry-cursor-secret-00000000000000";
async function failureCode(promise: Promise<unknown>) {
  return promise.then(
    () => "accepted",
    (error: unknown) =>
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "unexpected",
  );
}

describe("[EMO-ACTIVE-086] fictional partner-visible revision privacy", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const baseNamespace = environment.DEMO_FIXTURE_NAMESPACE;
  const cases = [
    "maya0",
    "maya1",
    "maya2",
    "daniel0",
    "daniel1",
    "daniel2",
  ] as const;
  let connection: DatabaseConnection;
  beforeAll(async () => {
    if (
      !/^active063-[a-z0-9-]+$/.test(baseNamespace) ||
      baseNamespace !== process.env.ACTIVE063_TEST_NAMESPACE ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_SYSTEM_ID ?? "") ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "") ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Attested fictional target required");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    connection = createDatabaseConnection(environment);
    const identity = await connection.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text AS system_identifier FROM pg_control_system()",
    );
    const journal = await connection.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID ||
      journal.rows[0]?.count !== process.env.ACTIVE063_TEST_JOURNAL_COUNT
    )
      throw new Error("Fictional target mismatch");
    const tables = await connection.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    for (const row of tables.rows) {
      const name = row.table_name.replaceAll('"', '""');
      for (const label of cases) {
        const found = await connection.pool.query(
          `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
          [`${baseNamespace}-${label}`],
        );
        if (found.rows[0]?.present)
          throw new Error("Fixture namespace already used");
      }
    }
  }, 30000);
  afterAll(async () => {
    await connection?.close();
  });
  it.each(cases)(
    "hides private revision counts for %s",
    async (label) => {
      const now = new Date();
      const namespace = `${baseNamespace}-${label}`;
      const count = Number(label.at(-1));
      const fixture = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: `active086-${label}`,
      });
      const source = label.startsWith("maya") ? fixture.maya : fixture.daniel;
      const partner = label.startsWith("maya") ? fixture.daniel : fixture.maya;
      const sourceLearning = label.startsWith("maya")
        ? fixture.mayaLearning
        : fixture.danielLearning;
      const memory = createSharedMemoryService({
        database: connection.database,
        fixtureNamespace: namespace,
        now: () => now,
        decisionTokenSecret: fixtureSecret,
        decisionTokenEnvironment: "test",
      });
      const created = await memory.createProposal(source.id, fixture.caseId, {
        expectedPrivateProposalVersion: sourceLearning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: `active086-${label}-create`,
      });
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("Missing fictional private proposal");
      const sourceApproved = await memory.decideProposal(
        source.id,
        fixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: proposal.version,
          decision: "source_approve",
          idempotencyKey: `active086-${label}-first-approve`,
        },
      );
      const firstVisible = (
        await memory.getMemory(partner.id, fixture.caseId)
      ).shared.proposals.find((entry) => entry.id === proposal.id);
      if (!firstVisible) throw new Error("Missing first partner proposal");
      if (!firstVisible.decisionToken)
        throw new Error("Missing initial partner token");
      const initialInput = { decisionToken: firstVisible.decisionToken };
      const initial = await memory.decideProposal(
        partner.id,
        fixture.caseId,
        proposal.id,
        {
          ...initialInput,
          decision: "accept",
          idempotencyKey: `active086-${label}-first-accept`,
        },
      );
      const item = initial.memory.shared.items.find(
        (entry) => entry.status === "active",
      );
      if (!item) throw new Error("Missing active fictional item");
      await memory.correctItem(partner.id, fixture.caseId, item.id, {
        expectedItemVersion: item.version,
        exactText: "Fictional partner correction.",
        idempotencyKey: `active086-${label}-correction`,
      });
      const historyBefore = (
        await memory.getMemory(partner.id, fixture.caseId)
      ).shared.proposals.find((entry) => entry.id === proposal.id);
      if (
        !historyBefore ||
        historyBefore.projection !== "own_submitted_correction"
      )
        throw new Error("Missing historical correction");
      let ownerVersion = (await memory.getMemory(source.id, fixture.caseId))
        .private.proposal?.version;
      if (!ownerVersion) throw new Error("Missing source private correction");
      for (let index = 0; index < count; index++) {
        const edited = await memory.editProposal(
          source.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: ownerVersion,
            exactText: `Fictional source-private edit ${index}.`,
            idempotencyKey: `active086-${label}-edit-${index}`,
          },
        );
        ownerVersion = edited.memory.private.proposal!.version;
        const during = (
          await memory.getMemory(partner.id, fixture.caseId)
        ).shared.proposals.find((entry) => entry.id === proposal.id);
        expect(during).toEqual(historyBefore);
      }
      const historyPayload = historyBefore as unknown as Record<
        string,
        unknown
      >;
      expect.soft(historyPayload).not.toHaveProperty("version");
      expect.soft(historyPayload).not.toHaveProperty("decisionToken");
      await memory.decideProposal(source.id, fixture.caseId, proposal.id, {
        expectedProposalVersion: ownerVersion,
        decision: "source_approve",
        idempotencyKey: `active086-${label}-source-reapprove`,
      });
      const read = await memory.getMemory(partner.id, fixture.caseId);
      const actionable = read.shared.proposals.find(
        (entry) => entry.id === proposal.id,
      );
      if (!actionable) throw new Error("Missing partner actionable proposal");
      const publicPayload = actionable as unknown as Record<string, unknown>;
      expect.soft(publicPayload).not.toHaveProperty("version");
      expect
        .soft(
          typeof publicPayload.decisionToken === "string" &&
            /^sm1\.[A-Za-z0-9_-]{43}$/.test(publicPayload.decisionToken),
        )
        .toBe(true);
      const registry = await readContextRegistryUsing({
        database: connection.database,
        fixtureNamespace: namespace,
        actorUserId: partner.id,
        secret: fixtureSecret,
        collection: "shared_proposals",
        longHistoryRuntimeEnabled: false,
        now,
      });
      const record = registry.records.find((entry) => entry.id === proposal.id);
      if (!record) throw new Error("Missing fictional registry proposal");
      expect.soft(record).not.toHaveProperty("version");
      expect.soft(record.sourceReference).not.toMatch(/\s·\s*v\d+/);
      const wrong = await failureCode(
        memory.decideProposal(partner.id, fixture.caseId, proposal.id, {
          expectedProposalVersion: ownerVersion + 1,
          decision: "source_approve",
          idempotencyKey: `active086-${label}-wrong-guess`,
        }),
      );
      const exact = await failureCode(
        memory.decideProposal(partner.id, fixture.caseId, proposal.id, {
          expectedProposalVersion: ownerVersion,
          decision: "source_approve",
          idempotencyKey: `active086-${label}-exact-guess`,
        }),
      );
      expect
        .soft([wrong, exact])
        .toEqual(["invalid_request", "invalid_request"]);
      if (!actionable.decisionToken) throw new Error("Missing partner token");
      const decisionInput = { decisionToken: actionable.decisionToken };
      const key = `active086-${label}-partner-accept`;
      const accepted = await memory.decideProposal(
        partner.id,
        fixture.caseId,
        proposal.id,
        { ...decisionInput, decision: "accept", idempotencyKey: key },
      );
      expect.soft(accepted.receipt).not.toHaveProperty("resultingVersion");
      expect(accepted.receipt).toMatchObject({
        decisionToken: actionable.decisionToken,
        decision: "accept",
      });
      const replayed = await memory.decideProposal(
        partner.id,
        fixture.caseId,
        proposal.id,
        { ...decisionInput, decision: "accept", idempotencyKey: key },
      );
      expect(replayed.receipt.idempotencyStatus).toBe("replayed");
      expect.soft(replayed.receipt).not.toHaveProperty("resultingVersion");
      expect(replayed.receipt).toMatchObject({
        decisionToken: actionable.decisionToken,
        decision: "accept",
      });
      expect
        .soft(
          await failureCode(
            memory.decideProposal(partner.id, fixture.caseId, proposal.id, {
              expectedProposalVersion: ownerVersion,
              decision: "accept",
              idempotencyKey: key,
            }),
          ),
        )
        .toBe("invalid_request");
      expect(sourceApproved.receipt.idempotencyStatus).toBe("created");
    },
    120000,
  );
});
