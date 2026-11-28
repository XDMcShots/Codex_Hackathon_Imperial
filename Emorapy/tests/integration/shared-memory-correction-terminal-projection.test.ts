import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { readContextRegistryUsing } from "@/server/application/context-registry";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import { bindFictionalDatabaseScope } from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063");

const fixtureSecret =
  "active086-fictional-registry-cursor-secret-00000000000000";
describe("[EMO-ACTIVE-108] fictional correction terminal projection", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  const baseNamespace = environment.DEMO_FIXTURE_NAMESPACE;
  const cases = [
    "maya-case",
    "daniel-case",
    "maya-durable",
    "daniel-durable",
    "maya-invalidated-case",
    "maya-missing-case",
    "maya-mismatch-case",
    "maya-pointer-case",
    "maya-operation-case",
    "maya-draft-case",
    "maya-missing-durable",
    "maya-pointer-durable",
    "maya-operation-durable",
    "maya-own-stale-durable",
    "maya-self-equal-case",
    "maya-self-later-case",
    "maya-self-equal-durable",
    "maya-self-later-durable",
    "maya-own-equal-durable",
    "maya-own-later-durable",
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
    "holds terminal correction projections for %s",
    async (label) => {
      const now = new Date();
      const namespace = `${baseNamespace}-${label}`;
      const fixture = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: `active108-${label}`,
      });
      const source = label.startsWith("maya") ? fixture.maya : fixture.daniel;
      const partner = label.startsWith("maya") ? fixture.daniel : fixture.maya;
      const learning = label.startsWith("maya")
        ? fixture.mayaLearning
        : fixture.danielLearning;
      const target = label.endsWith("case")
        ? "case_limited_perspective"
        : "durable_shared_fact";
      const service = createSharedMemoryService({
        database: connection.database,
        fixtureNamespace: namespace,
        now: () => now,
        decisionTokenSecret: fixtureSecret,
        decisionTokenEnvironment: "test",
      });
      const created = await service.createProposal(source.id, fixture.caseId, {
        expectedPrivateProposalVersion: learning.approvedProposal.version,
        target,
        idempotencyKey: `${label}-create`,
      });
      const draft = created.memory.private.proposal;
      if (!draft) throw new Error("missing draft");
      expect(created.memory.private.availableActions).toContain(
        "approve_proposal",
      );
      expect(draft).not.toHaveProperty("correctionBlock");
      const approved = await service.decideProposal(
        source.id,
        fixture.caseId,
        draft.id,
        {
          expectedProposalVersion: draft.version,
          decision: "source_approve",
          idempotencyKey: `${label}-approve`,
        },
      );
      let active = approved.memory.shared.items.find(
        (x) => x.status === "active",
      );
      if (target === "durable_shared_fact") {
        const view = await service.getMemory(partner.id, fixture.caseId);
        const proposal = view.shared.proposals.find((x) => x.id === draft.id);
        if (!proposal?.decisionToken)
          throw new Error("missing initial partner token");
        const accepted = await service.decideProposal(
          partner.id,
          fixture.caseId,
          draft.id,
          {
            decisionToken: proposal.decisionToken,
            decision: "accept",
            idempotencyKey: `${label}-accept`,
          },
        );
        active = accepted.memory.shared.items.find(
          (x) => x.status === "active",
        );
      }
      if (!active) throw new Error("missing active item");
      const correctionAuthor = label.includes("own-") ? partner : source;
      const corrected = await service.correctItem(
        correctionAuthor.id,
        fixture.caseId,
        active.id,
        {
          expectedItemVersion: active.version,
          exactText: "Fictional private correction",
          idempotencyKey: `${label}-correct`,
        },
      );
      const initialSourceView = await service.getMemory(
        source.id,
        fixture.caseId,
      );
      const pending = initialSourceView.private.proposal;
      const item = corrected.memory.shared.items.find(
        (x) => x.id === active!.id,
      );
      if (!pending || !item) throw new Error("missing correction");
      expect(initialSourceView.private.availableActions).toContain(
        "approve_proposal",
      );
      expect(pending).not.toHaveProperty("correctionBlock");
      if (/self-(equal|later)|own-(equal|later)/.test(label)) {
        let currentVersion = pending.version;
        if (label.includes("later")) {
          const edited = await service.editProposal(
            source.id,
            fixture.caseId,
            draft.id,
            {
              expectedProposalVersion: currentVersion,
              exactText: "Fictional later private correction",
              idempotencyKey: `${label}-later-edit`,
            },
          );
          if (!edited.memory.private.proposal)
            throw new Error("missing edited proposal");
          currentVersion = edited.memory.private.proposal.version;
        }
        if (label.includes("own-")) {
          const before = await service.getMemory(partner.id, fixture.caseId);
          expect(
            before.shared.proposals.find((x) => x.id === draft.id)?.projection,
          ).toBe("own_submitted_correction");
        } else if (target === "durable_shared_fact") {
          await service.decideProposal(source.id, fixture.caseId, draft.id, {
            expectedProposalVersion: currentVersion,
            decision: "source_approve",
            idempotencyKey: `${label}-approve-correction`,
          });
          const before = await service.getMemory(partner.id, fixture.caseId);
          expect(
            before.shared.proposals.find((x) => x.id === draft.id)
              ?.decisionToken,
          ).toBeTruthy();
        }
        const fabricatedPointer = label.includes("later")
          ? currentVersion
          : pending.version;
        await connection.pool.query(
          "UPDATE shared_memory_items SET proposal_version=$3 WHERE fixture_namespace=$1 AND id=$2",
          [namespace, item.id, fabricatedPointer],
        );
        await connection.pool.query(
          "UPDATE shared_memory_item_versions SET proposal_version=$4 WHERE fixture_namespace=$1 AND item_id=$2 AND version=$3",
          [namespace, item.id, item.version, fabricatedPointer],
        );
        const sourceRead = await service.getMemory(source.id, fixture.caseId);
        const partnerRead = await service.getMemory(partner.id, fixture.caseId);
        expect
          .soft(sourceRead.private.proposal)
          .toMatchObject({ correctionBlock: "unavailable" });
        expect
          .soft(sourceRead.private.availableActions)
          .not.toContain("approve_proposal");
        expect
          .soft(sourceRead.shared.proposals.some((x) => x.id === draft.id))
          .toBe(false);
        expect
          .soft(partnerRead.shared.proposals.some((x) => x.id === draft.id))
          .toBe(false);
        if (target === "durable_shared_fact" && !label.includes("own-")) {
          for (const actor of [source, partner]) {
            const registry = await readContextRegistryUsing({
              database: connection.database,
              fixtureNamespace: namespace,
              actorUserId: actor.id,
              secret: fixtureSecret,
              collection: "shared_proposals",
              longHistoryRuntimeEnabled: false,
              now,
            });
            expect
              .soft(registry.records.some((record) => record.id === draft.id))
              .toBe(false);
          }
        }
        return;
      }
      if (label.includes("own-stale")) {
        const before = await service.getMemory(partner.id, fixture.caseId);
        expect(
          before.shared.proposals.find((x) => x.id === draft.id)?.projection,
        ).toBe("own_submitted_correction");
        const edited = await service.editProposal(
          source.id,
          fixture.caseId,
          draft.id,
          {
            expectedProposalVersion: pending.version,
            exactText: "Fictional source-private edit",
            idempotencyKey: `${label}-edit`,
          },
        );
        const current = edited.memory.private.proposal;
        if (!current) throw new Error("missing current proposal");
        await connection.pool.query(
          "UPDATE shared_memory_proposal_versions SET status='draft' WHERE fixture_namespace=$1 AND proposal_id=$2 AND version=$3",
          [namespace, draft.id, current.version],
        );
        const sourceRead = await service.getMemory(source.id, fixture.caseId);
        const partnerRead = await service.getMemory(partner.id, fixture.caseId);
        expect(sourceRead.private.proposal).toMatchObject({
          correctionBlock: "unavailable",
        });
        expect(sourceRead.private.availableActions).not.toContain(
          "approve_proposal",
        );
        expect(
          partnerRead.shared.proposals.some((x) => x.id === draft.id),
        ).toBe(false);
        return;
      }
      if (target === "durable_shared_fact") {
        await service.decideProposal(source.id, fixture.caseId, draft.id, {
          expectedProposalVersion: pending.version,
          decision: "source_approve",
          idempotencyKey: `${label}-reapprove`,
        });
        const offered = await service.getMemory(partner.id, fixture.caseId);
        expect(
          offered.shared.proposals.find((x) => x.id === draft.id)
            ?.decisionToken,
        ).toBeTruthy();
      }
      if (/invalidated|missing|mismatch|pointer|operation|draft/.test(label)) {
        if (label.includes("invalidated")) {
          await connection.pool.query(
            "UPDATE shared_memory_item_versions SET status='invalidated' WHERE fixture_namespace=$1 AND item_id=$2 AND version=$3",
            [namespace, item.id, item.version],
          );
          await connection.pool.query(
            "UPDATE shared_memory_items SET current_status='invalidated', invalidated_at=now() WHERE fixture_namespace=$1 AND id=$2",
            [namespace, item.id],
          );
        } else if (label.includes("missing")) {
          await connection.pool.query(
            "UPDATE shared_memory_items SET current_version=current_version+100 WHERE fixture_namespace=$1 AND id=$2",
            [namespace, item.id],
          );
        } else if (label.includes("mismatch")) {
          await connection.pool.query(
            "UPDATE shared_memory_item_versions SET status='active' WHERE fixture_namespace=$1 AND item_id=$2 AND version=$3",
            [namespace, item.id, item.version],
          );
        } else if (label.includes("pointer")) {
          await connection.pool.query(
            "UPDATE shared_memory_item_versions SET proposal_version=$4 WHERE fixture_namespace=$1 AND item_id=$2 AND version=$3",
            [namespace, item.id, item.version, pending.version],
          );
        } else if (label.includes("operation")) {
          await connection.pool.query(
            "UPDATE shared_memory_item_versions SET operation_id=(SELECT operation_id FROM shared_memory_proposal_versions WHERE fixture_namespace=$1 AND proposal_id=$4 AND version=1) WHERE fixture_namespace=$1 AND item_id=$2 AND version=$3",
            [namespace, item.id, item.version, draft.id],
          );
        } else {
          await service.withdrawItem(partner.id, fixture.caseId, item.id, {
            expectedItemVersion: item.version,
            idempotencyKey: `${label}-withdraw`,
          });
          await connection.pool.query(
            "UPDATE shared_memory_proposals SET current_status='draft' WHERE fixture_namespace=$1 AND id=$2",
            [namespace, draft.id],
          );
        }
        const sourceRead = await service.getMemory(source.id, fixture.caseId);
        const partnerRead = await service.getMemory(partner.id, fixture.caseId);
        expect(sourceRead.private.proposal).toMatchObject({
          correctionBlock: label.includes("invalidated")
            ? "invalidated"
            : "unavailable",
        });
        expect(sourceRead.private.availableActions).not.toContain(
          "approve_proposal",
        );
        expect(sourceRead.shared.proposals.some((x) => x.id === draft.id)).toBe(
          false,
        );
        expect(
          partnerRead.shared.proposals.some((x) => x.id === draft.id),
        ).toBe(false);
        if (target === "durable_shared_fact") {
          for (const actor of [source, partner]) {
            const registry = await readContextRegistryUsing({
              database: connection.database,
              fixtureNamespace: namespace,
              actorUserId: actor.id,
              secret: fixtureSecret,
              collection: "shared_proposals",
              longHistoryRuntimeEnabled: false,
              now,
            });
            expect(
              registry.records.some((record) => record.id === draft.id),
            ).toBe(false);
          }
        }
        return;
      }
      await service.withdrawItem(partner.id, fixture.caseId, item.id, {
        expectedItemVersion: item.version,
        idempotencyKey: `${label}-withdraw`,
      });
      const sourceRead = await service.getMemory(source.id, fixture.caseId);
      const partnerRead = await service.getMemory(partner.id, fixture.caseId);
      expect.soft(sourceRead.private.proposal).toMatchObject({
        correctionBlock: "withdrawn",
        exactText: "Fictional private correction",
      });
      expect
        .soft(sourceRead.private.availableActions)
        .not.toContain("approve_proposal");
      for (const actorView of [sourceRead, partnerRead]) {
        expect
          .soft(actorView.shared.proposals.some((x) => x.id === draft.id))
          .toBe(false);
        expect
          .soft(actorView.shared.items.find((x) => x.id === item.id))
          .toMatchObject({ status: "withdrawn", availableActions: [] });
      }
      if (target === "durable_shared_fact") {
        for (const actor of [source, partner]) {
          const registry = await readContextRegistryUsing({
            database: connection.database,
            fixtureNamespace: namespace,
            actorUserId: actor.id,
            secret: fixtureSecret,
            collection: "shared_proposals",
            longHistoryRuntimeEnabled: false,
            now,
          });
          expect
            .soft(registry.records.some((record) => record.id === draft.id))
            .toBe(false);
        }
      }
    },
    120000,
  );
});
