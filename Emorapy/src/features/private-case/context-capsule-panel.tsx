"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import {
  capsuleClaimTypes,
  type CapsuleClaimType,
  type ContextCapsuleReadModel,
  type ContextCapsuleReviewReadModel,
} from "@/shared/contracts/context-capsule";
import { AiProcessingNotice } from "@/features/ai-processing/ai-processing-notice";
import type { ModelProcessingProvider } from "@/shared/contracts/model-processing";

import styles from "./private-case.module.css";

type Envelope<T> = Readonly<{ data: T }>;
type Notice = Readonly<{ kind: "error" | "warning" | "success"; text: string }>;
type ErrorPayload = Readonly<{
  error?: Readonly<{
    code?: string;
    message?: string;
    currentVersion?: number;
    currentState?: string;
  }>;
}>;

const claimLabels: Record<CapsuleClaimType, string> = {
  observation: "Observation",
  perspective: "Perspective",
  feeling: "Feeling",
  need: "Need",
  boundary: "Boundary",
  request: "Request",
  constraint: "Constraint",
  unknown: "Unknown",
};

const effectLabels = {
  audience: "Case participants",
  purpose: "Repair conversation",
  scope: "This case only",
  duration: "Until case closure",
} as const;

function operationKey(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

async function parseError(response: Response) {
  return (await response.json().catch(() => ({}))) as ErrorPayload;
}

export function ContextCapsulePanel({
  initialReview,
  currentCaseVersion,
  modelProvider,
  sourceRevision,
  onReviewChange,
}: Readonly<{
  initialReview: ContextCapsuleReviewReadModel;
  currentCaseVersion: number;
  modelProvider: ModelProcessingProvider;
  sourceRevision: number;
  onReviewChange?: () => void;
}>) {
  const caseId = initialReview.caseId;
  const generationKey = useRef(operationKey("capsule_generate"));
  const humanKey = useRef(operationKey("capsule_human"));
  const decisionKeys = useRef(new Map<string, string>());
  const editKeys = useRef(new Map<string, string>());
  const humanTextRef = useRef<HTMLTextAreaElement>(null);
  const withdrawalConfirmRef = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState(initialReview);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [showHumanForm, setShowHumanForm] = useState(false);
  const [humanText, setHumanText] = useState("");
  const [humanClaimType, setHumanClaimType] =
    useState<CapsuleClaimType>("observation");
  const [editingCapsuleId, setEditingCapsuleId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editClaimType, setEditClaimType] =
    useState<CapsuleClaimType>("observation");
  const [withdrawingCapsuleId, setWithdrawingCapsuleId] = useState<
    string | null
  >(null);

  const applyReview = useCallback((current: ContextCapsuleReviewReadModel) => {
    setReview(current);
    const eligible = new Set(
      current.eligibleSources.map((source) => source.id),
    );
    setSelectedSourceIds((selected) =>
      selected.filter((sourceId) => eligible.has(sourceId)),
    );
  }, []);

  const loadReview = useCallback(
    async (showSuccess = false) => {
      setBusy("load-capsules");
      try {
        const response = await fetch(`/api/cases/${caseId}/capsules`, {
          cache: "no-store",
        });
        if (!response.ok) {
          throw new Error("Context Capsules are unavailable.");
        }
        const result =
          (await response.json()) as Envelope<ContextCapsuleReviewReadModel>;
        applyReview(result.data);
        if (showSuccess) {
          setNotice({
            kind: "success",
            text: "Current confirmed sources and capsule versions loaded.",
          });
        }
      } catch (error) {
        setNotice({
          kind: "error",
          text:
            error instanceof Error
              ? error.message
              : "Context Capsules are unavailable.",
        });
      } finally {
        setBusy(null);
      }
    },
    [applyReview, caseId],
  );

  useEffect(() => {
    if (currentCaseVersion === review.caseVersion && sourceRevision === 0) {
      return;
    }
    const refresh = window.setTimeout(() => void loadReview(), 0);
    return () => window.clearTimeout(refresh);
  }, [currentCaseVersion, loadReview, review.caseVersion, sourceRevision]);

  useEffect(() => {
    if (showHumanForm) humanTextRef.current?.focus();
  }, [showHumanForm]);

  useEffect(() => {
    if (editingCapsuleId) {
      document.getElementById(`capsule-text-${editingCapsuleId}`)?.focus();
    }
  }, [editingCapsuleId]);

  useEffect(() => {
    if (withdrawingCapsuleId) withdrawalConfirmRef.current?.focus();
  }, [withdrawingCapsuleId]);

  function focusCapsule(capsuleId: string) {
    window.requestAnimationFrame(() => {
      document.getElementById(`capsule-${capsuleId}`)?.focus();
    });
  }

  function closeHumanForm() {
    setShowHumanForm(false);
    window.requestAnimationFrame(() => {
      document.getElementById("write-without-ai")?.focus();
    });
  }

  function toggleSource(sourceId: string) {
    setSelectedSourceIds((current) =>
      current.includes(sourceId)
        ? current.filter((id) => id !== sourceId)
        : [...current, sourceId],
    );
  }

  async function generate() {
    setBusy("generate-capsules");
    setNotice(null);
    try {
      const response = await fetch(`/api/cases/${caseId}/capsules/runs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": generationKey.current,
        },
        body: JSON.stringify({
          expectedCaseVersion: review.caseVersion,
          sourceItemIds: selectedSourceIds,
        }),
      });
      if (!response.ok) {
        const payload = await parseError(response);
        if (payload.error?.code === "stale_version") {
          await loadReview();
          setNotice({
            kind: "warning",
            text: "The private source changed. Review and select the current confirmed wording again.",
          });
          return;
        }
        throw new Error(
          payload.error?.message ??
            "Capsule suggestions could not be generated.",
        );
      }
      const result =
        (await response.json()) as Envelope<ContextCapsuleReviewReadModel>;
      applyReview(result.data);
      onReviewChange?.();
      setSelectedSourceIds([]);
      if (result.data.latestRun?.status === "withheld") {
        generationKey.current = operationKey("capsule_generate");
        setNotice({
          kind: "warning",
          text: "AI wording was withheld. No capsule or consent was created; you can retry or write your own.",
        });
      } else {
        setNotice({
          kind: "success",
          text: "Draft wording is ready. It remains unapproved until you review this exact version.",
        });
      }
    } catch (error) {
      setNotice({
        kind: "error",
        text: `${error instanceof Error ? error.message : "Capsule suggestions could not be generated."} Your confirmed sources remain private.`,
      });
    } finally {
      setBusy(null);
    }
  }

  async function createHuman(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("human-capsule");
    setNotice(null);
    try {
      const response = await fetch(`/api/cases/${caseId}/capsules`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": humanKey.current,
        },
        body: JSON.stringify({
          expectedCaseVersion: review.caseVersion,
          sourceItemIds: selectedSourceIds,
          exactText: humanText,
          claimType: humanClaimType,
        }),
      });
      if (!response.ok) {
        const payload = await parseError(response);
        throw new Error(
          payload.error?.message ?? "Your capsule was not saved.",
        );
      }
      const result =
        (await response.json()) as Envelope<ContextCapsuleReviewReadModel>;
      applyReview(result.data);
      onReviewChange?.();
      humanKey.current = operationKey("capsule_human");
      setHumanText("");
      setSelectedSourceIds([]);
      setShowHumanForm(false);
      setNotice({
        kind: "success",
        text: "Your wording was saved as an unapproved private capsule.",
      });
    } catch (error) {
      setNotice({
        kind: "error",
        text: `${error instanceof Error ? error.message : "Your capsule was not saved."} Your text remains here.`,
      });
    } finally {
      setBusy(null);
    }
  }

  function beginEdit(capsule: ContextCapsuleReadModel) {
    setEditingCapsuleId(capsule.id);
    setEditText(capsule.exactText);
    setEditClaimType(capsule.claimType);
    setWithdrawingCapsuleId(null);
  }

  async function edit(capsule: ContextCapsuleReadModel) {
    const identity = `${capsule.id}:${capsule.version}:${editText}:${editClaimType}`;
    const idempotencyKey =
      editKeys.current.get(identity) ?? operationKey("capsule_edit");
    editKeys.current.set(identity, idempotencyKey);
    setBusy(`edit:${capsule.id}`);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/cases/${caseId}/capsules/${capsule.id}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            expectedVersion: capsule.version,
            exactText: editText,
            claimType: editClaimType,
          }),
        },
      );
      if (!response.ok) {
        const payload = await parseError(response);
        if (payload.error?.code === "stale_version") await loadReview();
        throw new Error(
          payload.error?.code === "stale_version"
            ? "This capsule changed. The current version has been loaded."
            : (payload.error?.message ?? "The edit was not saved."),
        );
      }
      const result =
        (await response.json()) as Envelope<ContextCapsuleReviewReadModel>;
      applyReview(result.data);
      onReviewChange?.();
      editKeys.current.delete(identity);
      setEditingCapsuleId(null);
      focusCapsule(capsule.id);
      setNotice({
        kind: "success",
        text: "A new unapproved version was saved. Earlier approval, if any, was not inherited.",
      });
    } catch (error) {
      setNotice({
        kind: "error",
        text:
          error instanceof Error ? error.message : "The edit was not saved.",
      });
    } finally {
      setBusy(null);
    }
  }

  async function decide(
    capsule: ContextCapsuleReadModel,
    action: "approve" | "reject" | "withdraw",
  ) {
    const identity = `${capsule.id}:${capsule.version}:${action}`;
    const idempotencyKey =
      decisionKeys.current.get(identity) ?? operationKey("capsule_decision");
    decisionKeys.current.set(identity, idempotencyKey);
    setBusy(`${action}:${capsule.id}`);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/cases/${caseId}/capsules/${capsule.id}/decisions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            expectedVersion: capsule.version,
            action,
          }),
        },
      );
      if (!response.ok) {
        const payload = await parseError(response);
        if (payload.error?.code === "stale_version") await loadReview();
        throw new Error(
          payload.error?.code === "stale_version"
            ? "The capsule or its source changed. Review the current version before deciding."
            : (payload.error?.message ?? "The decision was not saved."),
        );
      }
      const result =
        (await response.json()) as Envelope<ContextCapsuleReviewReadModel>;
      applyReview(result.data);
      onReviewChange?.();
      decisionKeys.current.delete(identity);
      setWithdrawingCapsuleId(null);
      focusCapsule(capsule.id);
      setNotice({
        kind: "success",
        text:
          action === "approve"
            ? "This exact version is source-approved. It is still not visible to your partner until later participation gates pass."
            : action === "withdraw"
              ? "Approval was withdrawn. This version is no longer eligible for later use."
              : "This version was rejected and remains in private history only.",
      });
    } catch (error) {
      setNotice({
        kind: "error",
        text:
          error instanceof Error
            ? error.message
            : "The decision was not saved.",
      });
    } finally {
      setBusy(null);
    }
  }

  const selectedCount = selectedSourceIds.length;

  return (
    <details className={`${styles.structurePanel} ${styles.capsulePanel}`}>
      <summary>
        <span>
          <strong>Context Capsule</strong>
          <small>Choose the minimum exact wording for later use</small>
        </span>
        <span className={styles.summaryCount}>
          {review.eligibleCapsuleIds.length} source-approved
        </span>
      </summary>

      <div className={styles.structureBody}>
        <div className={styles.capsuleIntro}>
          <div>
            <p className={styles.eyebrow}>Private consent panel</p>
            <h2>Approval belongs to an exact version.</h2>
            <p>
              Select only the confirmed items needed for this capsule. AI can
              propose wording; it cannot approve, share, notify, or change the
              case.
            </p>
          </div>
          <aside
            className={styles.effectCard}
            aria-label="Exact capsule effect"
          >
            <strong>Effect if this exact version is approved</strong>
            <dl>
              <div>
                <dt>Audience</dt>
                <dd>{effectLabels.audience}</dd>
              </div>
              <div>
                <dt>Purpose</dt>
                <dd>{effectLabels.purpose}</dd>
              </div>
              <div>
                <dt>Scope</dt>
                <dd>{effectLabels.scope}</dd>
              </div>
              <div>
                <dt>Duration</dt>
                <dd>{effectLabels.duration}</dd>
              </div>
            </dl>
            <p>{review.effect.expectedEffect}</p>
          </aside>
        </div>

        <p className={styles.irreversibilityNote}>
          Approval can be withdrawn for future use. It cannot make information
          unknown to someone who has already seen it.
        </p>

        <section
          className={styles.sourceChooser}
          aria-labelledby="capsule-source-title"
        >
          <div className={styles.sourceChooserHeading}>
            <div>
              <h3 id="capsule-source-title">Choose confirmed sources</h3>
              <p>No source is selected by default.</p>
            </div>
            <button
              className={styles.secondaryButton}
              id="write-without-ai"
              type="button"
              disabled={busy !== null}
              onClick={() => void loadReview(true)}
            >
              Refresh sources
            </button>
          </div>

          {review.eligibleSources.length > 0 ? (
            <div className={styles.sourceChoices}>
              {review.eligibleSources.map((source) => (
                <label className={styles.sourceChoice} key={source.id}>
                  <input
                    type="checkbox"
                    checked={selectedSourceIds.includes(source.id)}
                    disabled={busy !== null}
                    onChange={() => toggleSource(source.id)}
                  />
                  <span>
                    <strong>{source.itemType}</strong>
                    <small>
                      Version {source.version} · {source.uncertaintyLabel}
                    </small>
                    <span>{source.content}</span>
                  </span>
                </label>
              ))}
            </div>
          ) : (
            <p className={styles.emptyStructure}>
              No eligible sources yet. Confirm exact wording in Structured
              review, then refresh this panel.
            </p>
          )}

          <AiProcessingNotice
            activation="explicit_action"
            provider={modelProvider}
            surface="Context Capsule"
          />

          <div className={styles.capsuleDraftActions}>
            {review.availableActions.includes("generate_draft") ? (
              <button
                type="button"
                disabled={busy !== null || selectedCount === 0}
                onClick={() => void generate()}
              >
                {busy === "generate-capsules"
                  ? "Drafting…"
                  : `Ask AI to draft from ${selectedCount} selected`}
              </button>
            ) : null}
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={busy !== null || selectedCount === 0}
              onClick={() => setShowHumanForm(true)}
            >
              Write without AI
            </button>
            <button
              className={styles.textButton}
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setSelectedSourceIds([]);
                closeHumanForm();
                setNotice({
                  kind: "success",
                  text: "Nothing changed. All confirmed items and capsules remain private.",
                });
              }}
            >
              Keep all private
            </button>
          </div>
        </section>

        {showHumanForm ? (
          <form
            className={styles.capsuleHumanForm}
            onSubmit={(event) => void createHuman(event)}
          >
            <div className={styles.humanFormHeading}>
              <div>
                <strong>Write the exact capsule yourself</strong>
                <p>
                  This creates an unapproved version from the selected sources.
                </p>
              </div>
              <button
                className={styles.textButton}
                type="button"
                onClick={closeHumanForm}
              >
                Close
              </button>
            </div>
            <label htmlFor="human-capsule-claim">Claim label</label>
            <select
              id="human-capsule-claim"
              value={humanClaimType}
              onChange={(event) =>
                setHumanClaimType(event.target.value as CapsuleClaimType)
              }
            >
              {capsuleClaimTypes.map((claimType) => (
                <option key={claimType} value={claimType}>
                  {claimLabels[claimType]}
                </option>
              ))}
            </select>
            <label htmlFor="human-capsule-text">Exact wording</label>
            <textarea
              id="human-capsule-text"
              ref={humanTextRef}
              maxLength={1_500}
              required
              rows={4}
              value={humanText}
              onChange={(event) => setHumanText(event.target.value)}
            />
            <button
              type="submit"
              disabled={
                busy !== null || !humanText.trim() || selectedCount === 0
              }
            >
              {busy === "human-capsule"
                ? "Saving privately…"
                : "Save unapproved capsule"}
            </button>
          </form>
        ) : null}

        <div className={styles.structureNotice} aria-live="polite">
          {notice ? <p className={styles[notice.kind]}>{notice.text}</p> : null}
        </div>

        {review.capsules.length > 0 ? (
          <div className={styles.capsuleList} aria-label="Context Capsules">
            {review.capsules.map((capsule) => {
              const editing = editingCapsuleId === capsule.id;
              const withdrawing = withdrawingCapsuleId === capsule.id;
              return (
                <article
                  className={`${styles.capsuleCard} ${
                    capsule.authorType === "private_ai"
                      ? styles.capsuleCardAi
                      : styles.capsuleCardOwner
                  }`}
                  id={`capsule-${capsule.id}`}
                  key={capsule.id}
                  tabIndex={-1}
                >
                  <div className={styles.itemAvatar} aria-hidden="true">
                    {capsule.authorType === "private_ai" ? "AI" : "You"}
                  </div>
                  <div className={styles.itemContent}>
                    <span className={styles.visuallyHidden}>
                      {capsule.authorType === "private_ai"
                        ? "AI-authored private capsule."
                        : "Owner-authored private capsule."}
                    </span>
                    <div className={styles.itemMeta}>
                      <span>{claimLabels[capsule.claimType]}</span>
                      <span>Version {capsule.version}</span>
                      <span>{capsule.decisionState.replaceAll("_", " ")}</span>
                    </div>

                    {editing ? (
                      <div className={styles.inlineEditor}>
                        <label htmlFor={`capsule-claim-${capsule.id}`}>
                          Claim label
                        </label>
                        <select
                          id={`capsule-claim-${capsule.id}`}
                          value={editClaimType}
                          onChange={(event) =>
                            setEditClaimType(
                              event.target.value as CapsuleClaimType,
                            )
                          }
                        >
                          {capsuleClaimTypes.map((claimType) => (
                            <option key={claimType} value={claimType}>
                              {claimLabels[claimType]}
                            </option>
                          ))}
                        </select>
                        <label htmlFor={`capsule-text-${capsule.id}`}>
                          Exact wording
                        </label>
                        <textarea
                          id={`capsule-text-${capsule.id}`}
                          maxLength={1_500}
                          required
                          rows={4}
                          value={editText}
                          onChange={(event) => setEditText(event.target.value)}
                        />
                        <p className={styles.versionWarning}>
                          Saving creates a new unapproved version. Approval does
                          not carry forward.
                        </p>
                        <div className={styles.itemActions}>
                          <button
                            type="button"
                            disabled={busy !== null || !editText.trim()}
                            onClick={() => void edit(capsule)}
                          >
                            {busy === `edit:${capsule.id}`
                              ? "Saving version…"
                              : "Save as new version"}
                          </button>
                          <button
                            className={styles.secondaryButton}
                            type="button"
                            disabled={busy !== null}
                            onClick={() => {
                              setEditingCapsuleId(null);
                              focusCapsule(capsule.id);
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className={styles.capsuleText}>
                          {capsule.exactText}
                        </p>
                        <p className={styles.capsuleSourceCount}>
                          Built from {capsule.sourceItemIds.length} exact source
                          {capsule.sourceItemIds.length === 1 ? "" : "s"}
                        </p>
                        {capsule.ineligibilityReasons.includes(
                          "source_changed",
                        ) ? (
                          <p className={styles.versionWarning}>
                            A linked source changed. This version is ineligible
                            until you create and review new wording.
                          </p>
                        ) : null}
                        {withdrawing ? (
                          <div
                            className={styles.withdrawConfirm}
                            role="group"
                            aria-label="Confirm capsule approval withdrawal"
                          >
                            <p>
                              Withdraw future eligibility? This cannot make
                              already seen information unknown.
                            </p>
                            <div className={styles.itemActions}>
                              <button
                                className={styles.rejectButton}
                                ref={withdrawalConfirmRef}
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void decide(capsule, "withdraw")}
                              >
                                {busy === `withdraw:${capsule.id}`
                                  ? "Withdrawing…"
                                  : "Confirm withdrawal"}
                              </button>
                              <button
                                className={styles.secondaryButton}
                                type="button"
                                disabled={busy !== null}
                                onClick={() => {
                                  setWithdrawingCapsuleId(null);
                                  focusCapsule(capsule.id);
                                }}
                              >
                                Keep approval
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className={styles.itemActions}>
                            {capsule.availableActions.includes("approve") ? (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void decide(capsule, "approve")}
                              >
                                {busy === `approve:${capsule.id}`
                                  ? "Approving…"
                                  : "Approve this exact version"}
                              </button>
                            ) : null}
                            <button
                              className={styles.secondaryButton}
                              type="button"
                              disabled={busy !== null}
                              onClick={() => beginEdit(capsule)}
                            >
                              Edit wording or label
                            </button>
                            {capsule.availableActions.includes("reject") ? (
                              <button
                                className={styles.rejectButton}
                                id={`withdraw-capsule-${capsule.id}`}
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void decide(capsule, "reject")}
                              >
                                Reject this version
                              </button>
                            ) : null}
                            {capsule.availableActions.includes("withdraw") ? (
                              <button
                                className={styles.rejectButton}
                                type="button"
                                disabled={busy !== null}
                                onClick={() =>
                                  setWithdrawingCapsuleId(capsule.id)
                                }
                              >
                                Withdraw approval
                              </button>
                            ) : null}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <p className={styles.emptyStructure}>
            No capsule wording yet. Selecting sources alone creates nothing.
          </p>
        )}
      </div>
    </details>
  );
}
