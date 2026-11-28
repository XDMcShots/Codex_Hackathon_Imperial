import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelTaskId } from "@/server/ai/contracts/task-registry";
import { isSharedAiSourceTimeSelectionEnabledUsing } from "@/server/domain/room/shared-ai-source-time-authority";
import { createSharedModelExecutionReadinessResolver } from "@/server/runtime/shared-model-execution-readiness";

vi.mock("@/server/domain/room/shared-ai-source-time-authority", () => ({
  isSharedAiSourceTimeSelectionEnabledUsing: vi.fn(),
}));

const sourceTimeSelectionEnabled = vi.mocked(
  isSharedAiSourceTimeSelectionEnabledUsing,
);

const enforced = {
  mode: "enforced",
  expectedCompatibilityRevision: 1,
  selectorRevision: "ctx004a.v1",
} as const;

describe("Shared model execution readiness", () => {
  beforeEach(() => {
    sourceTimeSelectionEnabled.mockReset();
    sourceTimeSelectionEnabled.mockResolvedValue(true);
  });

  it("keeps disabled source-time mode fail closed before provider or database checks", async () => {
    const resolve = createSharedModelExecutionReadinessResolver({
      provider: "fake",
      sourceTimeEnvironment: { ...enforced, mode: "disabled" },
      fixtureNamespace: "ux003b-source-disabled",
    });

    await expect(resolve("AI-SHR-CONVERSE-001")).resolves.toEqual({
      ready: false,
      reason: "source_time_not_enforced",
    });
    expect(sourceTimeSelectionEnabled).not.toHaveBeenCalled();
  });

  it("does not claim readiness when the database authority is unavailable", async () => {
    const providerReadiness = vi.fn(async () => ({ ready: true as const }));
    const resolve = createSharedModelExecutionReadinessResolver({
      provider: "openai",
      sourceTimeEnvironment: enforced,
      fixtureNamespace: "ux003b-database-unavailable",
      directMentionProviderReadiness: providerReadiness,
    });

    await expect(resolve("AI-SHR-CONVERSE-001")).resolves.toEqual({
      ready: false,
      reason: "database_authority_unavailable",
    });
    expect(sourceTimeSelectionEnabled).not.toHaveBeenCalled();
    expect(providerReadiness).not.toHaveBeenCalled();
  });

  it("keeps OpenAI denied when database source-time authority is disabled", async () => {
    sourceTimeSelectionEnabled.mockResolvedValue(false);
    const providerReadiness = vi.fn(async () => ({ ready: true as const }));
    const resolve = createSharedModelExecutionReadinessResolver({
      provider: "openai",
      sourceTimeEnvironment: enforced,
      fixtureNamespace: "ux003b-database-disabled",
      database: {} as never,
      directMentionProviderReadiness: providerReadiness,
    });

    await expect(resolve("AI-SHR-CONVERSE-001")).resolves.toEqual({
      ready: false,
      reason: "database_authority_disabled",
    });
    expect(sourceTimeSelectionEnabled).toHaveBeenCalledOnce();
    expect(providerReadiness).not.toHaveBeenCalled();
  });

  it("keeps direct Mention denied until its provider admission exists", async () => {
    const resolve = createSharedModelExecutionReadinessResolver({
      provider: "openai",
      sourceTimeEnvironment: enforced,
      fixtureNamespace: "ux003b-direct-mention-admission-missing",
      database: {} as never,
    });

    await expect(resolve("AI-SHR-CONVERSE-001")).resolves.toEqual({
      ready: false,
      reason: "provider_handoff_disabled",
    });
    expect(sourceTimeSelectionEnabled).toHaveBeenCalledOnce();
  });

  it("consults provider readiness only for direct Mention and after source-time authority", async () => {
    const checks: string[] = [];
    sourceTimeSelectionEnabled.mockImplementation(async () => {
      checks.push("source_time");
      return true;
    });
    const providerReadiness = vi.fn(async () => {
      checks.push("provider");
      return { ready: true as const };
    });
    const resolve = createSharedModelExecutionReadinessResolver({
      provider: "openai",
      sourceTimeEnvironment: enforced,
      fixtureNamespace: "ux003b-direct-mention-provider-ready",
      database: {} as never,
      directMentionProviderReadiness: providerReadiness,
    });

    await expect(
      resolve("AI-SHR-CONVERSE-001", {
        roomId: "00000000-0000-4000-8000-000000000001",
        caseId: "00000000-0000-4000-8000-000000000002",
      }),
    ).resolves.toEqual({
      ready: true,
    });

    const otherSharedTasks = [
      "AI-SHR-FRAME-001",
      "AI-SHR-INTERVENE-001",
      "AI-SHR-AGREEMENT-001",
      "AI-SHR-ACTIVITY-001",
      "AI-SHR-MEMORY-001",
    ] as const satisfies readonly ModelTaskId[];
    for (const taskId of otherSharedTasks) {
      await expect(resolve(taskId)).resolves.toEqual({
        ready: false,
        reason: "provider_handoff_disabled",
      });
    }
    await expect(resolve()).resolves.toEqual({
      ready: false,
      reason: "provider_handoff_disabled",
    });

    expect(providerReadiness).toHaveBeenCalledOnce();
    expect(checks).toEqual([
      "source_time",
      "provider",
      ...otherSharedTasks.map(() => "source_time"),
      "source_time",
    ]);
  });

  it("preserves fake-provider readiness and does not call the OpenAI admission", async () => {
    const providerReadiness = vi.fn(async () => ({
      ready: false as const,
      reason: "provider_handoff_disabled" as const,
    }));
    const resolve = createSharedModelExecutionReadinessResolver({
      provider: "fake",
      sourceTimeEnvironment: enforced,
      fixtureNamespace: "ux003b-fake-ready",
      database: {} as never,
      directMentionProviderReadiness: providerReadiness,
    });

    await expect(resolve("AI-SHR-CONVERSE-001")).resolves.toEqual({
      ready: true,
    });
    expect(sourceTimeSelectionEnabled).toHaveBeenCalledOnce();
    expect(providerReadiness).not.toHaveBeenCalled();
  });
  it("requires trusted Room context even if task and provider gates would otherwise pass", async () => {
    const providerReadiness = vi.fn(async () => ({ ready: true as const }));
    const resolve = createSharedModelExecutionReadinessResolver({
      provider: "openai",
      sourceTimeEnvironment: enforced,
      fixtureNamespace: "scoped-context-required",
      database: {} as never,
      directMentionProviderReadiness: providerReadiness,
    });
    await expect(resolve("AI-SHR-CONVERSE-001")).resolves.toEqual({
      ready: false,
      reason: "provider_handoff_disabled",
    });
    expect(providerReadiness).not.toHaveBeenCalled();
  });
});
