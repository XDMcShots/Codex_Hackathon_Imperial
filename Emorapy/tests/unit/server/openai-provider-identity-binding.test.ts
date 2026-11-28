import { describe, expect, it } from "vitest";

import {
  deriveCanonicalOpenAIProviderIdentityBinding,
  deriveCredentialProfileLocatorDigest,
  deriveOpenAIOrganizationIdDigest,
  deriveOpenAIProjectKeyDigest,
} from "@/server/ai/openai/openai-provider-identity-binding";

const syntheticIdentity = {
  organizationId: "org_test_identity",
  projectId: "proj_test_identity",
  credentialProfileLocator:
    "macos-keychain://login/emorapy.openai.synthetic_evaluation.v1?account=synthetic_project",
} as const;

describe("canonical OpenAI provider identity binding", () => {
  it("derives domain-separated organization, project-key, and credential-locator digests", () => {
    const binding =
      deriveCanonicalOpenAIProviderIdentityBinding(syntheticIdentity);

    expect(binding).toEqual({
      version: "openai_provider_identity_binding.v1",
      organizationIdDigest: deriveOpenAIOrganizationIdDigest(
        syntheticIdentity.organizationId,
      ),
      projectKeyDigest: deriveOpenAIProjectKeyDigest({
        organizationId: syntheticIdentity.organizationId,
        projectId: syntheticIdentity.projectId,
      }),
      credentialProfileLocatorDigest: deriveCredentialProfileLocatorDigest(
        syntheticIdentity.credentialProfileLocator,
      ),
    });
    expect(new Set(Object.values(binding).slice(1)).size).toBe(3);
  });

  it("binds the canonical Railway locator for the single OpenAI key variable", () => {
    const railwayLocator =
      "railway://project/12345678-1234-4234-8234-123456789abc/environment/22345678-1234-4234-8234-123456789abc/service/32345678-1234-4234-8234-123456789abc#OPENAI_API_KEY";

    const locatorDigest = deriveCredentialProfileLocatorDigest(railwayLocator);

    expect(locatorDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(
      deriveCanonicalOpenAIProviderIdentityBinding({
        ...syntheticIdentity,
        credentialProfileLocator: railwayLocator,
      }).credentialProfileLocatorDigest,
    ).toBe(locatorDigest);
  });

  it("rejects non-canonical Railway scopes and variables", () => {
    const canonical =
      "railway://project/12345678-1234-4234-8234-123456789abc/environment/22345678-1234-4234-8234-123456789abc/service/32345678-1234-4234-8234-123456789abc";

    expect(() =>
      deriveCredentialProfileLocatorDigest(`${canonical}#DATABASE_URL`),
    ).toThrow();
    expect(() =>
      deriveCredentialProfileLocatorDigest(
        canonical.replace("12345678-1234-4234-8234-123456789abc", "not-a-uuid"),
      ),
    ).toThrow();
    expect(() =>
      deriveCredentialProfileLocatorDigest(
        canonical.replace("railway://project/", "railway://PROJECT/") +
          "#OPENAI_API_KEY",
      ),
    ).toThrow();
  });

  it("preserves explicit null semantics for the hardened boundary", () => {
    expect(
      deriveOpenAIProjectKeyDigest({
        organizationId: null,
        projectId: null,
      }),
    ).toBe("689db474e369f525dda06dd6c3446a6cf37b83d2773bd465c9c14e02695457bc");
  });

  it("rejects non-canonical provider identifiers and credential locators", () => {
    expect(() => deriveOpenAIOrganizationIdDigest(" org_test")).toThrow();
    expect(() =>
      deriveOpenAIProjectKeyDigest({
        organizationId: "org_test",
        projectId: "project with spaces",
      }),
    ).toThrow();
    expect(() =>
      deriveCredentialProfileLocatorDigest(
        "file:///tmp/.env.local#OPENAI_API_KEY",
      ),
    ).toThrow();
  });
});
