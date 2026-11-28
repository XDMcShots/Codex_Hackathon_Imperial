import { createHash } from "node:crypto";

import { z } from "zod";

export const openAIProviderIdentityBindingVersion =
  "openai_provider_identity_binding.v1" as const;

const providerIdentifierSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const keychainCredentialProfileLocatorSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(
    /^macos-keychain:\/\/login\/[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\?account=[a-z0-9]+(?:[._-][a-z0-9]+)*)$/,
  );

const railwayUuid =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const railwayCredentialProfileLocatorPattern = new RegExp(
  `^railway://project/(${railwayUuid})/environment/(${railwayUuid})/service/(${railwayUuid})#OPENAI_API_KEY$`,
);
const railwayCredentialProfileLocatorSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(railwayCredentialProfileLocatorPattern);
const credentialProfileLocatorSchema = z.union([
  keychainCredentialProfileLocatorSchema,
  railwayCredentialProfileLocatorSchema,
]);

export type CanonicalRailwayCredentialProfileLocator = Readonly<{
  projectId: string;
  environmentId: string;
  serviceId: string;
}>;

export function parseCanonicalRailwayCredentialProfileLocator(
  locator: string,
): CanonicalRailwayCredentialProfileLocator | null {
  const match = railwayCredentialProfileLocatorPattern.exec(locator);
  const projectId = match?.[1];
  const environmentId = match?.[2];
  const serviceId = match?.[3];
  if (
    projectId === undefined ||
    environmentId === undefined ||
    serviceId === undefined
  ) {
    return null;
  }
  return Object.freeze({ projectId, environmentId, serviceId });
}

function sha256DomainValue(domain: string, value: string) {
  return createHash("sha256").update(`${domain}\0`).update(value).digest("hex");
}

export function deriveOpenAIOrganizationIdDigest(organizationId: string) {
  return sha256DomainValue(
    "emorapy.openai_organization_id.v1",
    providerIdentifierSchema.parse(organizationId),
  );
}

export function deriveOpenAIProjectKeyDigest(
  input: Readonly<{
    organizationId: string | null;
    projectId: string | null;
  }>,
) {
  const organization =
    input.organizationId === null
      ? "null"
      : providerIdentifierSchema.parse(input.organizationId);
  const project =
    input.projectId === null
      ? "null"
      : providerIdentifierSchema.parse(input.projectId);
  return createHash("sha256")
    .update("emorapy.openai_project_key.v1\0")
    .update(organization)
    .update("\0")
    .update(project)
    .digest("hex");
}

export function deriveCredentialProfileLocatorDigest(locator: string) {
  return sha256DomainValue(
    "emorapy.credential_profile_locator.v1",
    credentialProfileLocatorSchema.parse(locator),
  );
}

export type CanonicalOpenAIProviderIdentityBinding = Readonly<{
  version: typeof openAIProviderIdentityBindingVersion;
  organizationIdDigest: string;
  projectKeyDigest: string;
  credentialProfileLocatorDigest: string;
}>;

export function deriveCanonicalOpenAIProviderIdentityBinding(
  input: Readonly<{
    organizationId: string;
    projectId: string;
    credentialProfileLocator: string;
  }>,
): CanonicalOpenAIProviderIdentityBinding {
  return Object.freeze({
    version: openAIProviderIdentityBindingVersion,
    organizationIdDigest: deriveOpenAIOrganizationIdDigest(
      input.organizationId,
    ),
    projectKeyDigest: deriveOpenAIProjectKeyDigest({
      organizationId: input.organizationId,
      projectId: input.projectId,
    }),
    credentialProfileLocatorDigest: deriveCredentialProfileLocatorDigest(
      input.credentialProfileLocator,
    ),
  });
}
