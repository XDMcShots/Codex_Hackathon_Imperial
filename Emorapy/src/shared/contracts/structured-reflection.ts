export const structuredReflectionItemTypes = [
  "observation",
  "interpretation",
  "feeling",
  "need",
  "goal",
  "unknown",
] as const;

export type StructuredReflectionItemType =
  (typeof structuredReflectionItemTypes)[number];

export type StructuredReflectionItemReadModel = Readonly<{
  id: string;
  version: number;
  displayOrder: number;
  itemType: StructuredReflectionItemType;
  content: string;
  sourceType: "ai_suggested" | "owner_written" | "owner_correction";
  confirmationStatus: "proposed" | "confirmed" | "uncertain" | "rejected";
  uncertaintyLabel: "direct" | "tentative" | "unknown";
  sourceCaseVersion: number;
  sourceCurrent: boolean;
  eligibleForCapsule: boolean;
}>;

export type StructuredReflectionRunReadModel = Readonly<{
  id: string;
  sourceCaseVersion: number;
  status: "validated" | "withheld";
  failureKind: string | null;
  retryable: boolean;
}>;

export type StructuredReflectionReadModel = Readonly<{
  caseId: string;
  caseVersion: number;
  sourceText: string;
  items: readonly StructuredReflectionItemReadModel[];
  latestRun: StructuredReflectionRunReadModel | null;
  eligibleItemIds: readonly string[];
  availableActions: readonly (
    | "generate_proposals"
    | "add_owner_item"
    | "review_proposals"
    | "continue_without_ai"
  )[];
}>;
