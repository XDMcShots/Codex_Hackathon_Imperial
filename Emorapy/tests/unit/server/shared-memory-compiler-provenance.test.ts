import { describe, expect, it } from "vitest";
import type { EmorapyDatabase } from "@/server/data/database";
import {
  compileSharedMemoryForCaseUsing,
  readCurrentSharedMemoryItemByExactIdentityUsing,
} from "@/server/domain/memory/shared-memory-compiler";

describe("shared memory compiler error boundary", () => {
  it("propagates database failures from both admission paths", async () => {
    const failure = new Error("fictional database unavailable");
    const database = {
      select: () => {
        throw failure;
      },
    } as unknown as EmorapyDatabase;
    await expect(
      compileSharedMemoryForCaseUsing(
        database,
        "fixture",
        "relationship",
        "case",
        new Date(),
      ),
    ).rejects.toBe(failure);
    await expect(
      readCurrentSharedMemoryItemByExactIdentityUsing(database, {
        fixtureNamespace: "fixture",
        relationshipId: "relationship",
        caseId: "case",
        itemId: "item",
        itemVersion: 1,
        currentTime: new Date(),
      }),
    ).rejects.toBe(failure);
  });
});
