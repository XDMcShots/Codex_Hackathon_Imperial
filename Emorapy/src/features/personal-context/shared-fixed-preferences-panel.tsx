"use client";

import { useEffect, useRef, useState } from "react";

import { usePersonalContextSession } from "./personal-context-workspace";
import styles from "./personal-context.module.css";
import {
  sharedFixedPreferencesSchema,
  type SharedFixedPreferences,
  type SharedFixedPreferencesReadResult,
  type SharedFixedPreferencesSaveResult,
  type SharedFixedPreferencesView,
} from "@/shared/contracts/shared-fixed-preferences";

type Operation = Readonly<{
  actorUserId: string;
  relationshipId: string;
  expectedVersion: number;
  preferences: SharedFixedPreferences;
}>;

type Envelope<T> = Readonly<{ data: T }>;
type ErrorEnvelope = Readonly<{
  error?: Readonly<{ code?: string; message?: string }>;
}>;

const emptyPreferences: SharedFixedPreferences = {
  responseLength: null,
  questionStyle: null,
  pacing: null,
};

const preferenceOptions = [
  {
    key: "responseLength",
    id: "shared-response-length",
    title: "Response length",
    values: [
      ["concise", "Concise"],
      ["balanced", "Balanced"],
      ["detailed", "Detailed"],
    ],
  },
  {
    key: "questionStyle",
    id: "shared-question-style",
    title: "Question style",
    values: [
      ["exploratory", "Exploratory"],
      ["practical", "Practical"],
      ["mixed", "Mixed"],
    ],
  },
  {
    key: "pacing",
    id: "shared-pacing",
    title: "Pacing",
    values: [
      ["one_step_at_a_time", "One step at a time"],
      ["standard", "Standard"],
      ["space_before_suggestions", "Acknowledge before suggestions"],
    ],
  },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseSetting(value: unknown): SharedFixedPreferencesView | null {
  if (!isRecord(value) || !isRecord(value.permissions)) return null;
  const preferences = sharedFixedPreferencesSchema.safeParse(value.preferences);
  if (
    !preferences.success ||
    typeof value.relationshipId !== "string" ||
    (value.relationshipStatus !== "linked" &&
      value.relationshipStatus !== "paused") ||
    typeof value.relationshipVersion !== "number" ||
    typeof value.version !== "number" ||
    !Number.isSafeInteger(value.relationshipVersion) ||
    !Number.isSafeInteger(value.version) ||
    value.relationshipVersion < 1 ||
    value.version < 0 ||
    typeof value.permissions.featureEnabled !== "boolean" ||
    value.permissions.canSet !==
      (value.relationshipStatus === "linked" &&
        value.permissions.featureEnabled) ||
    value.permissions.canWithdraw !== true
  ) {
    return null;
  }
  return {
    relationshipId: value.relationshipId,
    relationshipStatus: value.relationshipStatus,
    relationshipVersion: value.relationshipVersion,
    version: value.version,
    preferences: preferences.data,
    permissions: {
      canSet: value.permissions.canSet,
      canWithdraw: true,
      featureEnabled: value.permissions.featureEnabled,
    },
  };
}

function parseReadResult(
  value: unknown,
): SharedFixedPreferencesReadResult | null {
  if (!isRecord(value)) return null;
  if (
    value.kind === "unavailable" &&
    (value.reason === "relationship_unavailable" ||
      value.reason === "feature_not_enabled")
  ) {
    return {
      kind: "unavailable",
      reason: value.reason,
    };
  }
  if (value.kind === "available") {
    const setting = parseSetting(value.setting);
    return setting ? { kind: "available", setting } : null;
  }
  return null;
}

function parseSaveResult(
  value: unknown,
): SharedFixedPreferencesSaveResult | null {
  if (!isRecord(value)) return null;
  if (value.kind !== "saved" && value.kind !== "unchanged") return null;
  const setting = parseSetting(value.setting);
  return setting ? { kind: value.kind, setting } : null;
}

function samePreferences(
  first: SharedFixedPreferences,
  second: SharedFixedPreferences,
) {
  return (
    first.responseLength === second.responseLength &&
    first.questionStyle === second.questionStyle &&
    first.pacing === second.pacing
  );
}

function currentPreferences(
  result: SharedFixedPreferencesReadResult,
): SharedFixedPreferences {
  return result.kind === "available"
    ? result.setting.preferences
    : emptyPreferences;
}

export function SharedFixedPreferencesPanel({
  actorUserId,
}: Readonly<{
  actorUserId: string;
}>) {
  const session = usePersonalContextSession();
  const denySession = session.deny;
  const isSessionStopped = session.isStopped;
  const mounted = useRef(true);
  const [result, setResult] = useState<SharedFixedPreferencesReadResult | null>(
    null,
  );
  const [drafts, setDrafts] = useState(emptyPreferences);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [scopeChanged, setScopeChanged] = useState(false);
  const [requiresReload, setRequiresReload] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;

    async function load() {
      try {
        const response = await fetch(
          "/api/private/context/shared-preferences",
          {
            headers: { "X-Emorapy-Expected-Principal": actorUserId },
            signal: controller.signal,
          },
        );
        if (!current || !mounted.current || isSessionStopped()) return;
        if (response.status === 401 || response.status === 403) {
          denySession();
          return;
        }
        if (!response.ok) return;

        const payload: unknown = await response.json().catch(() => null);
        if (!current || !mounted.current || isSessionStopped()) return;
        const readResult = isRecord(payload)
          ? parseReadResult((payload as Envelope<unknown>).data)
          : null;
        if (!readResult) return;
        setResult(readResult);
        setDrafts(currentPreferences(readResult));
      } catch {
        // Shared settings are independent of the Personal Context page load.
      }
    }

    void load();
    return () => {
      current = false;
      controller.abort();
    };
  }, [actorUserId, denySession, isSessionStopped]);

  const active = () => mounted.current && !isSessionStopped();
  const deny = () => {
    if (mounted.current) denySession();
  };

  function applyReadback(
    readback: SharedFixedPreferencesReadResult,
    operation: Operation,
  ) {
    if (!active()) return;
    if (
      readback.kind !== "available" ||
      readback.setting.relationshipId !== operation.relationshipId ||
      readback.setting.version < operation.expectedVersion
    ) {
      setScopeChanged(true);
      setRequiresReload(true);
      setMessage("");
      setError(
        "Your current relationship changed. Reload this page to review its settings.",
      );
      return;
    }

    setResult(readback);
    setDrafts(readback.setting.preferences);
    setScopeChanged(false);
    const matchesRequest = samePreferences(
      readback.setting.preferences,
      operation.preferences,
    );
    setRequiresReload(!matchesRequest);
    setError(
      matchesRequest
        ? ""
        : "The current saved settings are shown. Reload before making another change.",
    );
    setMessage(
      matchesRequest ? "The current saved settings match your selection." : "",
    );
  }

  async function readBack(operation: Operation) {
    try {
      const response = await fetch("/api/private/context/shared-preferences", {
        headers: {
          "X-Emorapy-Expected-Principal": operation.actorUserId,
        },
      });
      if (response.status === 401) {
        if (active()) deny();
        return;
      }
      if (response.status === 403) {
        if (active()) deny();
        return;
      }
      if (!response.ok) throw new Error("Readback was unavailable.");
      const payload: unknown = await response.json().catch(() => null);
      const readback = isRecord(payload)
        ? parseReadResult((payload as Envelope<unknown>).data)
        : null;
      if (!readback) throw new Error("Readback was invalid.");
      applyReadback(readback, operation);
    } catch {
      if (!active()) return;
      setRequiresReload(true);
      setError(
        "The save could not be confirmed. Reload this page before trying again.",
      );
      setMessage("");
    }
  }

  async function save(preferences: SharedFixedPreferences) {
    if (
      !active() ||
      pendingRef.current ||
      scopeChanged ||
      requiresReload ||
      result === null ||
      result.kind !== "available"
    ) {
      return;
    }
    const operation: Operation = {
      actorUserId,
      relationshipId: result.setting.relationshipId,
      expectedVersion: result.setting.version,
      preferences,
    };
    pendingRef.current = true;
    setPending(true);
    setError("");
    setMessage("");

    try {
      const response = await fetch("/api/private/context/shared-preferences", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Emorapy-Expected-Principal": operation.actorUserId,
        },
        body: JSON.stringify({
          relationshipId: operation.relationshipId,
          expectedVersion: operation.expectedVersion,
          preferences: operation.preferences,
        }),
      });
      if (!active()) return;
      if (response.status === 401) {
        deny();
        return;
      }
      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => null)) as ErrorEnvelope | null;
        if (
          response.status === 409 ||
          response.status === 403 ||
          response.status >= 500
        ) {
          await readBack(operation);
          return;
        }
        setError(
          payload?.error?.message ??
            "The shared preferences could not be saved.",
        );
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      const saved = isRecord(payload)
        ? parseSaveResult((payload as Envelope<unknown>).data)
        : null;
      if (
        !saved ||
        saved.setting.relationshipId !== operation.relationshipId ||
        saved.setting.version < operation.expectedVersion ||
        (saved.kind === "saved" &&
          saved.setting.version !== operation.expectedVersion + 1)
      ) {
        await readBack(operation);
        return;
      }
      setResult({ kind: "available", setting: saved.setting });
      setDrafts(saved.setting.preferences);
      setMessage(
        Object.values(saved.setting.preferences).every(
          (value) => value === null,
        )
          ? "Your shared preferences were withdrawn."
          : saved.kind === "unchanged"
            ? "Your shared preferences are already saved."
            : "Your shared preferences were saved.",
      );
    } catch {
      if (active()) await readBack(operation);
    } finally {
      pendingRef.current = false;
      if (active()) setPending(false);
    }
  }

  if (result === null) return null;

  if (result.kind !== "available") {
    if (result.reason === "feature_not_enabled") return null;
    return (
      <section
        className={styles.sharedSection}
        aria-labelledby="shared-preferences-title"
      >
        <div className={styles.sharedIntro}>
          <p className={styles.eyebrow}>Shared response style</p>
          <h2 id="shared-preferences-title">Shared preferences</h2>
          <p>
            These choices are for eligible Shared Rooms with your current linked
            relationship. They change only response style.
          </p>
        </div>
        <p className={styles.sharedStatus}>
          A current relationship is needed to set Shared preferences.
        </p>
      </section>
    );
  }

  const setting = result.setting;
  const hasPreferences = Object.values(setting.preferences).some(
    (value) => value !== null,
  );
  if (!setting.permissions.featureEnabled && !hasPreferences) return null;
  const changed = !samePreferences(drafts, setting.preferences);
  const canSet = setting.permissions.canSet;

  return (
    <section
      className={styles.sharedSection}
      aria-labelledby="shared-preferences-title"
    >
      <div className={styles.sharedIntro}>
        <p className={styles.eyebrow}>Shared response style</p>
        <h2 id="shared-preferences-title">Shared preferences</h2>
        <p>
          These choices are used in eligible Shared Rooms with your current
          linked relationship. They change only response style.
        </p>
        <p className={styles.sharedStatus}>
          {setting.relationshipStatus === "paused"
            ? "This relationship is paused. You can withdraw saved choices, but cannot add or change them until it is linked again."
            : !setting.permissions.featureEnabled
              ? "Shared preferences are not enabled for an eligible Room. You can withdraw saved choices."
              : "These settings apply to your current relationship, not to your private preferences or account Memory."}
        </p>
      </div>

      {scopeChanged ? (
        <p className={styles.error} role="status">
          Your current relationship changed. Reload this page to review its
          settings.
        </p>
      ) : requiresReload ? (
        <p className={styles.error} role="status">
          Reload this page to confirm the current saved settings before making
          another change.
        </p>
      ) : (
        <form
          className={styles.sharedPreferenceList}
          onSubmit={(event) => {
            event.preventDefault();
            void save(drafts);
          }}
        >
          {preferenceOptions.map((preference) => (
            <div className={styles.sharedPreferenceRow} key={preference.key}>
              <label htmlFor={preference.id}>{preference.title}</label>
              <select
                id={preference.id}
                value={drafts[preference.key] ?? ""}
                disabled={pending || !canSet}
                onChange={(event) => {
                  const value = event.target.value || null;
                  setDrafts((current) => ({
                    ...current,
                    [preference.key]: value,
                  }));
                }}
              >
                <option value="">Not set</option>
                {preference.values.map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <div className={styles.actions}>
            <button
              className={styles.primaryAction}
              type="submit"
              disabled={
                pending || !canSet || !changed || !hasDraftSelection(drafts)
              }
            >
              {pending ? "Saving…" : "Save shared preferences"}
            </button>
            {hasPreferences && setting.permissions.canWithdraw ? (
              <button
                className={styles.secondaryAction}
                type="button"
                disabled={pending}
                onClick={() => void save(emptyPreferences)}
              >
                Stop using in Shared Rooms
              </button>
            ) : null}
          </div>
        </form>
      )}

      <div className={styles.feedback} aria-live="polite" aria-atomic="true">
        {error ? <p className={styles.error}>{error}</p> : null}
        {!error && message ? <p>{message}</p> : null}
      </div>
    </section>
  );
}

function hasDraftSelection(preferences: SharedFixedPreferences) {
  return Object.values(preferences).some((value) => value !== null);
}
