import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { format } from "prettier";

import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";

import {
  createCtx006a3EvaluationProjection,
  ctx006a3HoldoutScenarios,
  projectCtx006a3CandidateScenario,
} from "./ctx006a3-private-cap48-independent-holdout";
import { stableJson } from "./ctx006a1-private-baseline";
import { ctx006a5ForbiddenProviderEnvironmentNames } from "./ctx006a5-private-provider-native-roundtrip";
import {
  buildCtx006b1cServerSideRequest,
  buildCtx006b1cStandaloneCompactRequest,
  createCtx006b1cPressureFixtureInput,
  ctx006b1cBenchmarkProfile,
  ctx006b1cCompactThreshold,
  ctx006b1cOfficialContract,
  ctx006b1cPressureFixtures,
  ctx006b1cPricing,
  ctx006b1cProfileVersion,
  ctx006b1cReplayCeiling,
  ctx006b1cTargetProfile,
  deepFreezeCtx006b1c,
  evaluateCtx006b1cPressureFixture,
} from "./ctx006b1c-private-compact-luna-contract";

export * from "./ctx006b1c-private-compact-luna-contract";

export const ctx006b1cReportVersion =
  "ctx006b1c.private_compact_luna_qualification_report.v1" as const;
export const ctx006b1cPlanningSpendCeilingUsd = 20 as const;
export const ctx006b1cDecision =
  "supersede_unapproved_ctx006b_package_v3_with_staged_compact_first_luna_high_target_default_qualification" as const;

const controlBindings = Object.freeze([
  [
    "ctx006a_parent",
    "tests/fixtures/ctx006a-private-final-candidate-manifest-report.json",
    "d28ae6a39aad7ee45e9cb3262fdf5d26f46ff142c88f7144267a66b6848c1888",
  ],
  [
    "ctx006a6",
    "tests/fixtures/ctx006a6-private-provider-replay-operational-report.json",
    "ce1b8fe3021003d6c02a0708120b88e791017ddfd041ee49c7dd4667fba96bfb",
  ],
  [
    "ctx006b0",
    "tests/fixtures/ctx006b0-private-paid-authorization-package-report.json",
    "d400ed056aa00493de29c2f4a921d955aabadb73f9107905e069e9ebb58ad69b",
  ],
  [
    "ctx006b1a",
    "tests/fixtures/ctx006b1a-solo-founder-review-authorization-package-report.json",
    "65d7befb3c3bff078fc970f1d53a80f22c604ab6520da876155394953382fa52",
  ],
  [
    "ctx006b1b",
    "tests/fixtures/ctx006b1-private-paid-wave-execution-gate-report.json",
    "2ee662d95a7f6a535b37d9665bbda2c0be7bc3b78bb95153a600b4c660f6bb9b",
  ],
] as const);

const callGraph = Object.freeze({
  inputTokenCountCalls: 18,
  metadataPreflightCalls: 4,
  solStandardResponseCalls: 20,
  solStandaloneCompactCalls: 2,
  lunaStandardResponseCalls: 6,
  contentBearingCallCeiling: 28,
  totalProviderOperationCeiling: 50,
});

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function modeledWorstCaseCostUsd() {
  const inputTokens = ctx006b1cReplayCeiling;
  const responseOutputTokens = 800;
  const compactOutputTokens = ctx006b1cOfficialContract.lunaMaxOutputTokens;
  const solResponses =
    (callGraph.solStandardResponseCalls *
      (inputTokens * ctx006b1cPricing.shortContext.sol.input +
        responseOutputTokens * ctx006b1cPricing.shortContext.sol.output)) /
    1_000_000;
  const solCompact =
    (callGraph.solStandaloneCompactCalls *
      (inputTokens * ctx006b1cPricing.shortContext.sol.input +
        compactOutputTokens * ctx006b1cPricing.shortContext.sol.output)) /
    1_000_000;
  const lunaResponses =
    (callGraph.lunaStandardResponseCalls *
      (inputTokens * ctx006b1cPricing.shortContext.luna.input +
        responseOutputTokens * ctx006b1cPricing.shortContext.luna.output)) /
    1_000_000;
  const subtotal = solResponses + solCompact + lunaResponses;
  return Number((subtotal * 1.1).toFixed(6));
}

function selectedPilotScenarios() {
  return [50, 100, 300].flatMap((historyLength) =>
    ["owner_a", "owner_b"].map((roleVariant) => {
      const scenario = ctx006a3HoldoutScenarios.find(
        (candidate) =>
          candidate.historyLength === historyLength &&
          candidate.roleVariant === roleVariant,
      );
      if (!scenario) throw new Error("CTX-006B1C pilot stratum unavailable.");
      return scenario;
    }),
  );
}

export function assertCtx006b1cImmutableControls(root = process.cwd()) {
  for (const [controlId, path, expected] of controlBindings) {
    if (sha256File(resolve(root, path)) !== expected) {
      throw new Error(`CTX-006B1C immutable control drifted: ${controlId}`);
    }
  }
}

export function assertCtx006b1cZeroNetworkEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
) {
  for (const name of ctx006a5ForbiddenProviderEnvironmentNames) {
    if (environment[name]?.trim()) {
      throw new Error(`CTX-006B1C forbids ambient provider credential: ${name}`);
    }
  }
}

export function generateCtx006b1cReport() {
  assertCtx006b1cImmutableControls();
  const scenarios = selectedPilotScenarios();
  const byCaseId = new Map(scenarios.map((scenario) => [scenario.caseId, scenario]));
  const projections = scenarios.map((scenario) =>
    createCtx006a3EvaluationProjection(
      projectCtx006a3CandidateScenario(scenario),
      24,
    ),
  );
  const requestEvidence = projections.flatMap((projection) =>
    (["qualification_benchmark", "target_default"] as const).map((role) => {
      const scenario = byCaseId.get(projection.caseId);
      if (!scenario) throw new Error("CTX-006B1C pilot lookup drifted.");
      const server = buildCtx006b1cServerSideRequest({ projection, role });
      const standalone = buildCtx006b1cStandaloneCompactRequest({
        projection,
        role,
      });
      return {
        caseId: projection.caseId,
        historyLength: scenario.historyLength,
        roleVariant: scenario.roleVariant,
        modelRole: role,
        serverSideRequestDigest: contentFreeCanonicalDigest(
          "emorapy.ctx006b1c_server_request.v1",
          server.request,
        ),
        standaloneRequestDigest: contentFreeCanonicalDigest(
          "emorapy.ctx006b1c_standalone_request.v1",
          standalone.request,
        ),
        exactOverlayDigest: server.exactOverlayDigest,
        exactOverlaySourceCount: server.exactOverlaySourceCount,
        currentSourceId: server.currentSourceId,
        oracleExcluded: !stableJson(server.request).includes(scenario.oracle.sentinel),
      };
    }),
  );
  const modeledCost = modeledWorstCaseCostUsd();
  if (
    modeledCost > ctx006b1cPlanningSpendCeilingUsd ||
    requestEvidence.some((entry) => !entry.oracleExcluded) ||
    ctx006b1cPressureFixtures.some(
      (fixture) =>
        evaluateCtx006b1cPressureFixture(fixture) !==
        fixture.expectedCompactionEligible,
    )
  ) {
    throw new Error("CTX-006B1C qualification gate failed.");
  }
  return deepFreezeCtx006b1c({
    reportVersion: ctx006b1cReportVersion,
    profileVersion: ctx006b1cProfileVersion,
    decision: ctx006b1cDecision,
    controls: controlBindings.map(([controlId, path]) => ({
      controlId,
      reportFileSha256: sha256File(resolve(process.cwd(), path)),
    })),
    officialContract: ctx006b1cOfficialContract,
    pricing: ctx006b1cPricing,
    profiles: {
      targetDefault: {
        model: "gpt-5.6-luna",
        reasoningEffort: "high",
        digest: ctx006b1cTargetProfile.digest,
        activationAuthority: false,
      },
      benchmark: {
        model: "gpt-5.6-sol",
        reasoningEffort: "medium",
        digest: ctx006b1cBenchmarkProfile.digest,
        productionDefaultCandidate: false,
      },
    },
    compactContract: {
      primary: "server_side_context_management",
      comparator: "standalone_responses_compact",
      compactThreshold: ctx006b1cCompactThreshold,
      replayCeiling: ctx006b1cReplayCeiling,
      triggerBasis: "conservative_estimate_requires_provider_rendered_confirmation",
      exactOverlayAlwaysPresent: true,
      opaqueStateAuthority: "continuity_only",
      completeOutputReplay: true,
      wholeHeadInvalidation: true,
      productionProviderProfileMutated: false,
    },
    pressureFixtures: ctx006b1cPressureFixtures.map((fixture) => {
      const built = createCtx006b1cPressureFixtureInput(fixture);
      return {
        ...fixture,
        canonicalBytes: built.canonicalBytes,
        inputDigest: built.inputDigest,
      };
    }),
    pilot: {
      datasetFamily: "ctx-long-v1",
      evaluatedHistoryCount: scenarios.length,
      historyLengths: [50, 100, 300],
      roleVariants: ["owner_a", "owner_b"],
      callGraph,
      modeledWorstCaseCostUsd: modeledCost,
      planningSpendCeilingUsd: ctx006b1cPlanningSpendCeilingUsd,
      unallocatedRiskReserveUsd: Number(
        (ctx006b1cPlanningSpendCeilingUsd - modeledCost).toFixed(6),
      ),
      spendAuthorized: false,
    },
    claimLimits: {
      fictionalDataOnly: true,
      zeroNetwork: true,
      providerCallsPerformed: 0,
      actualCompactionObserved: false,
      actualModelQualityMeasured: false,
      productionRuntimeChanged: false,
      productionSchemaChanged: false,
      currentCap24AuthorityChanged: false,
      paidExecutionAuthorized: false,
    },
    requestEvidence: {
      evaluatedRequestCount: requestEvidence.length,
      evidenceDigest: contentFreeCanonicalDigest(
        "emorapy.ctx006b1c_request_evidence.v1",
        requestEvidence,
      ),
      oracleExcludedCount: requestEvidence.filter((entry) => entry.oracleExcluded)
        .length,
      currentSourceRetentionCount: requestEvidence.filter(
        (entry) => entry.currentSourceId.length > 0,
      ).length,
      exactOverlaySourceCounts: [
        ...new Set(requestEvidence.map((entry) => entry.exactOverlaySourceCount)),
      ].sort((left, right) => left - right),
      modelRoles: ["qualification_benchmark", "target_default"],
    },
  });
}

export type Ctx006b1cReport = ReturnType<typeof generateCtx006b1cReport>;

export async function renderCtx006b1cReport(report: Ctx006b1cReport) {
  return format(`${stableJson(report)}\n`, { parser: "json" });
}
