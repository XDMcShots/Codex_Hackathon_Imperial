import { createHash } from "node:crypto";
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
  throw new Error("Expected acceptance to wait for the database lock.");
}
describe("[ACTIVE-108] fictional durable correction and withdrawal ordering", () => {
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
  it("keeps withdrawal authoritative across durable correction decisions", async () => {
    const other = createDatabaseConnection(environment);
    const applicationName = "active108-durable-lock";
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
        keyPrefix: "durable-withdraw-first",
      });
      const second = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "durable-accept-first",
        relationshipAlreadyLinked: true,
        principals: [first.maya, first.daniel],
      });
      const third = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "durable-accept-first-maya",
        relationshipAlreadyLinked: true,
        principals: [first.maya, first.daniel],
      });
      const fourth = await createRegistryMemoryFixture({
        connection,
        fixtureNamespace: namespace,
        now,
        keyPrefix: "durable-accept-first-daniel",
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
      const sourceService = make(connection),
        partnerService = make(other, true),
        waitingPartnerService = make(waiter);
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
            target: "durable_shared_fact",
            idempotencyKey: `durable-${index}-create`,
          },
        );
        const proposal = created.memory.private.proposal;
        if (!proposal) throw new Error("No source proposal");
        await sourceService.decideProposal(
          source.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: proposal.version,
            decision: "source_approve",
            idempotencyKey: `durable-${index}-initial-source`,
          },
        );
        const initialPartner = await partnerService.getMemory(
          partner.id,
          fixture.caseId,
        );
        const initial = initialPartner.shared.proposals.find(
          (entry) => entry.id === proposal.id,
        );
        if (
          !initial?.decisionToken ||
          !initial.availableActions.includes("accept")
        )
          throw new Error("No initial partner decision token");
        const initialAcceptance = await partnerService.decideProposal(
          partner.id,
          fixture.caseId,
          proposal.id,
          {
            decisionToken: initial.decisionToken,
            decision: "accept",
            idempotencyKey: `durable-${index}-initial-partner`,
          } as never,
        );
        const linked = await connection.pool.query<{ id: string }>(
          "SELECT id FROM shared_memory_items WHERE fixture_namespace=$1 AND proposal_id=$2",
          [namespace, proposal.id],
        );
        const active = initialAcceptance.memory.shared.items.find(
          (item) => item.id === linked.rows[0]?.id,
        );
        if (!active) throw new Error("No initial active item");
        const corrected = await sourceService.correctItem(
          source.id,
          fixture.caseId,
          active.id,
          {
            expectedItemVersion: active.version,
            exactText: "Fictional corrected durable fact",
            idempotencyKey: `durable-${index}-correct`,
          },
        );
        const pending = corrected.memory.shared.items.find(
          (item) => item.id === active.id,
        );
        const current = corrected.memory.private.proposal;
        if (
          !pending ||
          pending.status !== "correction_pending" ||
          !current ||
          current.status !== "correction_pending"
        )
          throw new Error("Missing correction state");
        const sourceApproval = await sourceService.decideProposal(
          source.id,
          fixture.caseId,
          proposal.id,
          {
            expectedProposalVersion: current.version,
            decision: "source_approve",
            idempotencyKey: `durable-${index}-source-reapprove`,
          },
        );
        expect(
          sourceApproval.memory.shared.items.find(
            (item) => item.id === active.id,
          )?.status,
        ).toBe("correction_pending");
        const partnerRead = await partnerService.getMemory(
          partner.id,
          fixture.caseId,
        );
        const candidate = partnerRead.shared.proposals.find(
          (entry) => entry.id === proposal.id,
        );
        const awaitingItem = partnerRead.shared.items.find(
          (item) => item.id === active.id,
        );
        if (
          !candidate?.decisionToken ||
          candidate.status !== "awaiting_partner" ||
          !candidate.availableActions.includes("accept") ||
          !awaitingItem?.availableActions.includes("withdraw")
        )
          throw new Error("Missing concurrent partner authority");
        const scope = partnerRead.shared.relationshipId;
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
        const accept = {
          decisionToken: candidate.decisionToken,
          decision: "accept" as const,
          idempotencyKey: `durable-${index}-partner-accept`,
        };
        const withdraw = {
          expectedItemVersion: awaitingItem.version,
          idempotencyKey: `durable-${index}-withdraw`,
        };
        if (index < 2) {
          let pendingAcceptance: Promise<string> | null = null;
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
              pendingAcceptance = waitingPartnerService
                .decideProposal(
                  partner.id,
                  fixture.caseId,
                  proposal.id,
                  accept as never,
                )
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
          const forged = await partnerService
            .decideProposal(partner.id, fixture.caseId, proposal.id, {
              ...accept,
              decisionToken: `sm1.${"A".repeat(43)}`,
              idempotencyKey: `durable-${index}-forged`,
            } as never)
            .then(
              () => "accepted",
              (error: { code?: string }) => error.code ?? "unexpected_error",
            );
          expect.soft(forged).toBe("stale_version");
          const result = await (pendingAcceptance ??
            partnerService
              .decideProposal(
                partner.id,
                fixture.caseId,
                proposal.id,
                accept as never,
              )
              .then(
                () => "accepted",
                (error: { code?: string }) => error.code ?? "unexpected_error",
              ));
          expect.soft(result).toBe("invalid_transition");
          const afterCounts = await connection.pool.query(
            `select (select count(*) from shared_memory_proposal_decisions where fixture_namespace=$1 and proposal_id=$2)::int decisions,
                    (select count(*) from operation_receipts where fixture_namespace=$1 and target_id=$2)::int receipts,
                    (select count(*) from shared_memory_item_versions where fixture_namespace=$1 and item_id=$3)::int versions`,
            [namespace, proposal.id, active.id],
          );
          expect.soft(afterCounts.rows).toEqual(beforeCounts.rows);
          const after = await partnerService.getMemory(
            partner.id,
            fixture.caseId,
          );
          const item = after.shared.items.find(
            (entry) => entry.id === active.id,
          );
          const selected = (await compiled()).some(
            (entry) => entry.itemId === active.id,
          );
          console.info("fictional durable withdrawal then acceptance", {
            status: item?.status,
            version: item?.version,
            eligible: selected,
            decisionResult: result,
          });
          expect.soft(item?.status).toBe("withdrawn");
          expect.soft(selected).toBe(false);
          const replay = await partnerService.withdrawItem(
            partner.id,
            fixture.caseId,
            active.id,
            withdraw,
          );
          expect(replay.receipt.idempotencyStatus).toBe("replayed");
          expect
            .soft(
              replay.memory.shared.items.find((entry) => entry.id === active.id)
                ?.status,
            )
            .toBe("withdrawn");
          const decline = {
            decisionToken: candidate.decisionToken,
            decision: "decline" as const,
            idempotencyKey: `durable-${index}-partner-decline`,
          };
          const declined = await partnerService.decideProposal(
            partner.id,
            fixture.caseId,
            proposal.id,
            decline as never,
          );
          expect(declined.receipt.idempotencyStatus).toBe("created");
          expect(
            declined.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          expect(
            (await compiled()).some((entry) => entry.itemId === active.id),
          ).toBe(false);
          const declineWrites = () =>
            connection.pool.query(
              `SELECT d.decision, p.current_status,
              (SELECT count(*)::int FROM room_domain_events e
               WHERE e.fixture_namespace=$1 AND e.invalidation_operation_id=d.operation_id
                 AND e.event_type='room_shared_memory.changed') events,
              (SELECT count(*)::int FROM repair_cases c WHERE c.fixture_namespace=$1
                 AND c.relationship_id=p.relationship_id AND c.status='room_active') active_rooms
             FROM shared_memory_proposal_decisions d
             JOIN shared_memory_proposals p ON p.id=d.proposal_id AND p.fixture_namespace=d.fixture_namespace
             WHERE d.fixture_namespace=$1 AND d.proposal_id=$2 AND d.actor_user_id=$3 AND d.proposal_version=$4`,
              [namespace, proposal.id, partner.id, current.version],
            );
          const declineState = await declineWrites();
          expect(declineState.rows).toHaveLength(1);
          expect(declineState.rows[0]).toMatchObject({
            decision: "decline",
            current_status: "rejected",
          });
          expect(declineState.rows[0].events).toBe(
            declineState.rows[0].active_rooms,
          );
          const declineReplay = await partnerService.decideProposal(
            partner.id,
            fixture.caseId,
            proposal.id,
            decline as never,
          );
          expect(declineReplay.receipt.idempotencyStatus).toBe("replayed");
          expect(
            declineReplay.memory.shared.items.find(
              (entry) => entry.id === active.id,
            )?.status,
          ).toBe("withdrawn");
          expect((await declineWrites()).rows).toEqual(declineState.rows);
        } else {
          const accepted = await partnerService.decideProposal(
            partner.id,
            fixture.caseId,
            proposal.id,
            accept as never,
          );
          expect(accepted.receipt.idempotencyStatus).toBe("created");
          expect(
            accepted.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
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
              idempotencyKey: `durable-${index}-fresh-withdraw`,
            },
          );
          expect(
            stopped.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
          expect(
            (await compiled()).some((entry) => entry.itemId === active.id),
          ).toBe(false);
          const replay = await partnerService.decideProposal(
            partner.id,
            fixture.caseId,
            proposal.id,
            accept as never,
          );
          expect(replay.receipt.idempotencyStatus).toBe("replayed");
          expect(
            replay.memory.shared.items.find((entry) => entry.id === active.id)
              ?.status,
          ).toBe("withdrawn");
        }
      }
    } finally {
      await other.close();
      await waiter.close();
    }
  }, 120000);
});
