import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  environment: vi.fn(),
  cookies: vi.fn(),
  cookie: vi.fn(),
  principal: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("@/server/config/auth-environment", () => ({
  getAuthEnvironment: mocks.environment,
}));
vi.mock("@/server/auth/current-principal", () => ({
  resolveCurrentPrincipal: mocks.principal,
}));
vi.mock("@clerk/nextjs", () => ({
  ClerkProvider: "synthetic-clerk-provider",
  SignInButton: "synthetic-sign-in",
  SignUpButton: "synthetic-sign-up",
  UserButton: "synthetic-user-button",
}));

import ProductEntryPage from "@/app/start/page";
import { ProductEntry } from "@/features/brand/product-entry";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.environment.mockReturnValue({
    provider: "clerk",
    publishableKey: "pk_test_synthetic",
  });
  mocks.cookie.mockReturnValue(undefined);
  mocks.cookies.mockResolvedValue({ get: mocks.cookie });
  mocks.principal.mockResolvedValue(null);
});
afterEach(() => vi.restoreAllMocks());

describe("redesigned Product Entry account state preservation", () => {
  it.each(["anonymous", "expired"])(
    "%s retains both native account flows and does not offer a protected continuation",
    async (state) => {
      if (state === "expired") {
        mocks.cookie.mockReturnValue({ value: "synthetic-expired-cookie" });
      }
      const tree = await ProductEntryPage();
      expect(tree.type).toBe(ProductEntry);
      const html = renderToStaticMarkup(tree);
      expect(mocks.principal).toHaveBeenCalledWith(
        state === "expired" ? "synthetic-expired-cookie" : undefined,
      );
      expect(html).toContain("synthetic-sign-in");
      expect(html).toContain("synthetic-sign-up");
      expect(html).not.toContain('href="/home"');
      expect(html).toContain('id="account-access"');
      expect(html).not.toContain('id="account-section-title"');
      expect(html).not.toContain('href="#account-access-title"');
      expect(html).not.toContain("Welcome to EMORAPY");
      expect(html).toContain("Relevant content is processed by OpenAI.");
    },
  );

  it("preserves current-account identity, continuation and native switching", async () => {
    mocks.principal.mockResolvedValue({ displayName: "Synthetic participant" });
    const html = renderToStaticMarkup(await ProductEntryPage());
    expect(html).toContain("Signed in as Synthetic participant");
    expect(html).toContain('href="/home"');
    expect(html).toContain("synthetic-user-button");
    expect(html).not.toContain("synthetic-sign-up");
  });

  it("keeps demo entry universal even with a resolved fictional principal", async () => {
    mocks.environment.mockReturnValue({ provider: "demo" });
    mocks.principal.mockResolvedValue({ displayName: "Maya" });
    const html = renderToStaticMarkup(await ProductEntryPage());
    expect(html).toContain("/local/session?intent=sign-in");
    expect(html).toContain("/local/session?intent=create-account");
    expect(html).not.toContain("Maya");
    expect(html).not.toContain('href="/home"');
  });

  it("keeps the disabled fallback free of account resolution and working controls", async () => {
    mocks.environment.mockReturnValue({ provider: "disabled" });
    const html = renderToStaticMarkup(await ProductEntryPage());
    expect(html).toContain("Authentication is inactive for this deployment.");
    expect(html).not.toContain("synthetic-sign-in");
    expect(mocks.cookies).not.toHaveBeenCalled();
    expect(mocks.principal).not.toHaveBeenCalled();
  });

  it("propagates failed authoritative resolution to the existing error boundary", async () => {
    mocks.principal.mockRejectedValue(
      new Error("Synthetic unavailable resolver"),
    );
    await expect(ProductEntryPage()).rejects.toThrow(
      "Synthetic unavailable resolver",
    );
  });
});
