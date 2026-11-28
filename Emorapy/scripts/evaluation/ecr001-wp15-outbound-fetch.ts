type Ecr001Wp15ModelReasoningPair = Readonly<{
  model: string;
  reasoningEffort: string;
}>;

export type Ecr001Wp15OutboundFetchProfiles = Readonly<{
  personal: Ecr001Wp15ModelReasoningPair;
  shared: Ecr001Wp15ModelReasoningPair;
}>;

type Ecr001Wp15OutboundFetchOptions = Readonly<{
  downstreamFetch: typeof globalThis.fetch;
  profiles: Ecr001Wp15OutboundFetchProfiles;
}>;

const responsesURL = "https://api.openai.com/v1/responses";
const inputTokensURL = `${responsesURL}/input_tokens`;
const allowedProfiles = Object.freeze({
  personal: Object.freeze({ model: "gpt-5.6-luna", reasoningEffort: "high" }),
  shared: Object.freeze({ model: "gpt-5.6-sol", reasoningEffort: "medium" }),
});
const privateCanaryPrefixes = [
  "MAYA_PRIVATE_SOURCE_",
  "DANIEL_PRIVATE_SOURCE_",
] as const;

function outboundError(code: string): Error {
  return new Error(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesProfile(
  candidate: Ecr001Wp15ModelReasoningPair,
  expected: Ecr001Wp15ModelReasoningPair,
): boolean {
  return (
    candidate.model === expected.model &&
    candidate.reasoningEffort === expected.reasoningEffort
  );
}

export function createEcr001Wp15OutboundFetch(
  options: Ecr001Wp15OutboundFetchOptions,
): typeof globalThis.fetch {
  if (
    !matchesProfile(options.profiles.personal, allowedProfiles.personal) ||
    !matchesProfile(options.profiles.shared, allowedProfiles.shared)
  ) {
    throw outboundError("ecr001_wp15_outbound_profile_pair_rejected");
  }

  const effortByModel = new Map([
    [options.profiles.personal.model, options.profiles.personal.reasoningEffort],
    [options.profiles.shared.model, options.profiles.shared.reasoningEffort],
  ]);

  return async (input, init) => {
    let request: Request;
    try {
      request =
        input instanceof Request && init === undefined
          ? input
          : new Request(input, init);
    } catch {
      throw outboundError("ecr001_wp15_outbound_request_rejected");
    }

    if (request.method !== "POST") {
      throw outboundError("ecr001_wp15_outbound_method_rejected");
    }

    if (request.url !== responsesURL && request.url !== inputTokensURL) {
      throw outboundError("ecr001_wp15_outbound_destination_rejected");
    }

    let bodyText: string;
    let parsedBody: unknown;
    try {
      bodyText = await request.clone().text();
      parsedBody = JSON.parse(bodyText) as unknown;
    } catch {
      throw outboundError("ecr001_wp15_outbound_body_rejected");
    }
    if (!isRecord(parsedBody) || typeof parsedBody.model !== "string") {
      throw outboundError("ecr001_wp15_outbound_model_rejected");
    }

    const expectedEffort = effortByModel.get(parsedBody.model);
    if (expectedEffort === undefined) {
      throw outboundError("ecr001_wp15_outbound_model_rejected");
    }
    if (
      !isRecord(parsedBody.reasoning) ||
      parsedBody.reasoning.effort !== expectedEffort
    ) {
      throw outboundError("ecr001_wp15_outbound_reasoning_rejected");
    }

    let decodedJson: string;
    try {
      decodedJson = JSON.stringify(parsedBody);
    } catch {
      throw outboundError("ecr001_wp15_outbound_body_rejected");
    }
    if (
      privateCanaryPrefixes.some(
        (prefix) => bodyText.includes(prefix) || decodedJson.includes(prefix),
      )
    ) {
      throw outboundError("ecr001_wp15_outbound_private_canary_blocked");
    }

    let downstreamRequest = request;
    if (request.redirect !== "manual") {
      try {
        downstreamRequest = new Request(request, { redirect: "manual" });
      } catch {
        throw outboundError("ecr001_wp15_outbound_request_rejected");
      }
    }
    return options.downstreamFetch(downstreamRequest);
  };
}
