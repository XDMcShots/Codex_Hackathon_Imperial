import type { ActivityCandidateReadModel } from "@/shared/contracts/room";

export const repairMechanismRegistryVersion =
  "repair_mechanism_registry_v1" as const;

export const repairMechanismClasses = [
  "clarification_structure",
  "practical_coordination",
  "low_pressure_connection",
  "boundary_pause_review",
  "recognition_and_request",
  "shared_experiment",
  "direct_corrective_action",
  "neutral_continuation",
] as const;

export type RepairMechanismClass = (typeof repairMechanismClasses)[number];

type CandidateMechanism = Readonly<{
  kind: "candidate";
  mechanismId: string;
  version: 1;
  mechanismClass: Exclude<RepairMechanismClass, "neutral_continuation">;
  applicability: "context_agnostic" | "requires_typed_accountability_authority";
  selectionPriority: number;
  maximumDurationMinutes: 10 | 15 | 30;
  purchaseRequirement: "none" | "required";
  accessModes: readonly ("home" | "local" | "remote_async")[];
  participationMode: "conversation" | "shared_activity";
  intensity: "light" | "moderate";
  novelty: "familiar" | "small_new_idea";
  publicCandidate: ActivityCandidateReadModel;
}>;

type ContinuationMechanism = Readonly<{
  kind: "continuation";
  mechanismId: "continue_shared_conversation";
  version: 1;
  mechanismClass: "neutral_continuation";
  applicability: "context_agnostic";
  publicCandidate: null;
}>;

export type RepairMechanism = CandidateMechanism | ContinuationMechanism;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export const repairMechanismRegistry: readonly RepairMechanism[] = deepFreeze([
  {
    kind: "candidate",
    mechanismId: "clarify_one_practical_point",
    version: 1,
    mechanismClass: "clarification_structure",
    applicability: "context_agnostic",
    selectionPriority: 10,
    maximumDurationMinutes: 10,
    purchaseRequirement: "none",
    accessModes: ["home", "local", "remote_async"],
    participationMode: "conversation",
    intensity: "moderate",
    novelty: "familiar",
    publicCandidate: {
      id: "clarify_one_practical_point",
      version: 1,
      title: "Clarify one practical point",
      description:
        "Choose one practical point that would help the next step feel clearer, without trying to settle the whole disagreement.",
      repairPurpose:
        "Create a bounded structure for understanding one immediate coordination need.",
      conversationStructure:
        "Take up to four minutes each, reflect back what was heard, then decide whether to stop or name one next question.",
      duration: "10 minutes",
      costBand: "No purchase required",
      locationMode: "Home, local, or remote",
      accessibility:
        "Use text, voice, or another mutually accessible communication mode.",
      preparation: [
        "Choose one practical point only",
        "Agree that either person may pause",
      ],
      cancellationRule:
        "Either person may stop or cancel without giving a reason.",
      evidenceLimitation:
        "Clarifying one point does not prove agreement, responsibility, safety, or repair.",
    },
  },
  {
    kind: "candidate",
    mechanismId: "make_one_changed_plan_visible",
    version: 1,
    mechanismClass: "practical_coordination",
    applicability: "context_agnostic",
    selectionPriority: 20,
    maximumDurationMinutes: 10,
    purchaseRequirement: "none",
    accessModes: ["home", "local", "remote_async"],
    participationMode: "conversation",
    intensity: "moderate",
    novelty: "familiar",
    publicCandidate: {
      id: "make_one_changed_plan_visible",
      version: 1,
      title: "Make one changed plan visible",
      description:
        "Write down one current plan, what may change, and how either person will communicate the change.",
      repairPurpose:
        "Reduce avoidable uncertainty around one immediate coordination point.",
      conversationStructure:
        "Name the current plan, one likely change, and one brief update rule; leave disputed meaning unresolved.",
      duration: "10 minutes",
      costBand: "No purchase required",
      locationMode: "Home, local, or remote",
      accessibility:
        "Use a shared note, spoken summary, or another mutually accessible format.",
      preparation: [
        "Choose one current plan",
        "Keep the update rule short and reversible",
      ],
      cancellationRule:
        "Either person may stop or cancel without giving a reason.",
      evidenceLimitation:
        "A clearer plan does not resolve the underlying issue or prove future follow-through.",
    },
  },
  {
    kind: "candidate",
    mechanismId: "take_a_parallel_reset",
    version: 1,
    mechanismClass: "low_pressure_connection",
    applicability: "context_agnostic",
    selectionPriority: 30,
    maximumDurationMinutes: 10,
    purchaseRequirement: "none",
    accessModes: ["home", "local"],
    participationMode: "shared_activity",
    intensity: "light",
    novelty: "small_new_idea",
    publicCandidate: {
      id: "take_a_parallel_reset",
      version: 1,
      title: "Take a short parallel reset",
      description:
        "Spend a few quiet minutes in the same space doing a simple parallel activity, with no requirement to discuss the issue.",
      repairPurpose:
        "Offer a low-pressure shared pause before deciding whether to continue.",
      conversationStructure:
        "Conversation is optional; either person can request quiet or end the activity.",
      duration: "10 minutes",
      costBand: "No purchase required",
      locationMode: "Home or a mutually accessible local place",
      accessibility:
        "Choose any seated, standing, or low-movement parallel activity that works for both people.",
      preparation: [
        "Choose one simple parallel activity",
        "Confirm a clear stop signal",
      ],
      cancellationRule:
        "Either person may stop or cancel without giving a reason.",
      evidenceLimitation:
        "Sharing a calm moment does not imply forgiveness, agreement, or readiness for further discussion.",
    },
  },
  {
    kind: "candidate",
    mechanismId: "set_one_boundary_and_review_point",
    version: 1,
    mechanismClass: "boundary_pause_review",
    applicability: "context_agnostic",
    selectionPriority: 40,
    maximumDurationMinutes: 15,
    purchaseRequirement: "none",
    accessModes: ["home", "local", "remote_async"],
    participationMode: "conversation",
    intensity: "light",
    novelty: "familiar",
    publicCandidate: {
      id: "set_one_boundary_and_review_point",
      version: 1,
      title: "Set one boundary and a review point",
      description:
        "Name one temporary boundary and one time to check whether it still feels workable.",
      repairPurpose:
        "Protect room to pause while keeping any future review explicit and optional.",
      conversationStructure:
        "State the boundary in plain language, confirm what it does not decide, and choose whether to name a review point.",
      duration: "10-15 minutes",
      costBand: "No purchase required",
      locationMode: "Home, local, or remote",
      accessibility:
        "Use text, voice, or another mutually accessible communication mode.",
      preparation: [
        "Choose one temporary boundary",
        "Keep the review point optional and specific",
      ],
      cancellationRule:
        "Either person may stop; an existing safety or exit boundary remains available.",
      evidenceLimitation:
        "A temporary boundary or review point does not prove consent to later contact, safety, or repair.",
    },
  },
  {
    kind: "candidate",
    mechanismId: "share_one_appreciation_and_request",
    version: 1,
    mechanismClass: "recognition_and_request",
    applicability: "context_agnostic",
    selectionPriority: 50,
    maximumDurationMinutes: 15,
    purchaseRequirement: "none",
    accessModes: ["home", "local", "remote_async"],
    participationMode: "conversation",
    intensity: "moderate",
    novelty: "small_new_idea",
    publicCandidate: {
      id: "share_one_appreciation_and_request",
      version: 1,
      title: "Share one appreciation and one request",
      description:
        "Each person may name one specific thing they value and one small forward-looking request.",
      repairPurpose:
        "Pair recognition with a concrete, optional next-step request without requiring agreement about the past.",
      conversationStructure:
        "One appreciation and one request each, without rebuttal; either person may pass.",
      duration: "10-15 minutes",
      costBand: "No purchase required",
      locationMode: "Home, local, or remote",
      accessibility:
        "Use written, spoken, or assisted communication and allow additional response time.",
      preparation: [
        "Keep both statements specific",
        "Treat every request as open to revision or decline",
      ],
      cancellationRule:
        "Either person may pass, stop, or cancel without giving a reason.",
      evidenceLimitation:
        "An appreciation or request does not imply forgiveness, agreement, or an obligation to comply.",
    },
  },
  {
    kind: "candidate",
    mechanismId: "try_one_small_coordination_experiment",
    version: 1,
    mechanismClass: "shared_experiment",
    applicability: "context_agnostic",
    selectionPriority: 60,
    maximumDurationMinutes: 30,
    purchaseRequirement: "none",
    accessModes: ["home", "local"],
    participationMode: "shared_activity",
    intensity: "light",
    novelty: "small_new_idea",
    publicCandidate: {
      id: "try_one_small_coordination_experiment",
      version: 1,
      title: "Try one small coordination experiment",
      description:
        "Choose one low-stakes shared task and test a simpler way to coordinate it once.",
      repairPurpose:
        "Learn whether one reversible coordination change feels workable without turning it into a permanent rule.",
      conversationStructure:
        "Agree the task, the temporary rule, and a stop point; review only what was observable.",
      duration: "15-30 minutes",
      costBand: "No purchase required",
      locationMode: "Home or a mutually accessible local place",
      accessibility:
        "Choose a seated, low-movement, or divided task according to current access needs.",
      preparation: [
        "Choose one low-stakes task",
        "Make the experiment reversible",
      ],
      cancellationRule:
        "Either person may stop or cancel without giving a reason.",
      evidenceLimitation:
        "One successful attempt does not prove repair, reliability, or lasting behavior change.",
    },
  },
  {
    kind: "candidate",
    mechanismId: "name_one_corrective_step",
    version: 1,
    mechanismClass: "direct_corrective_action",
    applicability: "requires_typed_accountability_authority",
    selectionPriority: 70,
    maximumDurationMinutes: 10,
    purchaseRequirement: "none",
    accessModes: ["home", "local", "remote_async"],
    participationMode: "conversation",
    intensity: "moderate",
    novelty: "familiar",
    publicCandidate: {
      id: "name_one_corrective_step",
      version: 1,
      title: "Name one corrective step",
      description:
        "Use an already established shared accountability decision to name one bounded corrective action.",
      repairPurpose:
        "Turn current typed accountability authority into one reviewable next step.",
      conversationStructure:
        "Review the existing shared decision, propose one action, and preserve the option to revise or stop.",
      duration: "10 minutes",
      costBand: "No purchase required",
      locationMode: "Home, local, or remote",
      accessibility:
        "Use text, voice, or another mutually accessible communication mode.",
      preparation: [
        "Confirm the exact current shared authority",
        "Keep the corrective step bounded",
      ],
      cancellationRule:
        "Either person may stop; changing an established duty requires its own authority.",
      evidenceLimitation:
        "This direction is unavailable without exact typed accountability authority and never decides blame by itself.",
    },
  },
  {
    kind: "continuation",
    mechanismId: "continue_shared_conversation",
    version: 1,
    mechanismClass: "neutral_continuation",
    applicability: "context_agnostic",
    publicCandidate: null,
  },
] satisfies readonly RepairMechanism[]);
