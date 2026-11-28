import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createDeterministicProviderFilesFakeTransport } from "@/server/ai/provider-control/deterministic-provider-files-fake-transport";
import {
  frozenProviderFilesLifecycleProfile,
  providerFilesEndpointClasses,
  providerFilesLifecycleProfileDigest,
  type ProviderFilesEndpointClass,
} from "@/server/ai/provider-control/provider-files-lifecycle-profile";
import { parseDemoSessionEnvironment } from "@/server/config/demo-session-environment";
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/server/data/database";
import {
  providerExposureAttempts,
  providerFileInventoryReceipts,
  providerFileLifecycleEvents,
  providerFileOperationBindings,
  providerFileResources,
} from "@/server/data/schema";
import { createProviderFileLifecycleService } from "@/server/runtime/provider-file-lifecycle-service";
import {
  createProviderOperationService,
  type ProviderOperationGraphRegistration,
} from "@/server/runtime/provider-operation-service";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const purposeByEndpoint: Record<ProviderFilesEndpointClass, string> = {
  files_create: "file_upload",
  files_retrieve: "file_retrieve",
  files_content: "file_content_ingestion",
  files_list: "file_inventory",
  files_delete: "file_delete",
};

describe("provider Files lifecycle control", () => {
  let connection: DatabaseConnection;
  const environment = parseDemoSessionEnvironment(process.env);
  const runNamespace = `${environment.DEMO_FIXTURE_NAMESPACE}-provider-files-${randomUUID()}`;

  beforeAll(async () => {
    connection = createDatabaseConnection(environment);
    await migrate(connection.database, { migrationsFolder });
  });

  afterAll(async () => {
    await connection.close();
  });

  async function registeredLifecycle(label: string) {
    const namespace = `${runNamespace}-${label}-${randomUUID()}`;
    const operation = createProviderOperationService({
      database: connection.database,
      fixtureNamespace: namespace,
    });
    const lifecycle = createProviderFileLifecycleService({
      database: connection.database,
      fixtureNamespace: namespace,
    });
    const graphId = randomUUID();
    const gates = new Map<ProviderFilesEndpointClass, { gateId: string }>();
    for (const endpointClass of providerFilesEndpointClasses) {
      const gate = {
        gateId: randomUUID(),
        credentialProfileKey:
          frozenProviderFilesLifecycleProfile.credentialProfileKey,
        projectKeyDigest: frozenProviderFilesLifecycleProfile.projectKeyDigest,
        endpointClass,
        state: "available" as const,
        revision: 1,
        notBefore: null,
        reasonCode: "fictional_attested",
        decisionDigest: digest(`${label}:${endpointClass}:availability`),
      };
      await operation.registerAvailabilityGate(gate);
      gates.set(endpointClass, gate);
    }
    const nodes = providerFilesEndpointClasses.map((endpointClass) => ({
      nodeId: randomUUID(),
      logicalNodeKey: endpointClass,
      endpointClass,
      purpose: purposeByEndpoint[endpointClass] as
        | "file_upload"
        | "file_retrieve"
        | "file_content_ingestion"
        | "file_inventory"
        | "file_delete",
      projectionHash: digest(`${label}:${endpointClass}:projection`),
      worstCaseInputTokens: 0,
      worstCaseOutputTokens: 0,
      worstCaseNanoUsd: 1,
      predecessorNodeId: null as string | null,
      allowedPredecessorOutcome: null as "validated" | null,
      branchGroupKey: null,
    }));
    for (let index = 1; index < nodes.length; index += 1) {
      nodes[index]!.predecessorNodeId = nodes[index - 1]!.nodeId;
      nodes[index]!.allowedPredecessorOutcome = "validated";
    }
    const graph: ProviderOperationGraphRegistration = {
      graphId,
      operationId: randomUUID(),
      taskId: "AI-PRI-CONVERSE-001",
      inputProfileId: "private_conversation_v3",
      scopeKeyDigest: digest(`${label}:scope`),
      authorization: {
        state: "authorized",
        revision: 1,
        decisionDigest: digest(`${label}:authorization`),
      },
      budget: {
        reservationId: randomUUID(),
        revision: 1,
        reservedInputTokens: 0,
        reservedOutputTokens: 0,
        reservedNanoUsd: nodes.length,
      },
      nodes,
      branches: [],
      availabilityBindings: nodes.map((node) => ({
        nodeId: node.nodeId,
        gateId: gates.get(node.endpointClass)!.gateId,
        observedRevision: 1,
      })),
      fileBindings: nodes.map((node) => ({
        nodeId: node.nodeId,
        lifecycleProfileDigest: providerFilesLifecycleProfileDigest,
      })),
    };
    await operation.registerGraph(graph);
    return { namespace, operation, lifecycle, graph };
  }

  async function dispatchAndValidate(
    registered: Awaited<ReturnType<typeof registeredLifecycle>>,
    endpointClass: ProviderFilesEndpointClass,
    expectedBudgetRevision: number,
  ) {
    const node = registered.graph.nodes.find(
      (candidate) => candidate.endpointClass === endpointClass,
    )!;
    const begun = await registered.operation.beginDispatch({
      graphId: registered.graph.graphId,
      nodeId: node.nodeId,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision,
      expectedAvailabilityRevision: 1,
      expectedProviderFilesLifecycleProfileDigest:
        providerFilesLifecycleProfileDigest,
    });
    await registered.operation.recordProviderCompleted({
      attemptId: begun.receipt.attemptId,
      providerRequestId: `req_${endpointClass}_${expectedBudgetRevision}`,
      usage: { inputTokens: 0, outputTokens: 0, nanoUsd: 0 },
    });
    await registered.operation.recordValidation({
      attemptId: begun.receipt.attemptId,
      decision: "validated",
      outcomeCode: "validated",
    });
    return begun.receipt.attemptId;
  }

  it("[EMO-CTX-PROVIDER-084 through 086] closes a fictional create/content/delete/exhaustive-inventory lifecycle", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const registered = await registeredLifecycle("closed");
    const fake = createDeterministicProviderFilesFakeTransport();
    const content = '{"custom_id":"fictional-private-001"}\n';

    const createAttemptId = await dispatchAndValidate(
      registered,
      "files_create",
      1,
    );
    const metadata = await fake.transport.create({
      artifactKey: "private_wave_fixture",
      filename: "private.wave.jsonl",
      content,
      expiresAfterSeconds:
        frozenProviderFilesLifecycleProfile.inputExpiry.seconds,
    });
    const resource = await registered.lifecycle.recordCreatedInputFile({
      attemptId: createAttemptId,
      artifactKey: "private_wave_fixture",
      artifactDigest: digest(content),
      metadata,
    });

    const retrieveAttemptId = await dispatchAndValidate(
      registered,
      "files_retrieve",
      3,
    );
    expect(retrieveAttemptId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await fake.transport.retrieve(metadata.providerFileId)).toEqual(
      metadata,
    );

    const contentAttemptId = await dispatchAndValidate(
      registered,
      "files_content",
      5,
    );
    const retrievedContent = await fake.transport.content(
      metadata.providerFileId,
    );
    expect(retrievedContent).toBe(content);
    await expect(
      registered.lifecycle.recordContentIngested({
        attemptId: contentAttemptId,
        resourceId: resource.resourceId,
        contentDigest: digest("different-content"),
        contentBytes: Buffer.byteLength(retrievedContent!, "utf8"),
        lineCount: 1,
      }),
    ).rejects.toThrow("provider_file_content_evidence_not_admissible");
    await registered.lifecycle.recordContentIngested({
      attemptId: contentAttemptId,
      resourceId: resource.resourceId,
      contentDigest: digest(retrievedContent!),
      contentBytes: Buffer.byteLength(retrievedContent!, "utf8"),
      lineCount: 1,
    });

    const deleteAttemptId = await dispatchAndValidate(
      registered,
      "files_delete",
      7,
    );
    expect(await fake.transport.delete(metadata.providerFileId)).toEqual({
      providerFileId: metadata.providerFileId,
      deleted: true,
    });
    await registered.lifecycle.recordDeletionOutcome({
      attemptId: deleteAttemptId,
      resourceId: resource.resourceId,
    });

    const inventoryAttemptId = await dispatchAndValidate(
      registered,
      "files_list",
      9,
    );
    const inventory = await fake.transport.list({ after: null, limit: 1_000 });
    const receipt = await registered.lifecycle.reconcileFinalInventory({
      attemptId: inventoryAttemptId,
      observedProviderFileIds: inventory.data.map(
        (candidate) => candidate.providerFileId,
      ),
      pageCount: 1,
      paginationComplete: !inventory.hasMore,
    });
    expect(receipt).toMatchObject({
      decision: "reconciled_absent",
      expectedCount: 0,
      observedCount: 0,
      paginationState: "complete",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const [storedResource, events, inventories, attempts, bindings] =
      await Promise.all([
        connection.database
          .select()
          .from(providerFileResources)
          .where(
            eq(providerFileResources.fixtureNamespace, registered.namespace),
          ),
        connection.database
          .select()
          .from(providerFileLifecycleEvents)
          .where(
            eq(
              providerFileLifecycleEvents.fixtureNamespace,
              registered.namespace,
            ),
          ),
        connection.database
          .select()
          .from(providerFileInventoryReceipts)
          .where(
            eq(
              providerFileInventoryReceipts.fixtureNamespace,
              registered.namespace,
            ),
          ),
        connection.database
          .select()
          .from(providerExposureAttempts)
          .where(
            eq(providerExposureAttempts.fixtureNamespace, registered.namespace),
          ),
        connection.database
          .select()
          .from(providerFileOperationBindings)
          .where(
            eq(
              providerFileOperationBindings.fixtureNamespace,
              registered.namespace,
            ),
          ),
      ]);
    expect(storedResource).toHaveLength(1);
    expect(events.map((event) => event.eventType)).toEqual([
      "content_ingested",
      "deletion_confirmed",
    ]);
    expect(inventories).toHaveLength(1);
    expect(attempts).toHaveLength(5);
    expect(
      attempts.every(
        (attempt) =>
          attempt.providerFilesLifecycleProfileDigest ===
          providerFilesLifecycleProfileDigest,
      ),
    ).toBe(true);
    expect(bindings).toHaveLength(5);
    expect(
      JSON.stringify({ storedResource, events, inventories }),
    ).not.toContain("fictional-private-001");

    await expect(
      connection.database.execute(sql`
        insert into provider_file_resources (
          resource_id,
          graph_id,
          origin_attempt_id,
          provider_file_id,
          role,
          artifact_key,
          artifact_digest,
          filename,
          bytes,
          provider_created_at,
          provider_expires_at,
          lifecycle_profile_digest,
          fixture_namespace
        ) values (
          ${randomUUID()},
          ${registered.graph.graphId},
          ${createAttemptId},
          'file-prohibited-output',
          'output',
          'prohibited_output',
          ${digest("prohibited-output")},
          'prohibited.output.jsonl',
          12,
          ${new Date("2026-08-04T12:00:00.000Z")},
          ${new Date("2026-08-05T12:00:00.000Z")},
          ${providerFilesLifecycleProfileDigest},
          ${registered.namespace}
        )
      `),
    ).rejects.toThrow("Failed query");

    await expect(
      connection.database.execute(sql`
        update provider_file_resources
        set artifact_key = 'mutated'
        where resource_id = ${resource.resourceId}
      `),
    ).rejects.toThrow("Failed query");
    await expect(
      connection.database.execute(sql`
        delete from provider_file_inventory_receipts
        where attempt_id = ${inventoryAttemptId}
      `),
    ).rejects.toThrow("Failed query");
    const [resourceAfterMutation, receiptAfterDelete] = await Promise.all([
      connection.database
        .select()
        .from(providerFileResources)
        .where(eq(providerFileResources.resourceId, resource.resourceId)),
      connection.database
        .select()
        .from(providerFileInventoryReceipts)
        .where(eq(providerFileInventoryReceipts.attemptId, inventoryAttemptId)),
    ]);
    expect(resourceAfterMutation[0]?.artifactKey).toBe("private_wave_fixture");
    expect(receiptAfterDelete).toHaveLength(1);
  });

  it("[EMO-CTX-PROVIDER-087 through 088] requires the exact lifecycle profile and preserves unknown deletion", async () => {
    const registered = await registeredLifecycle("unknown");
    const createAttemptId = await dispatchAndValidate(
      registered,
      "files_create",
      1,
    );
    const fake = createDeterministicProviderFilesFakeTransport();
    const content = '{"custom_id":"fictional-private-unknown"}\n';
    const metadata = await fake.transport.create({
      artifactKey: "unknown_fixture",
      filename: "unknown.fixture.jsonl",
      content,
      expiresAfterSeconds: 172_800,
    });
    const resource = await registered.lifecycle.recordCreatedInputFile({
      attemptId: createAttemptId,
      artifactKey: "unknown_fixture",
      artifactDigest: digest(content),
      metadata,
    });
    const deleteNode = registered.graph.nodes.find(
      (node) => node.endpointClass === "files_delete",
    )!;
    await expect(
      registered.operation.beginDispatch({
        graphId: registered.graph.graphId,
        nodeId: deleteNode.nodeId,
        expectedAuthorizationRevision: 1,
        expectedBudgetRevision: 3,
        expectedAvailabilityRevision: 1,
        expectedProviderFilesLifecycleProfileDigest: digest("wrong-profile"),
      }),
    ).rejects.toThrow("file_lifecycle_profile_not_current");

    const retrieveAttemptId = await dispatchAndValidate(
      registered,
      "files_retrieve",
      3,
    );
    expect(retrieveAttemptId).toBeTruthy();
    const contentAttemptId = await dispatchAndValidate(
      registered,
      "files_content",
      5,
    );
    await registered.lifecycle.recordContentIngested({
      attemptId: contentAttemptId,
      resourceId: resource.resourceId,
      contentDigest: digest(content),
      contentBytes: Buffer.byteLength(content, "utf8"),
      lineCount: 1,
    });
    const begunDelete = await registered.operation.beginDispatch({
      graphId: registered.graph.graphId,
      nodeId: deleteNode.nodeId,
      expectedAuthorizationRevision: 1,
      expectedBudgetRevision: 7,
      expectedAvailabilityRevision: 1,
      expectedProviderFilesLifecycleProfileDigest:
        providerFilesLifecycleProfileDigest,
    });
    await registered.operation.recoverDispatchedAttempt({
      attemptId: begunDelete.receipt.attemptId,
      failureClass: "files_delete_delivery_unknown",
    });
    const deletion = await registered.lifecycle.recordDeletionOutcome({
      attemptId: begunDelete.receipt.attemptId,
      resourceId: resource.resourceId,
    });
    expect(deletion.eventType).toBe("deletion_unknown");
    await expect(
      registered.operation.beginDispatch({
        graphId: registered.graph.graphId,
        nodeId: deleteNode.nodeId,
        expectedAuthorizationRevision: 1,
        expectedBudgetRevision: 9,
        expectedAvailabilityRevision: 1,
        expectedProviderFilesLifecycleProfileDigest:
          providerFilesLifecycleProfileDigest,
      }),
    ).resolves.toMatchObject({
      disposition: "replayed",
      receipt: { providerOutcome: "delivery_unknown" },
    });
    const inventoryNode = registered.graph.nodes.find(
      (node) => node.endpointClass === "files_list",
    )!;
    await expect(
      registered.operation.beginDispatch({
        graphId: registered.graph.graphId,
        nodeId: inventoryNode.nodeId,
        expectedAuthorizationRevision: 1,
        expectedBudgetRevision: 9,
        expectedAvailabilityRevision: 1,
        expectedProviderFilesLifecycleProfileDigest:
          providerFilesLifecycleProfileDigest,
      }),
    ).rejects.toThrow("predecessor_outcome_mismatch");
  });
});
