import { useEffect, useId, useRef } from "react";

import type { PrivateThreadReadModel } from "@/shared/contracts/private-conversation";
import { urgentHumanSupportResources } from "@/shared/support-resources/catalog";

import styles from "./private-conversation.module.css";

export function currentPersonalSafetySupportRun(
  thread: PrivateThreadReadModel | null,
) {
  // Use the server's current-source projection, never the historical run.
  const run = thread?.conversationStatusRun;
  const source = thread?.messages.at(-1);
  if (
    thread?.status === "active" &&
    run?.taskId === "AI-PRI-CONVERSE-001" &&
    run.status === "withheld" &&
    run.failureKind === "safety_signal" &&
    run.retryable === false &&
    source?.authorType === "human" &&
    source.id === run.sourceMessageId &&
    source.canStructure
  ) {
    return run;
  }
  return null;
}

export function PersonalSafetySupport({
  revealInTranscript,
}: Readonly<{ revealInTranscript: (element: HTMLElement) => void }>) {
  const titleId = useId();
  const linkHintId = useId();
  const card = useRef<HTMLElement>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (card.current) revealInTranscript(card.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [revealInTranscript]);

  return (
    <section
      ref={card}
      aria-labelledby={titleId}
      className={styles.personalSafetySupport}
    >
      <details open>
        <summary id={titleId}>Human support options</summary>
        <p>
          If you or someone else is in immediate danger, call your local
          emergency services now.
        </p>
        <span id={linkHintId} className="sr-only">
          Opens in a new tab.
        </span>
        <ul>
          {urgentHumanSupportResources.map(({ href, name }) => (
            <li key={href}>
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                aria-describedby={linkHintId}
              >
                {name}
              </a>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
