import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

function source(path: string) {
  return readFileSync(
    fileURLToPath(new URL(`../../${path}`, import.meta.url)),
    "utf8",
  );
}

describe("[EMO-CTX-PRI-010][EMO-CTX-PRI-012..014] continuity ledger reachability", () => {
  it("permits only the atomic Private shadow consumer and keeps provider/public reach closed", () => {
    const composite = source(
      "src/server/domain/private/private-conversation-model-input-authority-read-model.ts",
    );
    const service = source(
      "src/server/domain/private/private-conversation-service.ts",
    );
    const closedConsumers = [
      "src/server/domain/private/private-conversation-model-input-preparation.ts",
      "src/server/domain/private/private-conversation-model-input-shadow-integration.ts",
      "src/server/ai/pipeline/model-input-vnext-execution-admission.ts",
      "src/server/runtime/provider-operation-service.ts",
      "src/server/ai/openai/hardened-openai-responses-boundary.ts",
    ].map(source);

    expect(composite).toContain("loadPrivateContextAuthorityUsing");
    expect(composite).toContain("loadPrivateContinuityDecisionUsing");
    expect(composite).toContain('isolationLevel: "repeatable read"');
    expect(composite).toContain('accessMode: "read only"');
    expect(service).toContain(
      "readPrivateConversationModelInputAuthorityUsing",
    );
    expect(service).not.toContain("readPrivateContinuityDecisionUsing");

    for (const consumer of closedConsumers) {
      expect(consumer).not.toContain("readPrivateContinuityDecisionUsing");
      expect(consumer).not.toContain("privateContinuityEligibilityDecisions");
      expect(consumer).not.toContain(
        "private_continuity_eligibility_decisions",
      );
    }
    expect(composite).not.toMatch(
      /openai|provider-operation|executeModelTask/i,
    );
  });

  it("keeps the migration expand-only with no backfill or opaque state", () => {
    const migration = source("drizzle/0087_awesome_red_ghost.sql");
    const schema = source("src/server/data/schema/private.ts");
    const contract = source(
      "src/server/domain/private/private-continuity-decision.ts",
    );

    expect(migration).not.toMatch(
      /INSERT INTO\s+"private_continuity_eligibility_decisions"/,
    );
    expect(migration).not.toMatch(
      /UPDATE\s+"private_continuity_eligibility_decisions"/,
    );
    expect(migration).not.toMatch(
      /DELETE FROM\s+"private_continuity_eligibility_decisions"/,
    );
    expect(`${migration}\n${schema}\n${contract}`).not.toContain(
      "opaque_compaction_eligible",
    );
    expect(migration).toContain(
      'BEFORE UPDATE OR DELETE ON "private_continuity_eligibility_decisions"',
    );
  });

  it("[EMO-CTX-PRI-063][EMO-CTX-PRI-069] exposes the transition kernel only through the A10 owner route and service", () => {
    const transitionModule = "private-context-mode-transition-service";
    const command = "private_thread.enter_current_segment_only";
    const closedSurfaces = [
      "src/server/domain/private/private-conversation-runtime.ts",
      "src/app/api/private/threads/route.ts",
      "src/app/api/private/threads/[threadId]/route.ts",
      "src/app/api/private/threads/[threadId]/messages/route.ts",
      "src/app/api/private/threads/[threadId]/reset-continuity/route.ts",
      "src/server/runtime/provider-operation-service.ts",
      "src/server/ai/openai/hardened-openai-responses-boundary.ts",
    ].map(source);
    const service = source(
      "src/server/domain/private/private-conversation-service.ts",
    );
    const route = source(
      "src/app/api/private/threads/[threadId]/context-modes/current-segment-only/route.ts",
    );
    const product = source(
      "src/features/private-conversation/private-chat.tsx",
    );

    for (const surface of closedSurfaces) {
      expect(surface).not.toContain(transitionModule);
      expect(surface).not.toContain(command);
    }
    expect(service).toContain("createPrivateContextModeTransitionService");
    expect(service).toContain("enterCurrentSegmentOnly");
    expect(route).toContain("authenticatedRoutePrincipal");
    expect(route).toContain("enterPrivateCurrentSegmentOnlyRequestSchema");
    expect(route).toContain("service.enterCurrentSegmentOnly");
    expect(product).toContain("privateCurrentSegmentOnlyEffectPreviewVersion");
    expect(product).toContain("Use current conversation only");
    expect(`${service}\n${route}\n${product}`).not.toMatch(
      /expand_context|restore_context|provider[_-]native/i,
    );
    const migration = source(
      "drizzle/0097_ctx003a9_private_context_mode_authority.sql",
    );
    expect(migration).not.toMatch(
      /UPDATE\s+"private_continuity_eligibility_decisions"/,
    );
    expect(migration).not.toMatch(
      /DELETE FROM\s+"private_continuity_eligibility_decisions"/,
    );
  });
});
