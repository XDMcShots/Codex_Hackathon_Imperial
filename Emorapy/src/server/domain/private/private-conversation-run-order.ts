import { sql } from "drizzle-orm";

import { privateModelRuns } from "@/server/data/schema/private";

// Match source-level admission before using timestamps: a validated result or
// any unknown/claimed attempt prevents a new dispatch for the same source.
export function privateConversationRunSafetyPrecedence() {
  return sql<number>`case
    when ${privateModelRuns.status} = 'validated' then 0
    when ${privateModelRuns.failureKind} = 'delivery_unknown' then 1
    when ${privateModelRuns.failureKind} in ('provider_error', 'timeout', 'model_invocation_already_reserved') then 2
    when ${privateModelRuns.failureKind} = 'safety_signal' then 3
    when ${privateModelRuns.failureKind} in ('provider_attempt_terminal', 'provider_incomplete') then 4
    when ${privateModelRuns.failureKind} = 'pending_execution' and ${privateModelRuns.startedAt} is not null then 5
    when ${privateModelRuns.failureKind} = 'private_source_anchor_invalid' then 6
    when ${privateModelRuns.failureKind} = 'pending_execution' then 7
    else 8
  end`;
}
