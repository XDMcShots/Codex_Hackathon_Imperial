import type { FacilitatorRoomMessageReadModel } from "@/shared/contracts/room";

import { roomAiName, roomModeLabel } from "@/features/ai-naming/ai-names";

import { facilitatorSourceKindLabel } from "./facilitator-source-label";
import styles from "./room.module.css";

export function FacilitatorMessage({
  message,
}: Readonly<{ message: FacilitatorRoomMessageReadModel }>) {
  const usedSources = message.intervention.sources.filter(
    (source) => source.usedInResponse,
  );

  return (
    <article
      className={`${styles.otherMessage} ${styles.facilitatorMessage}`}
      data-author-type="shared-facilitator"
    >
      <div
        className={`${styles.avatar} ${styles.facilitatorAvatar}`}
        aria-hidden="true"
      >
        E
      </div>
      <div className={`${styles.bubble} ${styles.facilitatorBubble}`}>
        <div className={styles.facilitatorIdentity}>
          <strong>{roomAiName}</strong>
          <span>
            {message.intervention.timing === "direct_request"
              ? message.intervention.requestedByDisplayName
                ? `Answering ${message.intervention.requestedByDisplayName}'s @Emorapy request`
                : "Answering an @Emorapy request"
              : message.intervention.timing === "participant_request"
                ? message.intervention.requestedByDisplayName
                  ? `Clarifying a message for ${message.intervention.requestedByDisplayName}`
                  : "Clarifying a selected message"
                : "Stepping in under the Room setting"}
          </span>
        </div>
        <p>{message.text}</p>
        <p className={styles.facilitatorBoundary}>
          {message.intervention.contextBoundary}
        </p>
        <div className={styles.interventionPanels}>
          <details>
            <summary>Why I stepped in</summary>
            <p>{message.intervention.rationale}</p>
            <small>
              {message.intervention.triggerLabel}. Room setting:{" "}
              {roomModeLabel(message.intervention.charterMode)}.
            </small>
          </details>
          {message.intervention.outputType === "conversation_reply" &&
          usedSources.length === 0 ? null : (
            <details>
              <summary>Sources used ({usedSources.length})</summary>
              <div className={styles.interventionSources}>
                {usedSources.map((source) => (
                  <article key={source.sourceId}>
                    <strong>{source.label}</strong>
                    <p>{source.text}</p>
                    <small>
                      {facilitatorSourceKindLabel(source.authority)}
                    </small>
                  </article>
                ))}
              </div>
            </details>
          )}
          {message.intervention.uncertainties.length ? (
            <details>
              <summary>What I&apos;m not sure about</summary>
              <ul>
                {message.intervention.uncertainties.map((uncertainty) => (
                  <li key={uncertainty}>{uncertainty}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {message.intervention.proposedSummary ? (
            <details>
              <summary>Proposed summary</summary>
              <p>{message.intervention.proposedSummary.text}</p>
              <small>Proposal only; no agreement or state change.</small>
            </details>
          ) : null}
          {message.intervention.moduleOffer ? (
            <details>
              <summary>Optional structured exchange</summary>
              <p>{message.intervention.moduleOffer.purpose}</p>
              <small>
                Offer only; no module, agreement, or room state was activated.
              </small>
            </details>
          ) : null}
        </div>
      </div>
    </article>
  );
}
