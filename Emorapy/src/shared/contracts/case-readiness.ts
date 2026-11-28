export type CaseReadinessBlocker =
  | "preparation_not_started"
  | "preparation_not_ready"
  | "no_source_approved_capsule"
  | "readiness_stale";

export type CaseReadinessReadModel = Readonly<{
  caseId: string;
  caseState: "partner_preparing" | "room_ready";
  self: Readonly<{
    state: "not_ready" | "ready";
    readinessVersion: number;
    preparationVersion: number;
    blockers: readonly CaseReadinessBlocker[];
    availableActions: readonly ("mark_ready" | "return_to_preparation")[];
  }>;
  partnerState: "not_ready" | "ready";
  handoff: null | Readonly<{
    state: "room_ready";
    roomAvailable: true;
    message: string;
  }>;
}>;
