export const activityCatalogVersion = "activity_catalog_v1";

export type ActivityCatalogCandidate = Readonly<{
  id: string;
  version: 1;
  title: string;
  description: string;
  repairPurpose: string;
  conversationStructure: string;
  duration: string;
  costBand: string;
  locationMode: string;
  accessibility: string;
  preparation: readonly string[];
  cancellationRule: string;
  evidenceLimitation: string;
}>;

export const activityCatalog: readonly ActivityCatalogCandidate[] = [
  {
    id: "cook_simple_meal",
    version: 1,
    title: "Cook a simple meal together",
    description:
      "Prepare one familiar meal together, keeping the first part free from conflict discussion.",
    repairPurpose:
      "Practice low-pressure coordination before a short check-in about the current agreement.",
    conversationStructure:
      "Keep preparation task-focused, then choose whether to use a ten-minute check-in.",
    duration: "45-75 minutes",
    costBand: "Use ordinary groceries already planned where possible",
    locationMode: "Home",
    accessibility:
      "Choose seated preparation or divide tasks according to current energy and mobility.",
    preparation: [
      "Choose one familiar recipe",
      "Agree a stop signal before starting",
    ],
    cancellationRule:
      "Either person may stop or cancel without giving a reason.",
    evidenceLimitation:
      "Completing or enjoying this activity does not prove repair, safety, trust, or behavior change.",
  },
  {
    id: "short_parallel_walk",
    version: 1,
    title: "Take a short parallel walk",
    description:
      "Take a brief walk or equivalent low-intensity movement with no requirement to discuss the conflict.",
    repairPurpose:
      "Create a lower-intensity shared moment while preserving each person's option to stay quiet.",
    conversationStructure:
      "Conversation is optional; either person can request silence or end the activity.",
    duration: "15-30 minutes",
    costBand: "No purchase required",
    locationMode: "Local or indoor equivalent",
    accessibility:
      "Replace walking with an accessible seated, wheeled, or remote shared activity if preferred.",
    preparation: [
      "Choose an accessible route or equivalent",
      "Confirm a simple exit point",
    ],
    cancellationRule:
      "Either person may stop or cancel without giving a reason.",
    evidenceLimitation:
      "Participation does not imply forgiveness, agreement, reconciliation, or readiness for further discussion.",
  },
  {
    id: "ten_minute_planning_checkin",
    version: 1,
    title: "Hold a ten-minute planning check-in",
    description:
      "Review only the next practical coordination point and the current communication agreement.",
    repairPurpose:
      "Test whether one small future-facing coordination step feels workable to both people.",
    conversationStructure:
      "Five minutes each, no interruption, followed by an explicit option to stop without resolution.",
    duration: "10-15 minutes",
    costBand: "No purchase required",
    locationMode: "Home or remote",
    accessibility:
      "Use text, voice, or another mutually accessible communication mode.",
    preparation: [
      "Choose one practical topic",
      "Set a visible ten-minute limit",
    ],
    cancellationRule:
      "Either person may stop or cancel without giving a reason.",
    evidenceLimitation:
      "A calm check-in does not prove the issue is resolved or that the agreement is effective.",
  },
] as const;

export function findActivityCandidate(candidateId: string) {
  return (
    activityCatalog.find((candidate) => candidate.id === candidateId) ?? null
  );
}
