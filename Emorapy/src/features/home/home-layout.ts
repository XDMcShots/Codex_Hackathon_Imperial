import type { Route } from "next";

import { conversationRowStatus } from "@/features/chats/conversation-row-status";
import type { ConversationIndexItem } from "@/shared/contracts/conversation-index";
import type { InvitationNotificationReadModel } from "@/shared/contracts/invitation";
import type {
  RepairPlanHubCurrentPlanItem,
  RepairPlanHubPlanningItem,
} from "@/shared/contracts/repair-plan-hub";

import type { HomeRelationshipSummary } from "./home-overview";

// Presentation only (EMO-TASK-UX-010B): arranges existing Home reads into one
// hero and two lists. It reads, creates and grants nothing.

export function homeGreeting(hour: number) {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

export type HomeHero = Readonly<{
  kind: "relationship_request" | "room_invitation" | "repair";
  meta: string | null;
  title: string;
  body: string;
  action: Readonly<{ label: string; href: Route }>;
  // UX-010F: a Room invitation can be talked through privately first. The
  // draft names the inviter, never the topic (O4).
  privateFirstDraft: string | null;
  roundId: string | null;
}>;

export function homeHero({
  relationship,
  invitations,
  planning,
}: Readonly<{
  relationship: HomeRelationshipSummary;
  invitations: readonly InvitationNotificationReadModel[];
  planning: readonly RepairPlanHubPlanningItem[];
}>): HomeHero | null {
  const partner = relationship.name;
  if (relationship.nextStep) {
    const received = relationship.nextStep.title.endsWith(
      "asked to connect with you.",
    );
    return {
      kind: "relationship_request",
      meta: partner && received ? `From ${partner}` : null,
      title: relationship.nextStep.title.replace(/\.$/, ""),
      body: received
        ? "Linking lets either of you invite the other into a Room. Your private chats stay private. You can decline."
        : "Linking lets either of you invite the other into a Room. Your private chats stay private.",
      action: {
        label: relationship.nextStep.actionLabel,
        href: relationship.nextStep.href as Route,
      },
      privateFirstDraft: null,
      roundId: null,
    };
  }
  const newest = [...invitations].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  )[0];
  if (newest) {
    return {
      kind: "room_invitation",
      // Invitations come only from the linked partner (O4); never the topic.
      meta: partner ? `From ${partner}` : null,
      title: partner
        ? `${partner} invited you to a Room`
        : "You have a Room invitation",
      body: "Join when you're ready, or decline. Nothing from your private space is shared either way.",
      action: {
        label: "Open invitation",
        href: `/invites/${newest.targetId}` as Route,
      },
      privateFirstDraft: partner
        ? `Help me think about ${partner}'s Room invitation.`
        : "Help me think about this Room invitation.",
      roundId: null,
    };
  }
  const repair = planning[0];
  if (repair) {
    return {
      kind: "repair",
      meta: partner ? `Repair, with ${partner}` : "Repair",
      title: "Choose a shared next step",
      body: repair.statusLabel,
      action: {
        label: repair.primaryActionLabel,
        href: repair.planHref as Route,
      },
      privateFirstDraft: null,
      roundId: repair.roundId,
    };
  }
  return null;
}

export type HomeRow = Readonly<{
  key: string;
  kind: "private_thread" | "preparation" | "shared_room" | "repair";
  title: string;
  subtitle: string;
  href: Route;
  updatedAt: string | null;
  badge: string | null;
}>;

const rowLimit = 3;

export function homePrivateRows(
  items: readonly ConversationIndexItem[],
): readonly HomeRow[] {
  return items
    .filter((item) => item.scope === "private")
    .slice(0, rowLimit)
    .map((item) => ({
      key: item.key,
      kind: item.kind,
      title:
        item.kind === "preparation"
          ? "Getting ready for a Room"
          : "Private conversation",
      subtitle:
        item.kind === "preparation"
          ? (item.caseSummary?.neutralTopic ?? item.title)
          : "With your companion",
      href: item.href as Route,
      updatedAt: item.updatedAt,
      badge: null,
    }));
}

export function homeSharedRows({
  planning,
  items,
  heroRoundId,
}: Readonly<{
  planning: readonly RepairPlanHubPlanningItem[];
  items: readonly ConversationIndexItem[];
  heroRoundId: string | null;
}>): readonly HomeRow[] {
  const repairRows: HomeRow[] = planning
    .filter((item) => item.roundId !== heroRoundId)
    .map((item) => ({
      key: `repair:${item.roundId}`,
      kind: "repair",
      title: item.candidateTitle ?? "Choose a shared next step",
      subtitle: "Repair",
      href: item.planHref as Route,
      updatedAt: null,
      badge: "Your turn",
    }));
  const roomRows: HomeRow[] = items
    .filter((item) => item.scope === "shared")
    .map((item) => ({
      key: item.key,
      kind: item.kind,
      title: item.title,
      subtitle: conversationRowStatus(item) || "Shared Room",
      href: item.href as Route,
      updatedAt: item.updatedAt,
      badge: null,
    }));
  return [...repairRows, ...roomRows].slice(0, rowLimit);
}

export function homeAgreement(
  plans: readonly RepairPlanHubCurrentPlanItem[],
): Readonly<{ title: string; href: Route }> | null {
  const active = plans.find((plan) => plan.state === "active");
  return active
    ? { title: active.candidateTitle, href: active.planHref as Route }
    : null;
}
