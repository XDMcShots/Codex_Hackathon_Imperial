import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FacilitatorMessage } from "@/features/room/facilitator-message";
import { roomMessageClusters } from "@/features/room/message-clusters";
import type {
  FacilitatorRoomMessageReadModel,
  RoomMessageReadModel,
} from "@/shared/contracts/room";

function human(id: string, author: string, minute: number) {
  return {
    id,
    authorType: "human",
    authorUserId: author,
    createdAt: new Date(Date.UTC(2026, 9, 24, 10, minute)).toISOString(),
  } as RoomMessageReadModel;
}

function facilitator(
  overrides: Partial<FacilitatorRoomMessageReadModel["intervention"]> = {},
  text = "What would each of you like confirmed next?",
) {
  const message = {
    id: "ai-1",
    authorType: "shared_facilitator",
    authorUserId: null,
    authorDisplayName: "Shared Facilitator",
    createdAt: new Date(Date.UTC(2026, 9, 24, 10, 3)).toISOString(),
    text,
    intervention: {
      timing: "direct_request",
      requestedByDisplayName: "Maya",
      triggerLabel: "Requested with @Emorapy",
      charterMode: "mention",
      rationale: "A participant asked Emorapy to respond by writing @Emorapy.",
      sources: [],
      contextBoundary:
        "Emorapy could see only this request and the Room's recent messages, never either person's private conversations.",
      uncertainties: [],
      proposedSummary: null,
      moduleOffer: null,
      ...overrides,
    },
  } as unknown as FacilitatorRoomMessageReadModel;
  return message;
}

describe("[EMO-TASK-UX-009][X3-07] Room message clusters", () => {
  it("shows the name on the first and the time on the last message of a cluster", () => {
    const placement = roomMessageClusters([
      human("a", "maya", 0),
      human("b", "maya", 2),
      human("c", "maya", 4),
    ]);
    expect(placement.get("a")).toEqual({ showName: true, showTime: false });
    expect(placement.get("b")).toEqual({ showName: false, showTime: false });
    expect(placement.get("c")).toEqual({ showName: false, showTime: true });
  });

  it("starts a new cluster for another person, a gap of five minutes or an Emorapy reply", () => {
    const placement = roomMessageClusters([
      human("a", "maya", 0),
      human("b", "daniel", 1),
      human("c", "daniel", 6),
      facilitator() as RoomMessageReadModel,
      human("d", "daniel", 7),
    ]);
    for (const id of ["a", "b", "c", "d"]) {
      expect(placement.get(id)).toEqual({ showName: true, showTime: true });
    }
    expect(placement.has("ai-1")).toBe(false);
  });
});

describe("[EMO-TASK-UX-009][RM-12][RM-16] Emorapy reply", () => {
  it("names who asked and shows what Emorapy could see without opening a row", () => {
    const html = renderToStaticMarkup(
      createElement(FacilitatorMessage, { message: facilitator() }),
    );
    expect(html).toContain("<strong>Emorapy</strong>");
    expect(html).not.toContain("Shared Facilitator");
    expect(html).toContain("Answering Maya&#x27;s @Emorapy request");
    expect(html).not.toContain("Answering an @Emorapy request");
    const boundary = html.indexOf("Emorapy could see only this request");
    expect(boundary).toBeGreaterThan(-1);
    expect(html.lastIndexOf("<details", boundary)).toBe(-1);
    expect(html).not.toContain("What I&#x27;m not sure about");
  });

  it("keeps the uncertainty row and the generic line without a requester", () => {
    const html = renderToStaticMarkup(
      createElement(FacilitatorMessage, {
        message: facilitator({
          requestedByDisplayName: null,
          uncertainties: ["It is unclear which evening is meant."],
        }),
      }),
    );
    expect(html).toContain("Answering an @Emorapy request");
    expect(html).toContain("What I&#x27;m not sure about");
    expect(html).toContain("It is unclear which evening is meant.");
  });

  it("hides an empty source panel for a Shared reply while keeping used citations", () => {
    const source = {
      sourceId: "message:trigger-1:v1",
      sourceVersion: 1,
      sourceUserId: "maya-1",
      sourceDisplayName: "Maya",
      authority: "shared_human_message" as const,
      label: "Direct mention by Maya",
      text: "@Emorapy, please reply.",
      usedInResponse: false,
    };
    const nativeReply = renderToStaticMarkup(
      createElement(FacilitatorMessage, {
        message: facilitator(
          {
            requestedByDisplayName: "Daniel",
            contextBoundary: "Only the shared Room history was used.",
            outputType: "conversation_reply",
            sources: [source],
          },
          "The native Room reply is visible.",
        ),
      }),
    );
    expect(nativeReply).not.toContain("Sources used");
    expect(nativeReply).toContain("The native Room reply is visible.");
    expect(nativeReply).toContain("Answering Daniel&#x27;s @Emorapy request");
    expect(nativeReply).toContain("Only the shared Room history was used.");

    const citedReply = renderToStaticMarkup(
      createElement(FacilitatorMessage, {
        message: facilitator({
          outputType: "conversation_reply",
          sources: [{ ...source, usedInResponse: true }],
        }),
      }),
    );
    expect(citedReply).toContain("Sources used (1)");
    expect(citedReply).toContain("Direct mention by Maya");
  });
});
