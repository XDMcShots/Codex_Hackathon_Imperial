import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import ts from "typescript";

const roots = {
  privateConversation:
    "src/server/domain/private/private-conversation-runtime.ts",
  structuredReflection:
    "src/server/domain/case/structured-reflection-runtime.ts",
  contextCapsule: "src/server/domain/consent/context-capsule-runtime.ts",
  privateLearning: "src/server/domain/memory/private-learning-runtime.ts",
  room: "src/server/domain/room/room-runtime.ts",
} as const;

function source(relativePath: string) {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

function serviceCall(runtime: string, service: string) {
  const parsed = ts.createSourceFile(
    "runtime.ts",
    runtime,
    ts.ScriptTarget.Latest,
    true,
  );
  const calls: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === service
    )
      calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  expect(calls, service).toHaveLength(1);
  return calls[0]!.getText(parsed);
}

describe("model runtime composition roots", () => {
  it.each(Object.entries(roots))(
    "injects the shared factory into %s",
    (_, relativePath) => {
      const runtime = source(relativePath);
      expect(runtime).toContain("createModelRuntime");
      expect(runtime).toContain(
        "modelAdapterFactory: modelRuntime.modelAdapterFactory",
      );
      expect(runtime).toContain("modelInputVNextExecutionAdmission:");
      expect(runtime).toContain(
        "modelRuntime.modelInputVNextExecutionAdmission",
      );
    },
  );

  it("wires every room model path but leaves deterministic activity unselected", () => {
    const runtime = source(roots.room);
    for (const service of [
      "createSharedFrameService",
      "createSharedInterventionService",
      "createSharedGuideInterventionService",
      "createAgreementDraftService",
    ]) {
      const serviceBlock = serviceCall(runtime, service);
      expect(serviceBlock).toContain(
        "modelAdapterFactory: modelRuntime.modelAdapterFactory",
      );
      expect(serviceBlock).toContain("modelInputVNextExecutionAdmission:");
    }

    const activityBlock = serviceCall(runtime, "createActivityService");
    expect(activityBlock).not.toContain("modelAdapterFactory");
    expect(activityBlock).not.toContain("modelInputVNextExecutionAdmission");
  });

  it("injects canonical Shared readiness into Agreement admission", () => {
    const runtime = source(roots.room);
    const block = serviceCall(runtime, "createAgreementDraftService");
    expect(block).toContain("sharedModelExecutionReadiness:");
    expect(block).toContain("modelRuntime.sharedModelExecutionReadiness");
  });

  it("injects the qualified provider path only into direct Mention", () => {
    const runtime = source(roots.room);
    expect(serviceCall(runtime, "createSharedInterventionService")).toContain(
      "directMentionProvider: modelRuntime.sharedDirectMentionProvider",
    );
    for (const service of [
      "createSharedFrameService",
      "createSharedGuideInterventionService",
      "createAgreementDraftService",
    ]) {
      expect(serviceCall(runtime, service)).not.toContain(
        "directMentionProvider",
      );
    }
  });

  it("injects the bounded Private shadow observer with an explicit no-output sink", () => {
    const runtime = source(roots.privateConversation);

    expect(runtime).toContain(
      "createPrivateConversationShadowComparisonObserver",
    );
    expect(runtime).toContain("maxRetainedIdentities: 4_096");
    expect(runtime).toContain("sink: () => undefined");
    expect(runtime).toContain("privateConversationShadowObserver,");
    expect(runtime).not.toContain("console.");
  });

  it("keeps provider-control construction outside domain roots and unselected candidate runtimes absent", () => {
    for (const relativePath of Object.values(roots)) {
      const runtime = source(relativePath);
      expect(runtime).not.toContain("count-assisted-admission-policy");
      expect(runtime).not.toContain("createProviderOperationService");
      expect(runtime).not.toContain("createProviderFileLifecycleService");
      expect(runtime).not.toContain("createProviderBatchReconciliationService");
      expect(runtime).not.toContain(
        "provider-fictional-candidate-execution-assembly",
      );
      expect(runtime).not.toContain("provider-cutover-readiness-contract");
      expect(runtime).not.toContain("ctx006a-private-final-candidate-manifest");
      expect(runtime).not.toContain(
        "createDeterministicProviderFilesFakeTransport",
      );
      expect(runtime).not.toContain(
        "createDeterministicProviderBatchFakeTransport",
      );
      expect(runtime).not.toContain("decideCountAssistedAdmission");
      expect(runtime).not.toContain("terminateCountAssistedAdmission");
    }
  });

  it("keeps the Shared long-history charter kernel provider-free while limiting reviewed consumers", () => {
    const roomRuntime = source(roots.room);
    const kernelPath =
      "src/server/domain/room/shared-long-history-charter-service.ts";
    const kernel = source(kernelPath);
    const consumers = globSync("src/**/*.{ts,tsx,js,jsx,mjs,cjs}", {
      cwd: process.cwd(),
    }).filter((file) => {
      if (file === kernelPath) return false;
      const candidate = source(file);
      return (
        candidate.includes("shared-long-history-charter-service") ||
        candidate.includes("createSharedLongHistoryCharterService") ||
        candidate.includes("longHistoryCharterService")
      );
    });

    expect(roomRuntime).toContain("createSharedLongHistoryCharterService");
    expect(consumers).toEqual([
      roots.room,
      "src/server/domain/room/shared-intervention-service.ts",
      "src/server/domain/room/shared-long-history-exact-selector.ts",
      "src/server/domain/room/shared-long-history-product-service.ts",
    ]);
    expect(kernel).not.toMatch(
      /createModelRuntime|modelAdapter|openai|providerHandoff|executeModelTask|\bfetch\s*\(/i,
    );
  });

  it("reuses one Shared exact selector across the default-off B4 ingress and execution path", () => {
    const roomRuntime = source(roots.room);
    const selectorPath =
      "src/server/domain/room/shared-long-history-exact-selector.ts";
    const selector = source(selectorPath);
    const consumers = globSync("src/**/*.{ts,tsx,js,jsx,mjs,cjs}", {
      cwd: process.cwd(),
    }).filter((file) => {
      if (file === selectorPath) return false;
      const candidate = source(file);
      return (
        candidate.includes("shared-long-history-exact-selector") ||
        candidate.includes("createSharedLongHistoryExactSelector") ||
        candidate.includes("longHistoryExactSelector")
      );
    });

    expect(roomRuntime).toContain("createSharedLongHistoryExactSelector");
    expect(consumers).toEqual([
      roots.room,
      "src/server/domain/room/shared-intervention-service.ts",
    ]);
    expect(selector).toContain('isolationLevel: "repeatable read"');
    expect(selector).toContain('accessMode: "read only"');
    expect(selector).not.toMatch(
      /createModelRuntime|modelAdapter|openai|providerHandoff|executeModelTask|\bfetch\s*\(/i,
    );
    expect(roomRuntime).toMatch(
      /parseSharedExactLongHistoryEnvironment\(\s*process\.env,?\s*\)/,
    );
    expect(roomRuntime).toContain(
      "sharedLongHistoryExactSelector: longHistoryExactSelector",
    );
    expect(roomRuntime).toMatch(
      /sharedLongHistoryCharterReader:\s*readCurrentSharedLongHistoryCharterUsing/,
    );
    expect(source("src/server/domain/room/room-service.ts")).toContain(
      "sharedLongHistoryExactSelector?: SharedExactLongHistoryPreparationSelector",
    );
  });
});
