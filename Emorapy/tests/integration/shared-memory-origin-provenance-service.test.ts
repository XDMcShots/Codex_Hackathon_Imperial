import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  assembleConversationContext,
  type ConversationInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-context-assembler";
import {
  sharedCaseMemoryProjectionSchema,
  type ScopeProjection,
} from "@/server/ai/conversation-runtime/contracts/context";
import { createFreshConversationContextCountInput } from "@/server/ai/conversation-runtime/fresh-context-count";
import { sha256Utf8 } from "@/server/ai/contracts/model-input-vnext-primitives";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { fictionalPrincipalsForReviewerRun } from "@/server/data/fixtures/fictional-principals";
import {
  compileSharedMemoryForCaseUsing,
  readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing,
  listCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing,
  readCurrentSharedMemoryItemByExactIdentityUsing,
  readStoredSharedCaseMemoryAuthorityUsing,
} from "@/server/domain/memory/shared-memory-compiler";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRoomService } from "@/server/domain/room/room-service";
import { createSharedRuntimeContextPort } from "@/server/domain/room/shared-runtime-context-port";
import { createSharedRuntimeExecutionStore } from "@/server/domain/room/shared-runtime-execution-store";
import { sharedCaseMemoryRuntimeRevision } from "@/server/domain/room/shared-runtime-revisions";
import { classifySourceApprovalProvenance } from "@/server/domain/memory/shared-memory-origin-provenance";
import {
  operationReceipts,
  sharedMemoryItems,
  sharedMemoryItemVersions,
  sharedMemoryProposalDecisions,
  sharedMemoryProposals,
  users,
} from "@/server/data/schema";
import { createActiveRoomHarness } from "./support/active-room-harness";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-reg078");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-10-29T12:00:00.000Z");
const secret = "active086-fictional-ack-characterization-secret-000000000";

async function seedReviewerRunPrincipals(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  reviewerRunId: string,
) {
  const principals = fictionalPrincipalsForReviewerRun(
    fixtureNamespace,
    reviewerRunId,
  );
  await connection.database.insert(users).values(
    principals.map((principal) => ({
      ...principal,
      fixtureNamespace,
      status: "active" as const,
    })),
  );
  return principals;
}

describe("[ACTIVE-078] real fictional source approval provenance", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      environment.DEMO_FIXTURE_NAMESPACE !== namespace ||
      !/^active063-reg078-[a-z0-9-]+$/.test(namespace) ||
      process.env.ACTIVE063_TEST_NAMESPACE !== namespace ||
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test"
    )
      throw new Error("Unexpected fictional target");
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    connection = createDatabaseConnection(environment);
    const identity = await connection.pool.query<{
      database_name: string;
      system_identifier: string;
    }>(
      "SELECT current_database() AS database_name, system_identifier::text FROM pg_control_system()",
    );
    if (
      identity.rows[0]?.database_name !== "emorapy_test" ||
      identity.rows[0]?.system_identifier !==
        process.env.ACTIVE063_TEST_SYSTEM_ID
    )
      throw new Error("Database identity mismatch");
    const entries = (
      JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      }
    ).entries;
    const journal = await connection.pool.query<{
      hash: string;
      created_at: string;
    }>(
      "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at",
    );
    const approved = new Map([
      [
        "0132_active063_reflection_claim",
        "c1bc6568075b9ea053b639a3ec1016b6a8907a2d223fde8a33fe603a3188d934",
      ],
      [
        "0133_active063_budget_denial_proof",
        "dee860ce9550dbcddf1b5debf2477fe11674cfdbcdcfce1b03bb485d47fecf0e",
      ],
      [
        "0134_shared_public_qualification_successor",
        "26e5666b13fe71b899ad7accc4219d3078d171f2307250650e68668665d4ae07",
      ],
    ]);
    if (
      entries.length !== Number(process.env.ACTIVE063_TEST_JOURNAL_COUNT) ||
      journal.rows.length !== entries.length ||
      [...approved.keys()].some(
        (tag) => !entries.some((entry) => entry.tag === tag),
      ) ||
      entries.some((entry, index) => {
        const hash = createHash("sha256")
          .update(readFileSync(`drizzle/${entry.tag}.sql`))
          .digest("hex");
        return (
          (approved.has(entry.tag) && approved.get(entry.tag) !== hash) ||
          journal.rows[index]?.hash !== hash ||
          Number(journal.rows[index]?.created_at) !== entry.when
        );
      })
    )
      throw new Error("Migration journal mismatch");
    const tables = await connection.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    if (tables.rows.length !== CURRENT_TEST_NAMESPACE_TABLE_COUNT)
      throw new Error("Unexpected namespace table count");
    for (const table of tables.rows) {
      const name = table.table_name.replaceAll('"', '""');
      const result = await connection.pool.query(
        `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
        [namespace],
      );
      if (result.rows[0]?.present) throw new Error("Namespace already used");
    }
  }, 30000);
  afterAll(async () => {
    await connection?.close();
  });
  it("checks fictional receipts and bounded compiler/exact admission", async () => {
    const legacyPath =
      process.env.ACTIVE078_LEGACY_SERVICE ??
      join(
        mkdtempSync(join(tmpdir(), "emorapy-active078-")),
        "legacy-service.ts",
      );
    if (!process.env.ACTIVE078_LEGACY_SERVICE) {
      writeFileSync(
        legacyPath,
        readFileSync(
          "tests/integration/fixtures/active078-legacy-shared-memory-service.txt",
        ),
        { flag: "wx" },
      );
    }
    if (
      !legacyPath ||
      createHash("sha256").update(readFileSync(legacyPath)).digest("hex") !==
        "9c1b6397c3f3b938d1dd6a3cc06d46a3e95d5ed29dc963ac99cce2470ab3f5a0"
    )
      throw new Error("Unexpected legacy source");
    const legacyModule = (await import(
      legacyPath
    )) as typeof import("@/server/domain/memory/shared-memory-service");
    const legacy = legacyModule.createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
    });
    const current = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: "test",
    });
    const rotated = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
      decisionTokenSecret:
        "active078-fictional-rotated-signing-secret-000000000",
      decisionTokenEnvironment: "test",
    });
    const first = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "078-first",
    });
    const fixtures = [first];
    for (let i = 1; i < 9; i++)
      fixtures.push(
        await createRegistryMemoryFixture({
          connection,
          fixtureNamespace: namespace,
          now,
          keyPrefix: `078-${i}`,
          relationshipAlreadyLinked: true,
          principals: [first.maya, first.daniel],
        }),
      );
    const other = fixtures[8]!;
    const witnesses: Array<typeof sharedMemoryItems.$inferSelect> = [];
    for (let index = 0; index < 8; index++) {
      const fixture = fixtures[index]!;
      const source = index % 2 === 0 ? first.maya : first.daniel;
      const partner = index % 2 === 0 ? first.daniel : first.maya;
      const learning =
        index % 2 === 0 ? fixture.mayaLearning : fixture.danielLearning;
      const service = index < 4 ? legacy : current;
      const made = await service.createProposal(source.id, fixture.caseId, {
        expectedPrivateProposalVersion: learning.approvedProposal.version,
        target: "case_limited_perspective",
        idempotencyKey: `078-${index}-create`,
      });
      const proposal = made.memory.private.proposal;
      if (!proposal) throw new Error("Missing proposal");
      const decisionCase =
        index >= 2 && index < 4 ? other.caseId : fixture.caseId;
      const requestProposal =
        index >= 6 ? proposal.id.toUpperCase() : proposal.id;
      if (index >= 6 && requestProposal === proposal.id)
        throw new Error("Uppercase fixture lacks alphabetic UUID digits");
      await service.decideProposal(source.id, decisionCase, requestProposal, {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: `078-${index}-approve`,
      });
      const [originalItem] = await connection.database
        .select()
        .from(sharedMemoryItems)
        .where(
          and(
            eq(sharedMemoryItems.fixtureNamespace, namespace),
            eq(sharedMemoryItems.proposalId, proposal.id),
          ),
        );
      if (!originalItem) throw new Error("Missing active item");
      if (index === 4) {
        const view = await rotated.getMemory(partner.id, fixture.caseId);
        const projected = view.shared.proposals.find(
          (p) => p.id === proposal.id,
        );
        if (!projected?.decisionToken)
          throw new Error("Missing partner acknowledgment token");
        await rotated.decideProposal(partner.id, fixture.caseId, proposal.id, {
          decisionToken: projected.decisionToken,
          decision: "acknowledge",
          idempotencyKey: "078-ack-after-source",
        } as never);
      }
      if (index === 5) {
        const correction = await current.correctItem(
          source.id,
          fixture.caseId,
          originalItem.id,
          {
            expectedItemVersion: originalItem.currentVersion,
            exactText: "Fictional source revised perspective",
            idempotencyKey: "078-later-correction",
          },
        );
        const amended = correction.memory.private.proposal;
        if (!amended) throw new Error("Missing source correction");
        await current.decideProposal(source.id, fixture.caseId, proposal.id, {
          expectedProposalVersion: amended.version,
          decision: "source_approve",
          idempotencyKey: "078-later-source-approval",
        });
      }
      const [item] = await connection.database
        .select()
        .from(sharedMemoryItems)
        .where(
          and(
            eq(sharedMemoryItems.fixtureNamespace, namespace),
            eq(sharedMemoryItems.id, originalItem.id),
          ),
        );
      if (!item) throw new Error("Missing current item");
      witnesses.push(item);
      const [itemVersion] = await connection.database
        .select()
        .from(sharedMemoryItemVersions)
        .where(
          and(
            eq(sharedMemoryItemVersions.fixtureNamespace, namespace),
            eq(sharedMemoryItemVersions.itemId, item.id),
            eq(sharedMemoryItemVersions.version, item.currentVersion),
          ),
        );
      const [proposalRow] = await connection.database
        .select()
        .from(sharedMemoryProposals)
        .where(
          and(
            eq(sharedMemoryProposals.fixtureNamespace, namespace),
            eq(sharedMemoryProposals.id, proposal.id),
          ),
        );
      const decisions = await connection.database
        .select()
        .from(sharedMemoryProposalDecisions)
        .where(
          and(
            eq(sharedMemoryProposalDecisions.fixtureNamespace, namespace),
            eq(sharedMemoryProposalDecisions.proposalId, proposal.id),
            eq(
              sharedMemoryProposalDecisions.proposalVersion,
              item.proposalVersion,
            ),
            eq(sharedMemoryProposalDecisions.actorUserId, source.id),
            eq(sharedMemoryProposalDecisions.decision, "source_approve"),
          ),
        );
      const decision = decisions[0];
      if (!itemVersion || !proposalRow || !decision)
        throw new Error("Missing source approval evidence");
      const receipts = await connection.database
        .select()
        .from(operationReceipts)
        .where(
          and(
            eq(operationReceipts.fixtureNamespace, namespace),
            eq(operationReceipts.id, decision.operationId),
          ),
        );
      const input = {
        namespace,
        item,
        itemVersion,
        proposal: proposalRow,
        decisions,
        receipts,
        candidates: [
          {
            caseId: other.caseId,
            relationshipId: item.relationshipId,
            fixtureNamespace: namespace,
          },
        ],
      };
      expect(classifySourceApprovalProvenance(input)).toBe(
        index >= 6
          ? "unknown"
          : index >= 2 && index < 4
            ? "cross_case_matched"
            : "origin_matched",
      );
      expect(
        classifySourceApprovalProvenance({ ...input, decisions: [] }),
      ).toBe("unknown");
      expect(classifySourceApprovalProvenance({ ...input, receipts: [] })).toBe(
        "unknown",
      );
      const compiled = () =>
        compileSharedMemoryForCaseUsing(
          connection.database,
          namespace,
          item.relationshipId,
          fixture.caseId,
          now,
        );
      const exact = () =>
        readCurrentSharedMemoryItemByExactIdentityUsing(connection.database, {
          fixtureNamespace: namespace,
          relationshipId: item.relationshipId,
          caseId: fixture.caseId,
          itemId: item.id,
          itemVersion: item.currentVersion,
          currentTime: now,
        });
      const shouldAdmit = index < 2 || index === 4 || index === 5;
      expect
        .soft(
          (await compiled()).some((candidate) => candidate.itemId === item.id),
          `compiler-${index}`,
        )
        .toBe(shouldAdmit);
      expect.soft(Boolean(await exact()), `exact-${index}`).toBe(shouldAdmit);
      if (index === 0) {
        const queries = vi.spyOn(connection.pool, "query");
        try {
          await compiled();
          expect(queries).toHaveBeenCalledTimes(1);
          queries.mockClear();
          await exact();
          expect(queries).toHaveBeenCalledTimes(1);
        } finally {
          queries.mockRestore();
        }
      }
      if (index === 0 || index === 1) {
        const changed = await connection.pool.query(
          index === 0
            ? "UPDATE shared_memory_proposals SET current_status='rejected' WHERE fixture_namespace=$1 AND id=$2"
            : "UPDATE shared_memory_proposals SET current_version=current_version+1 WHERE fixture_namespace=$1 AND id=$2",
          [namespace, proposal.id],
        );
        expect(changed.rowCount).toBe(1);
        expect
          .soft(
            (await compiled()).some(
              (candidate) => candidate.itemId === item.id,
            ),
            `aggregate-${index}`,
          )
          .toBe(false);
        expect.soft(await exact(), `aggregate-exact-${index}`).toBeNull();
      }
      if (index === 4)
        expect(itemVersion.operationId).not.toBe(decision.operationId);
      if (index === 5)
        expect(item.proposalVersion).toBeGreaterThan(proposal.version);
      if (index === 4) {
        const alteredContent = {
          ...itemVersion,
          exactText: "Fictional inconsistent content",
        };
        expect(
          classifySourceApprovalProvenance({
            ...input,
            itemVersion: alteredContent,
          }),
        ).toBe("origin_matched");
      }
      if (index === 4 || index === 5) {
        const changed = await connection.pool.query(
          index === 4
            ? "UPDATE shared_memory_item_versions SET exact_text='Fictional inconsistent content' WHERE fixture_namespace=$1 AND item_id=$2 AND version=$3"
            : "UPDATE shared_memory_item_versions SET expected_effect='Fictional inconsistent effect' WHERE fixture_namespace=$1 AND item_id=$2 AND version=$3",
          [namespace, item.id, item.currentVersion],
        );
        expect(changed.rowCount).toBe(1);
        expect
          .soft(
            (await compiled()).some(
              (candidate) => candidate.itemId === item.id,
            ),
            `synthetic-${index}`,
          )
          .toBe(false);
        expect.soft(await exact(), `synthetic-exact-${index}`).toBeNull();
      }
    }
    const durable = await current.createProposal(first.maya.id, other.caseId, {
      expectedPrivateProposalVersion:
        other.mayaLearning.approvedProposal.version,
      target: "durable_shared_fact",
      idempotencyKey: "078-durable-create",
    });
    const durableProposal = durable.memory.private.proposal;
    if (!durableProposal) throw new Error("Missing durable proposal");
    await current.decideProposal(
      first.maya.id,
      other.caseId,
      durableProposal.id,
      {
        expectedProposalVersion: durableProposal.version,
        decision: "source_approve",
        idempotencyKey: "078-durable-approve",
      },
    );
    const partnerView = await current.getMemory(first.daniel.id, other.caseId);
    const token = partnerView.shared.proposals.find(
      (p) => p.id === durableProposal.id,
    )?.decisionToken;
    if (!token) throw new Error("Missing durable token");
    const accepted = await current.decideProposal(
      first.daniel.id,
      other.caseId,
      durableProposal.id,
      {
        decisionToken: token,
        decision: "accept",
        idempotencyKey: "078-durable-accept",
      } as never,
    );
    const durableItem = accepted.memory.shared.items.find(
      (entry) => entry.target === "durable_shared_fact",
    );
    if (!durableItem) throw new Error("Missing durable item");
    const crossCase = await compileSharedMemoryForCaseUsing(
      connection.database,
      namespace,
      accepted.memory.shared.relationshipId,
      first.caseId,
      now,
    );
    expect(crossCase.some((entry) => entry.itemId === durableItem.id)).toBe(
      true,
    );
    expect(
      await readCurrentSharedMemoryItemByExactIdentityUsing(
        connection.database,
        {
          fixtureNamespace: namespace,
          relationshipId: accepted.memory.shared.relationshipId,
          caseId: first.caseId,
          itemId: durableItem.id,
          itemVersion: durableItem.version,
          currentTime: now,
        },
      ),
    ).not.toBeNull();
    const valid = await current.createProposal(first.daniel.id, first.caseId, {
      expectedPrivateProposalVersion:
        first.danielLearning.approvedProposal.version,
      target: "case_limited_perspective",
      idempotencyKey: "078-older-valid-create",
    });
    const validProposal = valid.memory.private.proposal;
    if (!validProposal) throw new Error("Missing valid older proposal");
    const validApproval = await current.decideProposal(
      first.daniel.id,
      first.caseId,
      validProposal.id,
      {
        expectedProposalVersion: validProposal.version,
        decision: "source_approve",
        idempotencyKey: "078-older-valid-approval",
      },
    );
    const [validItem] = await connection.database
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, namespace),
          eq(sharedMemoryItems.proposalId, validProposal.id),
        ),
      );
    if (!validItem) throw new Error("Missing valid older item");
    const [validItemVersion] = await connection.database
      .select()
      .from(sharedMemoryItemVersions)
      .where(
        and(
          eq(sharedMemoryItemVersions.fixtureNamespace, namespace),
          eq(sharedMemoryItemVersions.itemId, validItem.id),
          eq(sharedMemoryItemVersions.version, validItem.currentVersion),
        ),
      )
      .limit(1);
    if (!validItemVersion) throw new Error("Missing valid older item version");
    // Artificially place the other fictional source graphs in the same Case;
    // their retained request fingerprints are not rewritten.
    for (const [index, witness] of witnesses.entries()) {
      const proposalRow = await connection.database
        .select()
        .from(sharedMemoryProposals)
        .where(
          and(
            eq(sharedMemoryProposals.fixtureNamespace, namespace),
            eq(sharedMemoryProposals.id, witness.proposalId),
          ),
        );
      if (!proposalRow[0]) throw new Error("Missing synthetic proposal");
      await connection.pool.query(
        "UPDATE private_outcomes SET case_id=$1 WHERE fixture_namespace=$2 AND id=$3",
        [first.caseId, namespace, witness.sourceOutcomeId],
      );
      await connection.pool.query(
        "UPDATE private_learning_proposals SET case_id=$1 WHERE fixture_namespace=$2 AND id=$3",
        [first.caseId, namespace, proposalRow[0].sourcePrivateProposalId],
      );
      await connection.pool.query(
        "UPDATE shared_memory_proposals SET case_id=$1 WHERE fixture_namespace=$2 AND id=$3",
        [first.caseId, namespace, witness.proposalId],
      );
      await connection.pool.query(
        "UPDATE shared_memory_items SET case_id=$1, updated_at=$4 WHERE fixture_namespace=$2 AND id=$3",
        [
          first.caseId,
          namespace,
          witness.id,
          new Date(now.getTime() + (index + 1) * 1000),
        ],
      );
      expect(
        await readCurrentSharedMemoryItemByExactIdentityUsing(
          connection.database,
          {
            fixtureNamespace: namespace,
            relationshipId: witness.relationshipId,
            caseId: first.caseId,
            itemId: witness.id,
            itemVersion: witness.currentVersion,
            currentTime: now,
          },
        ),
      ).toBeNull();
    }
    await connection.pool.query(
      "UPDATE shared_memory_items SET updated_at=$3 WHERE fixture_namespace=$1 AND id=$2",
      [namespace, durableItem.id, new Date(now.getTime() - 1000)],
    );
    expect(
      await readCurrentSharedMemoryItemByExactIdentityUsing(
        connection.database,
        {
          fixtureNamespace: namespace,
          relationshipId: validItem.relationshipId,
          caseId: first.caseId,
          itemId: validItem.id,
          itemVersion: validItem.currentVersion,
          currentTime: now,
        },
      ),
    ).not.toBeNull();
    expect(
      await compileSharedMemoryForCaseUsing(
        connection.database,
        namespace,
        validItem.relationshipId,
        first.caseId,
        now,
      ),
    ).toEqual([]);
    expect(
      witnesses.every(
        (witness) => witness.relationshipId === validItem.relationshipId,
      ),
    ).toBe(true);
    const firstCaseRoom = await first.room.getRoom(first.maya.id, first.caseId);
    const currentSet = await connection.database.transaction(
      (transaction) =>
        listCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
          transaction,
          {
            fixtureNamespace: namespace,
            roomId: firstCaseRoom.roomId,
            relationshipId: validItem.relationshipId,
            caseId: first.caseId,
            participantUserIds: [first.maya.id, first.daniel.id],
            currentTime: now,
          },
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(currentSet.status).toBe("available");
    if (currentSet.status !== "available") {
      throw new Error(
        `Expected current approved sources, got ${currentSet.status}.`,
      );
    }
    expect(currentSet.items).toEqual([
      {
        schemaVersion: "shared_case_memory/1",
        itemId: validItem.id,
        itemVersion: validItem.currentVersion,
        approvalReceiptId: validApproval.receipt.operationId,
        caseId: first.caseId,
        relationshipId: validItem.relationshipId,
        authorUserId: first.daniel.id,
        expiresAt: validItemVersion.expiresAt.toISOString(),
        exactText: validItemVersion.exactText,
        contentHash: sha256Utf8(validItemVersion.exactText),
        purpose: "repair_conversation",
      },
    ]);
  }, 120000);

  it("reads only the current same-Case approved perspective under both Room authorities", async () => {
    const principals = await seedReviewerRunPrincipals(
      connection,
      namespace,
      randomUUID(),
    );
    const fixture = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "wp10-case-memory-authority",
      principals,
    });
    const otherCase = await createActiveRoomHarness({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "wp10-case-memory-authority-other",
      relationshipAlreadyLinked: true,
      principals: [fixture.maya, fixture.daniel],
    });
    const memory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => now,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: "test",
    });
    const room = await fixture.room.getRoom(fixture.maya.id, fixture.caseId);
    const listInput = Object.freeze({
      fixtureNamespace: namespace,
      roomId: room.roomId,
      relationshipId: room.relationshipId,
      caseId: fixture.caseId,
      participantUserIds: [fixture.maya.id, fixture.daniel.id] as const,
      currentTime: now,
    });
    async function readCurrentSet() {
      return connection.database.transaction(
        (transaction) =>
          listCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
            transaction,
            listInput,
          ),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    }
    expect(await readCurrentSet()).toEqual({ status: "available", items: [] });
    const proposalResult = await memory.createProposal(
      fixture.maya.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          fixture.mayaLearning.approvedProposal.version,
        target: "case_limited_perspective",
        idempotencyKey: "wp10-case-memory-create",
      },
    );
    const proposal = proposalResult.memory.private.proposal;
    if (!proposal) throw new Error("Missing case perspective proposal");
    const approved = await memory.decideProposal(
      fixture.maya.id,
      fixture.caseId,
      proposal.id,
      {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: "wp10-case-memory-approve",
      },
    );
    const [item] = await connection.database
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, namespace),
          eq(sharedMemoryItems.proposalId, proposal.id),
        ),
      )
      .limit(1);
    if (!item) throw new Error("Missing approved case perspective item");
    const [itemVersion] = await connection.database
      .select()
      .from(sharedMemoryItemVersions)
      .where(
        and(
          eq(sharedMemoryItemVersions.fixtureNamespace, namespace),
          eq(sharedMemoryItemVersions.itemId, item.id),
          eq(sharedMemoryItemVersions.version, item.currentVersion),
        ),
      )
      .limit(1);
    if (!itemVersion) throw new Error("Missing current approved item version");
    const readInput = Object.freeze({
      fixtureNamespace: namespace,
      roomId: room.roomId,
      relationshipId: item.relationshipId,
      caseId: fixture.caseId,
      participantUserIds: [fixture.maya.id, fixture.daniel.id] as const,
      itemId: item.id,
      itemVersion: item.currentVersion,
      currentTime: now,
    });
    const expectedCapture = sharedCaseMemoryProjectionSchema.parse({
      schemaVersion: "shared_case_memory/1",
      itemId: item.id,
      itemVersion: item.currentVersion,
      approvalReceiptId: approved.receipt.operationId,
      caseId: fixture.caseId,
      relationshipId: item.relationshipId,
      authorUserId: fixture.maya.id,
      expiresAt: itemVersion.expiresAt.toISOString(),
      exactText: itemVersion.exactText,
      contentHash: sha256Utf8(itemVersion.exactText),
      purpose: "repair_conversation",
    });
    const projection =
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        readInput,
      );
    expect(await readCurrentSet()).toEqual({
      status: "available",
      items: [expectedCapture],
    });
    expect(projection).toMatchObject({
      itemId: item.id,
      itemVersion: item.currentVersion,
      exactText: itemVersion.exactText,
      authorUserId: fixture.maya.id,
      target: "case_limited_perspective",
      claimType: "source_perspective",
      authority: "shared_perspective",
      audience: "case_participants",
      purpose: "repair_conversation",
      visibilityScope: "current_case",
      duration: "30_days_or_case_end",
      expiresAt: itemVersion.expiresAt.toISOString(),
      scope: {
        roomId: room.roomId,
        relationshipId: item.relationshipId,
        caseId: fixture.caseId,
        participantUserIds: [fixture.maya.id, fixture.daniel.id].sort(),
      },
      approval: {
        proposalId: proposal.id,
        proposalVersion: proposal.version,
        receiptId: approved.receipt.operationId,
      },
    });

    expect(
      await readCurrentSharedMemoryItemByExactIdentityUsing(
        connection.database,
        {
          fixtureNamespace: namespace,
          relationshipId: item.relationshipId,
          caseId: fixture.caseId,
          itemId: item.id,
          itemVersion: item.currentVersion,
          currentTime: now,
        },
      ),
    ).toMatchObject({ itemId: item.id, itemVersion: item.currentVersion });

    expect(
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        { ...readInput, itemVersion: item.currentVersion + 1 },
      ),
    ).toBeNull();
    const otherRoom = await otherCase.room.getRoom(
      fixture.maya.id,
      otherCase.caseId,
    );
    expect(
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        {
          ...readInput,
          roomId: otherRoom.roomId,
          caseId: otherCase.caseId,
        },
      ),
    ).toBeNull();
    expect(
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        {
          ...readInput,
          participantUserIds: [fixture.maya.id, randomUUID()],
        },
      ),
    ).toBeNull();
    expect(
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        {
          ...readInput,
          currentTime: new Date(itemVersion.expiresAt.getTime() + 1),
        },
      ),
    ).toBeNull();

    const beforeListen = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const listen = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "listen",
        triggerIds: [],
        expectedRoomVersion: beforeListen.roomVersion,
        expectedEffectiveCharterVersion: beforeListen.charter.version,
        expectedPendingCharterVersion:
          beforeListen.pendingCharter?.version ?? null,
        idempotencyKey: "wp10-case-memory-listen",
      },
    );
    expect(listen.room.charter.mode).toBe("listen");
    expect(await readCurrentSet()).toEqual({ status: "changed" });
    expect(
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        readInput,
      ),
    ).toBeNull();

    const beforeMention = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const proposedMention = await fixture.room.proposeCharter(
      fixture.maya.id,
      fixture.caseId,
      {
        mode: "mention",
        triggerIds: [],
        expectedRoomVersion: beforeMention.roomVersion,
        expectedEffectiveCharterVersion: beforeMention.charter.version,
        expectedPendingCharterVersion:
          beforeMention.pendingCharter?.version ?? null,
        idempotencyKey: "wp10-case-memory-mention",
      },
    );
    const pendingMentionVersion = proposedMention.room.pendingCharter?.version;
    if (pendingMentionVersion === undefined) {
      throw new Error("Missing pending Mention charter");
    }
    const reenabled = await fixture.room.decideCharter(
      fixture.daniel.id,
      fixture.caseId,
      pendingMentionVersion,
      {
        decision: "approve",
        expectedRoomVersion: proposedMention.room.roomVersion,
        expectedEffectiveCharterVersion: proposedMention.room.charter.version,
        expectedPendingCharterVersion: pendingMentionVersion,
        idempotencyKey: "wp10-case-memory-mention-approve",
      },
    );
    expect(reenabled.room.charter.mode).toBe("mention");
    expect(await readCurrentSet()).toEqual({
      status: "available",
      items: [expectedCapture],
    });
    expect(
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        readInput,
      ),
    ).toMatchObject({ itemId: item.id, itemVersion: item.currentVersion });

    const withdrawn = await memory.withdrawItem(
      fixture.maya.id,
      fixture.caseId,
      item.id,
      {
        expectedItemVersion: item.currentVersion,
        idempotencyKey: "wp10-case-memory-withdraw",
      },
    );
    expect(withdrawn.receipt).toMatchObject({
      commandType: "shared_memory.withdraw_item",
      targetId: item.id,
    });
    expect(await readCurrentSet()).toEqual({ status: "available", items: [] });
    expect(
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        readInput,
      ),
    ).toBeNull();
  }, 120000);

  it("revalidates stored Shared Case Memory through its original approval after withdrawal", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const clockResult = await connection.pool.query<{ current_time: string }>(
      "select clock_timestamp()::text as current_time",
    );
    const currentDatabaseTime = new Date(
      clockResult.rows[0]?.current_time ?? "",
    );
    if (!Number.isFinite(currentDatabaseTime.getTime())) {
      throw new Error("Expected the isolated database clock.");
    }

    const keyPrefix = `wp10-case-memory-stored-${randomUUID()}`;
    const principals = await seedReviewerRunPrincipals(
      connection,
      namespace,
      randomUUID(),
    );
    const fixture = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now: currentDatabaseTime,
      keyPrefix,
      principals,
    });
    const memory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => currentDatabaseTime,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: "test",
    });
    const proposed = await memory.createProposal(
      fixture.maya.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          fixture.mayaLearning.approvedProposal.version,
        target: "case_limited_perspective",
        idempotencyKey: `${keyPrefix}-create`,
      },
    );
    const proposal = proposed.memory.private.proposal;
    if (!proposal) throw new Error("Missing case perspective proposal.");
    const approved = await memory.decideProposal(
      fixture.maya.id,
      fixture.caseId,
      proposal.id,
      {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: `${keyPrefix}-approve`,
      },
    );
    const [item] = await connection.database
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, namespace),
          eq(sharedMemoryItems.proposalId, proposal.id),
        ),
      )
      .limit(1);
    if (!item) throw new Error("Missing approved case perspective item.");
    const [itemVersion] = await connection.database
      .select()
      .from(sharedMemoryItemVersions)
      .where(
        and(
          eq(sharedMemoryItemVersions.fixtureNamespace, namespace),
          eq(sharedMemoryItemVersions.itemId, item.id),
          eq(sharedMemoryItemVersions.version, item.currentVersion),
        ),
      )
      .limit(1);
    if (!itemVersion) throw new Error("Missing approved item version.");
    const room = await fixture.room.getRoom(fixture.maya.id, fixture.caseId);
    const originalDependencies = [
      {
        itemId: item.id,
        itemVersion: item.currentVersion,
        approvalReceiptId: approved.receipt.operationId,
        contentHash: sha256Utf8(itemVersion.exactText),
      },
    ] as const;
    const input = {
      fixtureNamespace: namespace,
      roomId: room.roomId,
      relationshipId: item.relationshipId,
      caseId: fixture.caseId,
      participantUserIds: [fixture.maya.id, fixture.daniel.id] as const,
      dependencies: originalDependencies,
      currentTime: currentDatabaseTime,
    };
    async function readStoredAuthority(
      readerInput: Parameters<
        typeof readStoredSharedCaseMemoryAuthorityUsing
      >[1],
    ) {
      return connection.database.transaction(
        (transaction) =>
          readStoredSharedCaseMemoryAuthorityUsing(transaction, readerInput),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    }

    expect(await readStoredAuthority(input)).toBe("current");
    expect(await readStoredAuthority({ ...input, dependencies: [] })).toBe(
      "current",
    );
    expect(await readStoredAuthority({ ...input, dependencies: null })).toBe(
      "unavailable",
    );
    expect(
      await readStoredAuthority({
        ...input,
        dependencies: [
          { ...originalDependencies[0], approvalReceiptId: randomUUID() },
        ],
      }),
    ).toBe("unavailable");
    expect(
      await readStoredAuthority({
        ...input,
        dependencies: [
          { ...originalDependencies[0], contentHash: "0".repeat(64) },
        ],
      }),
    ).toBe("unavailable");

    const partnerView = await memory.getMemory(
      fixture.daniel.id,
      fixture.caseId,
    );
    const partnerProposal = partnerView.shared.proposals.find(
      (candidate) => candidate.id === proposal.id,
    );
    if (!partnerProposal?.decisionToken) {
      throw new Error("Missing partner decision token.");
    }
    await memory.decideProposal(
      fixture.daniel.id,
      fixture.caseId,
      proposal.id,
      {
        decisionToken: partnerProposal.decisionToken,
        decision: "acknowledge",
        idempotencyKey: `${keyPrefix}-acknowledge`,
      } as never,
    );
    const [acknowledgedItem] = await connection.database
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, namespace),
          eq(sharedMemoryItems.id, item.id),
        ),
      )
      .limit(1);
    if (!acknowledgedItem) throw new Error("Missing acknowledged item.");
    const [acknowledgedVersion] = await connection.database
      .select()
      .from(sharedMemoryItemVersions)
      .where(
        and(
          eq(sharedMemoryItemVersions.fixtureNamespace, namespace),
          eq(sharedMemoryItemVersions.itemId, item.id),
          eq(sharedMemoryItemVersions.version, acknowledgedItem.currentVersion),
        ),
      )
      .limit(1);
    if (!acknowledgedVersion) {
      throw new Error("Missing partner-acknowledged item version.");
    }
    expect(acknowledgedVersion.operationId).not.toBe(
      approved.receipt.operationId,
    );
    expect(acknowledgedVersion.proposalVersion).toBe(proposal.version);
    const acknowledgedDependencies = [
      {
        itemId: acknowledgedItem.id,
        itemVersion: acknowledgedItem.currentVersion,
        approvalReceiptId: approved.receipt.operationId,
        contentHash: sha256Utf8(acknowledgedVersion.exactText),
      },
    ] as const;
    expect(
      await readStoredAuthority({
        ...input,
        dependencies: originalDependencies,
      }),
    ).toBe("changed");
    expect(
      await readStoredAuthority({
        ...input,
        dependencies: acknowledgedDependencies,
      }),
    ).toBe("current");

    const expired = new Date(acknowledgedVersion.expiresAt.getTime() + 1);
    expect(Number.isFinite(expired.getTime())).toBe(true);
    expect(
      await readStoredAuthority({
        ...input,
        dependencies: acknowledgedDependencies,
        currentTime: expired,
      }),
    ).toBe("changed");

    await memory.withdrawItem(fixture.maya.id, fixture.caseId, item.id, {
      expectedItemVersion: acknowledgedItem.currentVersion,
      idempotencyKey: `${keyPrefix}-withdraw`,
    });
    expect(
      await readStoredAuthority({
        ...input,
        dependencies: acknowledgedDependencies,
      }),
    ).toBe("changed");
    expect(
      await readStoredAuthority({
        ...input,
        dependencies: [
          {
            ...acknowledgedDependencies[0],
            contentHash: "0".repeat(64),
          },
        ],
      }),
    ).toBe("unavailable");
  }, 120000);

  it("rechecks one captured Case perspective before count and stops after withdrawal", async () => {
    if (!connection) throw new Error("Database connection is not initialized.");
    const clockResult = await connection.pool.query<{ current_time: Date }>(
      "select clock_timestamp() as current_time",
    );
    const fixtureNow = clockResult.rows[0]?.current_time;
    if (
      !(fixtureNow instanceof Date) ||
      !Number.isFinite(fixtureNow.getTime())
    ) {
      throw new Error("Expected the isolated database clock.");
    }
    const currentDatabaseTime = fixtureNow;

    const keyPrefix = `wp10-case-memory-count-${randomUUID()}`;
    const principals = await seedReviewerRunPrincipals(
      connection,
      namespace,
      randomUUID(),
    );
    if (principals.length !== 2) {
      throw new Error("Expected the isolated participant pair.");
    }

    const fixture = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now: currentDatabaseTime,
      keyPrefix,
      principals,
    });
    const otherRoomFixture = await createActiveRoomHarness({
      connection,
      fixtureNamespace: namespace,
      now: currentDatabaseTime,
      keyPrefix: `${keyPrefix}-other-room`,
      relationshipAlreadyLinked: true,
      principals,
    });

    const memory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => currentDatabaseTime,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: "test",
    });
    const proposalResult = await memory.createProposal(
      fixture.maya.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          fixture.mayaLearning.approvedProposal.version,
        target: "case_limited_perspective",
        idempotencyKey: `${keyPrefix}-create-case-perspective`,
      },
    );
    const proposal = proposalResult.memory.private.proposal;
    if (!proposal) throw new Error("Missing case perspective proposal.");
    await memory.decideProposal(fixture.maya.id, fixture.caseId, proposal.id, {
      expectedProposalVersion: proposal.version,
      decision: "source_approve",
      idempotencyKey: `${keyPrefix}-approve-case-perspective`,
    });
    const [item] = await connection.database
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, namespace),
          eq(sharedMemoryItems.proposalId, proposal.id),
        ),
      )
      .limit(1);
    if (!item) throw new Error("Missing approved case perspective item.");
    const [itemVersion] = await connection.database
      .select()
      .from(sharedMemoryItemVersions)
      .where(
        and(
          eq(sharedMemoryItemVersions.fixtureNamespace, namespace),
          eq(sharedMemoryItemVersions.itemId, item.id),
          eq(sharedMemoryItemVersions.version, item.currentVersion),
        ),
      )
      .limit(1);
    if (!itemVersion) throw new Error("Missing current approved item version.");

    async function loadNativeMentionContext(
      roomFixture: Awaited<ReturnType<typeof createActiveRoomHarness>>,
      label: string,
    ) {
      const roomService = createRoomService({
        database: connection.database,
        fixtureNamespace: namespace,
        cursorSecret: roomFixture.cursorSecret,
        now: () => currentDatabaseTime,
        sharedRuntimeHistoryPolicy: "ecr_shared_history/1",
        sharedRuntimeAdmission: {
          runtimeRevision: sharedCaseMemoryRuntimeRevision,
          policyRevision: "wp10-case-memory-count-policy/1",
        },
      });
      const before = await roomService.getRoom(
        roomFixture.maya.id,
        roomFixture.caseId,
      );
      const sourceMessageId = randomUUID();
      const source = await roomService.sendMessage(
        roomFixture.maya.id,
        roomFixture.caseId,
        {
          text: `Ordinary Room context ${label}.`,
          clientMessageId: sourceMessageId,
          expectedRoomVersion: before.roomVersion,
          idempotencyKey: `${keyPrefix}-${label}-source`,
        },
      );
      const triggerId = randomUUID();
      await roomService.sendMessage(roomFixture.daniel.id, roomFixture.caseId, {
        text: `@Emorapy, answer from this Room ${label}.`,
        clientMessageId: triggerId,
        expectedRoomVersion: source.room.roomVersion,
        facilitatorRequested: true,
        requestKind: "direct_conversation",
        idempotencyKey: `${keyPrefix}-${label}-mention`,
      });
      const intentResult = await connection.pool.query<{
        operation_id: string;
        room_id: string;
      }>(
        `select operation.operation_id::text, operation.room_id::text
         from shared_runtime_operations as operation
         where operation.fixture_namespace = $1
           and operation.case_id = $2::uuid
           and operation.source_message_id = $3::uuid`,
        [namespace, roomFixture.caseId, triggerId],
      );
      const intent = intentResult.rows[0];
      if (intentResult.rows.length !== 1 || !intent) {
        throw new Error("Missing true Shared Direct Mention intent.");
      }
      const executionStore = createSharedRuntimeExecutionStore({
        database: connection.database,
        fixtureNamespace: namespace,
        leaseDurationMs: 30_000,
      });
      const acquired = await executionStore.acquire({
        principalId: roomFixture.daniel.id,
        roomId: intent.room_id,
        operationId: intent.operation_id,
        workerId: `${keyPrefix}-${label}-worker`,
      });
      if (acquired.status !== "acquired") {
        throw new Error(
          `Expected true Shared acquire, got ${acquired.status}.`,
        );
      }
      const contextPort = createSharedRuntimeContextPort({
        database: connection.database,
        fixtureNamespace: namespace,
        sourceContentReadBatchSize: 4,
        sharedCaseMemoryProjection: "case_approved_perspectives_v1",
      });
      const loaded = await contextPort.load({
        principalId: roomFixture.daniel.id,
        turn: acquired.turn,
        scopeId: randomUUID(),
      });
      if (loaded.status !== "allowed") {
        throw new Error(`Expected true Shared load, got ${loaded.status}.`);
      }
      return { contextPort, loaded, turn: acquired.turn };
    }

    const caseRoom = await fixture.room.getRoom(
      fixture.maya.id,
      fixture.caseId,
    );
    const approvedProjection =
      await readCurrentCaseApprovedSharedMemoryPerspectiveForRoomUsing(
        connection.database,
        {
          fixtureNamespace: namespace,
          roomId: caseRoom.roomId,
          relationshipId: item.relationshipId,
          caseId: fixture.caseId,
          participantUserIds: [fixture.maya.id, fixture.daniel.id],
          itemId: item.id,
          itemVersion: item.currentVersion,
          currentTime: currentDatabaseTime,
        },
      );
    if (!approvedProjection) {
      throw new Error("Expected current same-Case approved projection.");
    }
    const capture = sharedCaseMemoryProjectionSchema.parse({
      schemaVersion: "shared_case_memory/1",
      itemId: item.id,
      itemVersion: item.currentVersion,
      approvalReceiptId: approvedProjection.approval.receiptId,
      caseId: fixture.caseId,
      relationshipId: item.relationshipId,
      authorUserId: fixture.maya.id,
      expiresAt: itemVersion.expiresAt.toISOString(),
      exactText: itemVersion.exactText,
      contentHash: sha256Utf8(itemVersion.exactText),
      purpose: "repair_conversation",
    });
    const original = await loadNativeMentionContext(fixture, "original");
    expect(original.loaded.scope.sharedCaseMemory).toEqual([capture]);
    const legacyPort = createSharedRuntimeContextPort({
      database: connection.database,
      fixtureNamespace: namespace,
      sourceContentReadBatchSize: 4,
    });
    const legacyLoad = await legacyPort.load({
      principalId: fixture.daniel.id,
      turn: original.turn,
      scopeId: randomUUID(),
    });
    if (legacyLoad.status !== "allowed") {
      throw new Error(
        `Expected unchanged unselected path, got ${legacyLoad.status}.`,
      );
    }
    expect(legacyLoad.scope).not.toHaveProperty("sharedCaseMemory");
    const capturedForReload = original.contextPort.captureForReload({
      turn: original.turn,
      scope: original.loaded.scope,
    });
    if (capturedForReload.status !== "captured") {
      throw new Error("Expected the v2 Case Memory capture.");
    }
    expect(capturedForReload.capturedContext.sharedCaseMemory).toEqual([
      capture,
    ]);
    const scopeWithCapture = original.loaded.scope;

    let countCalls = 0;
    const testCount = async (projection: ConversationInputCountProjection) => {
      countCalls += 1;
      return {
        status: "counted" as const,
        requestDigest: projection.requestDigest,
        projectionDigest: projection.projectionDigest,
        inputTokens: 128,
        method: "test_fixture" as const,
      };
    };
    const freshCount = createFreshConversationContextCountInput({
      countInput: testCount,
      sourcePort: original.contextPort.sourcePort,
      principalId: fixture.daniel.id,
      turn: original.turn,
      scope: scopeWithCapture,
      readStamp: original.loaded.readStamp,
      checkContextSources: original.contextPort.checkContextSources,
    });
    const profile = {
      revision: "wp10-case-memory-count-profile/1",
      requestedModel: "fake/shared-case-memory-count",
      maxOutputTokens: 128,
      reasoningEffort: "none" as const,
      serviceTier: "default" as const,
      verbosity: "low" as const,
      responseFormat: "plain_text" as const,
    };
    const assembled = await assembleConversationContext(
      {
        turn: original.turn,
        scope: scopeWithCapture,
        checkpoint: original.loaded.checkpoint,
        messages: original.loaded.messages,
        readStamp: original.loaded.readStamp,
        policy: {
          revision: original.turn.policyRevision,
          mode: "wp10_case_memory_count_fixture",
          instructionsRef: "wp10-case-memory-count-fixture/1",
          instructions:
            "Use only the current Room and the approved perspective.",
          sharedSpeakerProjection: "room_participant_v1",
          sharedCaseMemoryProjection: "case_approved_perspectives_v1",
        },
        profile,
        safetyIdentifier: `wp10-case-memory-${randomUUID()}`,
        snapshotId: randomUUID(),
        assembledAt: currentDatabaseTime.toISOString(),
        budgetProfile: {
          revision: "wp10-case-memory-count-budget/1",
          modelProfileRevision: profile.revision,
          window: 8_192,
          maxInputTokens: 7_000,
          outputReserve: profile.maxOutputTokens,
          safetyMargin: 256,
          compactionTriggerTokens: 7_000,
        },
      },
      { countInput: freshCount },
    );
    if (assembled.status !== "ready") {
      throw new Error(`Expected counted Shared context: ${assembled.status}.`);
    }
    expect(assembled.snapshot.blocks.sharedCaseMemory).toEqual([capture]);
    expect(countCalls).toBe(1);

    const laterProposalResult = await memory.createProposal(
      fixture.daniel.id,
      fixture.caseId,
      {
        expectedPrivateProposalVersion:
          fixture.danielLearning.approvedProposal.version,
        target: "case_limited_perspective",
        idempotencyKey: `${keyPrefix}-reload-create-later-perspective`,
      },
    );
    const laterProposal = laterProposalResult.memory.private.proposal;
    if (!laterProposal) {
      throw new Error("Missing later participant's Case perspective proposal.");
    }
    await memory.decideProposal(
      fixture.daniel.id,
      fixture.caseId,
      laterProposal.id,
      {
        expectedProposalVersion: laterProposal.version,
        decision: "source_approve",
        idempotencyKey: `${keyPrefix}-reload-approve-later-perspective`,
      },
    );
    const [laterItem] = await connection.database
      .select()
      .from(sharedMemoryItems)
      .where(
        and(
          eq(sharedMemoryItems.fixtureNamespace, namespace),
          eq(sharedMemoryItems.proposalId, laterProposal.id),
        ),
      )
      .limit(1);
    if (!laterItem) throw new Error("Missing later approved Case item.");
    const newlyAvailable = await connection.database.transaction(
      (transaction) =>
        listCurrentCaseApprovedSharedMemoryPerspectivesForRoomUsing(
          transaction,
          {
            fixtureNamespace: namespace,
            roomId: caseRoom.roomId,
            relationshipId: item.relationshipId,
            caseId: fixture.caseId,
            participantUserIds: [fixture.maya.id, fixture.daniel.id],
            currentTime: currentDatabaseTime,
          },
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    expect(newlyAvailable).toMatchObject({ status: "available" });
    if (newlyAvailable.status !== "available") {
      throw new Error("Expected both current Case perspectives.");
    }
    expect(newlyAvailable.items.map(({ itemId }) => itemId)).toEqual(
      [item.id, laterItem.id].sort(),
    );

    const reloaded = await original.contextPort.load({
      principalId: fixture.daniel.id,
      turn: original.turn,
      scopeId: randomUUID(),
      capturedContext: capturedForReload.capturedContext,
    });
    if (reloaded.status !== "allowed") {
      throw new Error(`Expected captured reload, got ${reloaded.status}.`);
    }
    expect(reloaded.scope.sharedCaseMemory).toEqual([capture]);
    expect(reloaded.readStamp.viewDigest).toBe(
      original.loaded.readStamp.viewDigest,
    );
    expect(reloaded.scope.scopeDigest).toBe(original.loaded.scope.scopeDigest);

    const wrongTurn = await original.contextPort.load({
      principalId: fixture.daniel.id,
      turn: original.turn,
      scopeId: randomUUID(),
      capturedContext: {
        ...capturedForReload.capturedContext,
        turn: { ...original.turn, operationId: randomUUID() },
      },
    });
    expect(wrongTurn).toEqual({ status: "invalid_input" });

    const wrongReceiptScope: ScopeProjection = {
      ...scopeWithCapture,
      sharedCaseMemory: [{ ...capture, approvalReceiptId: randomUUID() }],
    };
    expect(
      await original.contextPort.checkContextSources({
        principalId: fixture.daniel.id,
        turn: original.turn,
        scope: wrongReceiptScope,
      }),
    ).toEqual({ status: "unavailable" });
    const wrongReceiptCount = createFreshConversationContextCountInput({
      countInput: testCount,
      sourcePort: original.contextPort.sourcePort,
      principalId: fixture.daniel.id,
      turn: original.turn,
      scope: wrongReceiptScope,
      readStamp: original.loaded.readStamp,
      checkContextSources: original.contextPort.checkContextSources,
    });
    expect(await wrongReceiptCount(assembled.countProjection)).toMatchObject({
      status: "unavailable",
    });
    expect(countCalls).toBe(1);

    const wrongAuthorScope: ScopeProjection = {
      ...scopeWithCapture,
      sharedCaseMemory: [{ ...capture, authorUserId: fixture.daniel.id }],
    };
    expect(
      await original.contextPort.checkContextSources({
        principalId: fixture.daniel.id,
        turn: original.turn,
        scope: wrongAuthorScope,
      }),
    ).toEqual({ status: "unavailable" });
    expect(countCalls).toBe(1);

    const otherRoom = await loadNativeMentionContext(
      otherRoomFixture,
      "other-room",
    );
    expect(otherRoom.loaded.scope.sharedCaseMemory).toEqual([]);
    const otherRoomCaptureScope: ScopeProjection = {
      ...otherRoom.loaded.scope,
      sharedCaseMemory: [capture],
    };
    expect(
      await otherRoom.contextPort.checkContextSources({
        principalId: otherRoomFixture.daniel.id,
        turn: otherRoom.turn,
        scope: otherRoomCaptureScope,
      }),
    ).toEqual({ status: "unavailable" });
    expect(countCalls).toBe(1);

    const withdrawn = await memory.withdrawItem(
      fixture.maya.id,
      fixture.caseId,
      item.id,
      {
        expectedItemVersion: item.currentVersion,
        idempotencyKey: `${keyPrefix}-withdraw-case-perspective`,
      },
    );
    expect(withdrawn.receipt).toMatchObject({
      commandType: "shared_memory.withdraw_item",
      targetId: item.id,
    });
    expect(
      await original.contextPort.checkContextSources({
        principalId: fixture.daniel.id,
        turn: original.turn,
        scope: scopeWithCapture,
      }),
    ).toEqual({ status: "changed" });
    expect(await freshCount(assembled.countProjection)).toMatchObject({
      status: "unavailable",
    });
    const withdrawnReload = await original.contextPort.load({
      principalId: fixture.daniel.id,
      turn: original.turn,
      scopeId: randomUUID(),
      capturedContext: capturedForReload.capturedContext,
    });
    expect(withdrawnReload).toEqual({ status: "authority_changed" });
    expect(countCalls).toBe(1);
  }, 120000);
});
