import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { format } from "prettier";

import { parseRepairPlanCoDesignEnvironment } from "@/server/config/repair-plan-co-design-environment";
import {
  repairMechanismRegistryDigest,
  repairPlanContextualSelectionPolicyDigest,
} from "@/server/domain/room/repair-plan-contextual-selector";
import manifestJson from "../../tests/fixtures/rp001c2-repair-plan-contextual-runtime-manifest.json";

export const rp001c2ReportVersion =
  "rp001c2.repair_plan_contextual_runtime_report.v1" as const;

const ambientCredentialNames = [
  "OPENAI_API_KEY",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "AZURE_OPENAI_API_KEY",
] as const;

type RuntimeManifest = Readonly<{
  manifestVersion: string;
  selectorAuthority: Readonly<{
    registryVersion: string;
    registryDigest: string;
    policyVersion: string;
    policyDigest: string;
  }>;
  runtimeModes: readonly string[];
  runtimeSourcePaths: readonly string[];
  requiredGates: readonly string[];
  forbiddenSourcePatterns: readonly string[];
  formalResults: readonly string[];
}>;

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function parseManifest(): RuntimeManifest {
  const manifest = manifestJson as RuntimeManifest;
  const unique = (values: readonly string[]) =>
    new Set(values).size === values.length;
  if (
    manifest.manifestVersion !==
      "rp001c2.repair_plan_contextual_runtime_manifest.v1" ||
    manifest.runtimeSourcePaths.length !== 13 ||
    manifest.requiredGates.length !== 16 ||
    !unique(manifest.runtimeSourcePaths) ||
    !unique(manifest.requiredGates) ||
    !unique(manifest.forbiddenSourcePatterns)
  ) {
    throw new Error("RP-001C2 runtime manifest shape drifted.");
  }
  return Object.freeze(manifest);
}

export const rp001c2RuntimeManifest = parseManifest();

export function assertRp001c2ZeroNetworkEnvironment(
  environment: NodeJS.ProcessEnv,
) {
  for (const name of ambientCredentialNames) {
    if (environment[name]?.trim()) {
      throw new Error(`RP-001C2 forbids ambient provider credential: ${name}`);
    }
  }
}

function runtimeSourceReport() {
  return rp001c2RuntimeManifest.runtimeSourcePaths.map((path) => {
    const source = readFileSync(resolve(process.cwd(), path), "utf8");
    const forbiddenPatternCount =
      rp001c2RuntimeManifest.forbiddenSourcePatterns.filter((pattern) =>
        source.includes(pattern),
      ).length;
    return {
      path,
      sourceDigest: digest(source),
      forbiddenPatternCount,
    };
  });
}

export function generateRp001c2Report() {
  const runtimeSources = runtimeSourceReport();
  const parsedModes = [
    parseRepairPlanCoDesignEnvironment({}).mode,
    parseRepairPlanCoDesignEnvironment({
      REPAIR_PLAN_CO_DESIGN_V1: "enabled",
    }).mode,
    parseRepairPlanCoDesignEnvironment({
      REPAIR_PLAN_CO_DESIGN_V1: "contextual",
    }).mode,
  ];
  const selectorAuthorityValid =
    rp001c2RuntimeManifest.selectorAuthority.registryVersion ===
      "repair_mechanism_registry_v1" &&
    rp001c2RuntimeManifest.selectorAuthority.registryDigest ===
      repairMechanismRegistryDigest &&
    rp001c2RuntimeManifest.selectorAuthority.policyVersion ===
      "repair_plan_contextual_selection_v1" &&
    rp001c2RuntimeManifest.selectorAuthority.policyDigest ===
      repairPlanContextualSelectionPolicyDigest;
  const runtimeModesValid =
    JSON.stringify(parsedModes) ===
    JSON.stringify(rp001c2RuntimeManifest.runtimeModes);
  const zeroNetworkSourceBoundary = runtimeSources.every(
    (source) => source.forbiddenPatternCount === 0,
  );
  const passes =
    selectorAuthorityValid && runtimeModesValid && zeroNetworkSourceBoundary;

  return Object.freeze({
    reportVersion: rp001c2ReportVersion,
    manifestVersion: rp001c2RuntimeManifest.manifestVersion,
    manifestDigest: digest(JSON.stringify(rp001c2RuntimeManifest)),
    selectorAuthority: rp001c2RuntimeManifest.selectorAuthority,
    runtimeModes: parsedModes,
    requiredGateCount: rp001c2RuntimeManifest.requiredGates.length,
    requiredGates: rp001c2RuntimeManifest.requiredGates,
    runtimeSources,
    summary: {
      selectorAuthorityValid,
      runtimeModesValid,
      zeroNetworkSourceBoundary,
      providerCallCount: 0,
      decision: passes
        ? "admit_repair_plan_contextual_runtime_v1"
        : "reject_repair_plan_contextual_runtime_v1_keep_fixed_catalog",
    },
  });
}

export async function renderRp001c2Report() {
  return format(JSON.stringify(generateRp001c2Report()), {
    parser: "json",
    endOfLine: "lf",
  });
}
