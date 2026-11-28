export const safetyPrivateBoundary =
  "Only you can see whether you open, dismiss, or activate this private check. EMORAPY does not share a reason or identify who changed shared availability.";

export const safetyLimitations = [
  "EMORAPY does not know your location.",
  "EMORAPY is not an emergency or professional-support service.",
  "EMORAPY does not contact anyone on your behalf.",
  "EMORAPY cannot verify which local resources are available to you.",
] as const;

export const safetyHoldCopy =
  "Shared activity has stopped. No reason or participant identity is shown. Each person can continue privately.";

export type SafetyState = "ordinary_flow" | "private_check" | "safety_hold";
export type SafetyAction =
  | "open_private_check"
  | "activate_hold"
  | "dismiss"
  | "open_private_continuation";

export type SafetyReadModel = Readonly<{
  caseId: string;
  caseVersion: number;
  neutralTopic: string;
  state: SafetyState;
  check: Readonly<{
    id: string;
    version: number;
  }> | null;
  sharedCopy: string | null;
  privacyBoundary: string;
  limitations: readonly string[];
  availableActions: readonly SafetyAction[];
}>;

export type SafetyCommandReceipt = Readonly<{
  operationId: string;
  commandType: string;
  targetId: string;
  resultingVersion: number;
  idempotencyStatus: "created" | "replayed";
  committedAt: string;
}>;

export type SafetyCommandResult = Readonly<{
  safety: SafetyReadModel;
  receipt: SafetyCommandReceipt;
}>;
