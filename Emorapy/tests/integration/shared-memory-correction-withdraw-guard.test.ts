import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { compileSharedMemoryForCaseUsing } from "@/server/domain/memory/shared-memory-compiler";
import { createSharedMemoryService } from "@/server/domain/memory/shared-memory-service";
import { createRegistryMemoryFixture } from "./support/context-registry-fixture";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-reg108");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-10-29T12:00:00.000Z");
const secret = "active086-fictional-ack-characterization-secret-000000000";
function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function waitForLock(
  connection: DatabaseConnection,
  applicationName: string,
) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await connection.pool.query<{ blocked: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock') AS blocked",
      [applicationName],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Expected approval to wait for the database lock.");
}
describe("[ACTIVE-108] fictional case-limited correction and withdrawal ordering", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      environment.DEMO_FIXTURE_NAMESPACE !== namespace ||
      !/^active063-reg108-[a-z0-9-]+$/.test(namespace) ||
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
  it("keeps withdrawal authoritative in both commit orders", async () => {
    const other = createDatabaseConnection(environment);
    const applicationName = "active108-case-lock";
    const waiterUrl = new URL(environment.DATABASE_URL);
    waiterUrl.searchParams.set("application_name", applicationName);
    const waiter = createDatabaseConnection({
      ...environment,
      DATABASE_URL: waiterUrl.toString(),
    });
    try {
      const first = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "withdraw-first",
      });
      const second = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "approve-first",
        relationshipAlreadyLinked: true,
        principals: [first.maya, first.daniel],
      });
      const third = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "approve-first-maya",
        relationshipAlreadyLinked: true,
        principals: [first.maya, first.daniel],
      });
      const fourth = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "approve-first-daniel",
        relationshipAlreadyLinked: true,
        principals: [first.maya, first.daniel],
      });
      let withdrawalBarrier: (() => Promise<void>) | undefined;
      const make = (chosen: DatabaseConnection, holdWithdrawal = false) =>
        createSharedMemoryService({
          database: chosen.database,
          fixtureNamespace: namespace,
          now: () => now,
          decisionTokenSecret: secret,
          decisionTokenEnvironment: "test",
          ...(holdWithdrawal
            ? {
                invalidatePublishedLivingMemoryResponses: async () =>
                  withdrawalBarrier?.(),
              }
            : {}),
        } as Parameters<typeof createSharedMemoryService>[0]);
      const sourceService = make(waiter),
        partnerService = make(other, true);
      for (const [index, fixture] of [first, second, third, fourth].entries()) {
        const source = index % 2 === 0 ? first.maya : first.daniel,
          partner = index % 2 === 0 ? first.daniel : first.maya;
        const learning =
          index % 2 === 0 ? fixture.mayaLearning : fixture.danielLearning;
        const created = await sourceService.createProposal(
          source.id,
          fixture.caseId,
          {
            expectedPrivateProposalVersion: learning.approvedProposal.version,
            target: "case_limited_perspective",
            idempotencyKey: `order-${index}-create`,
          },
        );
        const proposal = created.memory.private.proposal;
        if (!proposal) throw new Error("No source proposal");
        const approved = await sourceService.decideProposal(
          source.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: proposal.version,
            decision: "source_approve",
            idempotencyKey: `order-${index}-initial-approve`,
          },
        );
        const active = approved.memory.shared.items.find(
          (item) => item.sourceUserId === source.id && item.status === "active",
        );
        if (!active) throw new Error("No initial active item");
        const corrected = await sourceService.correctItem(
          source.id,
          fixture.caseId,
          active.id,
          {
            expectedItemVersion: active.version,
            exactText: "Fictional corrected perspective",
            idempotencyKey: `order-${index}-correct`,
          },
        );
        const pending = corrected.memory.shared.items.find(
          (item) => item.id === active.id,
        );
        let current = corrected.memory.private.proposal;
        if (
          !pending ||
          pending.status !== "correction_pending" ||
          !current ||
          current.status !== "correction_pending"
        )
          throw new Error("Missing correction state");
        if (index === 2) {
          for (let edit = 0; edit < 2; edit++) {
            const edited = await sourceService.editProposal(
              source.id,
              fixture.caseId,
              proposal.id,
              {
                expectedProposalVersion: current.version,
                exactText: `Fictional correction private edit ${edit}`,
                idempotencyKey: `order-${index}-private-edit-${edit}`,
              },
            );
            current = edited.memory.private.proposal;
            if (!current) throw new Error("Missing privately edited proposal");
          }
        }
        const partnerBefore = await partnerService.getMemory(
          partner.id,
          fixture.caseId,
        );
        expect(
          partnerBefore.shared.items.find((item) => item.id === active.id)
            ?.availableActions,
        ).toContain("withdraw");
        const scope = corrected.memory.shared.relationshipId;
        const compiled = () =>
          compileSharedMemoryForCaseUsing(
            connection.database,
            namespace,
            scope,
            fixture.caseId,
            now,
          );
        expect(
          (await compiled()).some((item) => item.itemId === active.id),
        ).toBe(false);
        const approve = {
          expectedProposalVersion: current.version,
          decision: "source_approve" as const,
          idempotencyKey: `order-${index}-approve`,
        };
        const withdraw = {
          expectedItemVersion: pending.version,
          idempotencyKey: `order-${index}-withdraw`,
        };
        if (index < 2) {
          let pendingApproval: Promise<string> | null = null;
          let stopped: Awaited<ReturnType<typeof partnerService.withdrawItem>>;
          if (index === 0) {
            const entered = barrier();
            const release = barrier();
            withdrawalBarrier = async () => {
              entered.release();
              await release.promise;
            };
            const withdrawing = partnerService.withdrawItem(
              partner.id,
              fixture.caseId,
              active.id,
              withdraw,
            );
            try {
              await entered.promise;
              pendingApproval = sourceService
                .decideProposal(source.id, fixture.caseId, proposal.id, approve)
                .then(
                  () => "accepted",
                  (error: { code?: string }) =>
                    error.code ?? "unexpected_error",
                );
              await waitForLock(connection, applicationName);
            } finally {
              release.release();
            }
            stopped = await withdrawing;
            withdrawalBarrier = undefined;
          } else {
            stopped = await partnerService.withdrawItem(
              partner.id,
              fixture.caseId,
              active.id,
              withdraw,
            );
          }
          expect(
            stopped.memory.shared.items.find((item) => item.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          expect(
            (await compiled()).some((item) => item.itemId === active.id),
          ).toBe(false);
          const beforeCounts = await connection.pool.query(
            `select (select count(*) from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2)::int decisions,
                    (select count(*) from operation_receipts where fixture_namespace=$1 and target_id=$2)::int receipts,
                    (select count(*) from shared_memory_item_versions where fixture_namespace=$1 and item_id=$3)::int versions`,
            [namespace, proposal.id, active.id],
          );
          const result =
            pendingApproval ??
            sourceService
              .decideProposal(source.id, fixture.caseId, proposal.id, approve)
              .then(
                () => "accepted",
                (error: { code?: string }) => error.code ?? "unexpected_error",
              );
          const decisionResult = await result;
          expect.soft(decisionResult).toBe("invalid_transition");
          const afterCounts = await connection.pool.query(
            `select (select count(*) from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2)::int decisions,
                    (select count(*) from operation_receipts where fixture_namespace=$1 and target_id=$2)::int receipts,
                    (select count(*) from shared_memory_item_versions where fixture_namespace=$1 and item_id=$3)::int versions`,
            [namespace, proposal.id, active.id],
          );
          expect.soft(afterCounts.rows).toEqual(beforeCounts.rows);
          const afterPartner = await partnerService.getMemory(
            partner.id,
            fixture.caseId,
          );
          console.info("fictional withdraw then approval", {
            itemStatus: afterPartner.shared.items.find(
              (item) => item.id === active.id,
            )?.status,
            compiled: (await compiled()).some(
              (item) => item.itemId === active.id,
            ),
            partnerActions: afterPartner.shared.items.find(
              (item) => item.id === active.id,
            )?.availableActions,
          });
          expect
            .soft(
              afterPartner.shared.items.find((item) => item.id === active.id)
                ?.status,
            )
            .toBe("withdrawn");
          expect
            .soft((await compiled()).some((item) => item.itemId === active.id))
            .toBe(false);
          const replay = await partnerService.withdrawItem(
            partner.id,
            fixture.caseId,
            active.id,
            withdraw,
          );
          expect(replay.receipt.idempotencyStatus).toBe("replayed");
          expect
            .soft(
              replay.memory.shared.items.find((item) => item.id === active.id)
                ?.status,
            )
            .toBe("withdrawn");
          const reject = {
            expectedProposalVersion: current.version,
            decision: "source_reject" as const,
            idempotencyKey: `order-${index}-reject-after-withdrawal`,
          };
          const rejected = await sourceService.decideProposal(
            source.id,
            fixture.caseId,
            proposal.id,
            reject,
          );
          expect(rejected.memory.private.proposal?.status).toBe("rejected");
          expect(
            rejected.memory.shared.items.find((item) => item.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          expect(
            (await compiled()).some((item) => item.itemId === active.id),
          ).toBe(false);
          const rejectReplay = await sourceService.decideProposal(
            source.id,
            fixture.caseId,
            proposal.id,
            reject,
          );
          expect(rejectReplay.receipt.idempotencyStatus).toBe("replayed");
          expect(
            rejectReplay.memory.shared.items.find(
              (item) => item.id === active.id,
            )?.status,
          ).toBe("withdrawn");
        } else {
          const firstApproval = await sourceService.decideProposal(
            source.id,
            fixture.caseId,
            proposal.id,
            approve,
          );
          expect(
            firstApproval.memory.shared.items.find(
              (item) => item.id === active.id,
            )?.status,
          ).toBe("active");
          await expect(
            partnerService.withdrawItem(
              partner.id,
              fixture.caseId,
              active.id,
              withdraw,
            ),
          ).rejects.toMatchObject({ code: "stale_version" });
          const latest = await partnerService.getMemory(
            partner.id,
            fixture.caseId,
          );
          const item = latest.shared.items.find(
            (entry) => entry.id === active.id,
          );
          if (!item) throw new Error("Missing fresh item");
          expect(item.availableActions).toContain("withdraw");
          const stopped = await partnerService.withdrawItem(
            partner.id,
            fixture.caseId,
            active.id,
            {
              expectedItemVersion: item.version,
              idempotencyKey: `order-${index}-fresh-withdraw`,
            },
          );
          expect(
            stopped.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          expect(
            (await compiled()).some((entry) => entry.itemId === active.id),
          ).toBe(false);
          const replay = await sourceService.decideProposal(
            source.id,
            fixture.caseId,
            proposal.id,
            approve,
          );
          expect(replay.receipt.idempotencyStatus).toBe("replayed");
          expect(
            replay.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          console.info("fictional approval then stale withdrawal", {
            staleCode: "stale_version",
            freshWithdrawal: "withdrawn",
            approvalReplay: replay.receipt.idempotencyStatus,
          });
        }
      }
      for (const scenario of [
        "draft-existing",
        "correction-missing",
        "correction-aggregate-draft",
        "draft-aggregate-correction",
        "correction-self-pointer",
        "current-version-missing",
      ] as const) {
        const fixture = await createRegistryMemoryFixture({
          connection,
          fixtureNamespace: namespace,
          now,
          keyPrefix: `malformed-${scenario}`,
          relationshipAlreadyLinked: true,
          principals: [first.maya, first.daniel],
        });
        const created = await sourceService.createProposal(
          first.maya.id,
          fixture.caseId,
          {
            expectedPrivateProposalVersion:
              fixture.mayaLearning.approvedProposal.version,
            target: "case_limited_perspective",
            idempotencyKey: `malformed-${scenario}-create`,
          },
        );
        const proposal = created.memory.private.proposal;
        if (!proposal) throw new Error("Missing malformed fixture proposal.");
        let expectedVersion = proposal.version;
        if (scenario === "draft-existing") {
          const inserted = await connection.pool.query(
            `INSERT INTO shared_memory_items
              (id, proposal_id, proposal_version, case_id, relationship_id, source_user_id,
               source_outcome_id, source_outcome_version, target, current_version, current_status,
               created_at, updated_at, withdrawn_at, fixture_namespace)
             SELECT $3::uuid, id, current_version, case_id, relationship_id, source_user_id,
                    source_outcome_id, source_outcome_version, target, 1, 'withdrawn', $4, $4, $4, fixture_namespace
             FROM shared_memory_proposals WHERE fixture_namespace=$1 AND id=$2::uuid`,
            [namespace, proposal.id, randomUUID(), now],
          );
          expect(inserted.rowCount).toBe(1);
        } else if (scenario === "correction-missing") {
          const updated = await connection.pool.query(
            `UPDATE shared_memory_proposal_versions SET status='correction_pending'
             WHERE fixture_namespace=$1 AND proposal_id=$2::uuid AND version=$3`,
            [namespace, proposal.id, proposal.version],
          );
          expect(updated.rowCount).toBe(1);
          const aggregate = await connection.pool.query(
            `UPDATE shared_memory_proposals SET current_status='correction_pending'
             WHERE fixture_namespace=$1 AND id=$2::uuid`,
            [namespace, proposal.id],
          );
          expect(aggregate.rowCount).toBe(1);
        } else if (scenario === "correction-aggregate-draft") {
          const aggregate = await connection.pool.query(
            `UPDATE shared_memory_proposals SET current_status='correction_pending'
             WHERE fixture_namespace=$1 AND id=$2::uuid`,
            [namespace, proposal.id],
          );
          expect(aggregate.rowCount).toBe(1);
        } else {
          const initial = await sourceService.decideProposal(
            first.maya.id,
            fixture.caseId,
            proposal.id,
            {
              expectedProposalVersion: proposal.version,
              decision: "source_approve",
              idempotencyKey: `malformed-${scenario}-initial`,
            },
          );
          const active = initial.memory.shared.items.find(
            (item) =>
              item.sourceUserId === first.maya.id && item.status === "active",
          );
          if (!active) throw new Error("Missing malformed fixture item.");
          const corrected = await sourceService.correctItem(
            first.maya.id,
            fixture.caseId,
            active.id,
            {
              expectedItemVersion: active.version,
              exactText: "Fictional inconsistent correction.",
              idempotencyKey: `malformed-${scenario}-correct`,
            },
          );
          const correctedProposal = corrected.memory.private.proposal;
          if (!correctedProposal)
            throw new Error("Missing correction proposal.");
          expectedVersion = correctedProposal.version;
          if (scenario === "correction-self-pointer") {
            const versionChanged = await connection.pool.query(
              `UPDATE shared_memory_item_versions SET proposal_version=$3
               WHERE fixture_namespace=$1 AND item_id=$2::uuid AND version=(
                 SELECT current_version FROM shared_memory_items WHERE fixture_namespace=$1 AND id=$2::uuid)`,
              [namespace, active.id, expectedVersion],
            );
            expect(versionChanged.rowCount).toBe(1);
          }
          const changed =
            scenario === "draft-aggregate-correction"
              ? await connection.pool.query(
                  `UPDATE shared_memory_proposals SET current_status='draft'
                   WHERE fixture_namespace=$1 AND id=$2::uuid`,
                  [namespace, proposal.id],
                )
              : scenario === "correction-self-pointer"
                ? await connection.pool.query(
                    `UPDATE shared_memory_items SET proposal_version=$3
                     WHERE fixture_namespace=$1 AND id=$2::uuid`,
                    [namespace, active.id, expectedVersion],
                  )
                : await connection.pool.query(
                    `UPDATE shared_memory_items SET current_version=current_version+100
                   WHERE fixture_namespace=$1 AND id=$2::uuid`,
                    [namespace, active.id],
                  );
          expect(changed.rowCount).toBe(1);
        }
        if (scenario === "correction-self-pointer") {
          const sourceRead = await sourceService.getMemory(
            first.maya.id,
            fixture.caseId,
          );
          expect
            .soft(sourceRead.private.proposal?.correctionBlock, scenario)
            .toBe("unavailable");
        }
        const readState = () =>
          connection.pool.query(
            `SELECT p.current_version, p.current_status,
            (SELECT count(*) FROM shared_memory_proposal_decisions d WHERE d.fixture_namespace=$1 AND d.proposal_id=p.id)::int decisions,
            (SELECT count(*) FROM shared_memory_item_versions v WHERE v.fixture_namespace=$1 AND v.proposal_id=p.id)::int versions,
            (SELECT jsonb_agg(jsonb_build_array(i.id, i.current_version, i.current_status)) FROM shared_memory_items i WHERE i.fixture_namespace=$1 AND i.proposal_id=p.id) items
           FROM shared_memory_proposals p WHERE p.fixture_namespace=$1 AND p.id=$2::uuid`,
            [namespace, proposal.id],
          );
        const beforeState = await readState();
        const result = await sourceService
          .decideProposal(first.maya.id, fixture.caseId, proposal.id, {
            expectedProposalVersion: expectedVersion,
            decision: "source_approve",
            idempotencyKey: `malformed-${scenario}-blocked`,
          })
          .then(
            () => "accepted",
            (error: { code?: string }) => error.code ?? "unexpected_error",
          );
        expect.soft(result, scenario).toBe("invalid_transition");
        expect
          .soft((await readState()).rows, scenario)
          .toEqual(beforeState.rows);
        const receipts = await connection.pool.query<{ count: string }>(
          "SELECT count(*)::text count FROM operation_receipts WHERE fixture_namespace=$1 AND idempotency_key=$2",
          [namespace, `malformed-${scenario}-blocked`],
        );
        expect.soft(receipts.rows[0]?.count, scenario).toBe("0");
      }
    } finally {
      await other.close();
      await waiter.close();
    }
  }, 120000);
});
