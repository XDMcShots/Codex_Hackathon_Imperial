import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

const secret = "active086-fictional-decision-token-secret-0000000000000000";
const environmentLabel = "test";
function token(
  input: {
    namespace: string;
    relationshipId: string;
    originCaseId: string;
    caseId: string;
    proposalId: string;
    actorId: string;
    version: number;
    status: string;
    target: string;
  },
  key = secret,
) {
  const derived = createHmac("sha256", key)
    .update("emorapy.shared-memory.decision-key.v1")
    .digest();
  const body = JSON.stringify([
    "shared_memory.decision.v1",
    environmentLabel,
    input.namespace,
    input.relationshipId,
    input.originCaseId,
    input.caseId,
    input.proposalId,
    input.actorId,
    input.version,
    input.status,
    input.target,
  ]);
  return `sm1.${createHmac("sha256", derived).update(body).digest("base64url")}`;
}
async function code(operation: Promise<unknown>) {
  return operation.then(
    () => "accepted",
    (error: unknown) =>
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "unexpected",
  );
}

describe("[EMO-ACTIVE-086] partner decision token service stage", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const base = environment.DEMO_FIXTURE_NAMESPACE;
  const labels = ["maya", "daniel", "cross"] as const;
  let connection: DatabaseConnection;
  let otherConnection: DatabaseConnection;
  beforeAll(async () => {
    if (
      !/^active063-[a-z0-9-]+$/.test(base) ||
      base !== process.env.ACTIVE063_TEST_NAMESPACE ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_SYSTEM_ID ?? "") ||
      !/^\d+$/.test(process.env.ACTIVE063_TEST_JOURNAL_COUNT ?? "") ||
      process.env.MODEL_PROVIDER !== "fake"
    )
      throw new Error("Attested fictional target required");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    connection = createDatabaseConnection(environment);
    otherConnection = createDatabaseConnection(environment);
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
      for (const label of labels) {
        const found = await connection.pool.query(
          `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
          [`${base}-${label}`],
        );
        if (found.rows[0]?.present)
          throw new Error("Fixture namespace already used");
      }
    }
  }, 30000);
  afterAll(async () => {
    await Promise.all([connection?.close(), otherConnection?.close()]);
  });
  it.each(["maya", "daniel"] as const)(
    "enforces exact actor-bound token and replay with %s as source",
    async (label) => {
      const namespace = `${base}-${label}`;
      let time = new Date();
      const fixture = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now: time,
        keyPrefix: `active086-stage-${label}`,
      });
      const source = label === "maya" ? fixture.maya : fixture.daniel;
      const partner = label === "maya" ? fixture.daniel : fixture.maya;
      const learning =
        label === "maya" ? fixture.mayaLearning : fixture.danielLearning;
      const makeService = (
        decisionTokenSecret: string | undefined,
        selectedConnection = connection,
      ) =>
        createSharedMemoryService({
          database: selectedConnection.database,
          fixtureNamespace: namespace,
          now: () => time,
          decisionTokenSecret,
          decisionTokenEnvironment: environmentLabel,
        } as Parameters<typeof createSharedMemoryService>[0]);
      const service = makeService(secret);
      const created = await service.createProposal(source.id, fixture.caseId, {
        expectedPrivateProposalVersion: learning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: `active086-${label}-create`,
      });
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("Missing private proposal");
      const edited = await service.editProposal(
        source.id,
        fixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: proposal.version,
          exactText: "Fictional source private correction.",
          idempotencyKey: `active086-${label}-edit`,
        },
      );
      const sourceVersion = edited.memory.private.proposal?.version;
      if (!sourceVersion) throw new Error("Missing private version");
      const forged = `sm1.${"A".repeat(43)}`;
      expect
        .soft(
          await code(
            service.decideProposal(partner.id, fixture.caseId, proposal.id, {
              decisionToken: forged,
              decision: "accept",
              idempotencyKey: `active086-${label}-forged-draft`,
            } as never),
          ),
        )
        .toBe("stale_version");
      const approved = await service.decideProposal(
        source.id,
        fixture.caseId,
        proposal.id,
        {
          expectedProposalVersion: sourceVersion,
          decision: "source_approve",
          idempotencyKey: `active086-${label}-approve`,
        },
      );
      expect(approved.receipt).toMatchObject({
        resultingVersion: sourceVersion,
      });
      const scope = {
        namespace,
        relationshipId: approved.memory.shared.relationshipId,
        originCaseId: fixture.caseId,
        caseId: fixture.caseId,
        proposalId: proposal.id,
        actorId: partner.id,
        version: sourceVersion,
        status: "awaiting_partner",
        target: "durable_shared_fact",
      };
      const proof = token(scope);
      expect(proof).toMatch(/^sm1\.[A-Za-z0-9_-]{43}$/);
      const submit = (
        body: unknown,
        actor = partner.id,
        targetCase = fixture.caseId,
        override = service,
      ) =>
        override.decideProposal(actor, targetCase, proposal.id, body as never);
      expect(
        await code(
          submit(
            {
              decisionToken: proof,
              decision: "accept",
              idempotencyKey: `active086-${label}-outsider`,
            },
            randomUUID(),
          ),
        ),
      ).toBe("not_found");
      expect(
        await code(
          submit(
            {
              decisionToken: proof,
              decision: "accept",
              idempotencyKey: `active086-${label}-wrong-case`,
            },
            partner.id,
            randomUUID(),
          ),
        ),
      ).toBe("not_found");
      const numeric = (version: number, key: string) => ({
        expectedProposalVersion: version,
        decision: "source_approve",
        idempotencyKey: key,
      });
      expect
        .soft(
          await code(
            submit(numeric(sourceVersion, `active086-${label}-exact`)),
          ),
        )
        .toBe("invalid_request");
      expect
        .soft(
          await code(
            submit(numeric(sourceVersion + 1, `active086-${label}-wrong`)),
          ),
        )
        .toBe("invalid_request");
      expect(
        await code(
          submit(
            {
              decisionToken: proof,
              decision: "accept",
              idempotencyKey: `active086-${label}-source-token`,
            },
            source.id,
          ),
        ),
      ).toBe("invalid_request");
      const variants = [
        token({ ...scope, actorId: source.id }),
        token({ ...scope, originCaseId: randomUUID() }),
        token({ ...scope, caseId: randomUUID() }),
        token({ ...scope, proposalId: randomUUID() }),
        token({ ...scope, relationshipId: randomUUID() }),
        token({ ...scope, namespace: `${namespace}-other` }),
        token({ ...scope, version: sourceVersion + 1 }),
        token({ ...scope, status: "active" }),
        token({ ...scope, target: "durable_shared_agreement" }),
        token(scope, "active086-different-fictional-secret-000000000"),
      ];
      for (const [index, variant] of variants.entries()) {
        expect(
          await code(
            submit({
              decisionToken: variant,
              decision: "accept",
              idempotencyKey: `active086-${label}-bad-${index}`,
            }),
          ),
        ).toBe("stale_version");
      }
      expect(
        await code(
          submit(
            {
              decisionToken: proof,
              decision: "accept",
              idempotencyKey: `active086-${label}-no-secret`,
            },
            partner.id,
            fixture.caseId,
            makeService(undefined),
          ),
        ),
      ).toBe("invalid_request");
      const expiry = new Date(time.getTime() + 91 * 24 * 60 * 60 * 1000);
      const original = time;
      time = expiry;
      expect
        .soft(
          await code(
            submit({
              decisionToken: forged,
              decision: "accept",
              idempotencyKey: `active086-${label}-forged-expired`,
            }),
          ),
        )
        .toBe("stale_version");
      expect(
        await code(
          submit({
            decisionToken: proof,
            decision: "accept",
            idempotencyKey: `active086-${label}-expired`,
          }),
        ),
      ).toBe("expired");
      time = original;
      const key = `active086-${label}-valid`;
      const validBody = {
        decisionToken: proof,
        decision: "accept",
        idempotencyKey: key,
      };
      const concurrent = await Promise.all([
        submit(validBody),
        submit(
          validBody,
          partner.id,
          fixture.caseId,
          makeService(secret, otherConnection),
        ),
      ]);
      expect(
        concurrent.map((entry) => entry.receipt.idempotencyStatus).sort(),
      ).toEqual(["created", "replayed"]);
      expect(concurrent[0]!.receipt.operationId).toBe(
        concurrent[1]!.receipt.operationId,
      );
      const result = concurrent[0]!;
      const rotated = makeService(
        "active086-rotated-fictional-secret-00000000000000000",
      );
      const replayed = await submit(
        validBody,
        partner.id,
        fixture.caseId,
        rotated,
      );
      expect(replayed.receipt.idempotencyStatus).toBe("replayed");
      expect(replayed.receipt.operationId).toBe(result.receipt.operationId);
      expect(
        await code(
          submit(validBody, partner.id, fixture.caseId, makeService(undefined)),
        ),
      ).toBe("invalid_request");
      expect(
        await code(
          submit(
            {
              ...validBody,
              decisionToken: token(
                scope,
                "active086-other-fictional-secret-000000000",
              ),
            },
            partner.id,
            fixture.caseId,
            rotated,
          ),
        ),
      ).toBe("duplicate_mismatch");
      expect(
        await code(
          submit({
            expectedProposalVersion: sourceVersion,
            decision: "accept",
            idempotencyKey: key,
          }),
        ),
      ).toBe("invalid_request");
      expect(
        await code(
          submit({ ...validBody, idempotencyKey: `active086-${label}-after` }),
        ),
      ).toBe("stale_version");
      await learning.outcomes.write(source.id, fixture.caseId, {
        action: "submit",
        expectedOutcomeVersion: learning.outcome.version,
        expectedPromptSchemaVersion: "private_outcome_v1",
        answers: {
          feltHeard: "yes",
          accurateRepresentation: "partly",
          agreementRealistic: "yes",
          activityEffect: "helped",
          communicationBehavior: "yes",
          privateReflection: "Fictional changed outcome.",
          shareableInsightDraft: "The prior private source changed.",
          privateSupportRequested: false,
        },
        idempotencyKey: `active086-${label}-source-change`,
      });
      const historical = await submit(validBody);
      expect(historical.receipt.operationId).toBe(result.receipt.operationId);
      expect(historical.receipt.idempotencyStatus).toBe("replayed");
      expect(
        historical.memory.shared.items.some((item) => item.status === "active"),
      ).toBe(false);
      expect
        .soft(
          await code(
            submit({
              decisionToken: forged,
              decision: "accept",
              idempotencyKey: `active086-${label}-forged-invalidated`,
            }),
          ),
        )
        .toBe("stale_version");
    },
    120000,
  );
  it("binds a durable decision to the authorized route Case while retaining cross-Case use", async () => {
    const namespace = `${base}-cross`;
    const now = new Date();
    const first = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "active086-cross-first",
    });
    const other = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "active086-cross-other",
      relationshipAlreadyLinked: true,
      principals: [first.maya, first.daniel],
    });
    const service = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: environmentLabel,
    } as Parameters<typeof createSharedMemoryService>[0]);
    const created = await service.createProposal(first.maya.id, first.caseId, {
      expectedPrivateProposalVersion:
        first.mayaLearning.approvedProposal.version,
      target: "durable_shared_fact",
      idempotencyKey: "active086-cross-create",
    });
    const proposal = created.memory.private.proposal;
    if (!proposal) throw new Error("Missing cross-Case proposal");
    const approved = await service.decideProposal(
      first.maya.id,
      first.caseId,
      proposal.id,
      {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: "active086-cross-approve",
      },
    );
    const scope = {
      namespace,
      relationshipId: approved.memory.shared.relationshipId,
      originCaseId: first.caseId,
      caseId: first.caseId,
      proposalId: proposal.id,
      actorId: first.daniel.id,
      version: proposal.version,
      status: "awaiting_partner",
      target: "durable_shared_fact",
    };
    const input = {
      decisionToken: token(scope),
      decision: "accept",
      idempotencyKey: "active086-cross-wrong-case",
    };
    expect(
      await code(
        service.decideProposal(
          first.daniel.id,
          other.caseId,
          proposal.id,
          input as never,
        ),
      ),
    ).toBe("stale_version");
    const accepted = await service.decideProposal(
      first.daniel.id,
      other.caseId,
      proposal.id,
      {
        ...input,
        decisionToken: token({ ...scope, caseId: other.caseId }),
        idempotencyKey: "active086-cross-valid",
      } as never,
    );
    expect(accepted.receipt.idempotencyStatus).toBe("created");
    expect(
      accepted.memory.shared.items.some((item) => item.status === "active"),
    ).toBe(true);
    const limited = await service.createProposal(other.maya.id, other.caseId, {
      expectedPrivateProposalVersion:
        other.mayaLearning.approvedProposal.version,
      target: "case_limited_perspective",
      idempotencyKey: "active086-limited-create",
    });
    const limitedProposal = limited.memory.private.proposal;
    if (!limitedProposal) throw new Error("Missing case-limited proposal");
    await service.decideProposal(
      other.maya.id,
      other.caseId,
      limitedProposal.id,
      {
        expectedProposalVersion: limitedProposal.version,
        decision: "source_approve",
        idempotencyKey: "active086-limited-approve",
      },
    );
    const limitedProof = token({
      ...scope,
      originCaseId: other.caseId,
      caseId: first.caseId,
      proposalId: limitedProposal.id,
      version: limitedProposal.version,
      status: "active",
      target: "case_limited_perspective",
    });
    expect(
      await code(
        service.decideProposal(
          other.daniel.id,
          first.caseId,
          limitedProposal.id,
          {
            decisionToken: limitedProof,
            decision: "acknowledge",
            idempotencyKey: "active086-limited-wrong-case",
          } as never,
        ),
      ),
    ).toBe("not_found");
  }, 120000);
});
