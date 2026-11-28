import type { CapsuleClaimType } from "@/shared/contracts/context-capsule";
import type {
  SharedMemoryEffect,
  SharedMemoryItemReadModel,
  SharedMemoryPublicProposalReadModel,
} from "@/shared/contracts/memory";

// Plain labels for stored values shown in Room support panels (X2-04).

const capsuleClaimTypeLabels: Record<CapsuleClaimType, string> = {
  observation: "Observation",
  perspective: "Perspective",
  feeling: "Feeling",
  need: "Need",
  boundary: "Boundary",
  request: "Request",
  constraint: "Constraint",
  unknown: "Not sure yet",
};

export function capsuleClaimTypeLabel(value: CapsuleClaimType) {
  return capsuleClaimTypeLabels[value];
}

export function sharedMemoryScopeLabel(value: SharedMemoryEffect["scope"]) {
  return value === "current_case" ? "This Room only" : "Your relationship";
}

export function sharedMemoryKindLabel(
  value: SharedMemoryItemReadModel["claimType"],
) {
  return value === "source_perspective"
    ? "One person's perspective"
    : value === "fact"
      ? "A fact you both accept"
      : "An agreement you both made";
}

export function sharedMemoryDecisionLabel(
  value: SharedMemoryPublicProposalReadModel["requiredDecision"],
) {
  return value === "acknowledge_or_dispute"
    ? "Acknowledge or dispute"
    : "Accept or decline";
}

const itemStatusLabels: Record<SharedMemoryItemReadModel["status"], string> = {
  active: "Active",
  correction_pending: "Correction waiting",
  withdrawn: "Withdrawn",
  invalidated: "No longer valid",
  expired: "Expired",
};

export function sharedMemoryItemStatusLabel(
  value: SharedMemoryItemReadModel["status"],
) {
  return itemStatusLabels[value];
}

const acknowledgmentLabels: Record<
  SharedMemoryItemReadModel["acknowledgment"],
  string
> = {
  pending: "Not yet acknowledged",
  acknowledged: "Acknowledged",
  disputed: "Disputed",
  accepted: "Accepted",
};

export function sharedMemoryAcknowledgmentLabel(
  value: SharedMemoryItemReadModel["acknowledgment"],
) {
  return acknowledgmentLabels[value];
}

// Exact versions stay in the data; people see only whether wording changed.
export function sharedSourceRevisionLabel(version: number) {
  return version > 1 ? "Corrected" : null;
}

export function sharedProposalRevisionLabel(version: number) {
  return version > 1 ? "Edited" : null;
}
