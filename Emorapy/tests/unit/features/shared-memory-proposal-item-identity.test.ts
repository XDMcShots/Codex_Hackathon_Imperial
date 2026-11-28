import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  SharedMemoryPanel,
  selectSharedMemoryDisplay,
} from "@/features/room/shared-memory-panel";
import type {
  SharedMemoryActorReadModel,
  SharedMemoryItemReadModel,
  SharedMemoryPublicProposalReadModel,
} from "@/shared/contracts/memory";

const effect = {
  audience: "case_participants",
  purpose: "repair_conversation",
  scope: "current_case",
  duration: "30_days_or_case_end",
  expectedEffect: "The wording may be used in this case.",
  reviewAt: null,
  expiresAt: "2099-01-01T00:00:00.000Z",
} as const;
const actor = "fictional-source";
const baseItem = {
  id: "linked-item",
  version: 1,
  status: "active",
  target: "case_limited_perspective",
  authority: "shared_perspective",
  sourceUserId: actor,
  sourceDisplayName: "Maya",
  exactText: "Fictional identical shared wording.",
  claimType: "source_perspective",
  effect,
  acknowledgment: "pending",
  availableActions: ["withdraw"],
  updatedAt: "2026-01-01T00:00:00.000Z",
} as const satisfies SharedMemoryItemReadModel;
const proposal = {
  id: "linked-proposal",
  decisionToken: `sm1.${"A".repeat(43)}`,
  status: "active",
  decisionExpired: false,
  target: baseItem.target,
  sourceUserId: actor,
  sourceDisplayName: baseItem.sourceDisplayName,
  exactText: baseItem.exactText,
  claimType: baseItem.claimType,
  effect,
  requiredDecision: "acknowledge_or_dispute",
  activeItem: { id: baseItem.id, version: baseItem.version },
  availableActions: ["acknowledge", "dispute"],
} as const satisfies SharedMemoryPublicProposalReadModel;

function memoryFor(status: "expired" | "withdrawn") {
  const otherItem = {
    ...baseItem,
    id: "independent-history-item",
    status,
    availableActions: [],
  } as const satisfies SharedMemoryItemReadModel;
  const initialMemory = {
    private: {
      caseId: "case",
      source: null,
      proposal: null,
      availableActions: [],
      privacyBoundary: "Private.",
    },
    shared: {
      caseId: "case",
      relationshipId: "relationship",
      proposals: [proposal],
      items: [baseItem, otherItem],
      boundary: "Fictional shared memory.",
    },
  } as const satisfies SharedMemoryActorReadModel;
  return initialMemory;
}

function render(initialMemory: SharedMemoryActorReadModel, held: boolean) {
  return renderToStaticMarkup(
    createElement(SharedMemoryPanel, {
      caseId: "case",
      actorUserId: "fictional-partner",
      initialMemory,
      held,
      heldRef: { current: held },
      getAuthorityToken: () => "fictional-current",
      readPendingRef: { current: 0 },
      commandActiveRef: { current: false },
      correctionDraft: { itemId: null, text: "" },
      onCorrectionDraftChange: () => {},
      onRefreshFailed: () => {},
      onExpiryHold: () => {},
      onMemorySnapshot: () => true,
      onMemoryReadStarted: () => {},
      onCommandUnconfirmed: () => {},
      onRoomChanged: async () => {},
      onAccessDenied: () => {},
      onSessionDenied: () => {},
    }),
  );
}

describe("[ACTIVE-071] deduplicate only the proposal's exact item", () => {
  it.each(["expired", "withdrawn"] as const)(
    "keeps an unrelated %s history item with identical wording visible",
    (status) => {
      const { visibleProposals, visibleItems } = selectSharedMemoryDisplay(
        memoryFor(status).shared,
      );
      expect(visibleProposals.map((item) => item.id)).toEqual([
        "linked-proposal",
      ]);
      expect(visibleItems.map((item) => item.id)).toEqual([
        "independent-history-item",
      ]);
    },
  );

  it.each([false, true])(
    "does not render old wording or actions during initial checking or hold (%s)",
    (held) => {
      const markup = render(memoryFor("withdrawn"), held);
      expect(markup).not.toContain(baseItem.exactText);
      expect(markup).not.toContain("Acknowledge perspective");
      expect(markup).toContain(
        held ? "Shared memory unavailable" : "Checking shared memory",
      );
    },
  );
});
