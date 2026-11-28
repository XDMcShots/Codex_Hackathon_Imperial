import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

bindFictionalDatabaseScope("active063-reg109");

const namespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-10-29T12:00:00.000Z");
const secret = "active086-fictional-ack-characterization-secret-000000000";
const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  withdrawItem: vi.fn(),
}));
vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/memory/shared-memory-runtime", () => ({
  getSharedMemoryRuntime: () => ({ service: dependencies }),
}));
import { POST as withdrawRoute } from "@/app/api/cases/[caseId]/shared-memory/items/[itemId]/withdraw/route";
describe("[ACTIVE-109] fictional withdrawal expiry route and service", () => {
  const environment = parseTestDatabaseEnvironment(process.env);
  let connection: DatabaseConnection;
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      environment.DEMO_FIXTURE_NAMESPACE !== namespace ||
      !/^active063-reg109-[a-z0-9-]+$/.test(namespace) ||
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
  it("returns a typed expired response without changing historical replay", async () => {
    const first = await createRegistryMemoryFixture({
      connection,
      fixtureNamespace: namespace,
      now,
      keyPrefix: "109-first",
    });
    const fixtures = [first];
    for (const key of ["109-second", "109-active", "109-replay"])
      fixtures.push(
        await createRegistryMemoryFixture({
          connection,
          fixtureNamespace: namespace,
          now,
          keyPrefix: key,
          relationshipAlreadyLinked: true,
          principals: [first.maya, first.daniel],
        }),
      );
    let clock = now;
    const memory = createSharedMemoryService({
      database: connection.database,
      fixtureNamespace: namespace,
      now: () => clock,
      decisionTokenSecret: secret,
      decisionTokenEnvironment: "test",
    });
    dependencies.withdrawItem.mockImplementation(memory.withdrawItem);
    for (const [index, fixture] of fixtures.entries()) {
      clock = now;
      const source = index % 2 === 0 ? first.maya : first.daniel;
      const partner = index % 2 === 0 ? first.daniel : first.maya;
      const learning =
        index % 2 === 0 ? fixture.mayaLearning : fixture.danielLearning;
      const created = await memory.createProposal(source.id, fixture.caseId, {
        expectedPrivateProposalVersion: learning.approvedProposal.version,
        target: "durable_shared_fact",
        idempotencyKey: `109-${index}-create`,
      });
      const proposal = created.memory.private.proposal;
      if (!proposal) throw new Error("No proposal");
      await memory.decideProposal(source.id, fixture.caseId, proposal.id, {
        expectedProposalVersion: proposal.version,
        decision: "source_approve",
        idempotencyKey: `109-${index}-approve`,
      });
      const partnerView = await memory.getMemory(partner.id, fixture.caseId);
      const token = partnerView.shared.proposals.find(
        (p) => p.id === proposal.id,
      )?.decisionToken;
      if (!token) throw new Error("No partner token");
      const accepted = await memory.decideProposal(
        partner.id,
        fixture.caseId,
        proposal.id,
        {
          decisionToken: token,
          decision: "accept",
          idempotencyKey: `109-${index}-accept`,
        } as never,
      );
      const linked = await connection.pool.query<{ id: string }>(
        "SELECT id FROM shared_memory_items WHERE fixture_namespace=$1 AND proposal_id=$2",
        [namespace, proposal.id],
      );
      let item = accepted.memory.shared.items.find(
        (i) => i.id === linked.rows[0]?.id,
      );
      if (!item) throw new Error("No active item");
      if (index < 2) {
        const correction = await memory.correctItem(
          partner.id,
          fixture.caseId,
          item.id,
          {
            expectedItemVersion: item.version,
            exactText: "Fictional pending correction",
            idempotencyKey: `109-${index}-correction`,
          },
        );
        const pending = correction.memory.shared.items.find(
          (i) => i.id === item!.id,
        );
        const current = (await memory.getMemory(source.id, fixture.caseId))
          .private.proposal;
        if (!pending || !current) throw new Error("No correction");
        item = pending;
        await memory.decideProposal(source.id, fixture.caseId, proposal.id, {
          expectedProposalVersion: current.version,
          decision: "source_reject",
          idempotencyKey: `109-${index}-reject`,
        });
      }
      const itemId = item.id;
      const snapshot = () =>
        connection.pool.query(
          "SELECT i.current_status, i.current_version, (SELECT count(*)::int FROM shared_memory_item_versions v WHERE v.fixture_namespace=$1 AND v.item_id=i.id) versions, (SELECT count(*)::int FROM operation_receipts r WHERE r.fixture_namespace=$1 AND r.target_id=i.id) receipts, (SELECT count(*)::int FROM room_domain_events e WHERE e.fixture_namespace=$1 AND e.case_id=$3) events FROM shared_memory_items i WHERE i.fixture_namespace=$1 AND i.id=$2",
          [namespace, itemId, fixture.caseId],
        );
      const invoke = (
        actor: string,
        key: string,
        version: number,
        expectedActor = actor,
      ) => {
        dependencies.principal.mockResolvedValue({ id: actor });
        return withdrawRoute(
          new NextRequest("http://127.0.0.1/api/fictional", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": key,
              "X-Emorapy-Expected-Principal": expectedActor,
            },
            body: JSON.stringify({ expectedItemVersion: version }),
          }),
          { params: Promise.resolve({ caseId: fixture.caseId, itemId }) },
        );
      };
      const before = await snapshot();
      const expiry = new Date(item.effect.expiresAt).getTime();
      const actor = index % 2 === 0 ? source : partner;
      clock = new Date(expiry + (index === 1 ? 1 : index === 3 ? -1 : 0));
      if (index === 0) {
        const mismatch = await invoke(
          source.id,
          "109-mismatch",
          item.version,
          partner.id,
        );
        expect(mismatch.status).toBe(401);
        const outsider = await invoke(
          "00000000-0000-4000-8000-000000000999",
          "109-outsider",
          item.version,
        );
        expect(outsider.status).toBe(404);
        const stale = await invoke(
          source.id,
          "109-stale-version",
          item.version + 1,
        );
        expect(stale.status).toBe(409);
        expect((await stale.json()).error.code).toBe("stale_version");
        expect((await snapshot()).rows).toEqual(before.rows);
      }
      if (index === 3) {
        const firstResponse = await invoke(
          actor.id,
          "109-before-expiry",
          item.version,
        );
        expect(firstResponse.status).toBe(200);
        const firstPayload = await firstResponse.json();
        expect(firstPayload.receipt.idempotencyStatus).toBe("created");
        const after = await snapshot();
        expect(after.rows[0]?.current_status).toBe("withdrawn");
        clock = new Date(expiry + 1);
        const replay = await invoke(
          actor.id,
          "109-before-expiry",
          item.version,
        );
        expect(replay.status).toBe(200);
        const replayPayload = await replay.json();
        expect(replayPayload.receipt).toMatchObject({
          idempotencyStatus: "replayed",
          operationId: firstPayload.receipt.operationId,
        });
        expect((await snapshot()).rows).toEqual(after.rows);
        const changedReplay = await invoke(
          actor.id,
          "109-before-expiry",
          item.version + 1,
        );
        expect(changedReplay.status).toBe(409);
        expect((await changedReplay.json()).error.code).toBe(
          "duplicate_mismatch",
        );
        expect((await snapshot()).rows).toEqual(after.rows);
      } else {
        const response = await invoke(
          actor.id,
          `109-expired-${index}`,
          item.version,
        );
        const payload = await response.json();
        console.info("fictional route expiry", {
          index,
          status: response.status,
          code: payload.error?.code,
        });
        expect.soft(response.status, `expiry-${index}`).toBe(410);
        expect.soft(payload.error?.code, `expiry-${index}`).toBe("expired");
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect((await snapshot()).rows).toEqual(before.rows);
        expect(
          (
            await compileSharedMemoryForCaseUsing(
              connection.database,
              namespace,
              accepted.memory.shared.relationshipId,
              fixture.caseId,
              clock,
            )
          ).some((entry) => entry.itemId === itemId),
        ).toBe(false);
      }
    }
  }, 120000);
});
