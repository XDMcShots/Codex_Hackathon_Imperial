import type { RoomMessageReadModel } from "@/shared/contracts/room";

export type ClusterPlacement = Readonly<{
  showName: boolean;
  showTime: boolean;
}>;

const clusterGapMs = 5 * 60 * 1000;
const standalone: ClusterPlacement = { showName: true, showTime: true };

function continues(
  previous: RoomMessageReadModel | undefined,
  next: RoomMessageReadModel | undefined,
) {
  return (
    previous?.authorType === "human" &&
    next?.authorType === "human" &&
    previous.authorUserId === next.authorUserId &&
    Date.parse(next.createdAt) - Date.parse(previous.createdAt) < clusterGapMs
  );
}

// UI v1 section 3: a name and a time once per cluster of consecutive human
// messages by the same person. Emorapy replies are not clustered.
export function roomMessageClusters(
  messages: readonly RoomMessageReadModel[],
): ReadonlyMap<string, ClusterPlacement> {
  const placements = new Map<string, ClusterPlacement>();
  messages.forEach((message, index) => {
    if (message.authorType !== "human") return;
    placements.set(message.id, {
      showName: !continues(messages[index - 1], message),
      showTime: !continues(message, messages[index + 1]),
    });
  });
  return placements;
}

export function clusterPlacement(
  placements: ReadonlyMap<string, ClusterPlacement>,
  messageId: string,
) {
  return placements.get(messageId) ?? standalone;
}
