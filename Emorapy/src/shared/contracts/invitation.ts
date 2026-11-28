export type InvitationStatus =
  "sent" | "joined" | "declined" | "expired" | "withdrawn";

export type InvitationDeliveryStatus =
  | "pending"
  | "sent"
  | "failed_retryable"
  | "failed_final"
  | "suppressed"
  | "expired";

export type InvitationPerson = Readonly<{
  displayName: string;
}>;

export type InvitationRelationshipStatus = "linked" | "paused";

export type InvitationOwnerPreview = Readonly<{
  caseId: string;
  caseVersion: number;
  neutralTopic: string;
  recipient: InvitationPerson;
  expiresAt: string;
  processCopyVersion: "invitation-process-v1";
  privacyCopyVersion: "invitation-privacy-v1";
  availableActions: readonly ["send"];
  initialRoomMode?: "mention" | undefined;
}>;

export type InvitationOwnerReadModel = Readonly<{
  id: string;
  caseId: string;
  version: number;
  status: InvitationStatus;
  neutralTopic: string;
  recipient: InvitationPerson;
  expiresAt: string;
  processCopyVersion: "invitation-process-v1";
  privacyCopyVersion: "invitation-privacy-v1";
  deliveryStatus: InvitationDeliveryStatus;
  reminderStatus:
    "not_sent" | "pending" | "sent" | "failed_retryable" | "suppressed";
  relationshipStatus: InvitationRelationshipStatus;
  availableActions: readonly ("remind" | "withdraw" | "renew")[];
  initialRoomMode?: "mention" | undefined;
}>;

export type InvitationRecipientReadModel = Readonly<{
  id: string;
  caseId: string;
  version: number;
  status: InvitationStatus;
  neutralTopic: string;
  inviter: InvitationPerson;
  expiresAt: string;
  processCopyVersion: "invitation-process-v1";
  privacyCopyVersion: "invitation-privacy-v1";
  relationshipStatus: InvitationRelationshipStatus;
  availableActions: readonly ("join" | "decline")[];
  initialRoomMode?: "mention" | undefined;
}>;

export type InvitationNotificationReadModel = Readonly<{
  id: string;
  eventType: "case_invitation";
  targetId: string;
  targetVersion: number;
  kind: "initial" | "reminder";
  deepLink: string;
  status: "sent";
  createdAt: string;
}>;
