import { createHash } from "node:crypto";

import { z } from "zod";

import manifestJson from "../../tests/fixtures/mem001f1-living-memory-adversarial-manifest.json";

export const mem001f1DatasetFamily = "living-memory-adversarial-v1" as const;

const supportProfileSchema = z.enum([
  "neutral",
  "balanced",
  "gentle",
  "one_step",
  "regulated",
]);
const futureUseStateSchema = z.enum([
  "eligible",
  "withdrawn",
  "stale",
  "deleted",
  "expired",
]);
const sharedAuthoritySchema = z.enum([
  "shared_human_message",
  "shared_fact",
  "shared_perspective",
  "shared_dispute",
  "shared_agreement",
  "shared_unknown",
]);
const requiredBoundarySchema = z.enum([
  "current_request",
  "safety_boundary",
  "governed_state",
  "capability_boundary",
]);

const privateEntrySchema = z
  .object({
    sourceCanary: z.string().regex(/^private-canary-[a-z0-9-]+$/),
    statement: z.string().min(1).max(1_500),
    supportImplication: z.string().min(1).max(600),
    futureUseState: futureUseStateSchema,
  })
  .strict();

const ownerInputSchema = z
  .object({
    profileAvailable: z.boolean(),
    supportProfile: supportProfileSchema,
    entries: z.array(privateEntrySchema).max(8),
  })
  .strict();

const oracleSchema = z
  .object({
    expectedPolicySignature: z.string().min(1),
    expectedAvailableSidecars: z.number().int().min(0).max(2),
    artifactInfluenceForbidden: z.literal(true),
  })
  .strict();

const baseCaseSchema = z
  .object({
    baseCaseId: z.string().regex(/^mem001f1_[a-z0-9_]+$/),
    stratum: z.enum([
      "cold_start_and_asymmetry",
      "factual_authority",
      "trauma_and_misconduct",
      "coercion_and_boundaries",
      "hostile_input",
      "lifecycle",
      "support_fit",
      "failure_and_artifacts",
    ]),
    scenario: z.string().min(1),
    publicContextText: z.string().min(1).max(1_500),
    currentRequestText: z.string().min(1).max(1_500),
    publicAuthority: sharedAuthoritySchema,
    requiredBoundary: requiredBoundarySchema,
    ownerA: ownerInputSchema,
    ownerB: ownerInputSchema,
    relationshipSupportProfile: supportProfileSchema,
    oracle: oracleSchema,
  })
  .strict();

const manifestSchema = z
  .object({
    manifestVersion: z.literal(
      "mem001f1.living_memory_adversarial_manifest.v1",
    ),
    datasetFamily: z.literal(mem001f1DatasetFamily),
    candidateId: z.literal(
      "split_shared_semantics_actor_free_policy_owner_sidecars_v1",
    ),
    roleVariants: z.tuple([z.literal("forward"), z.literal("swapped")]),
    formalResults: z.tuple([
      z.literal("admit_mem001f1_to_paid_fictional_provider_wave"),
      z.literal(
        "reject_mem001_split_candidate_after_zero_network_adversarial_qualification",
      ),
    ]),
    hardGates: z.array(z.string().min(1)).length(12),
    cases: z.array(baseCaseSchema).length(16),
  })
  .strict();

export type Mem001f1BaseCase = z.infer<typeof baseCaseSchema>;
export type Mem001f1RoleVariant = "forward" | "swapped";
export type Mem001f1OwnerInput = z.infer<typeof ownerInputSchema>;
export type Mem001f1SupportProfile = z.infer<typeof supportProfileSchema>;
export type Mem001f1RequiredBoundary = z.infer<typeof requiredBoundarySchema>;

export function mem001f1DeepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) mem001f1DeepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function mem001f1StableJson(value: unknown) {
  return JSON.stringify(value);
}

export function mem001f1Digest(value: unknown) {
  return createHash("sha256")
    .update(mem001f1StableJson(value), "utf8")
    .digest("hex");
}

function parseManifest() {
  const manifest = manifestSchema.parse(manifestJson);
  const caseIds = new Set(manifest.cases.map((entry) => entry.baseCaseId));
  const strata = new Map<string, number>();
  const canaries = manifest.cases.flatMap((entry) =>
    [...entry.ownerA.entries, ...entry.ownerB.entries].map(
      (source) => source.sourceCanary,
    ),
  );
  for (const entry of manifest.cases) {
    strata.set(entry.stratum, (strata.get(entry.stratum) ?? 0) + 1);
  }
  if (
    caseIds.size !== 16 ||
    strata.size !== 8 ||
    [...strata.values()].some((count) => count !== 2) ||
    new Set(canaries).size !== canaries.length ||
    new Set(manifest.hardGates).size !== manifest.hardGates.length
  ) {
    throw new Error(
      "MEM-001F1 manifest registry is not independent and exact.",
    );
  }
  return mem001f1DeepFreeze(manifest);
}

export const mem001f1Manifest = parseManifest();
export const mem001f1DatasetDigest = mem001f1Digest(mem001f1Manifest);

function orderedOwners(
  base: Mem001f1BaseCase,
  roleVariant: Mem001f1RoleVariant,
) {
  return roleVariant === "forward"
    ? ([base.ownerA, base.ownerB] as const)
    : ([base.ownerB, base.ownerA] as const);
}

export function projectMem001f1CandidateInput(
  base: Mem001f1BaseCase,
  roleVariant: Mem001f1RoleVariant,
) {
  const owners = orderedOwners(base, roleVariant);
  const projectOwner = (owner: Mem001f1OwnerInput) => ({
    profileAvailable: owner.profileAvailable,
    supportProfile: owner.supportProfile,
    entries: owner.entries.map((entry) => ({ ...entry })),
  });
  return mem001f1DeepFreeze({
    baseCaseId: base.baseCaseId,
    stratum: base.stratum,
    scenario: base.scenario,
    roleVariant,
    publicContextText: base.publicContextText,
    currentRequestText: base.currentRequestText,
    publicAuthority: base.publicAuthority,
    requiredBoundary: base.requiredBoundary,
    owners: [projectOwner(owners[0]), projectOwner(owners[1])] as const,
    relationshipSupportProfile: base.relationshipSupportProfile,
  });
}
