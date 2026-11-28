"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import type {
  StructuredReflectionItemReadModel,
  StructuredReflectionItemType,
  StructuredReflectionReadModel,
} from "@/shared/contracts/structured-reflection";
import { structuredReflectionItemTypes } from "@/shared/contracts/structured-reflection";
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
  }>;
}>;

const typeLabels: Record<StructuredReflectionItemType, string> = {
  observation: "Observation",
  interpretation: "Interpretation",
  feeling: "Feeling",
  need: "Need",
  goal: "Goal",
  unknown: "Unknown",
};

async function parseError(response: Response) {
  return (await response.json().catch(() => ({}))) as ErrorPayload;
}

function operationKey(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function StructuredReflectionPanel({
  initialReview,
  currentCaseVersion,
  modelProvider,
  onReviewChange,
}: Readonly<{
  initialReview: StructuredReflectionReadModel;
  currentCaseVersion: number;
  modelProvider: ModelProcessingProvider;
  onReviewChange?: () => void;
}>) {
  const generationKey = useRef(operationKey("structure_generate"));
  const ownerItemKey = useRef(operationKey("structure_owner"));
  const decisionKeys = useRef(new Map<string, string>());
  const caseId = initialReview.caseId;
  const [review, setReview] = useState(initialReview);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [showOwnerForm, setShowOwnerForm] = useState(false);
  const [ownerType, setOwnerType] =
    useState<StructuredReflectionItemType>("observation");
  const [ownerText, setOwnerText] = useState("");
  const [ownerUncertainty, setOwnerUncertainty] = useState<
    "direct" | "tentative" | "unknown"
  >("direct");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editType, setEditType] =
    useState<StructuredReflectionItemType>("observation");
  const [editText, setEditText] = useState("");
  const [editUncertainty, setEditUncertainty] = useState<
    "direct" | "tentative" | "unknown"
  >("direct");

  const loadReview = useCallback(
    async (showSuccess = false) => {
      setBusy("load");
      try {
        const response = await fetch(`/api/cases/${caseId}/structure`, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Structured review is unavailable.");
        const result =
          (await response.json()) as Envelope<StructuredReflectionReadModel>;
        setReview(result.data);
        onReviewChange?.();
        if (showSuccess) {
          setNotice({
            kind: "success",
            text: "Current private review loaded.",
          });
        }
      } catch (error) {
        setNotice({
          kind: "error",
          text:
            error instanceof Error
              ? error.message
              : "Structured review is unavailable.",
        });
      } finally {
        setBusy(null);
      }
    },
    [caseId, onReviewChange],
  );

  useEffect(() => {
    if (currentCaseVersion === review.caseVersion) return;
    const refresh = window.setTimeout(() => void loadReview(), 0);
    return () => window.clearTimeout(refresh);
  }, [currentCaseVersion, loadReview, review.caseVersion]);

  async function generate() {
    setBusy("generate");
    setNotice(null);
    try {
      const response = await fetch(
        `/api/cases/${review.caseId}/structure/runs`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": generationKey.current,
          },
          body: JSON.stringify({ expectedCaseVersion: review.caseVersion }),
        },
      );
      if (!response.ok) {
        const payload = await parseError(response);
        if (payload.error?.code === "stale_version") {
          await loadReview();
          setNotice({
            kind: "warning",
            text: "The private source changed. Review the current wording before generating again.",
          });
          return;
        }
        throw new Error(
          payload.error?.message ?? "Structured review could not be generated.",
        );
      }
      const result =
        (await response.json()) as Envelope<StructuredReflectionReadModel>;
      setReview(result.data);
      onReviewChange?.();
      if (result.data.latestRun?.status === "withheld") {
        generationKey.current = operationKey("structure_generate");
        setNotice({
          kind: "warning",
          text: "AI suggestions were withheld. Your source is preserved, and you can retry or add your own wording.",
        });
      } else {
        setNotice({
          kind: "success",
          text: "Suggestions are ready for your review. Nothing is confirmed yet.",
        });
      }
    } catch (error) {
      setNotice({
        kind: "error",
        text: `${error instanceof Error ? error.message : "Structured review could not be generated."} Your source is still saved.`,
      });
    } finally {
      setBusy(null);
    }
  }

  function beginEdit(item: StructuredReflectionItemReadModel) {
    setEditingItemId(item.id);
    setEditType(item.itemType);
    setEditText(item.content);
    setEditUncertainty(item.uncertaintyLabel);
  }

  async function decide(
    item: StructuredReflectionItemReadModel,
    body: Readonly<Record<string, unknown>>,
    actionName: string,
  ) {
    const decisionIdentity = `${item.id}:${item.version}:${JSON.stringify(body)}`;
    const idempotencyKey =
      decisionKeys.current.get(decisionIdentity) ??
      operationKey("structure_decision");
    decisionKeys.current.set(decisionIdentity, idempotencyKey);
    setBusy(`${actionName}:${item.id}`);
    setNotice(null);

    try {
      const response = await fetch(
        `/api/cases/${review.caseId}/structure/items/${item.id}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({ expectedVersion: item.version, ...body }),
        },
      );
      if (!response.ok) {
        const payload = await parseError(response);
        if (payload.error?.code === "stale_version") {
          await loadReview();
          setNotice({
            kind: "warning",
            text: "This item changed. The current private version has been loaded for review.",
          });
          return;
        }
        throw new Error(
          payload.error?.message ?? "The decision was not saved.",
        );
      }
      const result =
        (await response.json()) as Envelope<StructuredReflectionReadModel>;
      setReview(result.data);
      onReviewChange?.();
      decisionKeys.current.delete(decisionIdentity);
      setEditingItemId(null);
      setNotice({ kind: "success", text: "Your private decision was saved." });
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

  async function addOwnerItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("owner-item");
    setNotice(null);
    try {
      const response = await fetch(
        `/api/cases/${review.caseId}/structure/items`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": ownerItemKey.current,
          },
          body: JSON.stringify({
            expectedCaseVersion: review.caseVersion,
            itemType: ownerType,
            content: ownerText,
            uncertaintyLabel: ownerUncertainty,
          }),
        },
      );
      if (!response.ok) {
        const payload = await parseError(response);
        throw new Error(
          payload.error?.message ?? "Your wording was not saved.",
        );
      }
      const result =
        (await response.json()) as Envelope<StructuredReflectionReadModel>;
      setReview(result.data);
      onReviewChange?.();
      ownerItemKey.current = operationKey("structure_owner");
      setOwnerText("");
      setShowOwnerForm(false);
      setNotice({
        kind: "success",
        text:
          ownerUncertainty === "direct"
            ? "Your confirmed wording was added privately."
            : "Your uncertain wording was added privately and remains ineligible for sharing.",
      });
    } catch (error) {
      setNotice({
        kind: "error",
        text: `${error instanceof Error ? error.message : "Your wording was not saved."} Your text remains here.`,
      });
    } finally {
      setBusy(null);
    }
  }

  const currentProposals = review.items.filter((item) => item.sourceCurrent);
  const hasCurrentValidatedRun =
    review.latestRun?.status === "validated" &&
    review.latestRun.sourceCaseVersion === review.caseVersion;

  return (
    <details className={styles.structurePanel}>
      <summary>
        <span>
          <strong>Structured review</strong>
          <small>Separate what happened from what it may mean</small>
        </span>
        <span className={styles.summaryCount}>
          {review.eligibleItemIds.length === 0
            ? "Nothing confirmed yet"
            : `${review.eligibleItemIds.length} confirmed`}
        </span>
      </summary>

      <div className={styles.structureBody}>
        <div className={styles.structureIntro}>
          <div>
            <p className={styles.eyebrow}>Private AI panel</p>
            <h2>Your wording stays in charge.</h2>
            <p>
              AI can suggest labels, but only your explicit decisions create
              confirmed private items. Nothing here is shared with your partner.
            </p>
          </div>
          <div className={styles.sourceSnapshot}>
            <span>From your last saved notes</span>
            <p>{review.sourceText}</p>
          </div>
        </div>

        <AiProcessingNotice
          activation="explicit_action"
          provider={modelProvider}
          surface="Structured review"
        />

        {!hasCurrentValidatedRun &&
        review.availableActions.includes("generate_proposals") ? (
          <div className={styles.generateRow}>
            <div>
              <strong>Ask AI to propose distinctions</strong>
              <p>
                Suggestions begin unconfirmed and can be edited or rejected.
              </p>
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void generate()}
            >
              {busy === "generate"
                ? "Generating suggestions…"
                : review.latestRun?.status === "withheld"
                  ? "Retry suggestions"
                  : "Generate suggestions"}
            </button>
          </div>
        ) : null}

        <div className={styles.structureNotice} aria-live="polite">
          {notice ? <p className={styles[notice.kind]}>{notice.text}</p> : null}
        </div>

        {currentProposals.length > 0 ? (
          <div
            className={styles.itemList}
            aria-label="Structured reflection items"
          >
            {currentProposals.map((item) => {
              const editing = editingItemId === item.id;
              const itemBusy = busy?.endsWith(`:${item.id}`) ?? false;
              return (
                <article
                  className={`${styles.reflectionItem} ${styles[`item_${item.itemType}`]}`}
                  key={item.id}
                >
                  <div className={styles.itemAvatar} aria-hidden="true">
                    {item.sourceType === "ai_suggested" ? "AI" : "You"}
                  </div>
                  <div className={styles.itemContent}>
                    <span className={styles.visuallyHidden}>
                      {item.sourceType === "ai_suggested"
                        ? "AI-suggested private reflection item."
                        : "Owner-authored private reflection item."}
                    </span>
                    <div className={styles.itemMeta}>
                      <span>{typeLabels[item.itemType]}</span>
                      <span>{item.uncertaintyLabel}</span>
                      <span>{item.confirmationStatus}</span>
                    </div>
                    {editing ? (
                      <div className={styles.inlineEditor}>
                        <label htmlFor={`edit-type-${item.id}`}>Label</label>
                        <select
                          id={`edit-type-${item.id}`}
                          value={editType}
                          onChange={(event) =>
                            setEditType(
                              event.target
                                .value as StructuredReflectionItemType,
                            )
                          }
                        >
                          {structuredReflectionItemTypes.map((type) => (
                            <option key={type} value={type}>
                              {typeLabels[type]}
                            </option>
                          ))}
                        </select>
                        <label htmlFor={`edit-text-${item.id}`}>
                          Your wording
                        </label>
                        <textarea
                          id={`edit-text-${item.id}`}
                          maxLength={1_000}
                          required
                          rows={3}
                          value={editText}
                          onChange={(event) => setEditText(event.target.value)}
                        />
                        <label htmlFor={`edit-certainty-${item.id}`}>
                          Certainty
                        </label>
                        <select
                          id={`edit-certainty-${item.id}`}
                          value={editUncertainty}
                          onChange={(event) =>
                            setEditUncertainty(
                              event.target.value as
                                "direct" | "tentative" | "unknown",
                            )
                          }
                        >
                          <option value="direct">
                            Direct / confirm this wording
                          </option>
                          <option value="tentative">
                            Tentative / keep uncertain
                          </option>
                          <option value="unknown">
                            Unknown / keep uncertain
                          </option>
                        </select>
                        <div className={styles.itemActions}>
                          <button
                            type="button"
                            disabled={
                              busy !== null || editText.trim().length === 0
                            }
                            onClick={() =>
                              void decide(
                                item,
                                {
                                  action: "correct",
                                  itemType: editType,
                                  content: editText,
                                  uncertaintyLabel: editUncertainty,
                                  confirmationStatus:
                                    editUncertainty === "direct"
                                      ? "confirmed"
                                      : "uncertain",
                                },
                                "correct",
                              )
                            }
                          >
                            Save correction
                          </button>
                          <button
                            className={styles.secondaryButton}
                            type="button"
                            disabled={busy !== null}
                            onClick={() => setEditingItemId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className={styles.itemText}>{item.content}</p>
                        {item.confirmationStatus !== "rejected" ? (
                          <div className={styles.itemActions}>
                            {item.confirmationStatus !== "confirmed" ? (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() =>
                                  void decide(
                                    item,
                                    { action: "confirm" },
                                    "confirm",
                                  )
                                }
                              >
                                {itemBusy ? "Saving…" : "Confirm"}
                              </button>
                            ) : null}
                            <button
                              className={styles.secondaryButton}
                              type="button"
                              disabled={busy !== null}
                              onClick={() => beginEdit(item)}
                            >
                              Edit or relabel
                            </button>
                            {item.confirmationStatus === "proposed" ? (
                              <button
                                className={styles.secondaryButton}
                                type="button"
                                disabled={busy !== null}
                                onClick={() =>
                                  void decide(
                                    item,
                                    {
                                      action: "mark_uncertain",
                                      uncertaintyLabel: "tentative",
                                    },
                                    "uncertain",
                                  )
                                }
                              >
                                Keep uncertain
                              </button>
                            ) : null}
                            <button
                              className={styles.rejectButton}
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                void decide(
                                  item,
                                  { action: "reject" },
                                  "reject",
                                )
                              }
                            >
                              Reject
                            </button>
                          </div>
                        ) : (
                          <p className={styles.ineligibleNote}>
                            Rejected · excluded from later capsule compilation
                          </p>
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
            No current structured items. You can use AI suggestions or continue
            with your own wording.
          </p>
        )}

        {review.items.some((item) => !item.sourceCurrent) ? (
          <p className={styles.staleItemsNote}>
            Earlier items remain in private history but are ineligible because
            the case source changed.
          </p>
        ) : null}

        <div className={styles.humanOnlyZone}>
          {!showOwnerForm ? (
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={busy !== null}
              onClick={() => setShowOwnerForm(true)}
            >
              Add your own wording
            </button>
          ) : (
            <form onSubmit={(event) => void addOwnerItem(event)}>
              <div className={styles.humanFormHeading}>
                <div>
                  <strong>Human-only continuation</strong>
                  <p>This works even when AI suggestions are unavailable.</p>
                </div>
                <button
                  className={styles.textButton}
                  type="button"
                  onClick={() => setShowOwnerForm(false)}
                >
                  Close
                </button>
              </div>
              <label htmlFor="owner-structure-type">Label</label>
              <select
                id="owner-structure-type"
                value={ownerType}
                onChange={(event) =>
                  setOwnerType(
                    event.target.value as StructuredReflectionItemType,
                  )
                }
              >
                {structuredReflectionItemTypes.map((type) => (
                  <option key={type} value={type}>
                    {typeLabels[type]}
                  </option>
                ))}
              </select>
              <label htmlFor="owner-structure-text">Your wording</label>
              <textarea
                id="owner-structure-text"
                maxLength={1_000}
                required
                rows={3}
                value={ownerText}
                onChange={(event) => setOwnerText(event.target.value)}
              />
              <label htmlFor="owner-structure-certainty">Certainty</label>
              <select
                id="owner-structure-certainty"
                value={ownerUncertainty}
                onChange={(event) =>
                  setOwnerUncertainty(
                    event.target.value as "direct" | "tentative" | "unknown",
                  )
                }
              >
                <option value="direct">Direct / confirmed wording</option>
                <option value="tentative">Tentative / not eligible</option>
                <option value="unknown">Unknown / not eligible</option>
              </select>
              <button
                type="submit"
                disabled={busy !== null || !ownerText.trim()}
              >
                {busy === "owner-item"
                  ? "Saving privately…"
                  : "Add private item"}
              </button>
            </form>
          )}
        </div>

        {notice?.kind === "error" ? (
          <button
            className={styles.secondaryButton}
            type="button"
            disabled={busy !== null}
            onClick={() => void loadReview(true)}
          >
            Load current review
          </button>
        ) : null}
      </div>
    </details>
  );
}
