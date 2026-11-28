import {
  sharedMemoryContextLimit,
  type SharedMemoryAuthority,
  type SharedMemoryEffect,
  type SharedMemoryTarget,
} from "@/shared/contracts/memory";
import { ApplicationError } from "@/shared/contracts/application-error";

const DAY_MS = 24 * 60 * 60 * 1_000;

const expectedEffects = {
  case_limited_perspective:
    "May inform Shared Facilitator output in this case until expiry or withdrawal.",
  durable_shared_perspective:
    "May inform Shared Facilitator output in current and future eligible cases for this relationship until expiry or withdrawal.",
  durable_shared_fact:
    "May inform Shared Facilitator output as a mutually accepted fact in current and future eligible cases for this relationship until expiry or withdrawal.",
  durable_shared_agreement:
    "May inform future support as a current commitment, not proof of compliance or relationship repair, until expiry or withdrawal.",
} as const satisfies Record<SharedMemoryTarget, string>;

export function sharedMemoryEffectFor(
  target: SharedMemoryTarget,
  createdAt: Date,
): SharedMemoryEffect {
  if (target === "case_limited_perspective") {
    return {
      audience: "case_participants",
      purpose: "repair_conversation",
      scope: "current_case",
      duration: "30_days_or_case_end",
      expectedEffect: expectedEffects[target],
      reviewAt: null,
      expiresAt: new Date(createdAt.getTime() + 30 * DAY_MS).toISOString(),
    };
  }
  return {
    audience: "relationship_participants",
    purpose: "future_relationship_support",
    scope: "current_relationship",
    duration: "90_days",
    expectedEffect: expectedEffects[target],
    reviewAt: new Date(createdAt.getTime() + 30 * DAY_MS).toISOString(),
    expiresAt: new Date(createdAt.getTime() + 90 * DAY_MS).toISOString(),
  };
}

export function claimTypeForTarget(
  target: SharedMemoryTarget,
): "source_perspective" | "fact" | "agreement" {
  if (target.endsWith("perspective")) return "source_perspective";
  if (target === "durable_shared_fact") return "fact";
  return "agreement";
}

export function activationAuthority(
  target: SharedMemoryTarget,
  decision: "source_approve" | "acknowledge" | "dispute_and_store" | "accept",
): SharedMemoryAuthority | null {
  if (target === "case_limited_perspective" && decision === "source_approve") {
    return "shared_perspective";
  }
  if (target === "durable_shared_perspective") {
    if (decision === "acknowledge") return "shared_perspective";
    if (decision === "dispute_and_store") return "shared_dispute";
    return null;
  }
  if (target === "durable_shared_fact" && decision === "accept") {
    return "shared_fact";
  }
  if (target === "durable_shared_agreement" && decision === "accept") {
    return "shared_agreement";
  }
  return null;
}

export function partnerDecisionSet(target: SharedMemoryTarget) {
  if (target === "case_limited_perspective") {
    return ["acknowledge", "dispute"] as const;
  }
  if (target === "durable_shared_perspective") {
    return ["acknowledge", "dispute_and_store", "decline"] as const;
  }
  if (target === "durable_shared_fact") {
    return ["accept", "decline"] as const;
  }
  if (target === "durable_shared_agreement") {
    return ["accept", "decline"] as const;
  }
  return [] as const;
}

export function validateSharedMemoryEffect(
  target: SharedMemoryTarget,
  effect: SharedMemoryEffect,
  createdAt: Date,
) {
  const expected = sharedMemoryEffectFor(target, createdAt);
  if (JSON.stringify(effect) !== JSON.stringify(expected)) {
    throw new ApplicationError("invalid_transition");
  }
}

export { sharedMemoryContextLimit };
