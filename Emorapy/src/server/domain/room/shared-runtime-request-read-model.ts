import type {
  DirectMentionRequestStatus,
  HumanRoomMessageReadModel,
} from "@/shared/contracts/room";
import { isAmbiguousDirectMentionFailure } from "@/server/domain/room/direct-mention-recovery";

type SharedRuntimeRequestProjection = Pick<
  HumanRoomMessageReadModel,
  | "facilitatorRequestHandledInBackground"
  | "facilitatorRequestKind"
  | "facilitatorRequestRecoverable"
  | "facilitatorRequestStopped"
  | "facilitatorRequestStatus"
>;

type Input = Readonly<{
  status: string | null;
  failureKind: string | null;
}>;

export function projectDirectMentionRequestStatus(
  input: Readonly<{
    status: string | null;
    failureKind: string | null;
    pendingStatus: "pending" | "not_started";
  }>,
): DirectMentionRequestStatus {
  switch (input.status) {
    case "pending":
      return input.pendingStatus;
    case "withheld":
      return isAmbiguousDirectMentionFailure(input.failureKind)
        ? "delivery_unknown"
        : "withheld";
    case "displayed":
      return "published";
    default:
      return "unavailable";
  }
}

export function projectSharedRuntimeRequestReadModel(
  input: Input,
): SharedRuntimeRequestProjection {
  return {
    facilitatorRequestHandledInBackground: true,
    facilitatorRequestKind: "direct_conversation",
    facilitatorRequestRecoverable: false,
    ...(input.status === "withheld" && input.failureKind === "user_stopped"
      ? { facilitatorRequestStopped: true }
      : {}),
    facilitatorRequestStatus: projectDirectMentionRequestStatus({
      ...input,
      pendingStatus: "pending",
    }),
  };
}
