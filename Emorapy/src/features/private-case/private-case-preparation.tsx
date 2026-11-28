"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import type { ContextCapsuleReviewReadModel } from "@/shared/contracts/context-capsule";
import type { CaseReadinessReadModel } from "@/shared/contracts/case-readiness";
import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";
import type { PrivateCaseReadModel } from "@/shared/contracts/private-case";
import type { StructuredReflectionReadModel } from "@/shared/contracts/structured-reflection";

import styles from "./private-case.module.css";
import { ContextCapsulePanel } from "./context-capsule-panel";
import { NeutralTopicPicker } from "./neutral-topic-picker";
import { CaseReadinessPanel } from "./case-readiness-panel";
import { StructuredReflectionPanel } from "./structured-reflection-panel";

type Envelope<T> = Readonly<{ data: T }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{
    code?: string;
    message?: string;
    currentVersion?: number;
  }>;
}>;
type Notice = Readonly<{ kind: "error" | "warning" | "success"; text: string }>;

async function errorPayload(response: Response) {
  return (await response.json().catch(() => ({}))) as ErrorPayload;
}

export function PrivateCasePreparation({
  initialCase,
  initialStructuredReview,
  initialCapsuleReview,
  initialReadiness,
  modelProvider,
}: Readonly<{
  initialCase: PrivateCaseReadModel;
  initialStructuredReview: StructuredReflectionReadModel;
  initialCapsuleReview: ContextCapsuleReviewReadModel;
  initialReadiness: CaseReadinessReadModel | null;
  modelProvider: ModelProcessingProvider;
}>) {
  const router = useRouter();
  const discardKey = useRef(`case_discard_${crypto.randomUUID()}`);
  const [privateCase, setPrivateCase] = useState(initialCase);
  const [privateTitle, setPrivateTitle] = useState(initialCase.privateTitle);
  const [neutralTopic, setNeutralTopic] = useState(initialCase.neutralTopic);
  const [incidentPrompt, setIncidentPrompt] = useState(
    initialCase.incidentPrompt,
  );
  const [desiredOutcome, setDesiredOutcome] = useState(
    initialCase.desiredOutcome,
  );
  const [readiness, setReadiness] = useState(initialCase.readiness);
  const [status, setStatus] = useState<
    "idle" | "saving" | "reloading" | "discarding"
  >("idle");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [readinessRevision, setReadinessRevision] = useState(0);
  const discardTriggerRef = useRef<HTMLButtonElement>(null);
  const confirmDiscardRef = useRef<HTMLButtonElement>(null);
  const returnFocusAfterCancel = useRef(false);

  useEffect(() => {
    if (confirmDiscard && status === "idle") {
      confirmDiscardRef.current?.focus();
      return;
    }
    if (returnFocusAfterCancel.current) {
      discardTriggerRef.current?.focus();
      returnFocusAfterCancel.current = false;
    }
  }, [confirmDiscard, status]);

  const noteSourceReviewChange = useCallback(() => {
    setSourceRevision((revision) => revision + 1);
    setReadinessRevision((revision) => revision + 1);
  }, []);

  const noteReadinessChange = useCallback(() => {
    setReadinessRevision((revision) => revision + 1);
  }, []);

  function applyCurrent(current: PrivateCaseReadModel) {
    setPrivateCase(current);
    setPrivateTitle(current.privateTitle);
    setNeutralTopic(current.neutralTopic);
    setIncidentPrompt(current.incidentPrompt);
    setDesiredOutcome(current.desiredOutcome);
    setReadiness(current.readiness);
  }

  async function loadCurrent() {
    setStatus("reloading");
    setNotice(null);

    try {
      const response = await fetch(`/api/cases/${privateCase.id}/preparation`, {
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error("The current private draft could not be loaded.");
      }
      const result = (await response.json()) as Envelope<PrivateCaseReadModel>;
      applyCurrent(result.data);
      setNotice({
        kind: "success",
        text: "Latest draft loaded.",
      });
    } catch {
      setNotice({
        kind: "error",
        text: "The current draft is unavailable. Your last visible snapshot remains on screen.",
      });
    } finally {
      setStatus("idle");
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("saving");
    setNotice(null);

    try {
      const response = await fetch(`/api/cases/${privateCase.id}/preparation`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedVersion: privateCase.version,
          privateTitle,
          neutralTopic,
          incidentPrompt,
          desiredOutcome,
          readiness,
        }),
      });

      if (!response.ok) {
        const payload = await errorPayload(response);
        if (payload.error?.code === "stale_version") {
          setNotice({
            kind: "warning",
            text: "Not saved. This draft changed somewhere else. Load the latest draft before editing again.",
          });
          return;
        }
        throw new Error(payload.error?.message ?? "The draft was not saved.");
      }

      const saved = (await response.json()) as Envelope<PrivateCaseReadModel>;
      setPrivateCase(saved.data);

      try {
        const readback = await fetch(
          `/api/cases/${privateCase.id}/preparation`,
          { cache: "no-store" },
        );
        if (!readback.ok) throw new Error("readback_failed");
        const current =
          (await readback.json()) as Envelope<PrivateCaseReadModel>;
        applyCurrent(current.data);
        noteReadinessChange();
        setNotice({
          kind: "success",
          text: "Saved privately.",
        });
      } catch {
        setNotice({
          kind: "warning",
          text: "Saved, but this view couldn't refresh. Your saved draft is shown.",
        });
      }
    } catch (saveError) {
      setNotice({
        kind: "error",
        text: `${saveError instanceof Error ? saveError.message : "The draft was not saved."} Your private edits are still here.`,
      });
    } finally {
      setStatus("idle");
    }
  }

  async function discard() {
    setStatus("discarding");
    setNotice(null);

    try {
      const response = await fetch(`/api/cases/${privateCase.id}/discard`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": discardKey.current,
        },
        body: JSON.stringify({
          expectedVersion: privateCase.version,
          confirmed: true,
        }),
      });
      if (!response.ok) {
        const payload = await errorPayload(response);
        throw new Error(
          payload.error?.message ?? "The draft was not discarded.",
        );
      }
      router.push("/home#welcome-title");
      router.refresh();
    } catch (discardError) {
      setNotice({
        kind: "error",
        text:
          discardError instanceof Error
            ? discardError.message
            : "The draft was not discarded.",
      });
      setStatus("idle");
    }
  }

  const topicEditable =
    privateCase.caseRole === "creator" &&
    privateCase.status === "private_draft";

  return (
    <section className={styles.formCard} aria-labelledby="preparation-title">
      <div className={styles.intro}>
        <p className={styles.eyebrow}>Private preparation</p>
        <h1 id="preparation-title">
          {privateCase.status === "room_active"
            ? "Prepare privately while the Room stays open."
            : "Prepare privately before sharing anything."}
        </h1>
        <p>
          Visible only to you within EMORAPY. Saving does not notify the other
          participant
          {privateCase.status === "room_active"
            ? " or interrupt human conversation in the Room."
            : " or advance this case into a shared stage."}
        </p>
      </div>

      <form onSubmit={(event) => void save(event)}>
        <label htmlFor="prepare-private-title">Private title</label>
        <input
          id="prepare-private-title"
          maxLength={120}
          required
          value={privateTitle}
          onChange={(event) => setPrivateTitle(event.target.value)}
        />
        <p className={styles.fieldHint}>Only you see this title.</p>
        <NeutralTopicPicker
          id="prepare-neutral-topic"
          editable={topicEditable}
          value={neutralTopic}
          onChange={setNeutralTopic}
        />
        <label htmlFor="prepare-incident">What happened from your view?</label>
        <textarea
          id="prepare-incident"
          maxLength={4_000}
          required
          rows={6}
          value={incidentPrompt}
          onChange={(event) => setIncidentPrompt(event.target.value)}
        />
        <label htmlFor="prepare-outcome">What would feel useful?</label>
        <textarea
          id="prepare-outcome"
          maxLength={1_000}
          required
          rows={4}
          value={desiredOutcome}
          onChange={(event) => setDesiredOutcome(event.target.value)}
        />
        <label htmlFor="prepare-readiness">Private readiness</label>
        <select
          id="prepare-readiness"
          value={readiness}
          onChange={(event) =>
            setReadiness(
              event.target.value as PrivateCaseReadModel["readiness"],
            )
          }
        >
          <option value="drafting">Keep shaping this draft</option>
          <option value="ready_for_structure">
            Ready for structured review next
          </option>
        </select>
        <p className={styles.fieldHint}>
          Choose &ldquo;Ready for structured review next&rdquo; when you want to
          sort these notes into parts in Structured review below.
        </p>

        <div className={styles.formFooter}>
          <button type="submit" disabled={status !== "idle"}>
            {status === "saving" ? "Saving privately…" : "Save private draft"}
          </button>
        </div>
      </form>

      <div className={styles.noticeSlot} aria-live="polite">
        {notice ? <p className={styles[notice.kind]}>{notice.text}</p> : null}
      </div>
      {notice?.kind === "warning" || notice?.kind === "error" ? (
        <button
          className={styles.secondaryButton}
          type="button"
          disabled={status !== "idle"}
          onClick={() => void loadCurrent()}
        >
          {status === "reloading"
            ? "Loading current draft…"
            : "Load current draft"}
        </button>
      ) : null}

      <StructuredReflectionPanel
        initialReview={initialStructuredReview}
        currentCaseVersion={privateCase.version}
        modelProvider={modelProvider}
        onReviewChange={noteSourceReviewChange}
      />

      <ContextCapsulePanel
        initialReview={initialCapsuleReview}
        currentCaseVersion={privateCase.version}
        modelProvider={modelProvider}
        sourceRevision={sourceRevision}
        onReviewChange={noteReadinessChange}
      />

      {initialReadiness ? (
        <CaseReadinessPanel
          initialReadiness={initialReadiness}
          refreshRevision={readinessRevision}
        />
      ) : null}

      {privateCase.availableActions.includes("discard") ? (
        <div className={styles.discardZone}>
          {!confirmDiscard ? (
            <button
              ref={discardTriggerRef}
              className={styles.textButton}
              type="button"
              disabled={status !== "idle"}
              onClick={() => setConfirmDiscard(true)}
            >
              Discard this unshared draft
            </button>
          ) : (
            <div
              className={styles.confirmPanel}
              role="group"
              aria-label="Confirm discard"
            >
              <div>
                <strong>End this private draft?</strong>
                <p>
                  It will leave active views without notifying your partner.
                  Withdrawal preserves the record without allowing further use.
                </p>
              </div>
              <div className={styles.confirmActions}>
                <button
                  ref={confirmDiscardRef}
                  className={styles.dangerButton}
                  type="button"
                  disabled={status !== "idle"}
                  onClick={() => void discard()}
                >
                  {status === "discarding" ? "Discarding…" : "Confirm discard"}
                </button>
                <button
                  className={styles.secondaryButton}
                  type="button"
                  disabled={status !== "idle"}
                  onClick={() => {
                    returnFocusAfterCancel.current = true;
                    setConfirmDiscard(false);
                  }}
                >
                  Keep draft
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
