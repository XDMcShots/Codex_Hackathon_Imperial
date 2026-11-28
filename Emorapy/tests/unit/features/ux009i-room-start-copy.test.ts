import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { NeutralTopicPicker } from "@/features/private-case/neutral-topic-picker";
import { PrivateCaseForm } from "@/features/private-case/private-case-form";
import { neutralTopicOptions } from "@/shared/contracts/neutral-topic";

const internalTerms =
  /Room draft|recipient-safe|server-owned|Relationship gate|repair case|bilateral|No partner notification yet/;

describe("[EMO-TASK-UX-009][CN-02][PR-01] neutral topic picker", () => {
  it("shows every catalog topic as a selectable choice when it can change", () => {
    const html = renderToStaticMarkup(
      createElement(NeutralTopicPicker, {
        id: "topic",
        editable: true,
        value: "A shared responsibility",
        onChange: () => undefined,
      }),
    );
    expect(html.match(/type="radio"/g)).toHaveLength(
      neutralTopicOptions.length,
    );
    expect(html).toMatch(
      /checked=""[^>]*value="A shared responsibility"|value="A shared responsibility"[^>]*checked=""/,
    );
    expect(html).toContain('role="radiogroup"');
    expect(html).not.toContain("<select");
  });

  it("shows a fixed topic as text, not a disabled control", () => {
    const html = renderToStaticMarkup(
      createElement(NeutralTopicPicker, {
        id: "topic",
        editable: false,
        value: "A plan that changed",
        onChange: () => undefined,
      }),
    );
    expect(html).toContain("A plan that changed");
    expect(html).not.toMatch(/<select|<input|disabled/);
  });
});

describe("[EMO-TASK-UX-009][CN-03][CN-04][CN-05] starting a Room", () => {
  const session = {
    actorUserId: "00000000-0000-4000-8000-000000000001",
    onSessionDenied: () => undefined,
    isStopped: () => false,
  };
  it("states what the partner sees without internal terms", () => {
    const html = renderToStaticMarkup(
      createElement(PrivateCaseForm, { ...session, canStart: true }),
    );
    expect(html).toContain("Your partner sees only this topic");
    expect(html).not.toMatch(internalTerms);
  });

  it("names the next step when there is no link yet", () => {
    const html = renderToStaticMarkup(
      createElement(PrivateCaseForm, {
        ...session,
        canStart: false,
        blockedReason: "not_linked",
      }),
    );
    expect(html).toContain("Connect with your partner");
    expect(html).toContain('href="/relationship"');
    expect(html).not.toMatch(internalTerms);
  });

  it("keeps Review relationship for a paused link", () => {
    const html = renderToStaticMarkup(
      createElement(PrivateCaseForm, {
        ...session,
        canStart: false,
        blockedReason: "paused",
      }),
    );
    expect(html).toContain("Review relationship");
    expect(html).not.toMatch(internalTerms);
  });
});
