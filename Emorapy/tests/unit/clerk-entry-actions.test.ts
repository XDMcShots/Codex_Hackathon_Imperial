import { Children, isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

// Verify the application's SDK contract, not Clerk's remotely configured UI.
vi.mock("@clerk/nextjs", () => ({
  ClerkProvider: "synthetic-clerk-provider",
  SignInButton: "synthetic-sign-in",
  SignUpButton: "synthetic-sign-up",
  UserButton: "synthetic-user-button",
}));

import { ClerkEntryActions } from "@/features/session/clerk-entry-actions";

function descendants(node: ReactNode) {
  const elements: Array<{
    type: unknown;
    props: Record<string, unknown>;
  }> = [];
  Children.forEach(node, (child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return;
    elements.push(child);
    elements.push(...descendants(child.props.children));
  });
  return elements;
}

describe("native Clerk account entry", () => {
  it("supplies readable legal links while keeping native signup and signin directed to home", () => {
    const tree = ClerkEntryActions({
      displayName: null,
      publishableKey: "pk_test_synthetic",
    });
    expect(tree.props.appearance).toEqual({
      options: { termsPageUrl: "/terms", privacyPageUrl: "/privacy" },
    });

    const elements = descendants(tree);
    for (const type of ["synthetic-sign-in", "synthetic-sign-up"]) {
      const controls = elements.filter((element) => element.type === type);
      expect(controls).toHaveLength(1);
      expect(controls[0]?.props).toMatchObject({
        mode: "modal",
        forceRedirectUrl: "/home",
        [type === "synthetic-sign-in"
          ? "signUpForceRedirectUrl"
          : "signInForceRedirectUrl"]: "/home",
      });
    }
    expect(elements.some(({ props }) => props.href === "/terms")).toBe(true);
    expect(elements.some(({ props }) => props.href === "/privacy")).toBe(true);
    expect(
      elements.some(({ type }) => type === "form" || type === "input"),
    ).toBe(false);
  });

  it("lets an existing account continue directly without an application acceptance gate", () => {
    const elements = descendants(
      ClerkEntryActions({
        displayName: "Synthetic participant",
        publishableKey: "pk_test_synthetic",
      }),
    );
    expect(elements.some(({ props }) => props.href === "/home")).toBe(true);
    expect(elements.some(({ type }) => type === "synthetic-user-button")).toBe(
      true,
    );
    expect(elements.some(({ type }) => type === "synthetic-sign-up")).toBe(
      false,
    );
    expect(
      elements.some(({ type }) => type === "form" || type === "input"),
    ).toBe(false);
  });
});
