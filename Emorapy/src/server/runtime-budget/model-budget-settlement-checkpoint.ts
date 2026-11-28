import { createHash } from "node:crypto";

import { z } from "zod";
import type { PoolClient } from "pg";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const uuidSchema = z.uuid();

const checkpointInputSchema = z
  .object({
    fixtureNamespace: z
      .string()
      .min(3)
      .max(64)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    profileVersion: z.string().min(1).max(64),
    environmentName: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9_-]*$/),
    catalogDigest: digestSchema,
  })
  .strict();

export type ModelBudgetSettlementCheckpointInput = z.infer<
  typeof checkpointInputSchema
>;

export type ModelBudgetSettlementCheckpointScope = Omit<
  ModelBudgetSettlementCheckpointInput,
  "catalogDigest"
>;

const checkpointHandleBrand: unique symbol = Symbol(
  "model-budget-settlement-checkpoint-handle",
);

export type ModelBudgetSettlementCheckpointHandle = Readonly<{
  [checkpointHandleBrand]: true;
}>;

type CheckpointState = {
  client: PoolClient;
  lockKey: string;
  fixtureNamespace: string;
  profileVersion: string;
  environmentName: string;
  catalogDigest: string;
  afterAttemptId: string | null;
  active: boolean;
  finished: boolean;
  releaseUnknown: boolean;
  saveUnknown: boolean;
  releasing: boolean;
  pendingSave: Promise<void> | null;
  releasePromise: Promise<ModelBudgetSettlementCheckpointReleaseResult> | null;
};

export type ModelBudgetSettlementCheckpointOpenResult =
  | Readonly<{ status: "invalid_input" }>
  | Readonly<{ status: "busy" }>
  | Readonly<{ status: "unavailable"; discardClient: boolean }>
  | Readonly<{
      status: "acquired";
      handle: ModelBudgetSettlementCheckpointHandle;
      afterAttemptId: string | null;
    }>;

export type ModelBudgetSettlementCheckpointSaveResult =
  | Readonly<{ status: "invalid_input" }>
  | Readonly<{ status: "busy" }>
  | Readonly<{ status: "stale_handle" }>
  | Readonly<{ status: "cursor_not_advancing" }>
  | Readonly<{ status: "unavailable" }>
  | Readonly<{ status: "saved"; afterAttemptId: string | null }>;

export type ModelBudgetSettlementCheckpointReleaseResult =
  | Readonly<{ status: "stale_handle" }>
  | Readonly<{ status: "release_unknown" }>
  | Readonly<{ status: "released" }>;

const statesByHandle = new WeakMap<
  ModelBudgetSettlementCheckpointHandle,
  CheckpointState
>();
const activeStatesByClient = new WeakMap<
  PoolClient,
  Map<string, CheckpointState | null>
>();

function checkpointLockKey(scope: ModelBudgetSettlementCheckpointScope) {
  const keyMaterial = JSON.stringify([
    "emorapy.wp13.native_model_budget_settlement_checkpoint.lock.v1",
    scope.fixtureNamespace,
    scope.profileVersion,
    scope.environmentName,
  ]);
  return createHash("sha256")
    .update(keyMaterial)
    .digest()
    .readBigInt64BE(0)
    .toString();
}

function activeStatesFor(client: PoolClient) {
  let activeStates = activeStatesByClient.get(client);
  if (!activeStates) {
    activeStates = new Map();
    activeStatesByClient.set(client, activeStates);
  }
  return activeStates;
}

async function unlockState(state: CheckpointState): Promise<boolean> {
  try {
    const result = await state.client.query<{ released: boolean }>(
      "select pg_advisory_unlock($1::bigint) as released",
      [state.lockKey],
    );
    if (result.rows.length !== 1 || result.rows[0]?.released !== true) {
      state.active = false;
      state.releaseUnknown = true;
      return false;
    }
    state.active = false;
    activeStatesByClient.get(state.client)?.delete(state.lockKey);
    return true;
  } catch {
    state.active = false;
    state.releaseUnknown = true;
    return false;
  }
}

/**
 * Acquires a non-blocking session lock on the caller-owned dedicated client.
 * Keep that client checked out until release completes; if discardClient is
 * true, destroy the client instead of returning it to a pool.
 */
export async function openModelBudgetSettlementCheckpointUsing(
  client: PoolClient,
  input: unknown,
): Promise<ModelBudgetSettlementCheckpointOpenResult> {
  const parsed = checkpointInputSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid_input" };

  const scope = {
    fixtureNamespace: parsed.data.fixtureNamespace,
    profileVersion: parsed.data.profileVersion,
    environmentName: parsed.data.environmentName,
  };
  const lockKey = checkpointLockKey(scope);
  const activeStates = activeStatesFor(client);
  if (activeStates.has(lockKey)) return { status: "busy" };
  activeStates.set(lockKey, null);

  let lockRows: { locked: boolean }[];
  try {
    const result = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_lock($1::bigint) as locked",
      [lockKey],
    );
    lockRows = result.rows;
  } catch {
    return { status: "unavailable", discardClient: true };
  }
  if (lockRows.length !== 1 || typeof lockRows[0]?.locked !== "boolean") {
    return { status: "unavailable", discardClient: true };
  }
  if (lockRows[0].locked !== true) {
    activeStates.delete(lockKey);
    return { status: "busy" };
  }

  const handle = Object.freeze({
    [checkpointHandleBrand]: true as const,
  });
  const state: CheckpointState = {
    client,
    lockKey,
    ...scope,
    catalogDigest: parsed.data.catalogDigest,
    afterAttemptId: null,
    active: true,
    finished: false,
    releaseUnknown: false,
    saveUnknown: false,
    releasing: false,
    pendingSave: null,
    releasePromise: null,
  };
  activeStates.set(lockKey, state);
  statesByHandle.set(handle, state);

  try {
    const result = await client.query<{
      catalog_digest: string;
      after_attempt_id: string | null;
    }>(
      `select catalog_digest, after_attempt_id::text as after_attempt_id
      from public.runtime_model_budget_settlement_checkpoints
      where fixture_namespace = $1 and profile_version = $2 and environment_name = $3
      limit 1`,
      [scope.fixtureNamespace, scope.profileVersion, scope.environmentName],
    );
    const [stored] = result.rows;
    if (stored?.catalog_digest === parsed.data.catalogDigest) {
      if (
        stored.after_attempt_id !== null &&
        !uuidSchema.safeParse(stored.after_attempt_id).success
      ) {
        throw new Error("Stored checkpoint cursor is invalid.");
      }
      state.afterAttemptId = stored.after_attempt_id?.toLowerCase() ?? null;
    }
    return {
      status: "acquired",
      handle,
      afterAttemptId: state.afterAttemptId,
    };
  } catch {
    const released = await unlockState(state);
    statesByHandle.delete(handle);
    return { status: "unavailable", discardClient: !released };
  }
}

export async function saveModelBudgetSettlementCheckpointUsing(
  handle: ModelBudgetSettlementCheckpointHandle,
  afterAttemptId: unknown,
): Promise<ModelBudgetSettlementCheckpointSaveResult> {
  const state = statesByHandle.get(handle);
  if (
    !state?.active ||
    state.finished ||
    state.releaseUnknown ||
    state.saveUnknown ||
    state.releasing
  ) {
    return { status: "stale_handle" };
  }
  if (state.pendingSave !== null) return { status: "busy" };
  if (
    afterAttemptId !== null &&
    !uuidSchema.safeParse(afterAttemptId).success
  ) {
    return { status: "invalid_input" };
  }

  const nextCursor =
    typeof afterAttemptId === "string" ? afterAttemptId.toLowerCase() : null;
  if (
    nextCursor !== null &&
    state.afterAttemptId !== null &&
    nextCursor <= state.afterAttemptId
  ) {
    return { status: "cursor_not_advancing" };
  }

  let resolvePendingSave = () => {};
  state.pendingSave = new Promise<void>((resolve) => {
    resolvePendingSave = resolve;
  });
  try {
    const result = await state.client.query(
      `insert into public.runtime_model_budget_settlement_checkpoints
        (fixture_namespace, profile_version, environment_name, catalog_digest, after_attempt_id, updated_at)
      values ($1, $2, $3, $4, $5::uuid, clock_timestamp())
      on conflict (fixture_namespace, profile_version, environment_name)
      do update set catalog_digest = excluded.catalog_digest,
        after_attempt_id = excluded.after_attempt_id,
        updated_at = excluded.updated_at`,
      [
        state.fixtureNamespace,
        state.profileVersion,
        state.environmentName,
        state.catalogDigest,
        nextCursor,
      ],
    );
    if (result.rowCount !== 1) {
      state.saveUnknown = true;
      return { status: "unavailable" };
    }
    state.afterAttemptId = nextCursor;
    if (nextCursor === null) state.finished = true;
    return { status: "saved", afterAttemptId: nextCursor };
  } catch {
    state.saveUnknown = true;
    return { status: "unavailable" };
  } finally {
    state.pendingSave = null;
    resolvePendingSave();
  }
}

export async function releaseModelBudgetSettlementCheckpointUsing(
  handle: ModelBudgetSettlementCheckpointHandle,
): Promise<ModelBudgetSettlementCheckpointReleaseResult> {
  const state = statesByHandle.get(handle);
  if (!state) return { status: "stale_handle" };
  if (state.releaseUnknown) return { status: "release_unknown" };
  if (state.releasePromise) return state.releasePromise;
  if (!state.active) return { status: "stale_handle" };

  state.releasing = true;
  state.releasePromise = (async () => {
    if (state.pendingSave !== null) await state.pendingSave;
    const released = await unlockState(state);
    return released ? { status: "released" } : { status: "release_unknown" };
  })();
  return state.releasePromise;
}
