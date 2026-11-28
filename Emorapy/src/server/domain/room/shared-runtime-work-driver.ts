import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { EmorapyDatabase } from "@/server/data/database";
import {
  sharedRuntimeOperations,
  sharedRuntimeRoomHeads,
} from "@/server/data/schema/shared-runtime";
import { relationships } from "@/server/data/schema/relationship";
import { aiInterventions } from "@/server/data/schema/shared-ai";
import {
  cancelInvalidatedSharedRuntimeOperation,
  cancelUnlinkedSharedRuntimeOperation,
  recoverCancelledSharedRuntimeOperation,
} from "@/server/domain/room/shared-runtime-execution-store";
import type {
  SharedRuntimeProductExecutor,
  SharedRuntimeProductExecutorResult,
} from "@/server/domain/room/shared-runtime-product-executor";
import {
  captureSharedConversationRuntimeRoomScopes,
  type SharedConversationRuntimeRoomScope,
} from "@/server/config/shared-conversation-runtime-environment";

const MAX_PAGE_SIZE = 8;
const DEFAULT_PAGE_SIZE = 8;
const PAGE_INPUT_SCHEMA = z
  .object({ cursor: z.uuid().nullable().optional() })
  .strict();

const WORK_STATES = [
  "queued",
  "preparing",
  "effect_pending",
  "reconciliation_required",
] as const;

type WorkState = (typeof WORK_STATES)[number];
type CaseLifecycleFailureKind = "safety_hold" | "case_closed";

export type SharedRuntimeWorkDriverRoomStatus =
  | "no_work"
  | "revision_mismatch"
  | "live_lease"
  | "invalid_input"
  | "not_found"
  | "revision_unavailable"
  | "unavailable"
  | "published"
  | "cancelled"
  | "recovered"
  | "replayed"
  | "not_completed";

export type SharedRuntimeWorkDriverPage = Readonly<{
  status: "ok" | "invalid_input" | "unavailable";
  nextCursor: string | null;
  roomStatuses: readonly SharedRuntimeWorkDriverRoomStatus[];
}>;

export type CreateSharedRuntimeWorkDriverOptions = Readonly<{
  database: EmorapyDatabase;
  fixtureNamespace: string;
  runtimeRevision?: string;
  policyRevision?: string;
  executor?: SharedRuntimeProductExecutor;
  pageSize?: number;
  roomScopes?: readonly SharedConversationRuntimeRoomScope[];
}>;

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isWorkState(value: unknown): value is WorkState {
  return (
    value === "queued" ||
    value === "preparing" ||
    value === "effect_pending" ||
    value === "reconciliation_required"
  );
}

function isCaseLifecycleFailureKind(
  value: string | null,
): value is CaseLifecycleFailureKind {
  return value === "safety_hold" || value === "case_closed";
}

function mapExecutorResult(
  result: SharedRuntimeProductExecutorResult,
): SharedRuntimeWorkDriverRoomStatus {
  if (result.status !== "host_result") return result.status;
  return result.result.status;
}

export type SharedRuntimeWorkDriver = Readonly<{
  runPage: (input?: unknown) => Promise<SharedRuntimeWorkDriverPage>;
  recoverCancelledPage: (
    input?: unknown,
  ) => Promise<SharedRuntimeWorkDriverPage>;
}>;

export function createSharedRuntimeWorkDriver(
  options: CreateSharedRuntimeWorkDriverOptions,
): SharedRuntimeWorkDriver {
  const database = options.database;
  const fixtureNamespace = options.fixtureNamespace;
  const runtimeRevision = options.runtimeRevision;
  const policyRevision = options.policyRevision;
  const executor = options.executor;
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const roomScopes =
    options.roomScopes === undefined
      ? undefined
      : captureSharedConversationRuntimeRoomScopes(options.roomScopes);
  const roomScopeByRoomId = new Map(
    (roomScopes ?? []).map((scope) => [scope.roomId, scope]),
  );
  const scopedRoomIds = roomScopes?.map((scope) => scope.roomId);
  const pageConfigurationValid =
    database !== null &&
    typeof database === "object" &&
    nonblank(fixtureNamespace) &&
    fixtureNamespace.length <= 128 &&
    Number.isSafeInteger(pageSize) &&
    pageSize > 0 &&
    pageSize <= MAX_PAGE_SIZE;
  const runConfigurationValid =
    pageConfigurationValid &&
    roomScopes !== null &&
    nonblank(runtimeRevision) &&
    nonblank(policyRevision) &&
    executor !== null &&
    typeof executor === "object" &&
    typeof executor.execute === "function";

  async function processRoom(
    roomId: string,
  ): Promise<SharedRuntimeWorkDriverRoomStatus> {
    if (!executor || !runtimeRevision || !policyRevision) {
      return "invalid_input";
    }
    const expectedRoomScope = roomScopeByRoomId.get(roomId);
    if (roomScopes !== undefined && expectedRoomScope === undefined) {
      return "no_work";
    }
    try {
      const [front] = await database
        .select({
          operationId: sharedRuntimeOperations.operationId,
          caseId: sharedRuntimeOperations.caseId,
          relationshipId: sharedRuntimeOperations.relationshipId,
          relationshipStatus: relationships.status,
          interventionStatus: aiInterventions.status,
          interventionFailureKind: aiInterventions.failureKind,
          state: sharedRuntimeOperations.state,
          runtimeRevision: sharedRuntimeOperations.runtimeRevision,
          policyRevision: sharedRuntimeOperations.policyRevision,
          leaseExpiresAt: sharedRuntimeOperations.leaseExpiresAt,
          leaseIsLive: sql<boolean>`coalesce(
            ${sharedRuntimeOperations.leaseExpiresAt} > clock_timestamp(),
            false
          )`,
        })
        .from(sharedRuntimeOperations)
        .leftJoin(
          aiInterventions,
          and(
            eq(aiInterventions.fixtureNamespace, fixtureNamespace),
            eq(aiInterventions.id, sharedRuntimeOperations.operationId),
          ),
        )
        .leftJoin(
          relationships,
          and(
            eq(relationships.fixtureNamespace, fixtureNamespace),
            eq(relationships.id, sharedRuntimeOperations.relationshipId),
          ),
        )
        .where(
          and(
            eq(sharedRuntimeOperations.fixtureNamespace, fixtureNamespace),
            eq(sharedRuntimeOperations.roomId, roomId),
            inArray(sharedRuntimeOperations.state, [...WORK_STATES]),
          ),
        )
        .orderBy(
          asc(sharedRuntimeOperations.triggerSeq),
          asc(sharedRuntimeOperations.operationId),
        )
        .limit(1);

      if (!front) return "no_work";
      if (
        expectedRoomScope !== undefined &&
        front.caseId !== expectedRoomScope.caseId
      ) {
        return "no_work";
      }
      if (!isWorkState(front.state)) return "unavailable";
      if (front.relationshipStatus === null) return "unavailable";
      if (front.interventionStatus === null) return "unavailable";
      if (
        front.runtimeRevision !== runtimeRevision ||
        front.policyRevision !== policyRevision
      ) {
        return "revision_mismatch";
      }
      if (front.interventionStatus === "withheld") {
        if (isCaseLifecycleFailureKind(front.interventionFailureKind)) {
          const cancellation = await cancelInvalidatedSharedRuntimeOperation(
            database,
            fixtureNamespace,
            front.operationId,
            front.interventionFailureKind,
          );
          return cancellation.status;
        }
      }

      if (front.relationshipStatus === "unlinked") {
        const cancellation = await cancelUnlinkedSharedRuntimeOperation(
          database,
          fixtureNamespace,
          front.operationId,
        );
        return cancellation.status;
      }

      if (front.state === "queued") {
        if (front.leaseExpiresAt !== null) return "unavailable";
      } else {
        if (front.leaseExpiresAt === null) return "unavailable";
        if (front.leaseIsLive) return "live_lease";
      }

      return mapExecutorResult(
        await executor.execute({ operationId: front.operationId }),
      );
    } catch {
      return "unavailable";
    }
  }

  async function recoverCancelledRoom(
    roomId: string,
  ): Promise<SharedRuntimeWorkDriverRoomStatus> {
    try {
      const candidateResult = await database.execute<
        Readonly<{ operation_id: string }>
      >(sql`
        select operation.operation_id::text as operation_id
        from shared_runtime_operations as operation
        where operation.fixture_namespace = ${fixtureNamespace}
          and operation.room_id = ${roomId}::uuid
          and operation.state = 'cancelled'
          and operation.fence is not null
          and operation.worker_id is not null
          and operation.lease_expires_at is not null
          and operation.lease_expires_at <= clock_timestamp()
          and operation.claimed_run_started_at is not null
          and operation.read_through_seq is not null
          and operation.membership_revision is not null
          and operation.eligibility_revision is not null
          and operation.execution_authority_digest is not null
          and exists (
            select 1
            from provider_operation_graphs as graph
            inner join provider_runtime_node_bindings as binding
              on binding.fixture_namespace = graph.fixture_namespace
              and binding.graph_id = graph.graph_id
            inner join provider_exposure_attempts as attempt
              on attempt.fixture_namespace = binding.fixture_namespace
              and attempt.graph_id = binding.graph_id
              and attempt.node_id = binding.node_id
            where graph.fixture_namespace = operation.fixture_namespace
              and graph.operation_id = operation.operation_id
              and attempt.provider_outcome = 'dispatched'
              and attempt.validation_outcome = 'pending'
              and attempt.publication_outcome = 'withheld'
          )
        order by operation.trigger_seq asc, operation.operation_id asc
        limit 1
      `);
      const operationId = candidateResult.rows[0]?.operation_id;
      if (operationId === undefined) return "no_work";
      if (!nonblank(operationId)) return "unavailable";
      const result = await recoverCancelledSharedRuntimeOperation(
        database,
        fixtureNamespace,
        operationId,
      );
      return result.status === "recovered" || result.status === "replayed"
        ? result.status
        : result.status === "not_ready"
          ? "live_lease"
          : result.status === "not_found"
            ? "not_found"
            : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  async function recoverCancelledPage(
    input?: unknown,
  ): Promise<SharedRuntimeWorkDriverPage> {
    if (!pageConfigurationValid) {
      return { status: "invalid_input", nextCursor: null, roomStatuses: [] };
    }

    return runRoomPage(input, recoverCancelledRoom, false);
  }

  async function runPage(
    input?: unknown,
  ): Promise<SharedRuntimeWorkDriverPage> {
    if (!runConfigurationValid) {
      return { status: "invalid_input", nextCursor: null, roomStatuses: [] };
    }

    return runRoomPage(input, processRoom, true);
  }

  async function runRoomPage(
    input: unknown,
    processRoomForPage: (
      roomId: string,
    ) => Promise<SharedRuntimeWorkDriverRoomStatus>,
    applyRoomScope: boolean,
  ): Promise<SharedRuntimeWorkDriverPage> {
    let parsed: ReturnType<typeof PAGE_INPUT_SCHEMA.safeParse>;
    try {
      parsed = PAGE_INPUT_SCHEMA.safeParse(input ?? {});
    } catch {
      return { status: "invalid_input", nextCursor: null, roomStatuses: [] };
    }
    if (!parsed.success) {
      return { status: "invalid_input", nextCursor: null, roomStatuses: [] };
    }

    const cursor = parsed.data.cursor?.toLowerCase() ?? null;
    let heads: readonly Readonly<{ roomId: string }>[];
    try {
      const predicates = [
        eq(sharedRuntimeRoomHeads.fixtureNamespace, fixtureNamespace),
      ];
      if (cursor !== null) {
        predicates.push(gt(sharedRuntimeRoomHeads.roomId, cursor));
      }
      if (applyRoomScope && scopedRoomIds !== undefined) {
        predicates.push(
          inArray(sharedRuntimeRoomHeads.roomId, [...scopedRoomIds]),
        );
      }
      heads = await database
        .select({ roomId: sharedRuntimeRoomHeads.roomId })
        .from(sharedRuntimeRoomHeads)
        .where(and(...predicates))
        .orderBy(asc(sharedRuntimeRoomHeads.roomId))
        .limit(pageSize + 1);
    } catch {
      return { status: "unavailable", nextCursor: cursor, roomStatuses: [] };
    }

    const pageHeads = heads.slice(0, pageSize);
    const hasMore = heads.length > pageSize;
    const roomStatuses = await Promise.all(
      pageHeads.map(({ roomId }) => processRoomForPage(roomId)),
    );

    return {
      status: "ok",
      nextCursor:
        hasMore && pageHeads.length > 0
          ? (pageHeads[pageHeads.length - 1]?.roomId ?? null)
          : null,
      roomStatuses,
    };
  }

  return { runPage, recoverCancelledPage };
}
