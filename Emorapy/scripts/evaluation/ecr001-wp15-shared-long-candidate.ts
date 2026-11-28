import {
  buildEcr001Wp15LiveCandidateIdentity,
  ecr001Wp15LiveShortPriceExpiresAt,
  ecr001Wp15LiveShortPriceVersion,
  type Ecr001Wp15LiveTargetIdentity,
} from "./ecr001-wp15-live-short-candidate";
import type { CanonicalOpenAIProviderIdentityBinding } from "@/server/ai/openai/openai-provider-identity-binding";
import {
  ecr001Wp15SharedLongCandidatePolicy,
  ecr001Wp15SharedLongCaseId,
  ecr001Wp15SharedLongExactSourceCaseId,
  ecr001Wp15SharedLongExactSourceMaterial,
  ecr001Wp15SharedLongExactSourceMaterialDigest,
  ecr001Wp15SharedLongHistoryMaterial,
  ecr001Wp15SharedLongMaterialDigest,
  ecr001Wp15SharedLongPolicyDigest,
} from "./ecr001-wp15-shared-long-case-material";

const candidateSchemaVersion =
  "ecr001_wp15_live_shared_long_candidate/1" as const;
const digestPattern = /^[a-f0-9]{64}$/;

type Ecr001Wp15SharedLongCandidateBase = Readonly<{
  schemaVersion: typeof candidateSchemaVersion;
  sourceManifestDigest: string;
  sourceFileCount: number;
  policy: typeof ecr001Wp15SharedLongCandidatePolicy;
  policyDigest: typeof ecr001Wp15SharedLongPolicyDigest;
  targetDigest: string;
  identityBinding: CanonicalOpenAIProviderIdentityBinding;
  priceVersion: typeof ecr001Wp15LiveShortPriceVersion;
  priceExpiresAt: typeof ecr001Wp15LiveShortPriceExpiresAt;
}>;

export type Ecr001Wp15SharedLongCandidate =
  | (Ecr001Wp15SharedLongCandidateBase &
      Readonly<{
        caseId: typeof ecr001Wp15SharedLongCaseId;
        material: typeof ecr001Wp15SharedLongHistoryMaterial;
        materialDigest: typeof ecr001Wp15SharedLongMaterialDigest;
      }>)
  | (Ecr001Wp15SharedLongCandidateBase &
      Readonly<{
        caseSelection: typeof ecr001Wp15SharedLongExactSourceCaseId;
        caseId: typeof ecr001Wp15SharedLongExactSourceCaseId;
        material: typeof ecr001Wp15SharedLongExactSourceMaterial;
        materialDigest: typeof ecr001Wp15SharedLongExactSourceMaterialDigest;
      }>);

type BlockedReason = Extract<
  ReturnType<typeof buildEcr001Wp15LiveCandidateIdentity>,
  { status: "blocked" }
>["reason"] | "case_selection_invalid";

export type Ecr001Wp15SharedLongCandidateResult =
  | Readonly<{
      status: "ready";
      candidate: Ecr001Wp15SharedLongCandidate;
    }>
  | Readonly<{ status: "blocked"; reason: BlockedReason }>;

type Ecr001Wp15SharedLongDefaultCandidate = Extract<
  Ecr001Wp15SharedLongCandidate,
  { caseId: typeof ecr001Wp15SharedLongCaseId }
>;
type Ecr001Wp15SharedLongExactSourceCandidate = Extract<
  Ecr001Wp15SharedLongCandidate,
  { caseSelection: typeof ecr001Wp15SharedLongExactSourceCaseId }
>;
type Ecr001Wp15SharedLongCandidateInput = Readonly<{
  repositoryRoot: string;
  targetIdentity: Ecr001Wp15LiveTargetIdentity;
  now: Date;
  caseSelection?: string;
}>;

type Ecr001Wp15SharedLongDefaultCandidateResult =
  | Readonly<{
      status: "ready";
      candidate: Ecr001Wp15SharedLongDefaultCandidate;
    }>
  | Extract<Ecr001Wp15SharedLongCandidateResult, { status: "blocked" }>;
type Ecr001Wp15SharedLongExactSourceCandidateResult =
  | Readonly<{
      status: "ready";
      candidate: Ecr001Wp15SharedLongExactSourceCandidate;
    }>
  | Extract<Ecr001Wp15SharedLongCandidateResult, { status: "blocked" }>;

export type Ecr001Wp15SharedLongExpectedIdentity = Readonly<{
  caseId:
    | typeof ecr001Wp15SharedLongCaseId
    | typeof ecr001Wp15SharedLongExactSourceCaseId;
  sourceManifestDigest: string;
  targetDigest: string;
  credentialProfileLocatorDigest: string;
  materialDigest: string;
  policyDigest: string;
  priceVersion: typeof ecr001Wp15LiveShortPriceVersion;
}>;

export type Ecr001Wp15SharedLongIdentityCheck =
  | Readonly<{
      status: "matched";
      expectedScope: Ecr001Wp15SharedLongExpectedScope;
    }>
  | Readonly<{
      status: "blocked";
      reason:
        | "expected_identity_invalid"
        | "case_mismatch"
        | "source_manifest_mismatch"
        | "target_mismatch"
        | "credential_locator_mismatch"
        | "material_mismatch"
        | "policy_mismatch";
    }>;

export type Ecr001Wp15SharedLongExpectedScope = Readonly<{
  caseId:
    | typeof ecr001Wp15SharedLongCaseId
    | typeof ecr001Wp15SharedLongExactSourceCaseId;
  materialDigest: string;
  policyDigest: typeof ecr001Wp15SharedLongPolicyDigest;
  sourceManifestDigest: string;
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
  priceVersion: typeof ecr001Wp15LiveShortPriceVersion;
}>;

export function buildEcr001Wp15SharedLongCandidate(
  input: Ecr001Wp15SharedLongCandidateInput & { caseSelection?: undefined },
): Ecr001Wp15SharedLongDefaultCandidateResult;
export function buildEcr001Wp15SharedLongCandidate(
  input: Ecr001Wp15SharedLongCandidateInput & {
    caseSelection: typeof ecr001Wp15SharedLongExactSourceCaseId;
  },
): Ecr001Wp15SharedLongExactSourceCandidateResult;
export function buildEcr001Wp15SharedLongCandidate(
  input: Ecr001Wp15SharedLongCandidateInput,
): Ecr001Wp15SharedLongCandidateResult;
export function buildEcr001Wp15SharedLongCandidate(
  input: Ecr001Wp15SharedLongCandidateInput,
): Ecr001Wp15SharedLongCandidateResult {
  if (
    input.caseSelection !== undefined &&
    input.caseSelection !== ecr001Wp15SharedLongExactSourceCaseId
  ) {
    return Object.freeze({ status: "blocked", reason: "case_selection_invalid" });
  }

  const identity = buildEcr001Wp15LiveCandidateIdentity({
    repositoryRoot: input.repositoryRoot,
    targetIdentity: input.targetIdentity,
    now: input.now,
    sourceProfile: "shared_long",
  });
  if (identity.status !== "ready") return identity;

  const selectedExactSource =
    input.caseSelection === ecr001Wp15SharedLongExactSourceCaseId;
  const candidate = selectedExactSource
    ? Object.freeze({
        schemaVersion: candidateSchemaVersion,
        ...identity.identity,
        caseSelection: ecr001Wp15SharedLongExactSourceCaseId,
        caseId: ecr001Wp15SharedLongExactSourceCaseId,
        material: ecr001Wp15SharedLongExactSourceMaterial,
        materialDigest: ecr001Wp15SharedLongExactSourceMaterialDigest,
        policy: ecr001Wp15SharedLongCandidatePolicy,
        policyDigest: ecr001Wp15SharedLongPolicyDigest,
      })
    : Object.freeze({
        schemaVersion: candidateSchemaVersion,
        ...identity.identity,
        caseId: ecr001Wp15SharedLongCaseId,
        material: ecr001Wp15SharedLongHistoryMaterial,
        materialDigest: ecr001Wp15SharedLongMaterialDigest,
        policy: ecr001Wp15SharedLongCandidatePolicy,
        policyDigest: ecr001Wp15SharedLongPolicyDigest,
      });

  return Object.freeze({
    status: "ready",
    candidate,
  });
}

export function matchEcr001Wp15SharedLongExpectedIdentity(input: Readonly<{
  candidate: Ecr001Wp15SharedLongCandidate;
  expected: Ecr001Wp15SharedLongExpectedIdentity;
}>): Ecr001Wp15SharedLongIdentityCheck {
  if (
    !digestPattern.test(input.expected.sourceManifestDigest) ||
    !digestPattern.test(input.expected.targetDigest) ||
    !digestPattern.test(input.expected.credentialProfileLocatorDigest) ||
    !digestPattern.test(input.expected.materialDigest) ||
    !digestPattern.test(input.expected.policyDigest) ||
    (input.expected.caseId !== ecr001Wp15SharedLongCaseId &&
      input.expected.caseId !== ecr001Wp15SharedLongExactSourceCaseId) ||
    input.expected.priceVersion !== ecr001Wp15LiveShortPriceVersion
  ) {
    return Object.freeze({ status: "blocked", reason: "expected_identity_invalid" });
  }
  if (input.expected.caseId !== input.candidate.caseId) {
    return Object.freeze({ status: "blocked", reason: "case_mismatch" });
  }
  if (
    input.expected.sourceManifestDigest !==
    input.candidate.sourceManifestDigest
  ) {
    return Object.freeze({ status: "blocked", reason: "source_manifest_mismatch" });
  }
  if (input.expected.targetDigest !== input.candidate.targetDigest) {
    return Object.freeze({ status: "blocked", reason: "target_mismatch" });
  }
  if (
    input.expected.credentialProfileLocatorDigest !==
    input.candidate.identityBinding.credentialProfileLocatorDigest
  ) {
    return Object.freeze({ status: "blocked", reason: "credential_locator_mismatch" });
  }
  if (input.expected.materialDigest !== input.candidate.materialDigest) {
    return Object.freeze({ status: "blocked", reason: "material_mismatch" });
  }
  if (input.expected.policyDigest !== input.candidate.policyDigest) {
    return Object.freeze({ status: "blocked", reason: "policy_mismatch" });
  }
  if (input.expected.priceVersion !== input.candidate.priceVersion) {
    return Object.freeze({ status: "blocked", reason: "expected_identity_invalid" });
  }
  return Object.freeze({
    status: "matched",
    expectedScope: Object.freeze({
      caseId: input.candidate.caseId,
      materialDigest: input.candidate.materialDigest,
      policyDigest: input.candidate.policyDigest,
      sourceManifestDigest: input.candidate.sourceManifestDigest,
      projectKeyDigest: input.candidate.targetDigest,
      credentialProfileLocatorDigest:
        input.candidate.identityBinding.credentialProfileLocatorDigest,
      priceVersion: input.candidate.priceVersion,
    }),
  });
}
