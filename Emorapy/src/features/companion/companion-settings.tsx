"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import theme from "@/features/mental-support/mental-support.module.css";
import { requestWorkspace } from "@/features/support-memory/support-workspace-client";
import {
  companionPets,
  type CompanionPet,
  type CompanionPreference,
} from "@/shared/contracts/companion";

import { CompanionAvatar } from "./companion-avatar";
import styles from "./companion.module.css";

const petNames: Record<CompanionPet, string> = {
  cat: "Cat",
  capybara: "Capybara",
};

const query = { view: "companion" };

export function CompanionSettings({ principalId }: { principalId: string }) {
  const [attempt, setAttempt] = useState(0);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [savedPet, setSavedPet] = useState<CompanionPet | null>(null);
  const [selection, setSelection] = useState<CompanionPet | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    let active = true;
    void requestWorkspace<CompanionPreference>(principalId, query).then(
      ({ pet }) => {
        if (!active) return;
        setSavedPet(pet);
        setSelection(pet);
        setLoadState("ready");
      },
      () => {
        if (active) setLoadState("error");
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, principalId]);

  async function save() {
    if (saving || !selection || selection === savedPet) return;
    setSaving(true);
    setFeedback("");
    try {
      const { pet } = await requestWorkspace<CompanionPreference>(
        principalId,
        query,
        { pet: selection },
      );
      setSavedPet(pet);
      setFeedback(`${petNames[selection]} saved as your companion.`);
    } catch {
      setFeedback("Your companion choice could not be confirmed. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset
        aria-labelledby="companion-title"
        className={styles.choices}
        disabled={loadState !== "ready" || saving}
      >
        {companionPets.map((pet) => (
          <label className={styles.choice} key={pet}>
            <CompanionAvatar
              pet={pet}
              className={styles.preview}
              animate={selection === pet}
            />
            <span className={styles.choiceLabel}>
              <input
                type="radio"
                name="companion"
                value={pet}
                checked={selection === pet}
                onChange={() => {
                  setSelection(pet);
                  setFeedback("");
                }}
              />
              {petNames[pet]}
            </span>
          </label>
        ))}
      </fieldset>
      <div className={styles.actions}>
        {loadState === "error" ? (
          <button
            className={theme.primary}
            type="button"
            onClick={() => {
              setLoadState("loading");
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </button>
        ) : (
          <button
            className={theme.primary}
            type="submit"
            disabled={
              loadState !== "ready" ||
              saving ||
              !selection ||
              selection === savedPet
            }
          >
            {saving ? "Saving…" : "Save companion"}
          </button>
        )}
        <Link className={theme.secondary} href="/private" prefetch={false}>
          Continue to Chat Room
        </Link>
      </div>
      <p className={styles.feedback} role="status">
        {loadState === "loading"
          ? "Loading your companion settings…"
          : loadState === "error"
            ? "Companion settings could not be loaded."
            : feedback}
      </p>
    </form>
  );
}
