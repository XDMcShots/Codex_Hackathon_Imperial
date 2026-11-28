import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import { PrivateOutcome } from "@/features/outcome/private-outcome";
import { PersonalContextPanel } from "@/features/personal-context/personal-context-panel";
import { PersonalContextWorkspace } from "@/features/personal-context/personal-context-workspace";
import { privateLearningEffect } from "@/shared/contracts/memory";
import type { PrivateLearningReadModel } from "@/shared/contracts/memory";
import type { PrivateOutcomeReadModel } from "@/shared/contracts/outcome";
import { privateOutcomePromptSchemaVersion } from "@/shared/contracts/outcome";

const outcome: PrivateOutcomeReadModel = {
  caseId: "case",
  neutralTopic: "A plan that changed",
  promptSchemaVersion: privateOutcomePromptSchemaVersion,
  outcomeId: null,
  version: 0,
  status: "unavailable",
  source: null,
  completionReport: null,
  answers: null,
  submittedAt: null,
  skippedAt: null,
  privacyBoundary: "Only you can read this follow-up.",
  availableActions: [],
};

const learning: PrivateLearningReadModel = {
  caseId: "case",
  sourceOutcomeId: "outcome",
  sourceOutcomeVersion: 2,
  eligibility: "eligible",
  proposal: null,
  memory: null,
  latestRun: null,
  privacyBoundary: "Only you can review this proposal and private memory.",
  availableActions: [],
} as unknown as PrivateLearningReadModel;

function renderOutcome(
  value: Partial<PrivateOutcomeReadModel>,
  learningValue: Partial<PrivateLearningReadModel> = {},
) {
  return renderToStaticMarkup(
    createElement(PrivateOutcome, {
      actorUserId: "00000000-0000-4000-8000-000000000001",
      initialOutcome: { ...outcome, ...value },
      initialLearning: { ...learning, ...learningValue },
      initialSharedMemoryState: { status: "not_loaded" },
      modelProvider: "fake",
    }),
  );
}

const memory = {
  id: "memory",
  version: 3,
  status: "active",
  exactText: "I need a pause before answering.",
  claimType: "observation",
  sourceOutcomeVersion: 2,
  effect: privateLearningEffect,
  updatedAt: "2026-10-24T00:00:00.000Z",
} as const;

const systemTerms =
  /exact version|eligible|owner-private|follow-up path|Private \/ 01|Private version|Version \d/;

describe("[EMO-TASK-UX-009][OC-02][OC-03] private follow-up wording", () => {
  it("warns before changing a submitted outcome and describes both actions", () => {
    const html = renderOutcome({
      status: "submitted",
      version: 2,
      outcomeId: "outcome",
    });
    const warningId = html.match(
      /id="([^"]+)"[^>]*>Copy any unsaved tool wording before continuing/,
    )?.[1];
    expect(warningId).toBeTruthy();
    for (const label of [
      "Save private draft",
      "Submit corrected private version",
    ]) {
      const button = html.match(
        new RegExp(`<button\\b([^>]*)>${label}</button>`),
      );
      expect(button?.[1]).toContain(`aria-describedby="${warningId}"`);
    }
  });

  it("does not show the update warning before the first submission", () => {
    const html = renderOutcome({
      status: "draft",
      version: 1,
      outcomeId: "outcome",
    });
    expect(html).not.toContain(
      "Copy any unsaved tool wording before continuing",
    );
  });

  it("says plainly when the follow-up is not open", () => {
    const html = renderOutcome({});
    expect(html).toContain("This follow-up isn&#x27;t open yet.");
    expect(html).not.toMatch(systemTerms);
  });

  it("keeps the learning-note promises in plain words", () => {
    const html = renderOutcome(
      { status: "submitted", version: 2, outcomeId: "outcome" },
      { memory },
    );
    expect(html).toContain(
      "Only your companion may use this wording, in your future private conversations.",
    );
    expect(html).not.toMatch(systemTerms);
  });

  it("says that stopping does not erase replies already seen", () => {
    const html = renderOutcome(
      { status: "submitted", version: 2, outcomeId: "outcome" },
      { memory: { ...memory, status: "withdrawn" } },
    );
    expect(html).toContain(
      "Your companion no longer uses this. Replies you already saw are not erased.",
    );
    expect(html).not.toMatch(systemTerms);
  });
});

describe("[EMO-TASK-UX-009][PC-01][PC-04][PC-05][PC-06] personal context wording", () => {
  const html = renderToStaticMarkup(
    createElement(
      PersonalContextWorkspace,
      null,
      createElement(PersonalContextPanel, {
        initialItems: [],
        actorUserId: "00000000-0000-4000-8000-000000000001",
      }),
    ),
  );

  it("shows no chosen value before the person chooses", () => {
    expect(html.match(/>Choose a preference</g)).toHaveLength(5);
  });

  it("keeps every lifecycle and boundary promise in plain words", () => {
    for (const promise of [
      "never used in shared Rooms",
      "stay on until you change or stop them",
      "nothing expires",
      "keeps a record that you stopped it",
      "can&#x27;t undo earlier processing or replies you already saw",
    ]) {
      expect(html).toContain(promise);
    }
  });

  it("drops repeated notes, numbering and compliance terms", () => {
    expect(html).not.toMatch(
      /Private boundary|audit receipt|provider processing|authority|aria-hidden="true">0\d</,
    );
    expect(html.match(/Your companion doesn&#x27;t use this\./g)).toHaveLength(
      5,
    );
  });
});
