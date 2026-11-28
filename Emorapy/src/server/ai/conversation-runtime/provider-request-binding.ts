import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import {
  conversationModelProfileSchema,
  sharedCaseBriefMaintenanceResponseFormatName,
} from "@/server/ai/conversation-runtime/contracts/context";
import {
  isPrivateProductOutputFormat,
  privateProductOutputTextFormat,
} from "@/server/ai/conversation-runtime/private-product-output";
import {
  conversationProductOutputTextFormat,
  sharedProductOutputFormatName,
} from "@/server/ai/conversation-runtime/conversation-product-output";
import {
  buildCaseBriefMaintenanceInputCountProjection,
  buildConversationInputCountProjection,
  buildSummaryInputCountProjection,
} from "@/server/ai/conversation-runtime/conversation-request-preflight";
import { sharedCaseBriefMaintenanceTextFormat } from "@/server/ai/conversation-runtime/shared-case-brief-maintenance-wire";
import type { ProviderRequestPreview } from "@/server/ai/conversation-runtime/openai-conversation-replay";
import { contentFreeCanonicalDigest } from "@/server/ai/provider-control/provider-execution-profile";
import {
  hardenedOpenAISDKVersion,
  type HardenedOpenAIResponsesRawBoundary,
} from "@/server/ai/openai/hardened-openai-responses-boundary";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const identifierSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const positiveSafeIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger);

const providerProfileSchema = z
  .object({
    schemaVersion: z.literal("ecr_provider_profile/1"),
    credentialProfileKey: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
    projectKeyDigest: digestSchema,
    sdkVersion: z.literal(hardenedOpenAISDKVersion),
    boundaryVersion: z.literal("hardened_openai_responses_raw_boundary.v1"),
    modelProfile: conversationModelProfileSchema,
    allowedReturnedModels: z
      .array(identifierSchema)
      .min(1)
      .superRefine((models, context) => {
        for (let index = 1; index < models.length; index += 1) {
          const previous = models[index - 1];
          const current = models[index];
          if (
            previous === undefined ||
            current === undefined ||
            previous >= current
          ) {
            context.addIssue({
              code: "custom",
              path: [index],
              message: "Returned models must be unique and sorted.",
            });
          }
        }
      }),
    costPolicyRef: z
      .object({ revision: identifierSchema, digest: digestSchema })
      .strict(),
  })
  .strict();

const frozenProfileSchema = z
  .object({ profile: providerProfileSchema, digest: digestSchema })
  .strict();

const requestKindSchema = z.enum([
  "conversation",
  "summary",
  "case_maintenance",
]);
export type ConversationRuntimeRequestKind = z.infer<typeof requestKindSchema>;

const requestBindingSchema = z
  .object({
    schemaVersion: z.literal("ecr_provider_request_binding/1"),
    profileDigest: digestSchema,
    requestKind: requestKindSchema,
    requestDigest: digestSchema,
    projectionDigest: digestSchema,
    maxOutputTokens: positiveSafeIntegerSchema,
  })
  .strict();

export const frozenConversationRuntimeProviderProfileSchema =
  frozenProfileSchema;
export const conversationRuntimeRequestBindingSchema = requestBindingSchema;

export type ConversationRuntimeProviderProfile = z.infer<
  typeof providerProfileSchema
>;

export type FrozenConversationRuntimeProviderProfile = Readonly<
  z.infer<typeof frozenProfileSchema>
>;

export type ConversationRuntimeRequestBinding = Readonly<
  z.infer<typeof requestBindingSchema>
>;

export type ConversationRuntimeProviderBindingErrorCode =
  | "invalid_profile"
  | "invalid_boundary"
  | "invalid_request"
  | "invalid_binding";

export class ConversationRuntimeProviderBindingError extends Error {
  readonly code: ConversationRuntimeProviderBindingErrorCode;

  constructor(code: ConversationRuntimeProviderBindingErrorCode) {
    super(code);
    this.name = "ConversationRuntimeProviderBindingError";
    this.code = code;
  }
}

function reject(code: ConversationRuntimeProviderBindingErrorCode): never {
  throw new ConversationRuntimeProviderBindingError(code);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function profileDigest(profile: ConversationRuntimeProviderProfile): string {
  return contentFreeCanonicalDigest("emorapy.ecr_provider_profile.v1", profile);
}

function captureProfile(
  input: unknown,
): FrozenConversationRuntimeProviderProfile {
  let captured: unknown;
  try {
    captured = structuredClone(input);
  } catch {
    return reject("invalid_profile");
  }

  const parsed = frozenProfileSchema.safeParse(captured);
  if (!parsed.success) return reject("invalid_profile");

  let expectedDigest: string;
  try {
    expectedDigest = profileDigest(parsed.data.profile);
  } catch {
    return reject("invalid_profile");
  }
  if (parsed.data.digest !== expectedDigest) return reject("invalid_profile");

  return deepFreeze(parsed.data);
}

function capturePreview(input: unknown): ProviderRequestPreview {
  let captured: unknown;
  try {
    captured = structuredClone(input);
  } catch {
    return reject("invalid_request");
  }
  if (
    typeof captured !== "object" ||
    captured === null ||
    Array.isArray(captured)
  ) {
    return reject("invalid_request");
  }
  return captured as ProviderRequestPreview;
}

function verifyBoundaryIdentity(
  profile: ConversationRuntimeProviderProfile,
  boundary: HardenedOpenAIResponsesRawBoundary,
): void {
  let identity: Readonly<{
    version: unknown;
    sdkVersion: unknown;
    credentialProfileKey: unknown;
    projectKeyDigest: unknown;
  }>;
  try {
    identity = {
      version: boundary.version,
      sdkVersion: boundary.sdkVersion,
      credentialProfileKey: boundary.credentialProfileKey,
      projectKeyDigest: boundary.projectKeyDigest,
    };
  } catch {
    return reject("invalid_boundary");
  }

  if (
    identity.version !== profile.boundaryVersion ||
    identity.sdkVersion !== profile.sdkVersion ||
    identity.credentialProfileKey !== profile.credentialProfileKey ||
    identity.projectKeyDigest !== profile.projectKeyDigest
  ) {
    return reject("invalid_boundary");
  }
}

function readRequestFields(serializedRequest: string): Readonly<{
  model: unknown;
  reasoningEffort: unknown;
  serviceTier: unknown;
  verbosity: unknown;
  responseFormat: unknown;
  maxOutputTokens: unknown;
}> {
  let request: unknown;
  try {
    request = JSON.parse(serializedRequest) as unknown;
  } catch {
    return reject("invalid_request");
  }
  if (
    typeof request !== "object" ||
    request === null ||
    Array.isArray(request)
  ) {
    return reject("invalid_request");
  }

  const record = request as Record<string, unknown>;
  const reasoning = record.reasoning;
  const text = record.text;
  if (
    typeof reasoning !== "object" ||
    reasoning === null ||
    Array.isArray(reasoning) ||
    typeof text !== "object" ||
    text === null ||
    Array.isArray(text)
  ) {
    return reject("invalid_request");
  }

  return {
    model: record.model,
    reasoningEffort: (reasoning as Record<string, unknown>).effort,
    serviceTier: record.service_tier,
    verbosity: (text as Record<string, unknown>).verbosity,
    responseFormat: (text as Record<string, unknown>).format,
    maxOutputTokens: record.max_output_tokens,
  };
}

function createBinding(
  input: Readonly<{
    profile: FrozenConversationRuntimeProviderProfile;
    requestKind: ConversationRuntimeRequestKind;
    preview: ProviderRequestPreview;
    boundary: HardenedOpenAIResponsesRawBoundary;
  }>,
): ConversationRuntimeRequestBinding {
  let projection: ReturnType<typeof buildConversationInputCountProjection>;
  try {
    switch (input.requestKind) {
      case "conversation":
        projection = buildConversationInputCountProjection(input.preview);
        break;
      case "summary":
        projection = buildSummaryInputCountProjection(input.preview);
        break;
      case "case_maintenance":
        projection = buildCaseBriefMaintenanceInputCountProjection(
          input.preview,
        );
        break;
    }
  } catch {
    return reject("invalid_request");
  }

  const fields = readRequestFields(input.preview.serializedRequest);
  const modelProfile = input.profile.profile.modelProfile;
  const maxOutputTokens = fields.maxOutputTokens;
  const isMaintenanceRequest = input.requestKind === "case_maintenance";
  const isMaintenanceProfile =
    modelProfile.responseFormat ===
    sharedCaseBriefMaintenanceResponseFormatName;
  const expectedResponseFormat = isPrivateProductOutputFormat(
    modelProfile.responseFormat,
  )
    ? privateProductOutputTextFormat(modelProfile.responseFormat)
    : modelProfile.responseFormat === sharedProductOutputFormatName
      ? conversationProductOutputTextFormat(sharedProductOutputFormatName)
      : isMaintenanceProfile
        ? sharedCaseBriefMaintenanceTextFormat()
        : { type: "text" };
  if (
    fields.model !== modelProfile.requestedModel ||
    fields.reasoningEffort !== modelProfile.reasoningEffort ||
    fields.serviceTier !== modelProfile.serviceTier ||
    fields.verbosity !== modelProfile.verbosity ||
    !isDeepStrictEqual(fields.responseFormat, expectedResponseFormat) ||
    isMaintenanceRequest !== isMaintenanceProfile ||
    (input.requestKind === "summary" &&
      (isPrivateProductOutputFormat(modelProfile.responseFormat) ||
        modelProfile.responseFormat === sharedProductOutputFormatName)) ||
    !positiveSafeIntegerSchema.safeParse(maxOutputTokens).success ||
    (input.requestKind !== "summary" &&
      maxOutputTokens !== modelProfile.maxOutputTokens) ||
    (input.requestKind === "summary" &&
      (typeof maxOutputTokens !== "number" ||
        maxOutputTokens > modelProfile.maxOutputTokens))
  ) {
    return reject("invalid_request");
  }

  verifyBoundaryIdentity(input.profile.profile, input.boundary);

  const binding = requestBindingSchema.safeParse({
    schemaVersion: "ecr_provider_request_binding/1",
    profileDigest: input.profile.digest,
    requestKind: input.requestKind,
    requestDigest: projection.requestDigest,
    projectionDigest: projection.projectionDigest,
    maxOutputTokens,
  });
  if (!binding.success) return reject("invalid_request");
  return deepFreeze(binding.data);
}

export function freezeConversationRuntimeProviderProfile(
  input: unknown,
): FrozenConversationRuntimeProviderProfile {
  let captured: unknown;
  try {
    captured = structuredClone(input);
  } catch {
    return reject("invalid_profile");
  }
  const parsed = providerProfileSchema.safeParse(captured);
  if (!parsed.success) return reject("invalid_profile");

  let digest: string;
  try {
    digest = profileDigest(parsed.data);
  } catch {
    return reject("invalid_profile");
  }
  return deepFreeze({ profile: parsed.data, digest });
}

export function conversationRuntimeModelMappingDigest(
  profile: FrozenConversationRuntimeProviderProfile,
): string {
  return contentFreeCanonicalDigest("emorapy.ecr_model_mapping.v1", {
    requestedModel: profile.profile.modelProfile.requestedModel,
    allowedReturnedModels: profile.profile.allowedReturnedModels,
  });
}

export function bindConversationRuntimeRequest(
  input: Readonly<{
    profile: FrozenConversationRuntimeProviderProfile;
    requestKind: ConversationRuntimeRequestKind;
    preview: ProviderRequestPreview;
    boundary: HardenedOpenAIResponsesRawBoundary;
  }>,
): ConversationRuntimeRequestBinding {
  let profileInput: unknown;
  let requestKindInput: unknown;
  let previewInput: unknown;
  try {
    profileInput = input.profile;
    requestKindInput = input.requestKind;
    previewInput = input.preview;
  } catch {
    return reject("invalid_request");
  }
  let boundary: HardenedOpenAIResponsesRawBoundary;
  try {
    boundary = input.boundary;
  } catch {
    return reject("invalid_boundary");
  }

  const profile = captureProfile(profileInput);
  const requestKind = requestKindSchema.safeParse(requestKindInput);
  if (!requestKind.success) return reject("invalid_request");
  const preview = capturePreview(previewInput);
  if (!boundary || typeof boundary !== "object")
    return reject("invalid_boundary");

  return createBinding({
    profile,
    requestKind: requestKind.data,
    preview,
    boundary,
  });
}

export function assertConversationRuntimeRequestBinding(
  input: Readonly<{
    profile: FrozenConversationRuntimeProviderProfile;
    requestKind: ConversationRuntimeRequestKind;
    preview: ProviderRequestPreview;
    boundary: HardenedOpenAIResponsesRawBoundary;
    binding: ConversationRuntimeRequestBinding;
  }>,
): void {
  let capturedBinding: unknown;
  try {
    capturedBinding = structuredClone(input.binding);
  } catch {
    return reject("invalid_binding");
  }
  const parsedBinding = requestBindingSchema.safeParse(capturedBinding);
  if (!parsedBinding.success) return reject("invalid_binding");

  const expected = bindConversationRuntimeRequest(input);
  if (!isDeepStrictEqual(parsedBinding.data, expected)) {
    return reject("invalid_binding");
  }
}
