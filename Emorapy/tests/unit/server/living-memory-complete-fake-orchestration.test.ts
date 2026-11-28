import { describe, expect, it, vi } from "vitest";

import { createLivingMemoryCompleteFakeOrchestrationService } from "@/server/domain/living-memory/living-memory-complete-fake-orchestration-service";

function dependencies() {
  return {
    participants: {
      resolve: vi.fn(async () => ["owner-b", "owner-a"]),
    },
    semantic: {
      orchestrate: vi.fn(async (runId: string) => ({
        kind: "terminal" as const,
        runId,
        state: "terminal_failed" as const,
      })),
    },
    realizer: {
      orchestrate: vi.fn(async (runId: string) => ({
        kind: "candidate_complete_unpublished" as const,
        runId,
      })),
    },
    publication: {
      publish: vi.fn(async () => ({
        displayMessageId: "00000000-0000-4000-8000-000000000001",
        roomVersion: 2,
      })),
    },
    sidecars: {
      orchestrate: vi.fn(async () => ({
        kind: "completed" as const,
        attemptId: "00000000-0000-4000-8000-000000000002",
        candidateId: "00000000-0000-4000-8000-000000000003",
        idempotencyStatus: "created" as const,
      })),
    },
  };
}

describe("living-memory complete fake orchestration", () => {
  it("[EMO-MEM-COMPLETE-001][006] stops every sidecar before a terminal public operation", async () => {
    const services = dependencies();
    const orchestration = createLivingMemoryCompleteFakeOrchestrationService({
      enabled: true,
      ...services,
    });
    await expect(
      orchestration.orchestrate({
        publicRunId: "00000000-0000-4000-8000-000000000010",
        requestedSidecarOwnerUserIds: ["owner-a", "owner-b"],
      }),
    ).resolves.toMatchObject({
      public: { state: "terminal_failed", displayMessageId: null },
      sidecars: [
        {
          ownerUserId: "owner-a",
          requested: true,
          state: "blocked_by_public",
        },
        {
          ownerUserId: "owner-b",
          requested: true,
          state: "blocked_by_public",
        },
      ],
    });
    expect(services.realizer.orchestrate).not.toHaveBeenCalled();
    expect(services.publication.publish).not.toHaveBeenCalled();
    expect(services.sidecars.orchestrate).not.toHaveBeenCalled();
  });

  it("[EMO-MEM-COMPLETE-007][008] fails closed while disabled or given a nonparticipant/duplicate owner set", async () => {
    const services = dependencies();
    const disabled = createLivingMemoryCompleteFakeOrchestrationService({
      enabled: false,
      ...services,
    });
    await expect(
      disabled.orchestrate({
        publicRunId: "00000000-0000-4000-8000-000000000010",
        requestedSidecarOwnerUserIds: [],
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    const enabled = createLivingMemoryCompleteFakeOrchestrationService({
      enabled: true,
      ...services,
    });
    await expect(
      enabled.orchestrate({
        publicRunId: "00000000-0000-4000-8000-000000000010",
        requestedSidecarOwnerUserIds: ["owner-c"],
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      enabled.orchestrate({
        publicRunId: "00000000-0000-4000-8000-000000000010",
        requestedSidecarOwnerUserIds: ["owner-a", "owner-a"],
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });
});
