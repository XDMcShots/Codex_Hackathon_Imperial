import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import { seedFictionalPrincipals } from "@/server/data/fixtures/fictional-principals";
import {
  privateContinuityEligibilityDecisions,
  privateMessages,
  privateModelRuns,
  privateThreads,
} from "@/server/data/schema";
import { readPrivateContinuityDecisionUsing } from "@/server/domain/private/private-continuity-decision-read-model";
import { createPrivateConversationService } from "@/server/domain/private/private-conversation-service";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

describe("Private continuity decision ledger kernel", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function harness(
    label: string,
    options: Readonly<{
      writerEnabled?: boolean;
      policyAvailable?: boolean;
      createId?: () => string;
      captureRequest?: (request: unknown) => void;
    }> = {},
  ) {
    const fixtureNamespace = `ctx003a2b1-${label}-${randomUUID()}`;
    const [owner, other] = await seedFictionalPrincipals(
      connection.database,
      fixtureNamespace,
    );
    if (!owner || !other) throw new Error("Expected fictional principals.");
    const delegate = createFakeModelAdapter({ fixture: "success" });
    return {
      fixtureNamespace,
      owner,
      other,
      service: createPrivateConversationService({
        database: connection.database,
        fixtureNamespace,
        privateContinuityDecisionWriterEnabled: options.writerEnabled ?? false,
        privateContinuityDecisionPolicyAvailable:
          options.policyAvailable ?? true,
        ...(options.createId ? { createId: options.createId } : {}),
        ...(options.captureRequest
          ? {
              modelAdapterFactory: () => ({
                invoke: async (request, signal, invocationOptions) => {
                  options.captureRequest?.(request);
                  return delegate.invoke(request, signal, invocationOptions);
                },
              }),
            }
          : {}),
      }),
    };
  }

  it("[EMO-CTX-PRI-010][EMO-CTX-PRI-014] treats flag-off compatible-writer absence as unresolved", async () => {
    const { fixtureNamespace, owner, service } = await harness("flag-off");
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: "Keep this compatible writer fail closed.",
      clientMessageId: "ctx-b1-flag-off-message",
      expectedThreadVersion: thread.version,
    });

    expect(
      await connection.database
        .select({ value: count() })
        .from(privateContinuityEligibilityDecisions)
        .where(
          eq(
            privateContinuityEligibilityDecisions.sourceMessageId,
            human.messageId,
          ),
        ),
    ).toEqual([{ value: 0 }]);
    expect(
      await readPrivateContinuityDecisionUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: thread.id,
        sourceMessageId: human.messageId,
      }),
    ).toEqual({
      state: "unresolved",
      reason: "decision_absent_compatible_writer",
    });
  });

  it("[EMO-CTX-PRI-010][EMO-CTX-PRI-014] distinguishes exact legacy-writer absence without backfill", async () => {
    const { fixtureNamespace, owner, service } = await harness("old-writer");
    const thread = await service.getOrCreateDailyThread(owner.id);
    const sourceMessageId = randomUUID();
    const client = await connection.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `
          INSERT INTO private_messages (
            id, thread_id, owner_user_id, author_type, content,
            client_message_id, model_run_id, status, thread_sequence,
            created_at, version, fixture_namespace
          ) VALUES ($1, $2, $3, 'human', $4, $5, NULL, 'committed', $6, now(), 1, $7)
        `,
        [
          sourceMessageId,
          thread.id,
          owner.id,
          "Legacy compatible writer message.",
          "ctx-b1-old-writer-message",
          thread.version,
          fixtureNamespace,
        ],
      );
      await client.query(
        `UPDATE private_threads SET version = version + 1, updated_at = now() WHERE id = $1`,
        [thread.id],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    expect(
      await readPrivateContinuityDecisionUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: thread.id,
        sourceMessageId,
      }),
    ).toEqual({
      state: "unresolved",
      reason: "decision_absent_legacy_source",
    });
  });

  it("[EMO-CTX-PRI-006..009][EMO-CTX-PRI-011] atomically persists, replays, verifies, and narrows one decision", async () => {
    const { fixtureNamespace, owner, service } = await harness("resolved", {
      writerEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const input = {
      text: "Bind this exact trigger without storing its content in the ledger.",
      clientMessageId: "ctx-b1-resolved-message",
      expectedThreadVersion: thread.version,
    } as const;
    const human = await service.appendHumanMessage(owner.id, thread.id, input);
    const replay = await service.appendHumanMessage(owner.id, thread.id, input);
    const [decision] = await connection.database
      .select()
      .from(privateContinuityEligibilityDecisions)
      .where(
        eq(
          privateContinuityEligibilityDecisions.sourceMessageId,
          human.messageId,
        ),
      );
    const [run] = await connection.database
      .select()
      .from(privateModelRuns)
      .where(eq(privateModelRuns.sourceMessageId, human.messageId));

    expect(replay).toMatchObject({
      messageId: human.messageId,
      idempotencyStatus: "replayed",
    });
    expect(decision).toMatchObject({
      sourceMessageId: human.messageId,
      initialOperationId: run?.id,
      sourceFutureModelUseState: "eligible",
      sourceFutureModelUseVersion: 1,
      resolutionState: "resolved",
      eligibilityCeiling: "exact_only",
      policyVersion: "private_continuity_exact_only.v1",
      decisionReason: "conservative_exact_only",
    });
    expect(JSON.stringify(decision)).not.toContain(input.text);
    expect(
      await readPrivateContinuityDecisionUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: thread.id,
        sourceMessageId: human.messageId,
      }),
    ).toEqual({
      state: "resolved_exact_only",
      policyVersion: "private_continuity_exact_only.v1",
    });

    await connection.database
      .update(privateThreads)
      .set({
        status: "archived",
        version: human.thread.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(privateThreads.id, thread.id));
    expect(
      await readPrivateContinuityDecisionUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: thread.id,
        sourceMessageId: human.messageId,
      }),
    ).toEqual({ state: "unresolved", reason: "current_authority_reduced" });
  });

  it("[EMO-CTX-PRI-007] persists an explicit unresolved policy result", async () => {
    const { owner, service } = await harness("policy-unavailable", {
      writerEnabled: true,
      policyAvailable: false,
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: "Remain unresolved when the policy is unavailable.",
      clientMessageId: "ctx-b1-policy-unavailable",
      expectedThreadVersion: thread.version,
    });
    const [decision] = await connection.database
      .select()
      .from(privateContinuityEligibilityDecisions)
      .where(
        eq(
          privateContinuityEligibilityDecisions.sourceMessageId,
          human.messageId,
        ),
      );

    expect(decision).toMatchObject({
      resolutionState: "unresolved",
      eligibilityCeiling: null,
      policyVersion: null,
      decisionReason: "policy_unavailable",
    });
  });

  it("[EMO-CTX-PRI-011] serializes competing triggers to one committed decision", async () => {
    const { owner, fixtureNamespace, service } = await harness("concurrent", {
      writerEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const outcomes = await Promise.allSettled([
      service.appendHumanMessage(owner.id, thread.id, {
        text: "Concurrent continuity trigger A.",
        clientMessageId: "ctx-b1-concurrent-message-a",
        expectedThreadVersion: thread.version,
      }),
      service.appendHumanMessage(owner.id, thread.id, {
        text: "Concurrent continuity trigger B.",
        clientMessageId: "ctx-b1-concurrent-message-b",
        expectedThreadVersion: thread.version,
      }),
    ]);

    expect(
      outcomes.filter((outcome) => outcome.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      outcomes.filter((outcome) => outcome.status === "rejected"),
    ).toHaveLength(1);
    expect(
      await connection.database
        .select({ value: count() })
        .from(privateContinuityEligibilityDecisions)
        .where(
          eq(
            privateContinuityEligibilityDecisions.fixtureNamespace,
            fixtureNamespace,
          ),
        ),
    ).toEqual([{ value: 1 }]);
  });

  it("[EMO-CTX-PRI-008][EMO-CTX-PRI-011] detects mutable pending-operation authority drift", async () => {
    const { fixtureNamespace, owner, service } = await harness("run-drift", {
      writerEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: "Detect task authority drift before execution.",
      clientMessageId: "ctx-b1-run-drift-message",
      expectedThreadVersion: thread.version,
    });
    await connection.database
      .update(privateModelRuns)
      .set({ taskVersion: "2.0.0" })
      .where(eq(privateModelRuns.sourceMessageId, human.messageId));

    expect(
      await readPrivateContinuityDecisionUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: owner.id,
        threadId: thread.id,
        sourceMessageId: human.messageId,
      }),
    ).toEqual({ state: "unresolved", reason: "operation_binding_mismatch" });
  });

  it("[EMO-CTX-PRI-006][EMO-CTX-PRI-011] rolls the trigger back when its initial operation cannot commit", async () => {
    const first = await harness("rollback-seed", { writerEnabled: true });
    const firstThread = await first.service.getOrCreateDailyThread(
      first.owner.id,
    );
    const firstHuman = await first.service.appendHumanMessage(
      first.owner.id,
      firstThread.id,
      {
        text: "Create one operation identity for the rollback test.",
        clientMessageId: "ctx-b1-rollback-seed",
        expectedThreadVersion: firstThread.version,
      },
    );
    const [existingRun] = await connection.database
      .select({ id: privateModelRuns.id })
      .from(privateModelRuns)
      .where(eq(privateModelRuns.sourceMessageId, firstHuman.messageId));
    if (!existingRun) throw new Error("Expected seed operation.");

    const second = await harness("rollback-target", {
      writerEnabled: true,
    });
    const secondThread = await second.service.getOrCreateDailyThread(
      second.owner.id,
    );
    const candidateMessageId = randomUUID();
    const ids = [candidateMessageId, existingRun.id];
    const failingService = createPrivateConversationService({
      database: connection.database,
      fixtureNamespace: second.fixtureNamespace,
      privateContinuityDecisionWriterEnabled: true,
      createId: () => ids.shift() ?? randomUUID(),
    });

    await expect(
      failingService.appendHumanMessage(second.owner.id, secondThread.id, {
        text: "This trigger must not survive a failed operation insert.",
        clientMessageId: "ctx-b1-rollback-target",
        expectedThreadVersion: secondThread.version,
      }),
    ).rejects.toBeTruthy();
    expect(
      await connection.database
        .select({ value: count() })
        .from(privateMessages)
        .where(eq(privateMessages.id, candidateMessageId)),
    ).toEqual([{ value: 0 }]);
    expect(
      await connection.database
        .select({ value: count() })
        .from(privateContinuityEligibilityDecisions)
        .where(
          eq(
            privateContinuityEligibilityDecisions.sourceMessageId,
            candidateMessageId,
          ),
        ),
    ).toEqual([{ value: 0 }]);
    expect(
      (await failingService.getThread(second.owner.id, secondThread.id))
        .version,
    ).toBe(secondThread.version);
  });

  it("[EMO-CTX-PRI-012][EMO-CTX-PRI-013] isolates owners and leaves the provider request unchanged", async () => {
    const captureRequest = vi.fn();
    const { fixtureNamespace, owner, other, service } = await harness(
      "neutrality",
      { writerEnabled: true, captureRequest },
    );
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: "Keep the ledger out of the provider projection.",
      clientMessageId: "ctx-b1-provider-neutrality",
      expectedThreadVersion: thread.version,
    });
    await service.runPrivateConversation(owner.id, thread.id, human.messageId);

    expect(captureRequest).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(captureRequest.mock.calls[0]?.[0])).not.toMatch(
      /continuityDecision|eligibilityCeiling|operationBinding|decisionDigest/,
    );
    expect(
      await readPrivateContinuityDecisionUsing(connection.database, {
        fixtureNamespace,
        ownerUserId: other.id,
        threadId: thread.id,
        sourceMessageId: human.messageId,
      }),
    ).toEqual({ state: "unresolved", reason: "source_binding_mismatch" });
  });

  it("[EMO-CTX-PRI-011][EMO-CTX-PRI-014] rejects mutation and a second trigger binding", async () => {
    const { owner, service } = await harness("immutable", {
      writerEnabled: true,
    });
    const thread = await service.getOrCreateDailyThread(owner.id);
    const human = await service.appendHumanMessage(owner.id, thread.id, {
      text: "Keep this decision immutable.",
      clientMessageId: "ctx-b1-immutable-message",
      expectedThreadVersion: thread.version,
    });
    const [decision] = await connection.database
      .select()
      .from(privateContinuityEligibilityDecisions)
      .where(
        eq(
          privateContinuityEligibilityDecisions.sourceMessageId,
          human.messageId,
        ),
      );
    if (!decision) throw new Error("Expected decision.");

    await expect(
      connection.database
        .update(privateContinuityEligibilityDecisions)
        .set({ decisionDigest: "0".repeat(64) })
        .where(
          eq(
            privateContinuityEligibilityDecisions.sourceMessageId,
            human.messageId,
          ),
        ),
    ).rejects.toMatchObject({ cause: { code: "P0001" } });
    await expect(
      connection.database
        .insert(privateContinuityEligibilityDecisions)
        .values(decision),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
    await expect(
      connection.database
        .delete(privateContinuityEligibilityDecisions)
        .where(
          eq(
            privateContinuityEligibilityDecisions.sourceMessageId,
            human.messageId,
          ),
        ),
    ).rejects.toMatchObject({ cause: { code: "P0001" } });
    expect(
      await connection.database
        .select({ value: count() })
        .from(privateContinuityEligibilityDecisions)
        .where(
          and(
            eq(
              privateContinuityEligibilityDecisions.fixtureNamespace,
              decision.fixtureNamespace,
            ),
            eq(
              privateContinuityEligibilityDecisions.triggerOrdinal,
              decision.triggerOrdinal,
            ),
          ),
        ),
    ).toEqual([{ value: 1 }]);
  });
});
