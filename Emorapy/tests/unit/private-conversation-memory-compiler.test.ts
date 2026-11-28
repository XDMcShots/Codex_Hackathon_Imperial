import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  privateConversationContextLimits,
  privateConversationMemoryDependenciesRemainEligible,
  reauthorizePrivateConversationMemoryUsing,
  samePrivateConversationMemoryDependencies,
  selectPrivateConversationMemoryLane,
} from "@/server/domain/memory/private-conversation-memory-compiler";
import type { PrivateMemoryCompilerItem } from "@/shared/contracts/memory";

function memory(index: number, length = 40): PrivateMemoryCompilerItem {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    version: 1,
    exactText: `${index}`.repeat(length),
    claimType: "need",
    purpose: "future_private_support",
  };
}

describe("Private Conversation confirmed-memory compiler", () => {
  it("[EMO-LEARNING-E1-004] keeps eight stable exact dependencies within the durable lane", () => {
    const selected = selectPrivateConversationMemoryLane(
      Array.from({ length: 10 }, (_, index) => memory(index)),
      12_000,
    );

    expect(selected).toHaveLength(8);
    expect(selected.map((item) => item.ordinal)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(selected[0]).toMatchObject({
      id: memory(0).id,
      contentHash: createHash("sha256")
        .update(memory(0).exactText, "utf8")
        .digest("hex"),
    });
  });

  it("[EMO-LEARNING-E1-004] respects the memory and total source-text ceilings without truncation", () => {
    const candidates = [memory(0, 4_500), memory(1, 4_000), memory(2, 3_500)];
    const selected = selectPrivateConversationMemoryLane(candidates, 24_000);

    expect(privateConversationContextLimits.totalSourceCharacters).toBe(32_000);
    expect(selected.map((item) => item.id)).toEqual([
      candidates[0]!.id,
      candidates[2]!.id,
    ]);
    expect(
      selected.reduce((total, item) => total + item.exactText.length, 0),
    ).toBe(8_000);
  });

  it("[EMO-LEARNING-E1-008] detects version, order, content, and authority drift", () => {
    const selected = selectPrivateConversationMemoryLane(
      [memory(0), memory(1)],
      1_000,
    );

    expect(
      samePrivateConversationMemoryDependencies(selected, [...selected]),
    ).toBe(true);
    expect(
      samePrivateConversationMemoryDependencies(selected, [
        selected[1]!,
        selected[0]!,
      ]),
    ).toBe(false);
    expect(
      samePrivateConversationMemoryDependencies(selected, [
        { ...selected[0]!, version: 2 },
        selected[1]!,
      ]),
    ).toBe(false);
  });

  it("[EMO-LEARNING-E1-008] reauthorizes used items without failing on an unrelated addition", () => {
    const selected = selectPrivateConversationMemoryLane(
      [memory(0), memory(1)],
      1_000,
    );

    expect(
      privateConversationMemoryDependenciesRemainEligible(selected, [
        memory(2),
        memory(1),
        memory(0),
      ]),
    ).toBe(true);
    expect(
      privateConversationMemoryDependenciesRemainEligible(selected, [
        memory(0),
        { ...memory(1), version: 2 },
      ]),
    ).toBe(false);
  });

  it("[EMO-LEARNING-E1-008] reauthorizes the exact dependencies outside the bounded compiler window", async () => {
    const selected = selectPrivateConversationMemoryLane(
      [memory(40), memory(41)],
      1_000,
    );
    const query = {
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn().mockResolvedValue([memory(40), memory(41)]),
    };
    query.from.mockReturnValue(query);
    query.innerJoin.mockReturnValue(query);
    const database = {
      select: vi.fn().mockReturnValue(query),
    };

    await expect(
      reauthorizePrivateConversationMemoryUsing(
        database as never,
        "e1a-test",
        "00000000-0000-4000-8000-000000000999",
        selected,
      ),
    ).resolves.toBe(true);
    expect(database.select).toHaveBeenCalledOnce();
    expect(query.where).toHaveBeenCalledOnce();
    expect("limit" in query).toBe(false);
  });
});
