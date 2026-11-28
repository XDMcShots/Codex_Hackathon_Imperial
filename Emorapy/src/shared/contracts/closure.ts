export const closureReasons = [
  "administrative_close",
  "paused_then_closed",
  "closed_for_safety",
  "declined",
  "invitation_expired",
  "withdrawn",
  "relationship_unlinked",
] as const;

export type ClosureReason = (typeof closureReasons)[number];

export type ClosureReferenceReadModel = Readonly<{
  id: string;
  version: number;
  status: string;
}>;

export type ClosureStageManifestReadModel = Readonly<{
  room: "present" | "absent";
  sharedFrame: "present" | "absent";
  agreement: "active" | "unresolved" | "absent";
  repairPlan: "active" | "cancelled" | "absent";
  sharedMemory: "present" | "absent";
}>;

export type ClosureReadModel = Readonly<{
  id: string;
  version: number;
  caseId: string;
  caseVersion: number;
  relationshipId: string;
  neutralTopic: string;
  reason: ClosureReason;
  publicCaseStatus: string;
  closedAt: string;
  minimumView: boolean;
  lineageStatus: "complete" | "legacy_incomplete";
  shared: Readonly<{
    stageManifest: ClosureStageManifestReadModel;
    sharedFrames: readonly ClosureReferenceReadModel[];
    agreements: readonly ClosureReferenceReadModel[];
    repairPlan: ClosureReferenceReadModel | null;
    sharedMemory: readonly ClosureReferenceReadModel[];
    consent: readonly ClosureReferenceReadModel[];
    unresolved: readonly ClosureReferenceReadModel[];
  }>;
  privateFollowUp: Readonly<{
    available: boolean;
    href: string | null;
  }>;
  availableActions: readonly (
    "continue_privately" | "open_private_follow_up" | "start_new_case"
  )[];
  export: Readonly<{
    available: false;
    label: "Export view";
    explanation: string;
  }>;
}>;

export type ClosureCommandReceipt = Readonly<{
  operationId: string;
  commandType: "case.close";
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

export type ClosureCommandResult = Readonly<{
  closure: ClosureReadModel;
  receipt: ClosureCommandReceipt;
}>;
