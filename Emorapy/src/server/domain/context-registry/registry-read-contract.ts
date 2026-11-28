import { sql, type SQL } from "drizzle-orm";

import type { EmorapyDatabase } from "@/server/data/database";
import type { RegistryRecord } from "@/shared/contracts/context-registry";

export type RegistryDatabase = Parameters<
  Parameters<EmorapyDatabase["transaction"]>[0]
>[0];

export type RegistryReadInput = Readonly<{
  fixtureNamespace: string;
  actorUserId: string;
  now: Date;
  through: string;
  after: Readonly<{ createdAt: string; id: string }> | null;
  onlyId: string | null;
  limit: number;
}>;

export type RegistryRow = Readonly<{
  record: RegistryRecord;
  createdAt: string;
  revision: string;
}>;

// SQL columns come from owning domain source, never a browser parameter.
export function registryWindow(
  input: RegistryReadInput,
  id: SQL,
  createdAt: SQL,
) {
  if (input.onlyId) return sql`${id} = ${input.onlyId}::uuid`;
  return sql`${createdAt} <= ${input.through}::timestamptz and ${
    input.after
      ? sql`(${createdAt}, ${id}) > (${input.after.createdAt}::timestamptz, ${input.after.id}::uuid)`
      : sql`true`
  }`;
}

export function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}
