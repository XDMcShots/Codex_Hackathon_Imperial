import type { PoolClient } from "pg";

import type { DatabaseConnection } from "@/server/data/database";

type HeldRelationshipTransition = Readonly<{
  blockerPid: number;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
}>;

type HeldCaseLock = Readonly<{
  blockerPid: number;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
}>;

async function finish(client: PoolClient, command: "commit" | "rollback") {
  try {
    await client.query(command);
  } finally {
    client.release();
  }
}

export async function holdPausedRelationshipTransition(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  relationshipId: string,
): Promise<HeldRelationshipTransition> {
  const client = await connection.pool.connect();
  try {
    await client.query("begin");
    const pidResult = await client.query<{ pid: number }>(
      "select pg_backend_pid() as pid",
    );
    const blockerPid = pidResult.rows[0]?.pid;
    if (!blockerPid) throw new Error("Expected a PostgreSQL backend PID.");
    await client.query(
      `select id
       from relationships
       where id = $1 and fixture_namespace = $2
       for update`,
      [relationshipId, fixtureNamespace],
    );
    await client.query(
      `update relationships
       set status = 'paused',
           paused_at = now(),
           updated_at = now(),
           version = version + 1
       where id = $1 and fixture_namespace = $2`,
      [relationshipId, fixtureNamespace],
    );
    return {
      blockerPid,
      commit: () => finish(client, "commit"),
      rollback: () => finish(client, "rollback"),
    };
  } catch (error) {
    await finish(client, "rollback");
    throw error;
  }
}

export async function waitUntilBlockedBy(
  connection: DatabaseConnection,
  blockerPid: number,
) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await connection.pool.query<{ blocked: boolean }>(
      `select exists (
         select 1
         from pg_stat_activity
         where pid <> pg_backend_pid()
           and $1 = any(pg_blocking_pids(pid))
       ) as blocked`,
      [blockerPid],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Expected a command to wait on the relationship fence.");
}

export async function holdCaseLock(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  caseId: string,
): Promise<HeldCaseLock> {
  const client = await connection.pool.connect();
  try {
    await client.query("begin");
    const pidResult = await client.query<{ pid: number }>(
      "select pg_backend_pid() as pid",
    );
    const blockerPid = pidResult.rows[0]?.pid;
    if (!blockerPid) throw new Error("Expected a PostgreSQL backend PID.");
    await client.query(
      `select id
       from repair_cases
       where id = $1 and fixture_namespace = $2
       for update`,
      [caseId, fixtureNamespace],
    );
    return {
      blockerPid,
      commit: () => finish(client, "commit"),
      rollback: () => finish(client, "rollback"),
    };
  } catch (error) {
    await finish(client, "rollback");
    throw error;
  }
}

export async function waitUntilTwoCommandChainFrom(
  connection: DatabaseConnection,
  blockerPid: number,
) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await connection.pool.query<{ chained: boolean }>(
      `select exists (
         select 1
         from pg_stat_activity first_waiter
         cross join pg_stat_activity second_waiter
         where $1 = any(pg_blocking_pids(first_waiter.pid))
           and first_waiter.pid = any(pg_blocking_pids(second_waiter.pid))
       ) as chained`,
      [blockerPid],
    );
    if (result.rows[0]?.chained) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Expected a relationship-first two-command wait chain.");
}

export async function relationshipIdForCase(
  connection: DatabaseConnection,
  fixtureNamespace: string,
  caseId: string,
) {
  const result = await connection.pool.query<{ relationship_id: string }>(
    `select relationship_id
     from repair_cases
     where id = $1 and fixture_namespace = $2`,
    [caseId, fixtureNamespace],
  );
  const relationshipId = result.rows[0]?.relationship_id;
  if (!relationshipId) throw new Error("Expected a case relationship.");
  return relationshipId;
}
