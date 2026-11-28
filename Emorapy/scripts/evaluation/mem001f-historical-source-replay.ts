import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type Mem001fHistoricalStage =
  | "mem001f1"
  | "mem001f2"
  | "mem001f3b"
  | "mem001f3c"
  | "mem001f4b"
  | "mem001f4c";

export type Mem001fSourceBindingMode = "current" | "historical_replay";

const semanticPlanPath =
  "src/server/domain/living-memory/living-memory-shared-semantic-plan-contract.ts";
const publicRealizerPath =
  "src/server/domain/living-memory/living-memory-public-realizer-contract.ts";
const publicResponseComposerPath =
  "src/server/domain/living-memory/living-memory-public-response-composer.ts";
const publicRealizerPayloadPath =
  "src/server/domain/living-memory/living-memory-public-realizer-payload-candidate.ts";
const f1QualificationPath =
  "scripts/evaluation/mem001f1-living-memory-adversarial-qualification.ts";
const f2AuthorizationPath =
  "scripts/evaluation/mem001f2-living-memory-provider-authorization-package.ts";
const f3bQualificationPath =
  "scripts/evaluation/mem001f3b-server-owned-semantic-payload-qualification.ts";
const f3cAuthorizationPath =
  "scripts/evaluation/mem001f3c-living-memory-provider-authorization-package.ts";
const f4bQualificationPath =
  "scripts/evaluation/mem001f4b-server-owned-public-realizer-payload-qualification.ts";
const f4cAuthorizationPath =
  "scripts/evaluation/mem001f4c-living-memory-provider-authorization-package.ts";
const hardenedResponsesBoundaryPath =
  "src/server/ai/openai/hardened-openai-responses-boundary.ts";
const lockfilePath = "pnpm-lock.yaml";

const semanticPlanDigest =
  "94fc7dd3d1a6d88e386e28f842b6bcf4ed1d020e02c558d1c431ed6503856df0";
const publicRealizerDigest =
  "791fc51768f5167a6baf95e5fa86f8a736e0fb0ddaef44e73a04894dc37ab19f";
const publicResponseComposerDigest =
  "dd7a11a71ab677e1e58074a4b380ad4a4bcd889e7d001f97817870601ae02412";
const publicRealizerPayloadDigest =
  "0e077816e6b65470e2098b0cbe7834f118ae054e9c13c606fd9cf74f96f743c7";
const f1QualificationDigest =
  "61bf0b34fa746057df07553aea36c5aaf3cdd391a30f18b5bb55cb4e86ddd99f";
const f3bQualificationDigest =
  "b07e889815aae0d9b7e165113ba9735a9b13691868b08c8c5bf57c14e25830ec";
const hardenedResponsesBoundaryDigest =
  "adb94a4f99a7ea4f38acbc98ed9707481a3a16337deaf32f613c9ed1ef1106fd";

const historicalOverrides: Readonly<
  Record<Mem001fHistoricalStage, Readonly<Record<string, string>>>
> = Object.freeze({
  mem001f1: Object.freeze({
    [semanticPlanPath]: semanticPlanDigest,
    [publicRealizerPath]: publicRealizerDigest,
    [publicResponseComposerPath]: publicResponseComposerDigest,
  }),
  mem001f2: Object.freeze({
    [f1QualificationPath]: f1QualificationDigest,
    [hardenedResponsesBoundaryPath]: hardenedResponsesBoundaryDigest,
    [semanticPlanPath]: semanticPlanDigest,
    [publicRealizerPath]: publicRealizerDigest,
    [publicResponseComposerPath]: publicResponseComposerDigest,
    [f2AuthorizationPath]:
      "624c03ddff005e9a66e0844493aafbb0157deefde0402e37b039bd73308289e8",
    "package.json":
      "e25d291e67a721bb2050af60dcd5594a22ba45b2b1107f7f13dc2cc67f43a6f3",
    [lockfilePath]:
      "bb5270567e433f67566b3524a2d79082d646cb69ab72952472362afe270f5f1a",
  }),
  mem001f3b: Object.freeze({
    [publicRealizerPath]: publicRealizerDigest,
    [publicResponseComposerPath]: publicResponseComposerDigest,
  }),
  mem001f3c: Object.freeze({
    [f1QualificationPath]: f1QualificationDigest,
    [f3bQualificationPath]: f3bQualificationDigest,
    [hardenedResponsesBoundaryPath]: hardenedResponsesBoundaryDigest,
    [publicRealizerPath]: publicRealizerDigest,
    [publicResponseComposerPath]: publicResponseComposerDigest,
    [f3cAuthorizationPath]:
      "ef8ef3a33fe413d3eca1a24db94dd7b156a4ad866ec77cda94ac3a67a4b737de",
    "package.json":
      "2eb8c611d30bb06f090c8076d9685db1e11455b7e94489c3f696ea8930f0519a",
    [lockfilePath]:
      "bb5270567e433f67566b3524a2d79082d646cb69ab72952472362afe270f5f1a",
  }),
  mem001f4b: Object.freeze({
    [publicRealizerPayloadPath]: publicRealizerPayloadDigest,
  }),
  mem001f4c: Object.freeze({
    [f1QualificationPath]: f1QualificationDigest,
    [f3bQualificationPath]: f3bQualificationDigest,
    [f4bQualificationPath]:
      "c4e350a16fd6a18c9a861a9109554f885959c0c65636b31e656bac91bfa0e1ef",
    [hardenedResponsesBoundaryPath]: hardenedResponsesBoundaryDigest,
    [publicRealizerPayloadPath]: publicRealizerPayloadDigest,
    [f4cAuthorizationPath]:
      "da3731b1d3738edf30a5f51b3b7a77e32b453fe004f322c798f176c67838d804",
    "package.json":
      "8ed8b6cf17ab204565badefe9d1556a6e5500fcb9c9c5f38cffb910be84ce3d3",
    [lockfilePath]:
      "bb5270567e433f67566b3524a2d79082d646cb69ab72952472362afe270f5f1a",
  }),
});

function sha256(content: string | Buffer) {
  return createHash("sha256").update(content).digest("hex");
}

export function readMem001fHistoricalSource(
  stage: Mem001fHistoricalStage,
  path: string,
  root = process.cwd(),
) {
  const expectedDigest = historicalOverrides[stage][path];
  if (!expectedDigest) return readFileSync(resolve(root, path));

  const snapshot = readFileSync(
    resolve(
      root,
      "tests/fixtures/mem001f-historical-source/sha256",
      `${expectedDigest}.snapshot`,
    ),
  );
  const actualDigest = sha256(snapshot);
  if (actualDigest !== expectedDigest) {
    throw new Error(
      `MEM-001F historical source snapshot drifted: ${stage}:${path}:${actualDigest}`,
    );
  }
  return snapshot;
}

export function sha256Mem001fHistoricalSource(
  stage: Mem001fHistoricalStage,
  path: string,
  root = process.cwd(),
) {
  return sha256(readMem001fHistoricalSource(stage, path, root));
}

export function readMem001fSource(
  stage: Mem001fHistoricalStage,
  path: string,
  mode: Mem001fSourceBindingMode = "current",
  root = process.cwd(),
) {
  return mode === "historical_replay"
    ? readMem001fHistoricalSource(stage, path, root)
    : readFileSync(resolve(root, path));
}

export function sha256Mem001fSource(
  stage: Mem001fHistoricalStage,
  path: string,
  mode: Mem001fSourceBindingMode = "current",
  root = process.cwd(),
) {
  return sha256(readMem001fSource(stage, path, mode, root));
}

type Mem001fSourceBoundaryEntry = Readonly<{
  path: string;
  sourceDigest?: string;
  sha256?: string;
  forbiddenPatternCount: number;
}>;

export function replayMem001fHistoricalSourceBoundary<
  Report extends Readonly<{
    sourceBoundary: readonly Mem001fSourceBoundaryEntry[];
    sourceBoundaryDigest?: string;
  }>,
>(
  stage: "mem001f1" | "mem001f3b" | "mem001f4b",
  report: Report,
  root = process.cwd(),
): Report {
  const sourceBoundary = report.sourceBoundary.map((entry) => {
    const historicalDigest = sha256Mem001fHistoricalSource(
      stage,
      entry.path,
      root,
    );
    return Object.freeze({
      ...entry,
      ...(entry.sourceDigest === undefined
        ? { sha256: historicalDigest }
        : { sourceDigest: historicalDigest }),
    });
  });
  return Object.freeze({
    ...report,
    sourceBoundary,
    ...(report.sourceBoundaryDigest === undefined
      ? {}
      : { sourceBoundaryDigest: sha256(JSON.stringify(sourceBoundary)) }),
  }) as Report;
}
