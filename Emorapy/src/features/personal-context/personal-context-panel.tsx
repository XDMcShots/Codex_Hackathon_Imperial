"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { LocalDate } from "@/features/time/viewer-time";
import { usePersonalContextSession } from "./personal-context-workspace";

import styles from "./personal-context.module.css";

import type {
  PersonalContextItemView,
  PersonalContextPreferenceKind,
} from "@/shared/contracts/personal-context";

type PreferenceOption = Readonly<{ label: string; value: string }>;
type PreferenceDefinition = Readonly<{
  kind: PersonalContextPreferenceKind;
  title: string;
  description: string;
  options: readonly PreferenceOption[];
}>;

const preferences: readonly PreferenceDefinition[] = [
  {
    kind: "response_length",
    title: "Response length",
    description:
      "Choose how much explanation you usually want without removing important uncertainty or safety information.",
    options: [
      { label: "Concise", value: "concise" },
      { label: "Balanced", value: "balanced" },
      { label: "Detailed", value: "detailed" },
    ],
  },
  {
    kind: "directness",
    title: "Directness",
    description:
      "Choose the tone of the phrasing. This never changes the conclusion, the evidence, or what your companion may do.",
    options: [
      { label: "Gentler", value: "gentle" },
      { label: "Balanced", value: "balanced" },
      { label: "Direct", value: "direct" },
    ],
  },
  {
    kind: "pacing",
    title: "Pacing",
    description:
      "Choose how quickly the companion moves from acknowledgment to questions or suggestions.",
    options: [
      { label: "One step at a time", value: "one_step_at_a_time" },
      { label: "Standard pace", value: "standard" },
      {
        label: "Acknowledge before suggestions",
        value: "space_before_suggestions",
      },
    ],
  },
  {
    kind: "question_style",
    title: "Question style",
    description:
      "Choose the kind of question that is most useful when a question is actually needed.",
    options: [
      { label: "Exploratory", value: "exploratory" },
      { label: "Practical", value: "practical" },
      { label: "Mixed", value: "mixed" },
    ],
  },
  {
    kind: "support_mode",
    title: "What comes first",
    description:
      "Choose the usual response sequence without turning it into a diagnosis or a fixed psychological need.",
    options: [
      { label: "Listen first", value: "listen_first" },
      { label: "Clarify first", value: "clarify_first" },
      { label: "Offer options first", value: "options_first" },
    ],
  },
];

type ErrorEnvelope = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;

type PreferenceOperation = Readonly<{
  actorUserId: string;
  kind: PersonalContextPreferenceKind;
  action: "create" | "correct" | "withdraw" | "reactivate";
  item: PersonalContextItemView | null;
  expectedValue: string;
  url: string;
  method: "POST" | "PATCH";
  body: string;
  key: string;
}>;

class PreferenceOutcomeUnknown extends Error {}

function validAcknowledgment(
  value: unknown,
  operation: PreferenceOperation,
): value is { data: PersonalContextItemView } {
  if (
    !value ||
    typeof value !== "object" ||
    !("data" in value) ||
    !("receipt" in value)
  )
    return false;
  const { data, receipt } = value;
  if (
    !data ||
    typeof data !== "object" ||
    !receipt ||
    typeof receipt !== "object"
  )
    return false;
  const item = data as Record<string, unknown>;
  const fields = receipt as Record<string, unknown>;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const expectedVersion = operation.item
    ? operation.item.version + (operation.action === "withdraw" ? 0 : 1)
    : 1;
  const expectedStatus =
    operation.action === "withdraw" ? "withdrawn" : "active";
  const validDate = (date: unknown) =>
    typeof date === "string" && !Number.isNaN(Date.parse(date));
  return (
    typeof item.id === "string" &&
    uuid.test(item.id) &&
    (!operation.item || item.id === operation.item.id) &&
    item.kind === operation.kind &&
    item.value === operation.expectedValue &&
    item.status === expectedStatus &&
    item.version === expectedVersion &&
    item.purpose === "private_companion_response_presentation" &&
    item.lifecycle === "active_until_changed" &&
    typeof item.ownerFacingLabel === "string" &&
    item.ownerFacingLabel.length > 0 &&
    typeof item.effect === "string" &&
    item.effect.length > 0 &&
    validDate(item.createdAt) &&
    validDate(item.updatedAt) &&
    (expectedStatus === "withdrawn"
      ? validDate(item.withdrawnAt)
      : item.withdrawnAt === null) &&
    fields.commandType === `personal_context.${operation.action}` &&
    fields.targetId === item.id &&
    fields.resultingVersion === expectedVersion &&
    typeof fields.operationId === "string" &&
    uuid.test(fields.operationId) &&
    (fields.idempotencyStatus === "created" ||
      fields.idempotencyStatus === "replayed") &&
    validDate(fields.committedAt)
  );
}

function operationKey(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

async function executeCommand(
  operation: PreferenceOperation,
  deny: () => void,
) {
  if (!operation.actorUserId) {
    deny();
    throw new Error("Verify your session to continue.");
  }
  let response: Response;
  try {
    response = await fetch(operation.url, {
      method: operation.method,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": operation.key,
        "X-Emorapy-Expected-Principal": operation.actorUserId,
      },
      body: operation.body,
    });
  } catch {
    throw new PreferenceOutcomeUnknown();
  }
  if (response.status === 401) {
    deny();
    throw new Error("Verify your session to continue.");
  }
  if (!response.ok) {
    if (response.status === 403) {
      const payload = (await response
        .json()
        .catch(() => null)) as ErrorEnvelope | null;
      if (payload?.error?.code === "forbidden")
        throw new Error(
          payload.error.message ?? "The preference could not be saved.",
        );
    }
    throw new PreferenceOutcomeUnknown();
  }
  if (response.status !== 200) throw new PreferenceOutcomeUnknown();
  const payload: unknown = await response.json().catch(() => null);
  if (!validAcknowledgment(payload, operation))
    throw new PreferenceOutcomeUnknown();
  return payload.data;
}

export function PersonalContextPanel({
  initialItems,
  actorUserId,
}: Readonly<{
  initialItems: readonly PersonalContextItemView[];
  actorUserId: string;
}>) {
  const session = usePersonalContextSession();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const active = () => mounted.current && !session.isStopped();
  const deny = () => {
    if (mounted.current) session.deny();
  };
  const [items, setItems] =
    useState<readonly PersonalContextItemView[]>(initialItems);
  const initialDrafts = useMemo(
    () =>
      Object.fromEntries(
        preferences.map((preference) => [
          preference.kind,
          initialItems.find((item) => item.kind === preference.kind)?.value ??
            "",
        ]),
      ) as Record<PersonalContextPreferenceKind, string>,
    [initialItems],
  );
  const [drafts, setDrafts] = useState(initialDrafts);
  const pendingKindsRef = useRef(new Set<PersonalContextPreferenceKind>());
  const unknownOperationsRef = useRef(
    new Map<PersonalContextPreferenceKind, PreferenceOperation>(),
  );
  const [unknownKinds, setUnknownKinds] = useState<
    ReadonlySet<PersonalContextPreferenceKind>
  >(() => new Set());
  const [pendingKinds, setPendingKinds] = useState<
    ReadonlySet<PersonalContextPreferenceKind>
  >(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const primaryButtons = useRef<
    Partial<Record<PersonalContextPreferenceKind, HTMLButtonElement | null>>
  >({});

  function begin(preference: PreferenceDefinition) {
    if (
      !active() ||
      pendingKindsRef.current.has(preference.kind) ||
      unknownOperationsRef.current.has(preference.kind)
    )
      return false;
    pendingKindsRef.current.add(preference.kind);
    setPendingKinds(new Set(pendingKindsRef.current));
    setError(null);
    return true;
  }

  function holdUnknown(operation: PreferenceOperation) {
    unknownOperationsRef.current.set(operation.kind, operation);
    setUnknownKinds(new Set(unknownOperationsRef.current.keys()));
    setAnnouncement("");
  }

  function finish(preference: PreferenceDefinition) {
    pendingKindsRef.current.delete(preference.kind);
    if (!active()) return;
    setPendingKinds(new Set(pendingKindsRef.current));
    requestAnimationFrame(() => {
      if (active() && !pendingKindsRef.current.has(preference.kind))
        primaryButtons.current[preference.kind]?.focus();
    });
  }

  function replaceItem(nextItem: PersonalContextItemView) {
    setItems((current) => {
      const withoutCurrent = current.filter(
        (item) => item.id !== nextItem.id && item.kind !== nextItem.kind,
      );
      return [...withoutCurrent, nextItem];
    });
  }

  async function save(preference: PreferenceDefinition) {
    if (!begin(preference)) return;
    const item = items.find((candidate) => candidate.kind === preference.kind);
    const value = drafts[preference.kind];
    const action = item
      ? item.status === "withdrawn"
        ? "reactivate"
        : "correct"
      : "create";
    const operation: PreferenceOperation = {
      actorUserId,
      kind: preference.kind,
      action,
      item: item ?? null,
      expectedValue: value,
      url: item
        ? `/api/private/context/items/${item.id}`
        : "/api/private/context/items",
      method: item ? "PATCH" : "POST",
      body: JSON.stringify(
        item
          ? { action, expectedVersion: item.version, value }
          : { kind: preference.kind, value },
      ),
      key: operationKey("personal_context"),
    };
    try {
      const nextItem = await executeCommand(operation, deny);
      if (!active()) return;
      replaceItem(nextItem);
      setDrafts((current) => ({
        ...current,
        [preference.kind]: nextItem.value,
      }));
      setAnnouncement(
        `${preference.title} ${item?.status === "withdrawn" ? "is active again" : item ? "was changed" : "was saved"}.`,
      );
    } catch (commandError) {
      if (!active()) return;
      if (commandError instanceof PreferenceOutcomeUnknown) {
        holdUnknown(operation);
        return;
      }
      setError(
        commandError instanceof Error
          ? commandError.message
          : "The preference could not be saved.",
      );
    } finally {
      finish(preference);
    }
  }

  async function withdraw(
    preference: PreferenceDefinition,
    item: PersonalContextItemView,
  ) {
    if (!begin(preference)) return;
    const operation: PreferenceOperation = {
      actorUserId,
      kind: preference.kind,
      action: "withdraw",
      item,
      expectedValue: item.value,
      url: `/api/private/context/items/${item.id}`,
      method: "PATCH",
      body: JSON.stringify({
        action: "withdraw",
        expectedVersion: item.version,
      }),
      key: operationKey("personal_context"),
    };
    try {
      const nextItem = await executeCommand(operation, deny);
      if (!active()) return;
      replaceItem(nextItem);
      setAnnouncement(`${preference.title} is no longer used.`);
    } catch (commandError) {
      if (!active()) return;
      if (commandError instanceof PreferenceOutcomeUnknown) {
        holdUnknown(operation);
        return;
      }
      setError(
        commandError instanceof Error
          ? commandError.message
          : "The preference could not be changed.",
      );
    } finally {
      finish(preference);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="support-style-title">
      <div className={styles.intro}>
        <p className={styles.eyebrow}>Your companion</p>
        <h1 id="support-style-title">How I want support</h1>
        <p>
          These optional settings change only how your companion talks with you.
          They are never used in shared Rooms, and they never change facts, how
          sure your companion is, safety handling, or what it may do.
        </p>
      </div>

      <aside className={styles.lifecycleNote} aria-label="Preference lifecycle">
        <span aria-hidden="true">∞</span>
        <div>
          <strong>
            Settings stay on until you change or stop them; nothing expires or
            asks you to confirm again.
          </strong>
          <p>
            You can stop or restart any setting here. Stopping one keeps a
            record that you stopped it, and it can&apos;t undo earlier
            processing or replies you already saw.
          </p>
        </div>
      </aside>

      <div className={styles.preferenceList}>
        {preferences.map((preference) => {
          const item = items.find(
            (candidate) => candidate.kind === preference.kind,
          );
          const pending = pendingKinds.has(preference.kind);
          const unknown = unknownKinds.has(preference.kind);
          const changed = item ? drafts[preference.kind] !== item.value : true;
          const primaryLabel = item
            ? item.status === "withdrawn"
              ? "Use again"
              : changed
                ? "Save change"
                : "Saved"
            : "Save preference";

          return (
            <form
              className={styles.preferenceCard}
              key={preference.kind}
              onSubmit={(event) => {
                event.preventDefault();
                void save(preference);
              }}
            >
              <div className={styles.cardBody}>
                <div className={styles.cardHeading}>
                  <div>
                    <h2>{preference.title}</h2>
                    <p>{preference.description}</p>
                  </div>
                  {!unknown ? (
                    <span
                      className={
                        item?.status === "active"
                          ? styles.activeStatus
                          : styles.inactiveStatus
                      }
                    >
                      {item?.status === "active" ? "Active" : "Not active"}
                    </span>
                  ) : null}
                </div>

                <label htmlFor={`preference-${preference.kind}`}>
                  Your preference
                </label>
                <select
                  id={`preference-${preference.kind}`}
                  value={drafts[preference.kind]}
                  disabled={pending || unknown}
                  onChange={(event) =>
                    setDrafts((current) => ({
                      ...current,
                      [preference.kind]: event.target.value,
                    }))
                  }
                >
                  {item ? null : (
                    <option value="" disabled>
                      Choose a preference
                    </option>
                  )}
                  {preference.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>

                {unknown ? null : item?.status === "active" ? (
                  <p className={styles.effect}>
                    <span>Current effect</span>
                    {item.effect}
                  </p>
                ) : (
                  <p className={styles.effect}>
                    Your companion doesn&apos;t use this.
                  </p>
                )}
                {!unknown && item ? (
                  <p className={styles.updatedAt}>
                    Last changed{" "}
                    <LocalDate value={item.updatedAt} year="always" />
                  </p>
                ) : null}

                {unknown ? (
                  <div role="status">
                    <p>This preference change could not be confirmed.</p>
                    <p>
                      Unsaved preference selections may be lost when you reload.
                      An already-sent request may still finish after you reload.
                    </p>
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                    >
                      Reload
                    </button>
                  </div>
                ) : (
                  <div className={styles.actions}>
                    <button
                      ref={(element) => {
                        primaryButtons.current[preference.kind] = element;
                      }}
                      className={styles.primaryAction}
                      type="submit"
                      disabled={
                        pending ||
                        drafts[preference.kind] === "" ||
                        (item?.status === "active" && !changed)
                      }
                    >
                      {pending ? "Saving…" : primaryLabel}
                    </button>
                    {item?.status === "active" ? (
                      <button
                        className={styles.secondaryAction}
                        type="button"
                        disabled={pending}
                        onClick={() => void withdraw(preference, item)}
                      >
                        Stop using
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            </form>
          );
        })}
      </div>

      <div className={styles.feedback} aria-live="polite" aria-atomic="true">
        {error ? <p className={styles.error}>{error}</p> : null}
        {!error && announcement ? <p>{announcement}</p> : null}
      </div>
    </section>
  );
}
