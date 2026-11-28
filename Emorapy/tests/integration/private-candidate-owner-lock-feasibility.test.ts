import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "@/server/config/database-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import { createLivingMemoryService } from "@/server/domain/living-memory/living-memory-service";
import { createPersonalContextService } from "@/server/domain/personal-context/personal-context-service";
import { compilePrivatePersonalContextUsing } from "@/server/domain/personal-context/private-personal-context-compiler";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import { compilePrivatePersonalProjectionUsing } from "@/server/domain/private/private-personal-projection-compiler";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";

import {
  bindFictionalDatabaseScope,
  CURRENT_TEST_MIGRATION_COUNT,
  CURRENT_TEST_NAMESPACE_TABLE_COUNT,
} from "./support/fictional-database-scope";

bindFictionalDatabaseScope("active063-learning110");

const baseNamespace = process.env.DEMO_FIXTURE_NAMESPACE ?? "";
const now = new Date("2026-07-20T23:00:00.000Z");
const environment = parseTestDatabaseEnvironment(process.env);
let first: DatabaseConnection;
let second: DatabaseConnection;

describe.skip("[ACTIVE-118] candidate plus personal-context fixture needs compiler diagnosis", () => {
  beforeAll(async () => {
    const endpoint = new URL(environment.DATABASE_URL);
    if (
      process.env.APP_ENV !== "test" ||
      process.env.MODEL_PROVIDER !== "fake" ||
      !/^active063-learning110-[a-z0-9-]+$/.test(baseNamespace) ||
      process.env.ACTIVE063_TEST_NAMESPACE !== baseNamespace ||
      endpoint.hostname !== "127.0.0.1" ||
      endpoint.pathname !== "/emorapy_test" ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error("Unexpected fictional target");
    }
    await attestTestDatabaseTarget(environment.DATABASE_URL);
    first = createDatabaseConnection(environment);
    second = createDatabaseConnection(environment);
    first.pool.options.max = 1;
    const identity = await first.pool.query<{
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
    const journal = await first.pool.query<{
      hash: string;
      created_at: string;
    }>("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id");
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
      entries.length !== CURRENT_TEST_MIGRATION_COUNT ||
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
    const tables = await first.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='fixture_namespace'",
    );
    if (tables.rows.length !== CURRENT_TEST_NAMESPACE_TABLE_COUNT)
      throw new Error("Unexpected namespace table count");
    for (const table of tables.rows) {
      const name = table.table_name.replaceAll('"', '""');
      for (const suffix of ["blocking", "savepoint"]) {
        const result = await first.pool.query(
          `SELECT EXISTS (SELECT 1 FROM public."${name}" WHERE fixture_namespace=$1) AS present`,
          [`${baseNamespace}-${suffix}`],
        );
        if (result.rows[0]?.present) throw new Error("Namespace already used");
      }
    }
  }, 30000);
  afterAll(async () => {
    await first?.close();
    await second?.close();
  });
  it.each(["blocking", "savepoint"] as const)(
    "observes candidate and personal-context owner contention: %s",
    async (scenario) => {
      const namespace = `${baseNamespace}-${scenario}`;
      const [owner] = await seedFictionalPrincipals(first.database, namespace);
      if (!owner) throw new Error("Missing fictional owner");
      const barrier = () => {
        let release = () => {};
        const promise = new Promise<void>((resolve) => {
          release = resolve;
        });
        return { promise, release };
      };
      const entered = barrier();
      const releaseFake = barrier();
      let calls = 0;
      const fake = createFakeModelAdapter({ fixture: "success" });
      const companion = createPrivateConversationService({
        database: first.database,
        fixtureNamespace: namespace,
        privateLifecycleEnabled: true,
        cursorSecret: "active118-owner-lock-fictional-only-cursor",
        now: () => now,
        privateLivingMemoryConsumerMode: "projection_candidate",
        modelInputVNextExecutionAdmission:
          createModelInputVNextExecutionAdmission("shadow"),
        privateContinuityDecisionWriterEnabled: true,
        modelAdapterFactory: () => ({
          async invoke(request, signal, options) {
            calls++;
            entered.release();
            await releaseFake.promise;
            return fake.invoke(request, signal, options);
          },
        }),
      });
      const thread = await companion.getOrCreateDailyThread(owner.id);
      const text = "Fictional source for the candidate projection.";
      const source = await companion.appendHumanMessage(owner.id, thread.id, {
        text,
        clientMessageId: `active118-${scenario}-source`,
        expectedThreadVersion: thread.version,
      });
      const living = createLivingMemoryService({
        database: first.database,
        fixtureNamespace: namespace,
        enabled: true,
        now: () => now,
      });
      await living.authority.decide(owner.id, {
        decision: "grant",
        contractVersion: "living_memory_service_consent.v1",
        idempotencyKey: `active118-${scenario}-grant`,
      });
      await living.items.create(owner.id, {
        target: {
          scope: "owner_private",
          ownerUserId: owner.id,
          subjectUserId: owner.id,
          relationshipId: null,
        },
        state: "active",
        versionOrigin: { kind: "owner_direct", privateModelRunId: null },
        atom: {
          statement: "A fictional preference.",
          supportImplication: "Offer one option.",
          memoryClass: "support_preference",
          sensitivity: "moderate",
          assertionAuthority: "owner_self_statement",
          timeHorizon: "semantic",
          confidencePermille: 1000,
          sourceDiversity: 1,
          purposes: ["private_support", "personal_model_maintenance"],
          consumers: ["private_support_compiler", "personal_model_compiler"],
          providerExposure: "eligible",
          reviewAt: null,
          expiresAt: null,
        },
        dependencies: [
          {
            sourceKind: "private_message",
            sourceId: source.messageId,
            sourceVersion: 1,
            sourceContentHash: createHash("sha256")
              .update(text, "utf8")
              .digest("hex"),
            sourceOwnerUserId: owner.id,
            relationshipId: null,
            role: "primary_source",
          },
        ],
        idempotencyKey: `active118-${scenario}-living`,
      });
      const personal = createPersonalContextService({
        database: first.database,
        fixtureNamespace: namespace,
        now: () => now,
      });
      await personal.create(owner.id, {
        kind: "response_length",
        value: "concise",
        idempotencyKey: `active118-${scenario}-personal`,
      });
      expect(
        (
          await compilePrivatePersonalContextUsing(
            first.database,
            namespace,
            owner.id,
          )
        ).dependencies.length,
      ).toBeGreaterThan(0);
      await living.projections.rebuild(
        owner.id,
        { kind: "personal_model", ownerUserId: owner.id, relationshipId: null },
        `active118-${scenario}-rebuild`,
      );
      const projection = await compilePrivatePersonalProjectionUsing(
        first.database,
        {
          fixtureNamespace: namespace,
          ownerUserId: owner.id,
          transcriptCharacters: 40,
          currentTime: now,
        },
      );
      expect(projection.kind).toBe("compiled");
      if (projection.kind !== "compiled")
        throw new Error("No candidate projection");
      expect(projection.compilation.entries.length).toBeGreaterThan(0);
      const workerPid = (
        await first.pool.query<{ pid: number }>(
          "select pg_backend_pid() as pid",
        )
      ).rows[0]?.pid;
      const blocker = await second.pool.connect();
      let blockerOpen = false;
      let work: ReturnType<typeof companion.runPrivateConversation> | undefined;
      try {
        work = companion.runPrivateConversation(
          owner.id,
          thread.id,
          source.messageId,
        );
        const entry = await Promise.race([
          entered.promise.then(() => ({ kind: "entered" as const })),
          work.then(
            (result) => ({
              kind: "returned" as const,
              status: result.latestRun?.status ?? null,
              failureKind: result.latestRun?.failureKind ?? null,
            }),
            (error: unknown) => ({
              kind: "rejected" as const,
              name: error instanceof Error ? error.name : "non_error",
              code:
                typeof error === "object" && error !== null && "code" in error
                  ? String(error.code)
                  : null,
            }),
          ),
          new Promise<{ kind: "timeout" }>((resolve) =>
            setTimeout(() => resolve({ kind: "timeout" }), 5000),
          ),
        ]);
        expect(entry).toEqual({ kind: "entered" });
        expect(calls).toBe(1);
        await blocker.query("begin");
        blockerOpen = true;
        const blockerPid = (
          await blocker.query<{ pid: number }>("select pg_backend_pid() as pid")
        ).rows[0]?.pid;
        expect(
          (
            await blocker.query(
              "select id from users where fixture_namespace=$1 and id=$2 for update",
              [namespace, owner.id],
            )
          ).rowCount,
        ).toBe(1);
        if (!workerPid || !blockerPid) throw new Error("Missing PIDs");
        if (scenario === "blocking") {
          releaseFake.release();
          let blocked = false;
          for (let i = 0; i < 300; i++) {
            const check = await second.pool.query<{ blocked: boolean }>(
              "select $2 = any(pg_blocking_pids($1)) as blocked",
              [workerPid, blockerPid],
            );
            if (check.rows[0]?.blocked) {
              blocked = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(blocked).toBe(true);
          await expect(
            second.pool.query(
              "select id from private_threads where fixture_namespace=$1 and id=$2 for share nowait",
              [namespace, thread.id],
            ),
          ).rejects.toMatchObject({ code: "55P03" });
        } else {
          const tx = await first.pool.connect();
          try {
            await tx.query("begin");
            await tx.query("set local lock_timeout = '1000ms'");
            await tx.query(
              "select id from private_threads where fixture_namespace=$1 and id=$2 for update",
              [namespace, thread.id],
            );
            await tx.query("savepoint owner_probe");
            await expect(
              tx.query(
                "select id from users where fixture_namespace=$1 and id=$2 for share nowait",
                [namespace, owner.id],
              ),
            ).rejects.toMatchObject({ code: "55P03" });
            await tx.query("rollback to savepoint owner_probe");
            const run = await tx.query<{ id: string }>(
              "update private_model_runs set status='withheld', failure_kind='authority_changed', completed_at=$1 where fixture_namespace=$2 and owner_user_id=$3 and source_message_id=$4 and failure_kind='pending_execution' returning id",
              [now, namespace, owner.id, source.messageId],
            );
            expect(run.rowCount).toBe(1);
            const inserted = await tx.query(
              "insert into private_model_message_dependencies (run_id,message_id,message_version,ordinal,content_hash,fixture_namespace) values ($1,$2,1,0,$3,$4) returning run_id",
              [
                run.rows[0]?.id,
                source.messageId,
                createHash("sha256").update(text, "utf8").digest("hex"),
                namespace,
              ],
            );
            expect(inserted.rowCount).toBe(1);
            await tx.query("rollback");
          } finally {
            tx.release();
          }
        }
        await blocker.query("commit");
        blockerOpen = false;
        releaseFake.release();
        const result = await work;
        expect(result.latestRun?.status).toBe("validated");
        expect(result.messages.some((m) => m.authorType === "private_ai")).toBe(
          true,
        );
      } finally {
        if (blockerOpen) await blocker.query("rollback");
        blocker.release();
        releaseFake.release();
        if (work) await work.catch(() => undefined);
      }
    },
    60000,
  );
});
