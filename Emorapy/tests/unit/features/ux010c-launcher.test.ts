import { afterEach, describe, expect, it } from "vitest";

import { launcherSuggestions } from "@/features/home/home-launcher";
import {
  carryPrivateDraft,
  clearCarriedPrivateDraft,
  peekCarriedPrivateDraft,
} from "@/features/private-conversation/carried-draft";

afterEach(() => clearCarriedPrivateDraft());

describe("[EMO-TASK-UX-010][D4][D6] carried private draft", () => {
  it("keeps the launcher text as typed until it is cleared", () => {
    expect(peekCarriedPrivateDraft("maya")).toBeNull();
    carryPrivateDraft(
      "I want to prepare for a hard talk about the weekend.",
      "maya",
    );
    expect(peekCarriedPrivateDraft("maya")).toBe(
      "I want to prepare for a hard talk about the weekend.",
    );
    clearCarriedPrivateDraft();
    expect(peekCarriedPrivateDraft("maya")).toBeNull();
  });

  it("carries nothing for blank text", () => {
    carryPrivateDraft("   \n ", "maya");
    expect(peekCarriedPrivateDraft("maya")).toBeNull();
  });

  it("never returns one principal's text to another principal", () => {
    carryPrivateDraft("Private text", "maya");
    expect(peekCarriedPrivateDraft("daniel")).toBeNull();
    expect(peekCarriedPrivateDraft("maya")).toBe("Private text");
  });
});

describe("[EMO-TASK-UX-010] Home launcher suggestions", () => {
  it("offers two openings that the person finishes", () => {
    expect(launcherSuggestions).toEqual([
      {
        label: "Something keeps coming up",
        text: "Something keeps coming up between us, and ",
      },
      {
        label: "Prepare for a hard talk",
        text: "I want to prepare for a hard talk about ",
      },
    ]);
  });
});
