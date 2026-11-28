import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";

export type AiProcessingActivation = "automatic_after_save" | "explicit_action";

export function aiProcessingCopy(
  provider: ModelProcessingProvider,
  activation: AiProcessingActivation,
  personal = false,
) {
  const activationText =
    activation === "automatic_after_save"
      ? "Sending saves your message first, then automatically requests an AI response."
      : "AI runs only when you choose the generation action in this panel.";

  const providerText =
    provider === "openai"
      ? "The text needed for that request is sent to OpenAI. OpenAI Responses application-state storage is disabled, but OpenAI may retain prompts and responses in abuse-monitoring logs for up to 30 days and encrypted prompt-cache state for up to 24 hours. API data is not used to train OpenAI models unless the API organization opts in."
      : "This runtime uses a deterministic fake AI adapter; request text is not sent to OpenAI.";

  const audienceText = personal
    ? ""
    : " This content is not shown to the other participant.";
  return `${activationText}${audienceText} ${providerText}`;
}

// A plain first sentence shown above the verified provider wording.
export function aiProcessingSummary(
  provider: ModelProcessingProvider,
  activation: AiProcessingActivation,
  personal = false,
) {
  const destination =
    provider === "openai"
      ? "To reply, the text needed is sent to OpenAI."
      : "In this setup, nothing is sent to OpenAI.";
  if (personal) return destination;

  const audience =
    activation === "automatic_after_save"
      ? "Your partner never sees this conversation."
      : "AI runs only when you choose it here, and your partner never sees this.";
  return `${audience} ${destination}`;
}
