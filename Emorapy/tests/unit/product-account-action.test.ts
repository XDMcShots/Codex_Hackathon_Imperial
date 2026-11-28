import { describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({
  SignInButton: "synthetic-sign-in",
  SignUpButton: "synthetic-sign-up",
}));

import { ProductAccountAction } from "@/features/brand/product-account-action";

describe("direct Product Entry account actions", () => {
  it.each(["sign-in", "create-account"] as const)(
    "%s preserves native modal and both forced completion paths",
    (intent) => {
      const tree = ProductAccountAction({
        account: { provider: "clerk", displayName: null },
        intent,
        className: "synthetic-action",
        children: "Synthetic action",
      });
      expect(tree.type).toBe(
        intent === "sign-in" ? "synthetic-sign-in" : "synthetic-sign-up",
      );
      expect(tree.props).toMatchObject({
        mode: "modal",
        forceRedirectUrl: "/home",
        [intent === "sign-in"
          ? "signUpForceRedirectUrl"
          : "signInForceRedirectUrl"]: "/home",
      });
      expect(tree.props.children.type).toBe("button");
      expect(tree.props.children.props).toMatchObject({
        type: "button",
        className: "synthetic-action",
        "data-public-analytics-action":
          intent === "sign-in" ? "sign_in" : "sign_up",
        "data-public-analytics-placement": "navigation",
      });
    },
  );

  it.each(["sign-in", "create-account"] as const)(
    "%s retains the exact demo destination even if passed a fictional display name",
    (intent) => {
      const tree = ProductAccountAction({
        account: { provider: "demo", displayName: "Synthetic participant" },
        intent,
        className: "synthetic-action",
        children: "Synthetic action",
      });
      expect(tree.props.href).toBe(`/local/session?intent=${intent}`);
      expect(tree.props).not.toHaveProperty("data-public-analytics-action");
      expect(tree.props).not.toHaveProperty("data-public-analytics-placement");
    },
  );

  it.each(["sign-in", "create-account"] as const)(
    "continues an authoritative current account without account-entry tracking (%s)",
    (intent) => {
      const tree = ProductAccountAction({
        account: { provider: "clerk", displayName: "Synthetic participant" },
        intent,
        className: "synthetic-action",
        children: "Continue to your conversations",
      });
      expect(tree.props.href).toBe("/home");
      expect(tree.type).not.toBe("synthetic-sign-up");
      expect(tree.props).not.toHaveProperty("data-public-analytics-action");
      expect(tree.props).not.toHaveProperty("data-public-analytics-placement");
    },
  );
});
