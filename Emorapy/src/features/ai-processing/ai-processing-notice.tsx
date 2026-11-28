import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";

import {
  aiProcessingCopy,
  aiProcessingSummary,
  type AiProcessingActivation,
} from "./ai-processing-copy";
import styles from "./ai-processing-notice.module.css";

export function AiProcessingNotice({
  activation,
  provider,
  surface,
  personal,
}: Readonly<{
  activation: AiProcessingActivation;
  provider: ModelProcessingProvider;
  personal?: "brief" | "full" | undefined;
  surface:
    | "Your companion"
    | "Structured review"
    | "Context Capsule"
    | "Private Learning";
}>) {
  return (
    <aside
      aria-label={`${surface} AI processing disclosure`}
      className={styles.notice}
      data-model-provider={provider}
      data-personal={personal}
    >
      {personal === "brief" ? (
        <p>
          Sending a message requests an AI reply.{" "}
          {aiProcessingSummary(provider, activation, true)}
        </p>
      ) : (
        <>
          <strong>How your messages reach the AI</strong>
          {personal ? null : (
            <p className={styles.summary}>
              {aiProcessingSummary(provider, activation)}
            </p>
          )}
          <p>{aiProcessingCopy(provider, activation, Boolean(personal))}</p>
        </>
      )}
    </aside>
  );
}
