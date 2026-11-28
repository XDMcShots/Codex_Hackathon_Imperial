import { randomUUID } from "node:crypto";

import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  lte,
  or,
  sql,
} from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import { createContentSafeLogger } from "@/server/observability/content-safe-logger";
import { sharedRuntimeCaseBriefMaintenanceWork } from "@/server/data/schema/shared-runtime";
import {
  createSharedRuntimeWorkDriver,
  type SharedRuntimeWorkDriverPage,
} from "@/server/domain/room/shared-runtime-work-driver";
import type { SharedConversationRuntime } from "@/server/domain/room/shared-conversation-runtime";
import { createSharedConversationRuntimeDeployment } from "@/server/domain/room/shared-conversation-runtime-deployment";
import type {
  SharedConversationRuntimeAllocation,
  SharedConversationRuntimeDeployment,
} from "@/server/domain/room/shared-conversation-runtime-deployment";
import {
  createSharedRuntimeCaseBriefMaintenanceWorkStore,
  type SharedRuntimeCaseBriefMaintenanceWork,
} from "@/server/domain/room/shared-runtime-case-brief-maintenance-work-store";
import type { SharedConversationRuntimeStartupConfiguration } from "@/server/config/shared-conversation-runtime-environment";
import { parseDatabaseEnvironment } from "@/server/config/database-environment";
import { createConversationRuntimeAttemptService } from "@/server/runtime/conversation-runtime-attempt-service";
import { createConversationRuntimeOperationService } from "@/server/runtime/conversation-runtime-operation-service";
import { createSharedCaseBriefMaintenanceRecoveryRunner } from "@/server/domain/room/shared-runtime-case-brief-maintenance-claimed-runner";
import type { ConversationRuntimeReplyUsageDispatchPort } from "@/server/runtime/conversation-runtime-reply-usage-reservation";
import {
  type SharedConversationRuntimePublishedIntakeScope,
  type SharedConversationRuntimeRoomScope,
} from "@/server/config/shared-conversation-runtime-environment";
import {
  readSharedRuntimePublishedIntakeUsing,
  type SharedRuntimePublishedIntakeMetadata,
} from "@/server/domain/room/shared-runtime-publication-store";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const SWEEP_INTERVAL_MS = 1_000;
const MAINTENANCE_PAGE_SIZE = 8;
const RECOVERY_WORK_LEASE_MS = 25_000;
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;
const issueGroupPreparationVersion =
  "ecr_case_maintenance_issue_group_v3" as const;
const knownMaintenancePreparationVersions = new Set([
  "ecr_case_maintenance_full_candidate_v1",
  "ecr_case_maintenance_issue_index_v2",
  issueGroupPreparationVersion,
]);
type MaintenancePreparationVersion = NonNullable<
  SharedRuntimeCaseBriefMaintenanceWork["preparationVersion"]
>;

export type SharedRuntimeApplicationWorkerHandle = Readonly<{
  namespace: string;
  stop: () => Promise<void>;
}>;

export type StartSharedRuntimeApplicationWorkerOptions = Readonly<{
  configuration: SharedConversationRuntimeStartupConfiguration;
  database: EmorapyDatabase;
  fixtureNamespace: string;
  environment: EnvironmentSource;
  reserveReplyUsageWithin?: ConversationRuntimeReplyUsageDispatchPort;
  fetch?: typeof globalThis.fetch;
}>;

type PageRunner = (input?: unknown) => Promise<SharedRuntimeWorkDriverPage>;

type SweepHandle = Readonly<{
  stop: () => Promise<void>;
}>;

type RegisteredSharedRuntimeApplicationWorker = Readonly<{
  handle: SharedRuntimeApplicationWorkerHandle;
  reserveReplyUsageWithin:
    ConversationRuntimeReplyUsageDispatchPort | undefined;
}>;

const workersByNamespace = new Map<
  string,
  RegisteredSharedRuntimeApplicationWorker
>();

function captureEnvironment(source: EnvironmentSource): EnvironmentSource {
  return Object.freeze({ ...source });
}

function reportUnavailable(): void {
  createContentSafeLogger().warn("readiness_check_failed", {
    operation: "readiness.check",
    status: "unavailable",
  });
}

function startSweep(runPage: PageRunner): SweepHandle {
  let cursor: string | null = null;
  let stopped = false;
  let inFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopPromise: Promise<void> | null = null;

  function schedule(): void {
    if (stopped || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, SWEEP_INTERVAL_MS);
    timer.unref?.();
  }

  async function tick(): Promise<void> {
    if (stopped || inFlight !== null) return;
    const currentRun = (async () => {
      try {
        const page = await runPage({ cursor });
        if (page.status === "ok") cursor = page.nextCursor;
      } catch {
        // Preserve the current cursor; the next bounded tick retries it.
      }
    })();
    inFlight = currentRun;
    try {
      await currentRun;
    } finally {
      if (inFlight === currentRun) inFlight = null;
      schedule();
    }
  }

  function start(): void {
    schedule();
  }

  function stop(): Promise<void> {
    if (stopPromise !== null) return stopPromise;
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    stopPromise = (async () => {
      await inFlight;
    })();
    return stopPromise;
  }

  start();
  return Object.freeze({ stop });
}

function createGenerationRuntime(
  options: StartSharedRuntimeApplicationWorkerOptions,
): SharedConversationRuntimeDeployment | null {
  const configuration = options.configuration;
  if (configuration.mode !== "ecr_v1") return null;
  try {
    return createSharedConversationRuntimeDeployment({
      configuration,
      database: options.database,
      environment: options.environment,
      ...(options.reserveReplyUsageWithin === undefined
        ? {}
        : { reserveReplyUsageWithin: options.reserveReplyUsageWithin }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  } catch {
    return null;
  }
}

type MaintenanceWorkCandidate = Readonly<{
  publicationOperationId: string;
  maintenanceOperationId: string;
  roomId: string;
  caseId: string;
  epoch: string;
  preparationVersion: MaintenancePreparationVersion | null | "invalid";
}>;

function preparationVersionFromPlan(
  plan: unknown,
): MaintenanceWorkCandidate["preparationVersion"] {
  if (plan === null) return null;
  if (typeof plan !== "object" || Array.isArray(plan)) return "invalid";
  const version = (plan as Readonly<Record<string, unknown>>).schemaVersion;
  return typeof version === "string" &&
    knownMaintenancePreparationVersions.has(version)
    ? (version as MaintenancePreparationVersion)
    : "invalid";
}

type MaintenanceWorkReadMode = "dispatch" | "recovery" | "expiry";

type PublishedIntakeRoomRow = Readonly<{
  room_id: string;
  room_case_id: string;
  room_sequence: string;
  head_room_id: string;
  head_case_id: string;
  head_epoch: string;
}>;

type PublishedIntakeRoomState = {
  afterOutputSeq: string;
  throughOutputSeq: string | null;
  phase: "discover" | "scan" | "inactive";
};

type PublishedIntakePageRead =
  | Readonly<{
      status: "available";
      throughOutputSeq: string;
      publications: readonly SharedRuntimePublishedIntakeMetadata[];
      nextAfterOutputSeq: string | null;
    }>
  | Readonly<{ status: "empty"; throughOutputSeq: string }>
  | Readonly<{ status: "epoch_changed" }>
  | Readonly<{ status: "unavailable" }>;

function parsePostgresBigint(value: string): bigint | null {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed <= POSTGRES_BIGINT_MAX ? parsed : null;
  } catch {
    return null;
  }
}

function publishedIntakeScopesWithinRuntimeScope(
  runtimeScopes: readonly SharedConversationRuntimeRoomScope[] | "namespace",
  maintenanceScopes: readonly SharedConversationRuntimeRoomScope[],
  publishedIntakeScopes: readonly SharedConversationRuntimePublishedIntakeScope[],
): readonly SharedConversationRuntimePublishedIntakeScope[] {
  const maintenanceScopeKeys = new Set(
    maintenanceScopes.map(({ roomId, caseId }) => `${roomId}:${caseId}`),
  );
  const runtimeScopeKeys =
    runtimeScopes === "namespace"
      ? null
      : new Set(
          runtimeScopes.map(({ roomId, caseId }) => `${roomId}:${caseId}`),
        );
  return publishedIntakeScopes.filter(({ roomId, caseId }) => {
    const key = `${roomId}:${caseId}`;
    return (
      maintenanceScopeKeys.has(key) &&
      (runtimeScopeKeys === null || runtimeScopeKeys.has(key))
    );
  });
}

function scopePredicate(scopes: readonly SharedConversationRuntimeRoomScope[]) {
  return sql`(${sql.join(
    scopes.map(
      ({ roomId, caseId }) =>
        sql`(${sharedRuntimeCaseBriefMaintenanceWork.roomId} = ${roomId}::uuid and ${sharedRuntimeCaseBriefMaintenanceWork.caseId} = ${caseId}::uuid)`,
    ),
    sql` or `,
  )})`;
}

function createMaintenanceWorkSweeps(
  input: Readonly<{
    database: EmorapyDatabase;
    fixtureNamespace: string;
    deployment: SharedConversationRuntimeDeployment | null;
    configuration: SharedConversationRuntimeStartupConfiguration;
    isStopping: () => boolean;
  }>,
): Readonly<{
  dispatch: PageRunner | null;
  publishedIntake: PageRunner | null;
  recovery: PageRunner;
  expiry: PageRunner;
}> {
  const { database, fixtureNamespace, deployment, configuration, isStopping } =
    input;
  const operationService = createConversationRuntimeOperationService({
    database,
    fixtureNamespace,
  });
  const attemptService = createConversationRuntimeAttemptService({
    database,
    fixtureNamespace,
  });
  const maintenanceAllocations =
    configuration.mode === "ecr_v1" && deployment !== null
      ? deployment.allocations.filter(
          (allocation) =>
            allocation.runtime.caseMaintenance !== undefined &&
            allocation.caseMaintenanceConfiguration !== null,
        )
      : [];
  const maintenanceScopes = maintenanceAllocations.flatMap(
    (allocation) => allocation.runtime.caseMaintenance?.roomScopes ?? [],
  );
  const publishedIntakeScopes =
    configuration.mode === "ecr_v1" && configuration.admissionMode === "enabled"
      ? maintenanceAllocations.flatMap((allocation) =>
          allocation.runtime.caseMaintenance
            ? publishedIntakeScopesWithinRuntimeScope(
                allocation.roomScopes,
                allocation.runtime.caseMaintenance.roomScopes,
                allocation.caseMaintenanceConfiguration?.publishedIntake ?? [],
              )
            : [],
        )
      : [];

  const claimedRunners = new Map<
    string,
    ReturnType<
      NonNullable<
        SharedConversationRuntime["caseMaintenance"]
      >["createClaimedRunner"]
    >
  >();

  function maintenanceAllocationForScope(
    scope: SharedConversationRuntimeRoomScope,
  ): SharedConversationRuntimeAllocation | undefined {
    return maintenanceAllocations.find((allocation) =>
      allocation.runtime.caseMaintenance?.roomScopes.some(
        (candidate) =>
          candidate.roomId === scope.roomId &&
          candidate.caseId === scope.caseId,
      ),
    );
  }

  function claimedRunner(candidate: MaintenanceWorkCandidate) {
    const allocation = maintenanceAllocationForScope(candidate);
    const maintenanceRuntime = allocation?.runtime.caseMaintenance;
    if (
      !allocation ||
      !maintenanceRuntime ||
      candidate.preparationVersion === "invalid" ||
      (candidate.preparationVersion === issueGroupPreparationVersion &&
        (maintenanceRuntime.issueGroupProfile === undefined ||
          !publishedIntakeScopes.some(
            (scope) =>
              scope.roomId === candidate.roomId &&
              scope.caseId === candidate.caseId &&
              scope.epoch === candidate.epoch &&
              scope.preparationVersion === issueGroupPreparationVersion,
          )))
    ) {
      return null;
    }
    const key = `${allocation.name}:${candidate.roomId}:${candidate.caseId}:${candidate.preparationVersion ?? "legacy"}`;
    let runner = claimedRunners.get(key);
    if (!runner) {
      runner = maintenanceRuntime.createClaimedRunner({
        roomId: candidate.roomId,
        preparationVersion: candidate.preparationVersion,
      });
      claimedRunners.set(key, runner);
    }
    return runner;
  }

  function recoveryRunner(roomId: string) {
    return createSharedCaseBriefMaintenanceRecoveryRunner({
      database,
      fixtureNamespace,
      roomId,
      leaseDurationMs: RECOVERY_WORK_LEASE_MS,
    });
  }

  async function readPage(
    cursor: string | null,
    mode: MaintenanceWorkReadMode,
    scopes?: readonly SharedConversationRuntimeRoomScope[],
  ): Promise<
    Readonly<{
      rows: readonly MaintenanceWorkCandidate[];
      nextCursor: string | null;
    }>
  > {
    if (mode === "dispatch" && scopes?.length === 0) {
      return { rows: [], nextCursor: null };
    }
    const workStateCondition =
      mode === "expiry"
        ? inArray(sharedRuntimeCaseBriefMaintenanceWork.state, [
            "queued",
            "claimed",
          ])
        : or(
            eq(sharedRuntimeCaseBriefMaintenanceWork.state, "queued"),
            and(
              eq(sharedRuntimeCaseBriefMaintenanceWork.state, "claimed"),
              sql`${sharedRuntimeCaseBriefMaintenanceWork.leaseExpiresAt} <= clock_timestamp()`,
            ),
          );
    const dispatchDeadlineCondition =
      mode === "dispatch"
        ? and(
            isNotNull(sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt),
            sql`${sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt} > clock_timestamp()`,
          )
        : mode === "expiry"
          ? and(
              isNotNull(
                sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt,
              ),
              lte(
                sharedRuntimeCaseBriefMaintenanceWork.dispatchDeadlineAt,
                sql`clock_timestamp()`,
              ),
            )
          : undefined;
    const rows = await database
      .select({
        publicationOperationId:
          sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
        maintenanceOperationId:
          sharedRuntimeCaseBriefMaintenanceWork.maintenanceOperationId,
        roomId: sharedRuntimeCaseBriefMaintenanceWork.roomId,
        caseId: sharedRuntimeCaseBriefMaintenanceWork.caseId,
        epoch: sharedRuntimeCaseBriefMaintenanceWork.epoch,
        preparedCountPlan:
          sharedRuntimeCaseBriefMaintenanceWork.preparedCountPlan,
      })
      .from(sharedRuntimeCaseBriefMaintenanceWork)
      .where(
        and(
          eq(
            sharedRuntimeCaseBriefMaintenanceWork.fixtureNamespace,
            fixtureNamespace,
          ),
          workStateCondition,
          cursor === null
            ? undefined
            : gt(
                sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId,
                cursor,
              ),
          mode === "dispatch" && scopes !== undefined
            ? scopePredicate(scopes)
            : undefined,
          dispatchDeadlineCondition,
        ),
      )
      .orderBy(
        asc(sharedRuntimeCaseBriefMaintenanceWork.publicationOperationId),
      )
      .limit(MAINTENANCE_PAGE_SIZE);
    const rowsWithCaseIds: MaintenanceWorkCandidate[] = rows.map((row) => ({
      publicationOperationId: row.publicationOperationId,
      maintenanceOperationId: row.maintenanceOperationId,
      roomId: row.roomId,
      caseId: row.caseId,
      epoch: row.epoch.toString(),
      preparationVersion: preparationVersionFromPlan(row.preparedCountPlan),
    }));
    return {
      rows: rowsWithCaseIds,
      nextCursor:
        rowsWithCaseIds.length === MAINTENANCE_PAGE_SIZE
          ? (rowsWithCaseIds.at(-1)?.publicationOperationId ?? null)
          : null,
    };
  }

  async function firstAttemptState(
    candidate: MaintenanceWorkCandidate,
  ): Promise<"present" | "absent" | "unknown"> {
    const registration = await operationService.read({
      operationId: candidate.maintenanceOperationId,
    });
    if (registration.status === "not_found") return "absent";
    if (
      registration.status !== "found" ||
      registration.receipt.firstNode.purpose !== "case_maintenance" ||
      registration.receipt.firstNode.ordinal !== 1
    ) {
      return "unknown";
    }
    const attempt = await attemptService.read({
      operationId: candidate.maintenanceOperationId,
      nodeId: registration.receipt.firstNode.nodeId,
    });
    if (attempt.status === "not_found") return "absent";
    if (attempt.status !== "found") return "unknown";
    if (
      attempt.receipt.operationId !== candidate.maintenanceOperationId ||
      attempt.receipt.nodeId !== registration.receipt.firstNode.nodeId ||
      attempt.receipt.admission.purpose !== "case_maintenance" ||
      attempt.receipt.admission.ordinal !== 1
    ) {
      return "unknown";
    }
    return "present";
  }

  const dispatch: PageRunner | null =
    maintenanceScopes.length === 0 || maintenanceAllocations.length === 0
      ? null
      : async (rawInput) => {
          const cursor =
            typeof rawInput === "object" &&
            rawInput !== null &&
            "cursor" in rawInput &&
            typeof rawInput.cursor === "string"
              ? rawInput.cursor
              : null;
          const page = await readPage(cursor, "dispatch", maintenanceScopes);
          for (const candidate of page.rows) {
            if (isStopping()) break;
            if (
              !maintenanceScopes.some(
                (scope) =>
                  scope.roomId === candidate.roomId &&
                  scope.caseId === candidate.caseId,
              )
            ) {
              continue;
            }
            const attemptState = await firstAttemptState(candidate);
            if (isStopping()) break;
            if (attemptState !== "absent") continue;
            const runner = claimedRunner(candidate);
            if (!runner) continue;
            await runner.run({
              publicationOperationId: candidate.publicationOperationId,
              workerId: `shared-case-maintenance-${randomUUID()}`,
            });
          }
          return {
            status: "ok",
            nextCursor: page.nextCursor,
            roomStatuses: [],
          };
        };

  const recovery: PageRunner = async (rawInput) => {
    const cursor =
      typeof rawInput === "object" &&
      rawInput !== null &&
      "cursor" in rawInput &&
      typeof rawInput.cursor === "string"
        ? rawInput.cursor
        : null;
    const page = await readPage(cursor, "recovery");
    for (const candidate of page.rows) {
      if ((await firstAttemptState(candidate)) !== "present") continue;
      await recoveryRunner(candidate.roomId).run({
        publicationOperationId: candidate.publicationOperationId,
        workerId: `shared-case-maintenance-recovery-${randomUUID()}`,
      });
    }
    return {
      status: "ok",
      nextCursor: page.nextCursor,
      roomStatuses: [],
    };
  };

  const expiry: PageRunner = async (rawInput) => {
    const cursor =
      typeof rawInput === "object" &&
      rawInput !== null &&
      "cursor" in rawInput &&
      typeof rawInput.cursor === "string"
        ? rawInput.cursor
        : null;
    const page = await readPage(cursor, "expiry");
    for (const candidate of page.rows) {
      await createSharedRuntimeCaseBriefMaintenanceWorkStore({
        database,
        fixtureNamespace,
        roomId: candidate.roomId,
        leaseDurationMs: RECOVERY_WORK_LEASE_MS,
      }).expireBeforeDispatch({
        publicationOperationId: candidate.publicationOperationId,
      });
    }
    return {
      status: "ok",
      nextCursor: page.nextCursor,
      roomStatuses: [],
    };
  };

  const intakeStates = new Map<string, PublishedIntakeRoomState>(
    publishedIntakeScopes.map((scope) => [
      `${scope.roomId}:${scope.caseId}`,
      {
        afterOutputSeq: scope.afterOutputSeq,
        throughOutputSeq: null,
        phase: "discover",
      },
    ]),
  );
  const intakeStores = new Map<
    string,
    ReturnType<typeof createSharedRuntimeCaseBriefMaintenanceWorkStore>
  >();
  function intakeStore(scope: SharedConversationRuntimePublishedIntakeScope) {
    const allocation = maintenanceAllocationForScope(scope);
    const maintenanceRuntime = allocation?.runtime.caseMaintenance;
    const dispatchDurationMs =
      allocation?.caseMaintenanceConfiguration?.operationDurationMs;
    if (dispatchDurationMs === undefined) return null;
    const key = `${scope.roomId}:${scope.caseId}`;
    let store = intakeStores.get(key);
    if (!store) {
      const automaticIntakeCapacity =
        scope.preparationVersion === "ecr_case_maintenance_issue_index_v2" &&
        maintenanceRuntime
          ? {
              profile: maintenanceRuntime.profile,
              maxInputTokens: maintenanceRuntime.policy.maxInputTokens,
            }
          : scope.preparationVersion === issueGroupPreparationVersion &&
              maintenanceRuntime?.issueGroupProfile !== undefined &&
              maintenanceRuntime.issueGroupPolicy !== undefined
            ? {
                profile: maintenanceRuntime.issueGroupProfile,
                maxInputTokens:
                  maintenanceRuntime.issueGroupPolicy.maxInputTokens,
              }
            : undefined;
      store = createSharedRuntimeCaseBriefMaintenanceWorkStore({
        database,
        fixtureNamespace,
        roomId: scope.roomId,
        leaseDurationMs: RECOVERY_WORK_LEASE_MS,
        dispatchDurationMs,
        ...(scope.preparationVersion === undefined
          ? {}
          : {
              automaticIntakePreparationVersion: scope.preparationVersion,
            }),
        ...(automaticIntakeCapacity === undefined
          ? {}
          : { automaticIntakeCapacity }),
      });
      intakeStores.set(key, store);
    }
    return store;
  }

  async function readIntakePage(
    scope: SharedConversationRuntimePublishedIntakeScope,
    afterOutputSeq: string,
    requestedThroughOutputSeq: string | null,
  ): Promise<PublishedIntakePageRead> {
    try {
      return await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`,
        );
        const roomResult =
          await transaction.execute<PublishedIntakeRoomRow>(sql`
          select room.id::text as room_id,
            room.case_id::text as room_case_id,
            room.message_sequence::text as room_sequence,
            head.room_id::text as head_room_id,
            head.case_id::text as head_case_id,
            head.continuity_epoch::text as head_epoch
          from relationship_rooms as room
          join shared_runtime_room_heads as head
            on head.fixture_namespace = room.fixture_namespace
            and head.room_id = room.id
            and head.case_id = room.case_id
          where room.fixture_namespace = ${fixtureNamespace}
            and room.id = ${scope.roomId}::uuid
            and room.case_id = ${scope.caseId}::uuid
        `);
        if (roomResult.rows.length !== 1 || !roomResult.rows[0]) {
          return { status: "unavailable" };
        }
        const room = roomResult.rows[0];
        const currentOutputSeq = parsePostgresBigint(room.room_sequence);
        const afterSequence = parsePostgresBigint(afterOutputSeq);
        if (
          room.room_id !== scope.roomId ||
          room.room_case_id !== scope.caseId ||
          room.head_room_id !== scope.roomId ||
          room.head_case_id !== scope.caseId ||
          currentOutputSeq === null ||
          afterSequence === null
        ) {
          return { status: "unavailable" };
        }
        if (room.head_epoch !== scope.epoch) {
          return { status: "epoch_changed" };
        }
        const throughSequence =
          requestedThroughOutputSeq === null
            ? currentOutputSeq
            : parsePostgresBigint(requestedThroughOutputSeq);
        if (
          throughSequence === null ||
          currentOutputSeq < throughSequence ||
          parsePostgresBigint(scope.epoch) === null
        ) {
          return { status: "unavailable" };
        }
        const throughOutputSeq = throughSequence.toString();
        if (afterSequence > throughSequence) {
          return { status: "unavailable" };
        }
        if (afterSequence === throughSequence) {
          return { status: "empty", throughOutputSeq };
        }

        const page = await readSharedRuntimePublishedIntakeUsing(transaction, {
          fixtureNamespace,
          roomId: scope.roomId,
          caseId: scope.caseId,
          epoch: scope.epoch,
          afterOutputSeq,
          throughOutputSeq,
          pageSize: MAINTENANCE_PAGE_SIZE,
        });
        if (page.status === "empty") {
          return { status: "empty", throughOutputSeq };
        }
        if (page.status !== "available") {
          return { status: "unavailable" };
        }
        return {
          status: "available",
          throughOutputSeq,
          publications: page.publications,
          nextAfterOutputSeq: page.nextAfterOutputSeq,
        };
      });
    } catch {
      return { status: "unavailable" };
    }
  }

  async function enqueueIntakeCandidate(
    scope: SharedConversationRuntimePublishedIntakeScope,
    publication: SharedRuntimePublishedIntakeMetadata,
  ): Promise<"accepted" | "deferred" | "retry"> {
    const store = intakeStore(scope);
    if (!store) return "retry";
    try {
      const metadata = {
        fixtureNamespace,
        roomId: scope.roomId,
        caseId: scope.caseId,
        epoch: scope.epoch,
        receiptId: publication.receiptId,
        operationId: publication.operationId,
        actorId: publication.actorId,
        attemptId: publication.attemptId,
        runtimeRevision: publication.runtimeRevision,
        policyRevision: publication.policyRevision,
        outputMessageId: publication.outputMessageId,
        outputSequence: publication.outputSequence,
      };
      let result = await store.enqueuePublishedIntakeWork(metadata);
      if (
        scope.rebuildAfterAuthorWithdrawal === true &&
        result.status === "authority_changed"
      ) {
        result = await store.enqueuePublishedRebuildIntakeWork(metadata);
      }
      if (result.status === "deferred_by_earlier_work") return "deferred";
      return result.status !== "unavailable" && result.status !== "not_ready"
        ? "accepted"
        : "retry";
    } catch {
      return "retry";
    }
  }

  async function processIntakeScopeStep(
    scope: SharedConversationRuntimePublishedIntakeScope,
    state: PublishedIntakeRoomState,
  ): Promise<void> {
    if (state.phase === "inactive" || isStopping()) return;
    const requestedThroughOutputSeq = state.throughOutputSeq;
    const page = await readIntakePage(
      scope,
      state.afterOutputSeq,
      requestedThroughOutputSeq,
    );
    if (page.status === "epoch_changed") {
      state.phase = "inactive";
      state.throughOutputSeq = null;
      return;
    }
    if (page.status === "unavailable") return;

    if (state.phase === "discover") {
      state.throughOutputSeq = page.throughOutputSeq;
      state.phase = "scan";
    }
    if (page.status === "empty") {
      state.afterOutputSeq = page.throughOutputSeq;
      state.throughOutputSeq = null;
      state.phase = "discover";
      return;
    }

    let priorOutputSeq = state.afterOutputSeq;
    for (const publication of page.publications) {
      if (isStopping()) return;
      const enqueueResult = await enqueueIntakeCandidate(scope, publication);
      if (enqueueResult !== "accepted") {
        state.afterOutputSeq = priorOutputSeq;
        state.throughOutputSeq = null;
        state.phase = "discover";
        return;
      }
      priorOutputSeq = publication.outputSequence;
    }
    if (page.nextAfterOutputSeq !== null) {
      state.afterOutputSeq = page.nextAfterOutputSeq;
      state.phase = "scan";
      return;
    }
    state.afterOutputSeq = page.throughOutputSeq;
    state.throughOutputSeq = null;
    state.phase = "discover";
  }

  const publishedIntake: PageRunner | null =
    publishedIntakeScopes.length === 0
      ? null
      : async (rawInput) => {
          const cursor =
            typeof rawInput === "object" &&
            rawInput !== null &&
            "cursor" in rawInput &&
            typeof rawInput.cursor === "string"
              ? rawInput.cursor
              : null;
          let startIndex = 0;
          if (cursor !== null && /^(0|[1-9][0-9]*)$/.test(cursor)) {
            const parsed = Number(cursor);
            if (Number.isSafeInteger(parsed)) {
              startIndex = parsed % publishedIntakeScopes.length;
            }
          }
          let selectedIndex = startIndex;
          for (
            let offset = 0;
            offset < publishedIntakeScopes.length;
            offset += 1
          ) {
            const index = (startIndex + offset) % publishedIntakeScopes.length;
            const scope = publishedIntakeScopes[index];
            if (!scope) continue;
            const state = intakeStates.get(`${scope.roomId}:${scope.caseId}`);
            if (!state || state.phase === "inactive") continue;
            selectedIndex = index;
            try {
              await processIntakeScopeStep(scope, state);
            } catch {
              // Keep this Room's cursor and let the next Room run this tick.
            }
            break;
          }
          return {
            status: "ok",
            nextCursor: String(
              (selectedIndex + 1) % publishedIntakeScopes.length,
            ),
            roomStatuses: [],
          };
        };

  return Object.freeze({ dispatch, publishedIntake, recovery, expiry });
}

export function startSharedRuntimeApplicationWorker(
  options: StartSharedRuntimeApplicationWorkerOptions,
): SharedRuntimeApplicationWorkerHandle | null {
  const { configuration, database } = options;
  if (configuration.mode === "legacy" || configuration.mode === "unavailable") {
    return null;
  }
  const reserveReplyUsageWithin =
    configuration.mode === "ecr_v1"
      ? options.reserveReplyUsageWithin
      : undefined;
  if (
    configuration.mode === "ecr_v1" &&
    reserveReplyUsageWithin !== undefined &&
    typeof reserveReplyUsageWithin !== "function"
  ) {
    reportUnavailable();
    return null;
  }
  const environment = captureEnvironment(options.environment);
  let runtimeFixtureNamespace: string;
  try {
    runtimeFixtureNamespace =
      parseDatabaseEnvironment(environment).DEMO_FIXTURE_NAMESPACE;
  } catch {
    reportUnavailable();
    return null;
  }
  const { fixtureNamespace } = options;
  if (
    fixtureNamespace.trim() === "" ||
    fixtureNamespace.length > 128 ||
    fixtureNamespace !== runtimeFixtureNamespace
  ) {
    if (fixtureNamespace !== runtimeFixtureNamespace) {
      reportUnavailable();
    }
    return null;
  }

  const existing = workersByNamespace.get(fixtureNamespace);
  if (existing !== undefined) {
    if (existing.reserveReplyUsageWithin === reserveReplyUsageWithin) {
      return existing.handle;
    }
    reportUnavailable();
    return null;
  }

  const deployment = createGenerationRuntime({
    configuration,
    database,
    fixtureNamespace,
    environment,
    ...(reserveReplyUsageWithin === undefined
      ? {}
      : { reserveReplyUsageWithin }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  if (
    configuration.mode === "ecr_v1_recovery" ||
    (configuration.mode === "ecr_v1" && deployment === null)
  ) {
    reportUnavailable();
  }

  const recoveryDriver = createSharedRuntimeWorkDriver({
    database,
    fixtureNamespace,
  });
  const dispatchDrivers =
    configuration.mode === "ecr_v1" && deployment !== null
      ? deployment.allocations.map((allocation) =>
          createSharedRuntimeWorkDriver({
            database,
            fixtureNamespace,
            runtimeRevision: allocation.runtime.admission.runtimeRevision,
            policyRevision: allocation.runtime.admission.policyRevision,
            executor: allocation.runtime.executor,
            ...(allocation.roomScopes === "namespace"
              ? {}
              : { roomScopes: allocation.roomScopes }),
          }),
        )
      : [];

  let stopping = false;
  const maintenanceSweeps = createMaintenanceWorkSweeps({
    database,
    fixtureNamespace,
    deployment,
    configuration,
    isStopping: () => stopping,
  });

  const sweeps = [
    ...dispatchDrivers.map((driver) => startSweep(driver.runPage)),
    ...(maintenanceSweeps.dispatch === null
      ? []
      : [startSweep(maintenanceSweeps.dispatch)]),
    ...(maintenanceSweeps.publishedIntake === null
      ? []
      : [startSweep(maintenanceSweeps.publishedIntake)]),
    startSweep(maintenanceSweeps.recovery),
    startSweep(maintenanceSweeps.expiry),
    startSweep(recoveryDriver.recoverCancelledPage),
  ];

  let stopPromise: Promise<void> | null = null;
  function stop(): Promise<void> {
    if (stopPromise !== null) return stopPromise;
    stopping = true;
    stopPromise = Promise.all(sweeps.map((sweep) => sweep.stop())).then(() => {
      if (workersByNamespace.get(fixtureNamespace)?.handle === handle) {
        workersByNamespace.delete(fixtureNamespace);
      }
      process.removeListener("SIGINT", onShutdownSignal);
      process.removeListener("SIGTERM", onShutdownSignal);
    });
    return stopPromise;
  }
  function onShutdownSignal(): void {
    void stop();
  }

  process.once("SIGINT", onShutdownSignal);
  process.once("SIGTERM", onShutdownSignal);

  const handle: SharedRuntimeApplicationWorkerHandle = Object.freeze({
    namespace: fixtureNamespace,
    stop,
  });
  workersByNamespace.set(
    fixtureNamespace,
    Object.freeze({ handle, reserveReplyUsageWithin }),
  );
  return handle;
}
