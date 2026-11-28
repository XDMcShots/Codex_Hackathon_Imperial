import { createHash } from "node:crypto";

import type {
  LivingMemoryAtom,
  LivingMemoryDependency,
  LivingMemoryState,
  LivingMemoryTarget,
  LivingMemoryVersionOrigin,
} from "@/shared/contracts/living-memory";
import { ApplicationError } from "@/shared/contracts/application-error";

export function hashLivingMemoryContent(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function dependencyIdentity(dependency: LivingMemoryDependency) {
  return [
    dependency.sourceKind,
    dependency.sourceId,
    dependency.sourceVersion,
  ].join(":");
}

export function assertLivingMemoryPolicy(
  input: Readonly<{
    target: LivingMemoryTarget;
    state: "provisional" | "active";
    versionOrigin: LivingMemoryVersionOrigin;
    atom: LivingMemoryAtom;
    dependencies: readonly LivingMemoryDependency[];
  }>,
) {
  const identities = input.dependencies.map(dependencyIdentity);
  if (new Set(identities).size !== identities.length) {
    throw new ApplicationError("invalid_request");
  }
  if (
    input.dependencies.filter(
      (dependency) => dependency.role === "primary_source",
    ).length !== 1
  ) {
    throw new ApplicationError("invalid_request");
  }

  if (
    input.versionOrigin.kind === "private_model_extracted" &&
    (input.target.scope !== "owner_private" ||
      (input.atom.assertionAuthority !== "owner_self_statement" &&
        input.atom.assertionAuthority !== "provisional_inference"))
  ) {
    throw new ApplicationError("invalid_request");
  }
  if (
    input.versionOrigin.kind === "owner_direct" &&
    input.target.scope === "owner_private" &&
    input.atom.assertionAuthority === "provisional_inference"
  ) {
    throw new ApplicationError("invalid_request");
  }
  if (
    input.versionOrigin.kind === "shared_model_extracted" &&
    (input.target.scope !== "relationship" ||
      input.atom.assertionAuthority !== "provisional_inference")
  ) {
    throw new ApplicationError("invalid_request");
  }

  const evidenceSources = new Set(
    input.dependencies
      .filter((dependency) => dependency.role !== "owner_confirmation")
      .map(dependencyIdentity),
  ).size;
  if (input.atom.sourceDiversity !== evidenceSources) {
    throw new ApplicationError("invalid_request");
  }

  const sortedPurposes = [...new Set(input.atom.purposes)].sort();
  const sortedConsumers = [...new Set(input.atom.consumers)].sort();
  if (
    sortedPurposes.length !== input.atom.purposes.length ||
    sortedConsumers.length !== input.atom.consumers.length
  ) {
    throw new ApplicationError("invalid_request");
  }

  if (input.target.scope === "owner_private") {
    if (input.target.ownerUserId !== input.target.subjectUserId) {
      throw new ApplicationError("invalid_request");
    }
    if (
      input.dependencies.some(
        (dependency) =>
          dependency.sourceOwnerUserId !== null &&
          dependency.sourceOwnerUserId !== input.target.ownerUserId,
      )
    ) {
      throw new ApplicationError("forbidden");
    }
    if (
      input.dependencies.some(
        (dependency) => dependency.sourceKind === "legacy_shared_memory",
      )
    ) {
      throw new ApplicationError("forbidden");
    }
    if (
      input.atom.assertionAuthority === "shared_visible_observation" ||
      input.atom.assertionAuthority === "bilateral_shared_fact" ||
      input.atom.assertionAuthority === "bilateral_shared_agreement"
    ) {
      throw new ApplicationError("invalid_request");
    }
    if (
      input.atom.purposes.includes("relationship_model_maintenance") ||
      input.atom.consumers.includes("relationship_model_compiler")
    ) {
      throw new ApplicationError("invalid_request");
    }
  } else {
    // MEM-001B has no bilateral promotion decision. Relationship-derived items
    // remain provisional until that later authority exists.
    if (input.state === "active") {
      throw new ApplicationError("consent_required");
    }
    if (
      !["relationship_support_pattern", "unresolved_hypothesis"].includes(
        input.atom.memoryClass,
      )
    ) {
      throw new ApplicationError("invalid_request");
    }
    if (
      input.atom.assertionAuthority !== "shared_visible_observation" &&
      input.atom.assertionAuthority !== "provisional_inference"
    ) {
      throw new ApplicationError("invalid_request");
    }
    const relationshipSourcesValid = input.dependencies.every((dependency) => {
      if (dependency.relationshipId !== input.target.relationshipId) {
        return false;
      }
      if (
        dependency.sourceKind === "room_message" ||
        dependency.sourceKind === "context_capsule"
      ) {
        return dependency.sourceOwnerUserId !== null;
      }
      return (
        dependency.sourceKind === "legacy_shared_memory" &&
        dependency.sourceOwnerUserId === null
      );
    });
    if (!relationshipSourcesValid) {
      throw new ApplicationError("forbidden");
    }
    if (
      input.atom.purposes.some(
        (purpose) =>
          purpose !== "relationship_model_maintenance" &&
          purpose !== "shared_support_adaptation",
      ) ||
      input.atom.consumers.some(
        (consumer) =>
          consumer !== "relationship_model_compiler" &&
          consumer !== "shared_relationship_support_compiler" &&
          consumer !== "participant_support_advisor" &&
          consumer !== "relationship_support_advisor",
      )
    ) {
      throw new ApplicationError("invalid_request");
    }
  }

  if (input.atom.assertionAuthority === "provisional_inference") {
    if (input.atom.sourceDiversity < 2) {
      throw new ApplicationError("invalid_request");
    }
    if (
      input.state === "active" &&
      !input.dependencies.some(
        (dependency) => dependency.role === "owner_confirmation",
      )
    ) {
      throw new ApplicationError("consent_required");
    }
  }

  const sensitive =
    input.atom.sensitivity === "high" ||
    input.atom.sensitivity === "restricted";
  if (
    sensitive &&
    input.atom.purposes.includes("shared_support_adaptation") &&
    input.target.scope === "owner_private" &&
    (input.state !== "active" ||
      !input.dependencies.some(
        (dependency) => dependency.role === "owner_confirmation",
      ))
  ) {
    throw new ApplicationError("consent_required");
  }
  if (
    input.atom.sensitivity === "restricted" &&
    input.atom.providerExposure !== "withheld"
  ) {
    throw new ApplicationError("invalid_request");
  }

  if (input.atom.timeHorizon === "episodic" && input.atom.expiresAt === null) {
    throw new ApplicationError("invalid_request");
  }
  if (input.atom.timeHorizon === "semantic" && input.atom.expiresAt !== null) {
    throw new ApplicationError("invalid_request");
  }
  if (
    input.atom.reviewAt !== null &&
    input.atom.expiresAt !== null &&
    Date.parse(input.atom.reviewAt) >= Date.parse(input.atom.expiresAt)
  ) {
    throw new ApplicationError("invalid_request");
  }
}

export function assertRelationshipSupportPatternActivationPolicy(
  input: Readonly<{
    target: Extract<LivingMemoryTarget, { scope: "relationship" }>;
    atom: LivingMemoryAtom;
    dependencies: readonly LivingMemoryDependency[];
    participantUserIds: readonly string[];
    acceptingUserIds: readonly string[];
    versionOrigin: LivingMemoryVersionOrigin;
  }>,
) {
  assertLivingMemoryPolicy({
    target: input.target,
    state: "provisional",
    versionOrigin: input.versionOrigin,
    atom: input.atom,
    dependencies: input.dependencies,
  });
  const participants = [...new Set(input.participantUserIds)].sort();
  const acceptors = [...new Set(input.acceptingUserIds)].sort();
  if (
    input.target.subjectUserId !== null ||
    participants.length !== 2 ||
    acceptors.length !== 2 ||
    participants.some((userId, index) => userId !== acceptors[index])
  ) {
    throw new ApplicationError("consent_required");
  }
  if (
    input.atom.memoryClass !== "relationship_support_pattern" ||
    !input.atom.purposes.includes("relationship_model_maintenance") ||
    !input.atom.purposes.includes("shared_support_adaptation") ||
    !input.atom.consumers.includes("relationship_model_compiler") ||
    !input.atom.consumers.includes("shared_relationship_support_compiler") ||
    !input.atom.consumers.includes("relationship_support_advisor") ||
    input.atom.consumers.includes("participant_support_advisor") ||
    input.atom.reviewAt === null
  ) {
    throw new ApplicationError("invalid_request");
  }
  if (
    input.atom.sensitivity === "restricted" &&
    input.atom.providerExposure !== "withheld"
  ) {
    throw new ApplicationError("invalid_request");
  }
}

export function nextLivingMemoryState(
  current: LivingMemoryState,
  action:
    "correct" | "promote" | "reject" | "withdraw" | "invalidate" | "expire",
): LivingMemoryState {
  if (
    action === "correct" &&
    (current === "active" || current === "provisional")
  ) {
    return current;
  }
  if (action === "promote" && current === "provisional") {
    return "active";
  }
  if (action === "reject" && current === "provisional") {
    return "rejected";
  }
  if (
    action === "withdraw" &&
    (current === "active" || current === "provisional")
  ) {
    return "withdrawn";
  }
  if (
    action === "invalidate" &&
    (current === "active" || current === "provisional")
  ) {
    return "invalidated";
  }
  if (
    action === "expire" &&
    (current === "active" || current === "provisional")
  ) {
    return "expired";
  }
  throw new ApplicationError("invalid_transition");
}
