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
}: Readonly<{
  activation: AiProcessingActivation;
  provider: ModelProcessingProvider;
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
    >
      <strong>How your messages reach the AI</strong>
      <p className={styles.summary}>
        {aiProcessingSummary(provider, activation)}
      </p>
      <p>{aiProcessingCopy(provider, activation)}</p>
    </aside>
  );
}
