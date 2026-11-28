import { randomUUID } from "node:crypto";
import { inject, vi } from "vitest";
import drizzleJournal from "../../../drizzle/meta/_journal.json";

export const CURRENT_TEST_MIGRATION_COUNT = drizzleJournal.entries.length;
export const CURRENT_TEST_NAMESPACE_TABLE_COUNT = 194;

export function bindFictionalDatabaseScope(prefix: string) {
  const namespace = `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
  const { systemId, journalCount } = inject("fictionalDatabase");
  vi.stubEnv("DEMO_FIXTURE_NAMESPACE", namespace);
  vi.stubEnv("ACTIVE063_TEST_NAMESPACE", namespace);
  vi.stubEnv("ACTIVE063_TEST_SYSTEM_ID", systemId);
  vi.stubEnv("ACTIVE063_TEST_JOURNAL_COUNT", journalCount);
}
